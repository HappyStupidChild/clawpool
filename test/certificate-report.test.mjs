import test from 'node:test';
import assert from 'node:assert/strict';
import {certificateSummary,mergeCertificateHistory} from '../lib/certificate-report.mjs';
import {reportOf,components,reportFormat} from '../lib/local-status.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

const hour=3600_000,from=Date.UTC(2026,11,22,2),now=from+6*hour;
const row={state:'ok',reason:'healthy',scopeKey:'a'.repeat(64),trusted:true,logsAvailable:true,
  leaf:{from,until:from+12*hour,secret:'private'},intermediate:{from,until:from+168*hour},
  root:{from,until:from+365*24*hour},events:[{at:from,kind:'renewed',log:'private'}],
  expectedRenewAt:from+hour,extra:'private'};
const data={version:releaseVersion,checkedAt:now,
  checks:components.map(id=>({id,state:'ok',detail:'正常'})),certificateMonitor:row};

test('collector upgrades preserve verified chains across compatible releases only',()=>{
  assert.equal(reportOf({...data,format:reportFormat},now).collectorVersion,undefined);
  const mixed={...data,format:reportFormat,version:releaseVersion==='1.0.0-rc.98'?'1.0.0-rc.97':'1.0.0-rc.98'};
  const report=reportOf(mixed,now);
  assert.equal(report.collectorVersion,mixed.version);
  assert.equal(report.certificateMonitor.reason,'healthy');
  assert.equal(report.certificateMonitor.scopeKey,undefined);
  assert.equal(reportOf({...data,version:'1.0.0-rc.67'},now).certificateMonitor.reason,'healthy');
  assert.equal(reportOf({...data,version:'2.0.0'},now).issue,'format');
  assert.equal(reportOf({...data,format:'unknown'},now).issue,'format');
  assert.equal(reportOf({...mixed,version:'private'},now).issue,'format');
  assert.equal(reportOf({...mixed,checkedAt:now+5001},now).issue,'clock');
  assert.equal(reportOf({...mixed,checks:[]},now).issue,'invalid');
  assert.equal(reportOf({...mixed,certificateMonitor:{}},now).issue,'certificate');
  assert.equal(reportOf({...mixed,certificateMonitor:null},now).issue,'certificate');
  assert.equal(reportOf(mixed,now+180000).stale,true);
  assert.equal(reportOf(mixed,from+12*hour).certificateMonitor.reason,'expired');
});

test('public snapshot whitelists chain dates and event codes, including legacy and malformed reports',()=>{
  const report=reportOf(data,now);
  const cert=report.certificateMonitor;
  assert.equal(cert.reason,'healthy');
  assert.equal(cert.expectedRenewAt,from+8*hour);
  assert.deepEqual(cert.events,[{at:from,kind:'renewed'}]);
  assert.ok(!JSON.stringify(report).includes('private'));
  assert.ok(!Object.hasOwn(cert,'scopeKey'));
  assert.equal(reportOf(data,now,true).certificateMonitor.scopeKey,row.scopeKey);
  assert.equal(reportOf(data,now+180000).stale,true);
  for(const invalid of [null,undefined,{reason:'__proto__'}, {...row,leaf:null},{...row,trusted:false},
    {...row,events:Array(33).fill(row.events[0])},{...row,state:'error'},
    {...row,root:{from:5,until:4}},{...row,events:[{at:from,kind:'log'}]},
    {...row,events:[{at:now+6000,kind:'renewed'}]}]){
    const sanitized=reportOf({...data,certificateMonitor:invalid},now);
    assert.equal(sanitized.certificateMonitor,undefined);
    assert.equal(sanitized.checks.length,components.length);
    assert.equal(sanitized.stale,false);
  }
});

test('admin status rechecks remaining time and cannot infer renewal from an old success or missing logs',()=>{
  const inspect=(patch={},when=now)=>certificateSummary({...row,...patch},now,when);
  assert.equal(inspect({logsAvailable:false}).reason,'noLogs');
  assert.equal(inspect({events:[{at:from,kind:'issued'}]}).reason,'pending');
  assert.equal(inspect({events:[{at:from-8*hour,kind:'renewed'}]}).reason,'pending');
  assert.equal(inspect({events:[...row.events,{at:now-1,kind:'failed'}]}).reason,'renewFailed');
  assert.equal(inspect({root:{from,until:now+20*24*hour}}).reason,'caExpiring');
  assert.equal(inspect({},from+11*hour).reason,'expiring');
  assert.equal(inspect({},row.leaf.until).reason,'expired');
  assert.equal(inspect({},row.leaf.until).trusted,false);
});

test('merged timeline is bounded and scoped by IP plus CA, retaining outages without claiming recovery',()=>{
  const prior=certificateSummary(row,now,now,true);
  const current={...prior,logsAvailable:false,state:'unknown',reason:'noLogs',events:[]};
  const combined=mergeCertificateHistory(current,prior,now);
  assert.deepEqual(combined.events,prior.events);
  assert.equal(combined.reason,'noLogs');
  assert.equal(mergeCertificateHistory(prior,prior,now).events.length,1);
  assert.deepEqual(mergeCertificateHistory(current,{...prior,scopeKey:'b'.repeat(64)},now).events,[]);
  assert.deepEqual(mergeCertificateHistory(current,prior,now+14*24*hour).events,[]);
  const history={...prior,events:Array.from({length:32},(_,i)=>({at:now-i,kind:'failed'}))};
  const recent=mergeCertificateHistory(history,prior,now);
  assert.equal(recent.events.length,32);
  assert.equal(recent.events.at(-1).at,now-31);
});

test('a healthy leaf and unknown automation retain only a recognized diagnostic',()=>{
  for(const controlIssue of ['unsupported','unsafe','unavailable','secret diagnostic',null]){
    const summary=certificateSummary({...row,mode:'unknown',controlIssue},now,now);
    assert.equal(summary.reason,'healthy');
    assert.equal(summary.controlIssue,['unsupported','unsafe','unavailable'].includes(controlIssue)?controlIssue:undefined);
    assert.equal(certificateSummary({...row,mode:'auto',controlIssue},now,now).controlIssue,undefined);
  }
});
