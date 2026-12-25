import {test} from 'node:test';
import assert from 'node:assert/strict';
import {soakReport} from '../qa/soak-report.mjs';
const now=Date.parse('2026-01-08T00:00:00Z');
const sample={mode:'--72h',releaseVersion:'qa',at:new Date(now).toISOString(),elapsedMs:7200000,
  beats:180100,jobs:226,cycles:1801,maxCycleMs:228,rss:124000000,dbBytes:6400000};
const done={...sample,elapsedMs:72*3600000,outcome:'completed-72h',lastHour:106000000,firstHourAfterWarmup:90000000};
test('a partial, stale or aborted soak never counts as passed',()=>{
  assert.throws(()=>soakReport([{...sample,mode:'--smoke'}],null,now));
  assert.equal(soakReport([sample],null,now).stop,false);
  assert.match(soakReport([sample],null,now+181000).text,/采样中断/);
  assert.match(soakReport([{...sample,failure:'failed'}],done,now).text,/中止/);
  for(const override of [{releaseVersion:'different'},{elapsedMs:0},{jobs:1},{lastHour:197000000}]){
    assert.equal(soakReport([sample],{...done,...override},now).completed,false);
  }
  assert.equal(soakReport([sample],done,now).completed,true);
});
