// Single, user-authorized Core Location request. Runs only as a local app.
#import <AppKit/AppKit.h>
#import <CoreLocation/CoreLocation.h>

static void finish(NSDictionary *result) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
    if (data) fwrite(data.bytes, 1, data.length, stdout);
    fflush(stdout);
    exit(data ? 0 : 1);
}
static void status(NSString *value) { finish(@{@"status":value}); }

@interface Probe : NSObject <CLLocationManagerDelegate>
@property (strong) CLLocationManager *manager;
@property BOOL requested;
@property BOOL prompted;
@end

@implementation Probe
- (void)check {
    if (![CLLocationManager locationServicesEnabled]) status(@"servicesOff");
    switch (self.manager.authorizationStatus) {
        case kCLAuthorizationStatusRestricted: status(@"restricted"); return;
        case kCLAuthorizationStatusDenied: status(@"denied"); return;
        case kCLAuthorizationStatusNotDetermined:
            if (!self.prompted) {
                self.prompted = YES;
                [self.manager requestWhenInUseAuthorization];
            }
            return;
        default:
            if (!self.requested) {
                self.requested = YES;
                [self.manager requestLocation];
            }
    }
}
- (void)locationManagerDidChangeAuthorization:(CLLocationManager *)manager { [self check]; }
- (void)locationManager:(CLLocationManager *)manager didUpdateLocations:(NSArray<CLLocation *> *)locations {
    CLLocation *point = locations.lastObject;
    if (!point || point.horizontalAccuracy < 0 || !CLLocationCoordinate2DIsValid(point.coordinate)
        || fabs(point.timestamp.timeIntervalSinceNow)>120) status(@"unavailable");
    finish(@{@"status":@"ready", @"lat":@(round(point.coordinate.latitude*1000)/1000),
             @"lon":@(round(point.coordinate.longitude*1000)/1000),
             @"accuracy":@(MAX(100,ceil(point.horizontalAccuracy))),
             @"at":@(llround(point.timestamp.timeIntervalSince1970*1000))});
}
- (void)locationManager:(CLLocationManager *)manager didFailWithError:(NSError *)error {
    status([error.domain isEqualToString:kCLErrorDomain] && error.code==kCLErrorDenied ? @"denied" : @"unavailable");
}
@end

int main(int argc, const char **argv) {
    @autoreleasepool {
        BOOL selfTest = argc == 2 && strcmp(argv[1],"--self-test") == 0;
        if (!selfTest && (argc != 2 || strcmp(argv[1],"--locate") != 0)) status(@"idle");
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [NSApp finishLaunching];
        if (selfTest) status(@"appReady");
        static Probe *probe;
        probe = [Probe new];
        probe.manager = [CLLocationManager new];
        probe.manager.desiredAccuracy = kCLLocationAccuracyHundredMeters;
        probe.manager.delegate = probe;
        [probe check];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 45*NSEC_PER_SEC),dispatch_get_main_queue(),^{
            status(probe.requested ? @"timeout" : @"permission");
        });
        [[NSRunLoop mainRunLoop] run];
    }
    return 1;
}
