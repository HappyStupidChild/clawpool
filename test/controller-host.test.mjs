import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {chmodSync,mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {components,controllerHost,hostMatchKey,localReport,reportFormat,reportOf} from '../lib/local-status.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {macHostMatch} from '../ops/local-watch.mjs';

const now=1783012800000,uuid='56882656-D9F4-44C4-A235-969D6625B69A';
const fingerprint=createHash('sha256').update('clawpool:device:v1:'+uuid.toLowerCase()).digest('hex');
const hostMatch=hostMatchKey(fingerprint);
const data={format:reportFormat,checkedAt:now,version:releaseVersion,hostMatch,
  checks:components.map(id=>({id,state:'ok',detail:'正常'}))};
const host={id:'mac-office',online:true,machine:{managed:true,fingerprint}};
const other={...host,id:'mini-00',machine:{...host.machine,transport:'loopback',fingerprint:'b'.repeat(64)}};

function fixture(t){
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(root,'controller-host-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'report.json');
  const save=partial=>writeFileSync(file,JSON.stringify({...data,...partial}),{mode:0o600});
  save();
  return {file,save};
}

test('macOS collector matches registered hardware without disclosing its raw UUID or enrollment fingerprint',async()=>{
  const key=await macHostMatch(async (binary,args,options)=>{
    assert.equal(binary,'/usr/sbin/ioreg');
    assert.deepEqual(args,['-rd1','-c','IOPlatformExpertDevice']);
    assert.equal(options.timeout,4000);
    return {stdout:'"IOPlatformUUID" = "'+uuid+'"'};
  });
  assert.match(key,/^[a-f0-9]{64}$/);
  assert.equal(key,hostMatch);
  assert.notEqual(key,fingerprint);
  assert(!JSON.stringify(reportOf(data,now,true)).includes(uuid));
  assert(!JSON.stringify(reportOf(data,now,true)).includes(fingerprint));
  assert.equal(reportOf(data,now,true).hostMatch,hostMatch);
  assert(!JSON.stringify(reportOf(data,now)).includes(key));
  assert.equal(await macHostMatch(async()=>{throw Error('unavailable')}),undefined);
  assert.equal(await macHostMatch(async()=>({stdout:'"IOPlatformUUID" = "abc"'})),undefined);
  for(const invalid of ['bad',null,{},[fingerprint]])assert.equal(hostMatchKey(invalid),undefined);
});

test('only one eligible physical machine matches regardless of names, transport and ordering',t=>{
  const {file}=fixture(t);
  assert.equal(localReport(file,now).hostMatch,undefined);
  for(const nodes of [[other,host],[host,other]])assert.equal(controllerHost(file,now,nodes),host.id);
  for(const nodes of [[],[other],[host,{...host,id:'duplicate',online:false}],[{...host,online:false}],
    [{...host,mock:true}],[{...host,setupPending:true}],[{...host,machine:{fingerprint,managed:false}}],
    [{...host,id:'../invalid'}],[{...host,machine:{...host.machine,fingerprint:undefined}}]]){
    assert.equal(controllerHost(file,now,nodes),undefined);
  }
});

test('missing, legacy, invalid, stale and untrusted reports leave machine selection to the operator',t=>{
  const {file,save}=fixture(t);
  assert.equal(controllerHost(undefined,now,[host]),undefined);
  assert.equal(controllerHost(file,now+180000,[host]),undefined);
  assert.equal(controllerHost(file,now-5001,[host]),undefined);
  for(const bad of [{format:undefined},{format:'unknown'},{checks:[]},{hostMatch:undefined},{hostMatch:uuid},
    {hostMatch:fingerprint},{hostMatch:[hostMatch]}]){
    save(bad);
    assert.equal(controllerHost(file,now,[host]),undefined);
  }
  save();
  symlinkSync(file,file+'.link');
  assert.equal(controllerHost(file+'.link',now,[host]),undefined);
  chmodSync(file,0o622);
  assert.equal(controllerHost(file,now,[host]),undefined);
});
