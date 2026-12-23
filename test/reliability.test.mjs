import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

async function fixture(t){
  let now=Date.UTC(2027,0,1);
  const key=()=>randomBytes(36).toString('hex'),admin=key(),worker=key();
  const {pool,server}=createPoolServer({file:':memory:',admin,workers:{mini:worker},clock:()=>now,
    accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const operator=pool.access.issue({role:'operator',id:'staff'},master).token;
  const employee=pool.access.issue({role:'employee',id:'clerk',department:'sales',agents:['main']},master).token;
  const api=async(path,data,status=200,token=admin,id)=>{
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      method:data?'POST':'GET',headers:{authorization:'Bearer '+token,'content-type':'application/json',
        ...(id?{'idempotency-key':id}:{})},body:data?JSON.stringify(data):undefined});
    const reply=await res.json();
    assert.equal(res.status,status,JSON.stringify(reply).slice(0,140));
    return reply;
  };
  const pulse=()=>api('worker/heartbeat',{id:'mini',instance:'unit',slots:3,tags:[],cpu:10,memory:20,
    agents:['main'],running:[],mock:false,machine:{fingerprint:'a'.repeat(64),version:'2026.1.2',
    gateway:true,ready:true,agents:[{id:'main'}],skills:[],checkedAt:now}},200,worker);
  const claim=async()=>{await pulse();return (await api('worker/claim',{id:'mini',instance:'unit'},200,worker)).job;};
  const finish=(j,ok)=>api('worker/finish',{id:'mini',instance:'unit',durable:true,jobId:j.id,
    lease:j.lease,ok,output:'result'},200,worker);
  const input={agent:'main',prompt:'create order',reliability:{kind:'order',businessId:'ERP-123'}};
  const send=(job=input,status=201,token=admin,id=randomUUID())=>api('jobs',job,status,token,id);
  const find=async(view='attention',query='')=>(await api('reliability/list',{view,query})).items[0];
  const decide=(r,action,status=200,overrides={})=>api('reliability/decide',{job:r.job,action,note:'已在原系统逐笔核查',
    businessId:r.businessId,revision:r.revision,...overrides},status);
  return {api,operator,employee,admin,pool,input,send,claim,finish,find,decide,advance:ms=>{now+=ms;pool.expire();}};
}

test('different transport keys and users cannot duplicate a business ID or overwrite its policy',async t=>{
  const {api,operator,employee,admin,pool,input,send}=await fixture(t);
  const id=randomUUID();
  const first=await send(input,201,admin,id);
  const dup=await send(input,200,admin,id);
  assert.equal(dup.id,first.id);assert.equal(dup.duplicate,true);
  await send({...input,reliability:undefined},409,admin,id);
  await send({...input,reliability:{kind:'order',businessId:'ERP-999'}},409,admin,id);
  await send({...input,reliability:{kind:'email',businessId:'erp-123'}},409,operator);
  const response=await send(input,409,employee);
  assert.ok(!JSON.stringify(response).includes(first.id));
  await api('reliability/list',{},403,operator);
  await api('reliability/decide',{},403,employee);
  await api('jobs/'+first.id+'/cancel',{},200);
  await send(input,409);
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,1);
});
test('external writes require a business reference and forbid automatic retry even on explicit failure',async t=>{
  const {api,send,input,employee,claim,finish,pool}=await fixture(t);
  for(const reliability of [null,{kind:'order'},{kind:'other',businessId:' bad'},{kind:'unknown'},
    {kind:'file',businessId:'file',override:true},{kind:'finance',businessId:'cp_'+'t'.repeat(43)}]){
    await send({...input,reliability},400);
  }
  await send({...input,maxAttempts:2},400,employee);
  await send({...input,safeToReplay:true},400);
  await api('jobs',input,400);
  const {id}=await send();
  const task=await claim();
  assert.match(task.prompt,/ERP-123/);
  await finish(task,false);
  assert.equal(pool.get(id).status,'failed');
  assert.equal((await api('jobs/'+id)).requiresReview,true);
  await api('jobs/'+id+'/retry',{expectedAttempt:1},409);
  assert.equal(await claim(),null);
});
test('verified retry binds one attempt and one evidence revision, compensation closes without reporting success',async t=>{
  const {api,send,claim,finish,find,decide,pool}=await fixture(t);
  const {id}=await send();await finish(await claim(),false);
  const first=await find();
  await decide(first,'retry',409);
  await decide(first,'take');
  await decide(first,'take',409);
  const owned=await find();
  await decide(owned,'retry',409,{businessId:'ERP-222'});
  await decide(owned,'retry');
  await decide(owned,'retry',409);
  const second=await claim();assert.equal(second.id,id);
  await finish(second,false);
  await decide(owned,'retry',409);
  await decide(await find(),'take');
  await decide(await find(),'compensated');
  assert.equal(pool.get(id).status,'cancelled');
  assert.equal(pool.get(id).attempts,2);
  const closed=await find('closed','erp-12');
  assert.equal(closed.events.length,4);
  assert.equal(closed.events[0].action,'compensated');
  assert.equal((await api('jobs/'+id)).reusable,undefined);
  await send(undefined,409);
});
test('late success invalidates review decisions and prevents re-execution after prior approval',async t=>{
  const {api,send,input,claim,finish,advance,find,decide,pool}=await fixture(t);
  for(const race of [false,true]){
    const {id}=await send({...input,reliability:{kind:'email',businessId:'mail-'+race}});
    const original=await claim();advance(47000);
    assert.equal(pool.get(id).status,'review');
    await api('jobs/'+id+'/resolve',{expectedAttempt:1,note:'临时关闭记录'},409);
    await decide(await find(),'take');
    const owned=await find();
    if(race)await decide(owned,'retry');
    await finish(original,true);
    assert.equal(await claim(),null);
    assert.equal(pool.get(id).attempts,1);
    assert.equal(pool.get(id).status,'review');
    await decide(owned,'retry',409);
    if(race)await decide(await find(),'take');
    const fresh=await find();
    assert.equal(fresh.mayRetry,false);
    await decide(fresh,'retry',409);
    await decide(fresh,'confirmed');
  }
});
test('finance requires human settlement, warning at 80% precedes actual deadline and expiry',async t=>{
  const {send,input,claim,find,advance,decide,pool}=await fixture(t);
  const {id}=await send({...input,timeoutSec:30,reliability:{kind:'finance',businessId:'pay-001'}});
  await claim();
  advance(25000);assert.equal((await find('running')).phase,'即将超时');
  advance(6000);assert.equal((await find('running')).phase,'超时待回执');
  advance(15000);
  await decide(await find(),'take');
  await decide(await find(),'retry',409);
  await decide(await find(),'close');
  assert.equal(pool.get(id).status,'cancelled');
});
test('explicitly replayable read-only analyses retain their retry policy',async t=>{
  const {send,input,claim,finish,pool}=await fixture(t);
  const {id}=await send({...input,reliability:{kind:'analysis'},safeToReplay:true,maxAttempts:2});
  await finish(await claim(),false);
  assert.equal(pool.get(id).status,'queued');
  const again=await claim();
  assert.equal(again.id,id);
  await finish(again,true);
  assert.equal(pool.get(id).status,'succeeded');
});

test('a failed workflow resumes its exact step once, preserving earlier outputs, history and grants',async t=>{
  const {api,operator,pool,claim,finish,find}=await fixture(t);
  const {id}=pool.workflows.start({name:'分析复核',steps:['整理资料','文字审核','归档'].map(prompt=>({agent:'main',prompt}))},'admin');
  const first=await claim();await finish(first,true);pool.workflows.tick();
  const second=await claim();await finish(second,false);pool.workflows.tick();
  const step=await find('checkpoints',id);
  assert.equal(step.step,2);assert.equal(step.reason,'');
  const input={workflow:id,job:step.job,revision:step.revision,note:'确认只读任务未执行完成'};
  await api('reliability/resume',input,403,operator);
  await api('reliability/resume',{...input,revision:'stale'},409);
  await api('reliability/resume',input);
  await api('reliability/resume',input,409);
  const resumed=await claim();
  assert.equal(resumed.id,second.id);assert.equal(resumed.prompt,second.prompt);
  assert.equal(pool.get(first.id).attempts,1);
  assert.equal((await api('jobs/'+second.id)).reconciliation[0].action,'resume');
  await finish(resumed,true);pool.workflows.tick();
  const last=await claim();await finish(last,true);pool.workflows.tick();
  assert.equal(pool.workflows.list()[0].status,'succeeded');
  assert.equal(await find('checkpoints'),undefined);
});
test('late success blocks a workflow checkpoint, including the generic retry path',async t=>{
  const {api,pool,claim,finish,find,advance}=await fixture(t);
  const {id}=pool.workflows.start({name:'核对',steps:[{agent:'main',prompt:'一'},{agent:'main',prompt:'二'}]},'admin');
  const step=await claim();advance(47000);pool.workflows.tick();
  const revision=(await find('checkpoints')).revision;
  await finish(step,true);
  assert.match((await find('checkpoints')).reason,/补传/);
  await api('reliability/resume',{workflow:id,job:step.id,revision,note:'操作已经完成'},409);
  await api('jobs/'+step.id+'/retry',{expectedAttempt:1},409);
  assert.equal(await claim(),null);
});

test('real SQLite FULL aborts a write atomically and pauses claims until a committed probe succeeds',async t=>{
  const {api,pool,send,advance,claim}=await fixture(t);
  const saved=await send();
  const size=pool.sql('PRAGMA page_count').get().page_count;
  pool.db.exec('PRAGMA max_page_count='+size);
  assert.throws(()=>pool.transaction(()=>{
    pool.sql("UPDATE jobs SET status='cancelled' WHERE id=?").run(saved.id);
    pool.db.exec("INSERT INTO storage_probe VALUES(2,zeroblob(1048576))");
  }),e=>e.errcode===13);
  assert.equal(pool.get(saved.id).status,'queued');
  assert.ok(pool.storageIncident);
  assert.equal(pool.db.isTransaction,false);
  assert.throws(()=>pool.claim('mini'),e=>e.status===503);
  await send({agent:'main',prompt:'another'},503);
  assert.ok((await api('state')).alerts.some(a=>a.level==='critical'&&a.message.includes('数据库空间')));
  advance(61000);
  assert.throws(()=>pool.probeStorage(),e=>e.errcode===13);
  assert.ok(pool.storageIncident);
  pool.db.exec('PRAGMA max_page_count=100000');
  advance(61000);pool.probeStorage();
  assert.equal(pool.storageIncident,null);
  assert.equal(pool.sql('SELECT count(*) n FROM storage_probe').get().n,0);
  assert.equal((await claim()).id,saved.id);
});

test('a file retry needs the manually verified prior version in its audit record',async t=>{
  const {send,input,claim,finish,decide,find}=await fixture(t);
  await send({...input,reliability:{kind:'file',businessId:'report-005'}});
  await finish(await claim(),false);
  await decide(await find(),'take');
  const row=await find();
  await decide(row,'retry',400);
  await decide(row,'retry',400,{fileVersion:'../report'});
  await decide(row,'retry',200,{fileVersion:'report-v5.1'});
  assert.match((await find('running')).events[0].note,/report-v5\.1/);
});
