import assert from 'node:assert/strict';
import test from 'node:test';
import {nextSnapshotAt,validSnapshotSchedule} from '../lib/snapshot-time.mjs';

const plan=Object.freeze({revision:0,enabled:true,mode:'daily',minutes:60,at:'09:00',timeZone:'Asia/Shanghai'});
const interval={...plan,mode:'interval'};
const bad=schedule=>assert.equal(validSnapshotSchedule(schedule),false);
const occurs=(timeZone,at,after,expected)=>assert.equal(
  nextSnapshotAt({...plan,timeZone,at},Date.parse(after)),Date.parse(expected));

test('snapshot schedule requires an exact six-field object and bounded scalar inputs',()=>{
  for(const valid of [plan,{...interval,enabled:false,minutes:1,at:'00:00',timeZone:'UTC'},
    {...interval,revision:Number.MAX_SAFE_INTEGER,minutes:10080,at:'23:59',timeZone:'America/Argentina/Buenos_Aires'},
    Object.assign(Object.create(null),plan)])
    assert.equal(validSnapshotSchedule(valid),true);
  for(const value of [null,undefined,false,42,'',[],Object.create(plan),{...plan,extra:true},
    {...plan,[Symbol()]:1},Object.defineProperty({...plan},'extra',{value:'hidden'}),
    {...plan,get timeZone(){return 'UTC'}}])bad(value);
  for(const field of Object.keys(plan)){
    const copy={...plan};
    delete copy[field];
    bad(copy);
  }
  for(const [key,values] of Object.entries({
    revision:[-1,1.5,'0',NaN,Infinity,Number.MAX_SAFE_INTEGER+1],
    enabled:[0,1,null,'false'],mode:['daily ','hourly',false,[]],minutes:[0,1.5,10081,-1,'1',NaN],
    at:['9:00','09:0','24:00','19:60','00:00Z',' 12:31','22:16\n',null,[]],
    timeZone:[null,[],0,'',' UTC','UTC\n','UTC+08','+08:00','CST','Asia/None','America/../Denver',
      'SystemV/PST8','Asia/Shanghai\0','Asia/'+'A'.repeat(100)]
  }))for(const value of values)bad({...plan,[key]:value});
  bad({...interval,enabled:false,at:'25:00'});
  bad({...interval,enabled:false,timeZone:'+02:00'});
});

test('disabled snapshots have no deadline, interval snapshots use elapsed milliseconds',()=>{
  const now=Date.parse('2025-03-09T06:30:00.013Z');
  for(const s of [plan,interval])assert.equal(nextSnapshotAt({...s,enabled:false},now),null);
  assert.equal(nextSnapshotAt({...interval,timeZone:'America/New_York'},now),Date.parse('2025-03-09T07:30:00.013Z'));
  assert.equal(nextSnapshotAt({...interval,minutes:1},0),60000);
  assert.equal(nextSnapshotAt({...interval,minutes:10080},now),now+604800000);
  for(const timestamp of [null,undefined,NaN,Infinity,'0',1.1,Number.MAX_SAFE_INTEGER,8640000000000000])
    assert.throws(()=>nextSnapshotAt(interval,timestamp),{status:400});
  assert.throws(()=>nextSnapshotAt({...plan,mode:'once'},now),{status:400});
});

test('daily snapshots use local dates and a strictly exclusive lower bound',()=>{
  occurs('UTC','00:00','2024-02-28T23:59:59.999Z','2024-02-29T00:00Z');
  occurs('Asia/Shanghai','09:00','2026-12-31T00:59:59.999Z','2026-12-31T01:00Z');
  occurs('Asia/Shanghai','09:00','2026-12-31T01:00Z','2027-01-01T01:00Z');
  occurs('Asia/Kathmandu','00:00','2026-01-01T17:00Z','2026-01-01T18:15Z');
  occurs('Pacific/Apia','09:00','2011-12-29T19:00Z','2011-12-30T19:00Z');
});

test('daily snapshots skip nonexistent times and never run the second instant of a fold',()=>{
  occurs('America/New_York','02:30','2025-03-09T06:59:59Z','2025-03-10T06:30Z');
  occurs('America/New_York','01:30','2025-11-02T05:29:59.999Z','2025-11-02T05:30Z');
  for(const after of ['2025-11-02T05:30Z','2025-11-02T06:01Z','2025-11-02T06:30Z'])
    occurs('America/New_York','01:30',after,'2025-11-03T06:30Z');
  occurs('Australia/Lord_Howe','01:45','2025-04-05T15:00Z','2025-04-06T15:15Z');
  occurs('Australia/Lord_Howe','02:15','2025-10-04T12:00Z','2025-10-05T15:15Z');
});
