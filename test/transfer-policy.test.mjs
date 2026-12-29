import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {TransferGate,chunkBytes,transferPolicy,policyReport,changeTransferPolicy} from '../lib/transfer-policy.mjs';

test('transfer, platform and attachment settings have separate boundaries and guarded revisions',t=>{
  const {pool:p}=createPoolServer({file:':memory:',admin:randomBytes(32).toString('hex'),workers:{},accountingEnv:{},recoveryEnv:{}});
  t.after(()=>p.close());
  const {revision,defaults:v}=policyReport(p);
  assert.equal(v.maxBytes,10*2**30);
  assert.equal(chunkBytes,4*2**20);
  const update=(fields,user=master)=>changeTransferPolicy(p,user,{revision,values:{...v,...fields}});
  assert.throws(()=>update({concurrency:3},{...master,role:'operator'}),{status:403});
  for(const spec of [{extensions:[]},{extensions:['sh']},{extensions:['pdf','pdf']},{maxBytes:2**41},
    {storageBytes:0},{attachmentBytes:6*2**20},{concurrency:7},{uploadKiB:-1},{downloadKiB:1}])assert.throws(()=>update(spec));
  update({extensions:['pdf','mp4'],attachmentBytes:2**20,storageBytes:2*2**20,downloadKiB:256});
  assert.throws(()=>update({uploadKiB:512}),{status:409});
  const saved=transferPolicy(p);
  assert.equal(saved.attachmentBytes,2**20);assert.equal(saved.storageBytes,2*2**20);
  assert.equal(saved.maxBytes,v.maxBytes);assert.equal(saved.downloadKiB,256);
  assert.equal(saved.uploadKiB,0);assert.deepEqual(saved.extensions,['pdf','mp4']);
});

test('the aggregate upload queue paces blocks without blocking downloads or surviving a lost connection',async()=>{
  const gate=new TransferGate(),res=new EventEmitter();
  const values={uploadKiB:64,downloadKiB:64,revision:1};
  let calls=0;
  const run=(op='chunkWrite',size=8192,check=()=>{})=>gate.run({op,size,offset:0},values,res,check,()=>++calls);
  await run();
  const start=performance.now();
  const next=run();
  await run('chunkRead');
  assert.equal(calls,2);
  await next;
  assert.ok(performance.now()-start>=110);
  let closed=false;
  const pending=run('chunkWrite',chunkBytes,()=>{if(closed)throw Error('closed');});
  closed=true;
  res.emit('close');
  await assert.rejects(pending,/closed/);
  assert.equal(calls,3);assert.equal(res.listenerCount('close'),0);
  values.revision++;values.uploadKiB=0;
  assert.equal(await run(),4);
});

test('a rejected block does not consume the next user’s bandwidth',async()=>{
  const gate=new TransferGate(),res=new EventEmitter();
  const run=work=>gate.run({op:'chunkWrite',size:chunkBytes,offset:0},
    {revision:1,uploadKiB:64},res,()=>{},work);
  const failed=run(async()=>{throw Error('invalid');});
  const success=run(()=>42);
  const timer=setTimeout(()=>{res.destroyed=true;res.emit('close');},2000);
  try{
    await assert.rejects(failed,/invalid/);
    assert.equal(await success,42);
    assert.equal(res.listenerCount('close'),0);
  }finally{clearTimeout(timer);}
});
