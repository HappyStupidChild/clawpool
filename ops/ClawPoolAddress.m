// Resolve one rounded coordinate supplied by the local Worker over stdin.
#import <Foundation/Foundation.h>
#import <MapKit/MapKit.h>
#import <CoreLocation/CoreLocation.h>

static void respond(NSString *address) {
    NSArray *lines = [address componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet];
    NSString *text = [[lines componentsJoinedByString:@" "] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (!text.length || text.length > 192) exit(2);
    fputs(text.UTF8String,stdout);
    exit(0);
}

int main(void) {
    @autoreleasepool {
        double lat,lon;
        if (scanf("%lf %lf",&lat,&lon)!=2 || !CLLocationCoordinate2DIsValid(CLLocationCoordinate2DMake(lat,lon))) return 1;
        CLLocation *point = [[CLLocation alloc] initWithLatitude:lat longitude:lon];
        NSLocale *locale = [NSLocale localeWithLocaleIdentifier:@"zh_Hans_CN"];
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 260000
        if (@available(macOS 26.0, *)) {
            static MKReverseGeocodingRequest *request;
            request = [[MKReverseGeocodingRequest alloc] initWithLocation:point];
            request.preferredLocale = locale;
            [request getMapItemsWithCompletionHandler:^(NSArray<MKMapItem *> *items, NSError *error) {
                respond(items.firstObject.address.fullAddress);
            }];
        } else
#endif
        {
            static CLGeocoder *geocoder;
            geocoder = [CLGeocoder new];
            [geocoder reverseGeocodeLocation:point preferredLocale:locale completionHandler:^(NSArray<CLPlacemark *> *places, NSError *error) {
                CLPlacemark *place = places.firstObject;
                NSMutableOrderedSet *parts = [NSMutableOrderedSet orderedSet];
                for (NSString *part in @[place.administrativeArea ?: @"",place.locality ?: @"",
                    place.subLocality ?: @"",place.thoroughfare ?: @"",place.subThoroughfare ?: @""]) {
                    if (part.length) [parts addObject:part];
                }
                respond([parts.array componentsJoinedByString:@" "]);
            }];
        }
        [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:15]];
    }
    return 3;
}
