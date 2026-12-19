import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';

const token=()=>randomBytes(32).toString('hex');
const named=extra=>({id:'reports',agent:'writer',nodes:['a','b'],tag:'docs',token:token(),...extra});
const legacy=pin=>({pin,agent:'writer',token:token()});
const endpoint='integration/jobs';
const text='summarize this test record';

// Each fixture persists through real server shutdowns. No credentials, ports or DB files are shared.
function fixture(t){
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true});
  const dir=mkdtempSync(join(tmp,'integration-scope-'));
  const admin=token(),workers={a:token(),b:token(),c:token()};
  let now=Date.UTC(2026,0,1),current,url;
  async function stop(){
    if(current){
      await new Promise(resolve=>current.server.close(resolve));
      current=null;
    }
  }
  t.after(async()=>{try{await stop();}finally{rmSync(dir,{recursive:true,force:true});}});
  async function api(path,body,key=admin,status=200,requestId){
    const headers={authorization:'Bearer '+key,'content-type':'application/json'};
    if(requestId)headers['idempotency-key']=requestId;
    const res=await fetch(url+path,{headers,method:body===undefined?'GET':'POST',
      redirect:'error',body:JSON.stringify(body)});
    const result=await res.json();
    assert.equal(res.status,status,path+' '+(result.error||''));
    return result;
  }
  function worker(id,verb,args={}){
    return api('worker/'+verb,{id,instance:'test-'+id,...args},workers[id]);
  }
  async function heartbeat(){
    for(const id of Object.keys(workers)){
      await worker(id,'heartbeat',{agents:['writer','editor'],tags:['docs','finance'],slots:8,
        mock:false,cpu:5,memory:5,running:[],machine:{fingerprint:id.repeat(64),
          checkedAt:now,gateway:true,ready:true,managed:true,skills:[],agents:[{id:'writer'},{id:'editor'}]}});
    }
  }
  async function restart(integrations=[],integration){
    await stop();
    current=createPoolServer({file:join(dir,'pool.db'),admin,workers,clock:()=>now,integrations,integration});
    current.server.listen(0,'127.0.0.1');
    await once(current.server,'listening');
    url='http://127.0.0.1:'+current.server.address().port+'/api/';
    await heartbeat();
    return current.pool;
  }
  const submit=(source,key,status=201,prompt=text)=>api(endpoint,{prompt},source.token,status,key);
  const read=id=>api('jobs/'+id);
  const claim=async(id='a')=>(await worker(id,'claim')).job;
  const finish=(job,ok,id='a')=>worker(id,'finish',{jobId:job.id,lease:job.lease,ok,output:'sample output'});
  const lose=async()=>{now+=46000;await heartbeat();};
  async function blocked(id,status){
    const job=await read(id);
    assert.equal(job.status,status);
    assert.match(job.retryBlocked,/集成/);
    const error=await api('jobs/'+id+'/retry',{expectedAttempt:job.attempts},admin,409);
    assert.equal(error.error,job.retryBlocked);
    assert.equal((await read(id)).status,status);
  }
  return {api,restart,submit,read,claim,finish,lose,blocked};
}

test('rotating the integration token preserves idempotency and intersects old grants without later expansion',async t=>{
  const {api,restart,submit,claim,finish}=fixture(t);
  const original=named({replay:true});
  await restart([original]);
  const first=await submit(original,'one');
  const smaller={...original,token:token(),nodes:['b','c']};
  await restart([smaller]);
  await submit(original,'one',401);
  await api(endpoint+'/'+first.id,undefined,original.token,401);
  assert.deepEqual(await submit(smaller,'one',200),{id:first.id,duplicate:true});
  await submit(smaller,'one',409,'changed content');
  assert.equal((await api(endpoint+'/'+first.id,undefined,smaller.token)).id,first.id);
  const options=async()=> (await api('jobs/'+first.id+'/diagnostics')).options.map(n=>n.id);
  assert.deepEqual(await options(),['b']);
  assert.equal(await claim('a'),null);
  assert.equal(await claim('c'),null);
  const firstRun=await claim('b');
  assert.equal(firstRun.id,first.id);
  await finish(firstRun,false,'b');
  // The first run failed. Even a newly widened grant cannot expand its stored scope.
  const wider={...smaller,nodes:['a','b','c']};
  await restart([wider]);
  assert.deepEqual(await options(),['b']);
  assert.equal(await claim('a'),null);
  assert.equal(await claim('c'),null);
  const retry=await claim('b');
  assert.equal(retry.id,first.id);
  await finish(retry,true,'b');
  const fresh=await submit(wider,'two');
  assert.equal((await claim('c')).id,fresh.id);
});

for(const [reason,change] of [
  ['disjoint nodes',{nodes:['c']}],
  ['agent change',{agent:'editor'}],
  ['tag change',{tag:'finance'}],
  ['tag removal',{tag:undefined}]
]){
  test('a named channel isolates old jobs after '+reason,async t=>{
    const {restart,submit,read,claim,finish,lose,blocked}=fixture(t);
    const original=named();
    await restart([original]);
    const failed=await submit(original,'failed');
    await finish(await claim(),false);
    const lost=await submit(original,'lost');
    assert.equal((await claim()).id,lost.id);
    await lose();
    const waiting=await submit(original,'waiting');
    await restart([{...original,...change}]);
    assert.equal((await read(waiting.id)).status,'cancelled');
    await blocked(failed.id,'failed');
    await blocked(lost.id,'review');
    await restart([original]);
    await blocked(failed.id,'failed');
    await blocked(lost.id,'review');
    assert.deepEqual(await submit(original,'waiting',200),{id:waiting.id,duplicate:true});
    assert.equal((await read(waiting.id)).status,'cancelled');
    for(const node of ['a','b','c'])assert.equal(await claim(node),null);
  });
}

test('removal cancels only unstarted submissions, preserves live leases and forbids later replay',async t=>{
  const {api,restart,submit,read,claim,finish,lose,blocked}=fixture(t);
  const source=named({nodes:['a'],replay:true});
  await restart([source]);
  for(const key of ['completes','fails','lost','retry','new'])await submit(source,key);
  const done=await claim(),failed=await claim(),lost=await claim(),retry=await claim();
  await finish(retry,false);
  assert.equal((await read(retry.id)).status,'queued');
  const fresh=await submit(source,'new',200);
  await restart();
  await api(endpoint+'/'+fresh.id,undefined,source.token,401);
  assert.equal((await read(fresh.id)).status,'cancelled');
  await blocked(retry.id,'review');
  for(const j of [done,failed,lost])assert.equal((await read(j.id)).status,'running');
  await finish(done,true);
  await finish(failed,false);
  assert.equal((await read(done.id)).status,'succeeded');
  await blocked(failed.id,'failed');
  await lose();
  await blocked(lost.id,'review');
  const replacement={...source,token:token()};
  await restart([replacement]);
  for(const j of [retry,lost])await blocked(j.id,'review');
  await blocked(failed.id,'failed');
  assert.equal((await read(fresh.id)).status,'cancelled');
  assert.equal(await claim(),null);
  const next=await submit(replacement,'next');
  assert.equal((await claim()).id,next.id);
});

test('disabling replay prevents automatic redelivery but keeps the first unstarted attempt',async t=>{
  const {restart,submit,read,claim,finish,lose,blocked}=fixture(t);
  const source=named({nodes:['a'],replay:true});
  await restart([source]);
  for(const key of ['fails','lost','retry'])await submit(source,key);
  const failed=await claim(),lost=await claim(),retry=await claim();
  await finish(retry,false);
  const pending=await submit(source,'new');
  const tightened={...source,replay:false};
  await restart([tightened]);
  await blocked(retry.id,'review');
  for(const j of [failed,lost,pending]){
    const state=await read(j.id);
    assert.equal(state.maxAttempts,1);
    assert.equal(state.safeToReplay,false);
  }
  assert.deepEqual(await submit(tightened,'new',200),{id:pending.id,duplicate:true});
  await finish(failed,false);
  assert.equal((await read(failed.id)).status,'failed');
  const only=await claim();
  assert.equal(only.id,pending.id);
  await finish(only,false);
  assert.equal((await read(pending.id)).status,'failed');
  await lose();
  assert.equal((await read(lost.id)).status,'review');
  assert.equal(await claim(),null);
});

test('legacy pin changes cover both scoped jobs and pre-grant integration request keys',async t=>{
  const {api,restart,submit,read,claim,finish,blocked}=fixture(t);
  const original=legacy('a');
  const pool=await restart([],original);
  // Reproduce the old persisted shape: integration:<key> and no grants row.
  const old=key=>pool.create({agent:'writer',pin:'a',prompt:text},key,true);
  const failed=old('old-failed');
  await finish(await claim(),false);
  const waiting=old('old-queued');
  const modern=await submit(original,'scoped');
  const rotated=legacy('a');
  await restart([],rotated);
  assert.equal((await api(endpoint+'/'+waiting.id,undefined,rotated.token)).id,waiting.id);
  assert.deepEqual(await submit(rotated,'old-queued',200),{id:waiting.id,duplicate:true});
  assert.deepEqual(await submit(rotated,'scoped',200),{id:modern.id,duplicate:true});
  await restart([],legacy('b'));
  await blocked(failed.id,'failed');
  for(const j of [modern,waiting])assert.equal((await read(j.id)).status,'cancelled');
  await restart([],original);
  await blocked(failed.id,'failed');
  assert.equal(await claim('a'),null);
  assert.equal(await claim('b'),null);
  const fresh=await submit(original,'fresh');
  assert.equal((await claim('a')).id,fresh.id);
});

test('the same business key on independent channels survives removal of only one, without audit leaks',async t=>{
  const {api,restart,submit,claim,read}=fixture(t);
  const dropped=named({nodes:['a']}),kept=named({id:'inbox',nodes:['b']});
  await restart([dropped,kept]);
  const one=await submit(dropped,'shared');
  const two=await submit(kept,'shared');
  assert.notEqual(one.id,two.id);
  const rotated={...kept,token:token()};
  await restart([rotated]);
  await restart([rotated]);
  assert.equal((await read(one.id)).status,'cancelled');
  assert.deepEqual(await submit(rotated,'shared',200),{id:two.id,duplicate:true});
  await api(endpoint+'/'+one.id,undefined,rotated.token,404);
  assert.equal(await claim('a'),null);
  assert.equal((await claim('b')).id,two.id);
  const audit=await api('audit');
  const changes=audit.filter(r=>r.actor==='system:integrations');
  assert.equal(changes.length,1);
  assert.ok(changes[0].target.includes(one.id));
  for(const sensitive of [dropped.token,kept.token,rotated.token,text])
    assert.ok(!JSON.stringify(audit).includes(sensitive));
});

test('a named integration cannot pin work outside the declared node list',()=>{
  assert.throws(()=>createPoolServer({workers:{},admin:token(),
    integrations:[named({nodes:['a','b'],pin:'c'})]}),{status:400});
});

for(const pin of ['a',undefined]){
  test('a valid named pin survives rotation and isolates old jobs when '+(pin?'changed':'removed'),async t=>{
    const {restart,api,submit,read,claim,finish,blocked}=fixture(t);
    const original=named({pin:'b'});
    await restart([original]);
    const first=await submit(original,'pinned');
    const queued=await submit(original,'waiting');
    const rotated={...original,token:token()};
    await restart([rotated]);
    assert.deepEqual(await submit(rotated,'pinned',200),{id:first.id,duplicate:true});
    assert.equal((await read(first.id)).pin,'b');
    const diag=await api('jobs/'+first.id+'/diagnostics');
    assert.deepEqual(diag.options.map(n=>n.id),['b']);
    assert.equal(await claim('a'),null);
    const job=await claim('b');
    assert.equal(job.id,first.id);
    await finish(job,false,'b');
    const changed={...rotated};
    if(pin)changed.pin=pin;
    else delete changed.pin;
    await restart([changed]);
    await blocked(job.id,'failed');
    assert.equal((await read(queued.id)).status,'cancelled');
    assert.equal(await claim('a'),null);
    assert.equal(await claim('b'),null);
    const fresh=await submit(changed,'next');
    assert.equal((await claim('a')).id,fresh.id);
  });
}
