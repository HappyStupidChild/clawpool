import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';

async function fixture(t,options){
  const admin=randomBytes(32).toString('base64url');
  const {server,pool}=createPoolServer({admin,workers:{},accountingEnv:{},recoveryEnv:{},...options});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  });
  const call=async(path,body,status=200)=>{
    const reply=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+admin,'Content-Type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000),redirect:'error'});
    const result=await reply.json();
    assert.equal(reply.status,status);
    return result;
  };
  return {pool,call};
}

test('the mock retry exercise needs an explicit in-memory demo callback and cannot run on a persisted controller',async t=>{
  const parent=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(parent,{recursive:true});
  const dir=mkdtempSync(join(parent,'retry-demo-'));
  try{
    const executionDemo=()=>assert.fail('unexpected demo creation');
    for(const options of [{demo:true},{demo:false,executionDemo},{demo:true,file:join(dir,'test.db'),executionDemo}]){
      await t.test(options.file?'persistent file':options.demo?'no demo callback':'operational server',async child=>{
        const {call}=await fixture(child,options);
        assert.equal((await call('state')).executionDemo,undefined);
        await call('executions/demo',{confirm:true},404);
        assert.equal((await call('state')).jobs.length,0);
      });
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('only one confirmed example can be created in an isolated demo even after simultaneous requests',async t=>{
  let starts=0;
  const {pool,call}=await fixture(t,{demo:true,executionDemo(p){
    starts++;
    return p.create({agent:'brief',byRole:true,prompt:'example',maxAttempts:2}).id;
  }});
  assert.deepEqual((await call('state')).executionDemo,{id:''});
  const path='executions/demo';
  for(const body of [{},{confirm:false},{confirm:'true'},{confirm:true,prompt:'other'}])await call(path,body,400);
  await call(path+'?id=x',{confirm:true},400);
  assert.equal(starts,0);
  const replies=await Promise.all(Array.from({length:5},()=>call(path,{confirm:true})));
  assert.equal(starts,1);
  assert.equal(replies.filter(r=>!r.duplicate).length,1);
  const {id}=replies[0];
  assert.ok(replies.every(r=>r.id===id));
  assert.deepEqual((await call('state')).executionDemo,{id});
  assert.equal(pool.get(id).attempts,0);
  assert.equal((await call('executions/history',{})).total,0);
});
