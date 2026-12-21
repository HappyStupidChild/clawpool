import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,statSync,chmodSync,readFileSync,writeFileSync} from 'node:fs';
import {dispatchSource,localDispatch,readDispatchNotice} from '../lib/dispatch-settings.mjs';

test('existing enrollments keep their limits and require explicit opt-in',()=>{
  assert.deepEqual(localDispatch({}),{slots:2,slotCeiling:2,agents:['main'],tags:[],followAgents:false});
  assert.equal(localDispatch({SLOTS:'4'}).slotCeiling,4);
  for(const config of [{SLOTS:'0'},{AGENTS:''},{WORKER_SLOT_CEILING:'1'},
    {WORKER_SLOT_CEILING:'65'},{WORKER_FOLLOW_AGENTS:'yes'},{SLOTS:'3.5'}])
    assert.throws(()=>localDispatch(config));
});

test('an untrusted dispatch request can only suggest detected agents, expires and never changes local grants',t=>{
  mkdirSync('.local/tmp',{recursive:true});
  const dir=mkdtempSync('.local/tmp/notice-'),id='test-node';
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const env={WORKER_ID:id,POOL_URL:'https://example.invalid',WORKER_TOKEN:'sensitive',AGENTS:'main'};
  let updated={...env};
  const source=dispatchSource(dir,env,()=>({env:updated}));
  const inventory=[{id:'qc'}],request={slots:4,agents:['qc']};
  for(const extra of [{agents:['other']},{agents:['qc','qc']},{slots:65}]){
    assert.throws(()=>source.notify({...request,...extra},inventory));
  }
  assert.equal(readDispatchNotice(dir,id),null);
  source.notify({...request,extra:env.WORKER_TOKEN},inventory);
  const path=dir+'/.worker-notices/'+id+'.json';
  assert.equal(statSync(path).mode&0o777,0o600);
  assert.ok(!readFileSync(path,'utf8').includes(env.WORKER_TOKEN));
  const notice=readDispatchNotice(dir,id);
  assert.deepEqual(notice.agents,['qc']);
  assert.equal(notice.slots,4);
  assert.deepEqual(source.read(),localDispatch(env));
  chmodSync(path,0o644);
  assert.equal(readDispatchNotice(dir,id),null);
  chmodSync(path,0o600);
  writeFileSync(path,JSON.stringify({...notice,id,seenAt:Date.now()-121000}));
  assert.equal(readDispatchNotice(dir,id),null);
  source.notify(request,inventory);
  source.notify(null,inventory);
  assert.equal(readDispatchNotice(dir,id),null);
  for(const name of ['WORKER_ID','POOL_URL','WORKER_TOKEN']){
    updated={...env,[name]:'changed'};
    assert.throws(()=>source.read());
  }
});
