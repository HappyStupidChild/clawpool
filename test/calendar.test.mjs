import assert from 'node:assert/strict';
import test from 'node:test';
import {normalizeCalendar,nextSlots,localDate} from '../lib/calendar.mjs';

const office={zone:'Asia/Shanghai',time:'09:00',days:[1,2,3,4,5]};
const daily={zone:'UTC',time:'00:00',days:[1,2,3,4,5,6,7]};
const bad=fn=>assert.throws(fn,{status:400});
function expectSlots(calendar,after,...values) {
  assert.deepEqual(nextSlots(calendar,Date.parse(after),values.length),values.map(Date.parse));
}

test('calendar normalizes named zones and ISO weekdays without changing the supplied object',()=>{
  const input=Object.freeze({zone:'asia/shanghai',time:'09:00',days:Object.freeze([4,2,1,5,3])});
  assert.deepEqual(normalizeCalendar(input),office);
  assert.notEqual(normalizeCalendar(office).days,office.days);
  assert.deepEqual(normalizeCalendar({...daily,zone:'Etc/UTC'}),daily);
  for(const zone of ['America/Argentina/Buenos_Aires','Etc/GMT+5','US/Eastern','Asia/Kathmandu']) {
    const entry=normalizeCalendar({...office,zone});
    assert.deepEqual(normalizeCalendar(entry),entry);
  }
});

test('calendar rejects missing, unrelated or ambiguous fields with status 400',()=>{
  for(const input of [undefined,null,[],{},'Monday',{...office,extra:true},Object.create(office)])
    bad(()=>normalizeCalendar(input));
  for(const zone of [null,1,[],'','UT','CST','PST','EST5EDT','UTC+08','+08:00','+08','Asia/Missing',
    'America/../Denver','Etc/Unknown','SystemV/PST8',' UTC','UTC\n','Asia/'+'A'.repeat(100)])
    bad(()=>normalizeCalendar({...office,zone}));
  for(const time of [null,9,{},'9:00','09:0','24:00','00:60','10:15:00','09:00Z',' 09:00','09:00\n'])
    bad(()=>normalizeCalendar({...office,time}));
  for(const days of [null,'1',[],[0],[8],[true],['1'],[1,1],[2,5,2],[1.5],new Array(1),[1,2,3,4,5,6,7,1]])
    bad(()=>normalizeCalendar({...office,days}));
});

test('slot counts and Unix timestamps must be bounded integers',()=>{
  for(const count of [0,-1,11,1.25,null,'5',Infinity]) bad(()=>nextSlots(daily,0,count));
  for(const value of [undefined,null,'0',1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER]) {
    bad(()=>nextSlots(daily,value));
    bad(()=>localDate(daily,value));
  }
  bad(()=>nextSlots({...daily,days:[]},0));
  bad(()=>nextSlots(daily,Date.parse('9999-12-31T23:59:59Z')));
  bad(()=>localDate({zone:'+08:00'},0));
  const west={...daily,zone:'Etc/GMT+12',time:'23:59'};
  const [last]=nextSlots(west,Date.parse('9999-12-31T14:39Z'),1);
  assert.equal(localDate(west,last),'9999-12-31');
});

test('strict cursor includes a slot one millisecond away and skips weekends at the exact time',()=>{
  const friday=Date.parse('2025-01-03T01:00:00Z');
  assert.deepEqual(nextSlots(office,friday-1,1),[friday]);
  assert.deepEqual(nextSlots({...office,id:'report'},friday),
    [6,7,8,9,10].map(n=>Date.UTC(2025,0,n,1)));
  assert.equal(localDate(office,Date.parse('2024-12-31T15:59:59.999Z')),'2024-12-31');
  assert.equal(localDate(office,Date.parse('2024-12-31T16:00:00Z')),'2025-01-01');
  assert.deepEqual(nextSlots(daily,-1,1),[0]);
  expectSlots(daily,'2024-02-28T00:00Z','2024-02-29T00:00Z','2024-03-01T00:00Z');
});

test('non-hour offsets and extreme zones use the selected local weekday, even across midnight',()=>{
  for(const [zone,time,weekday,utc,date] of [
    ['Asia/Kathmandu','00:05',7,'2025-01-04T18:20Z','2025-01-05'],
    ['America/St_Johns','23:59',7,'2025-01-06T03:29Z','2025-01-05'],
    ['Pacific/Kiritimati','00:00',1,'2025-01-05T10:00Z','2025-01-06'],
    ['Etc/GMT+12','23:00',7,'2025-01-06T11:00Z','2025-01-05']
  ]) {
    const calendar={zone,time,days:[weekday]};
    expectSlots(calendar,'2025-01-04T00:00Z',utc);
    assert.equal(localDate(calendar,Date.parse(utc)),date);
  }
});

test('spring-forward skips a missing time and keeps the same wall time after the jump',()=>{
  const schedule={zone:'America/New_York',time:'02:30',days:[7]};
  expectSlots(schedule,'2025-03-01T00:00Z','2025-03-02T07:30Z','2025-03-16T06:30Z');
  expectSlots({...schedule,time:'03:00'},'2025-03-09T06:59:59.999Z','2025-03-09T07:00Z');
});

test('a fall-back fold chooses only the earlier instant even when the cursor itself is in the fold',()=>{
  const schedule={zone:'America/New_York',time:'01:30',days:[7]};
  const first='2025-11-02T05:30Z',second='2025-11-02T06:30Z',next='2025-11-09T06:30Z';
  expectSlots(schedule,'2025-11-02T05:29:59.999Z',first,next);
  for(const cursor of [first,'2025-11-02T05:59Z','2025-11-02T06:05Z',second])
    expectSlots(schedule,cursor,next);
});

test('half-hour transitions skip gaps and never repeat the scheduled minute',()=>{
  const schedule={zone:'Australia/Lord_Howe',time:'01:45',days:[7]};
  expectSlots(schedule,'2025-04-05T12:00Z','2025-04-05T14:45Z','2025-04-12T15:15Z');
  expectSlots(schedule,'2025-04-05T15:00Z','2025-04-12T15:15Z');
  expectSlots({...schedule,time:'02:15'},'2025-10-04T12:00Z','2025-10-11T15:15Z');
});

test('a skipped civil date across the date line does not shift a task to the next weekday',()=>{
  const schedule={zone:'Pacific/Apia',time:'09:00',days:[5]};
  expectSlots(schedule,'2011-12-22T00:00Z','2011-12-23T19:00Z','2012-01-05T19:00Z');
  assert.equal(localDate(schedule,Date.parse('2011-12-30T09:59Z')),'2011-12-29');
  assert.equal(localDate(schedule,Date.parse('2011-12-30T10:00Z')),'2011-12-31');
});

test('the full ten-slot preview is ordered, consistent with single-step advances and independent of cache eviction',()=>{
  const schedule={zone:'America/New_York',time:'02:20',days:[7]};
  const start=Date.parse('2025-02-23T07:20:00Z');
  const slots=nextSlots(schedule,start,10);
  assert.equal(slots.length,10);
  let cursor=start;
  for(const slot of slots) {
    assert.ok(slot>cursor);
    assert.deepEqual(nextSlots(schedule,cursor,1),[slot]);
    cursor=slot;
  }
  for(const zone of Intl.supportedValuesOf('timeZone').slice(0,80))
    assert.match(localDate({...daily,zone},start),/^2025-02-2[23]$/);
  assert.deepEqual(nextSlots(schedule,start,10),slots);
});
