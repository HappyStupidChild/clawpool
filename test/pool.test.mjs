import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync,mkdtempSync,rmSync } from 'node:fs';
import { Pool } from '../lib/pool.mjs';
import { createPoolServer } from '../lib/http.mjs';

const job = {agent:'main',prompt:'中文调度测试'};
const beat = {id:'n1',agents:['main'],tags:['web'],slots:1,mock:false,cpu:4,memory:50,running:[]};
function setup(t) {
  let now = 100000;
  const p = new Pool({clock:()=>now});
  t.after(() => p.close());
  p.heartbeat(beat);
  return {p, advance:ms=>{now+=ms;p.expire()}};
}
function report(p,j,ok=true,id='n1') {
  return p.finish({id,jobId:j.id,lease:j.lease,ok,output:'结果'});
}

test('heartbeat samples stay ordered, independent and limited to the last 24 per node', t=>{
  const {p,advance} = setup(t);
  for (let i=1; i<=30; i++) {
    advance(1000);
    p.heartbeat({...beat,cpu:i,memory:100-i});
  }
  p.heartbeat({...beat,id:'n2',cpu:0,memory:100});
  assert.throws(()=>p.heartbeat({...beat,cpu:101}));
  const [a,b] = p.state().nodes;
  assert.deepEqual(a.cpuHistory,Array.from({length:24},(_,i)=>i+7));
  assert.deepEqual(a.memoryHistory,Array.from({length:24},(_,i)=>93-i));
  assert.deepEqual(b.cpuHistory,[0]);
  assert.deepEqual(b.memoryHistory,[100]);
  assert.equal(a.cpu,30);
  assert.equal(a.memory,70);
});
test('offline nodes return no samples and reconnect starts fresh even without intervening reads', t=>{
  const {p,advance} = setup(t);
  p.heartbeat({...beat,id:'n2'});
  advance(20_001);
  p.heartbeat({...beat,cpu:0,memory:42});
  const [a,b] = p.state().nodes;
  assert.deepEqual(a.cpuHistory,[0]);
  assert.deepEqual(a.memoryHistory,[42]);
  assert.equal(b.online,false);
  assert.deepEqual(b.cpuHistory,[]);
  assert.deepEqual(b.memoryHistory,[]);
});
test('priority, FIFO, slot limits, labels and pause survive heartbeat',t=>{
  const {p} = setup(t);
  p.create({...job,tag:'missing',priority:9});
  p.create({...job,agent:'other',priority:9});
  const first = p.create(job);
  p.create(job);
  const urgent = p.create({...job,priority:9,tag:'web'});
  const j = p.claim('n1').job;
  assert.equal(j.id,urgent.id);
  assert.equal(p.claim('n1').job,null);
  p.action('n1','pause');
  p.heartbeat(beat);
  report(p,j);
  assert.equal(p.claim('n1').job,null);
  p.action('n1','resume');
  assert.equal(p.claim('n1').job.id,first.id);
  assert.throws(()=>p.action(first.id,'cancel'));
});
test('prefer less loaded machines, pin overrides scoring and polling fallback avoids starvation',t=>{
  const {p,advance} = setup(t);
  p.heartbeat({...beat,id:'n2',cpu:99});
  p.create(job);
  assert.equal(p.claim('n2').job,null);
  advance(5000);
  report(p,p.claim('n2').job,true,'n2');
  p.create({...job,pin:'n2'});
  assert.equal(p.claim('n1').job,null);
  assert.ok(p.claim('n2').job);
  advance(21000);
  assert.ok(p.nodes().every(n=>!n.online));
});
test('lease loss requires review, late and foreign reports cannot overwrite new work', t=>{
  const {p,advance} = setup(t);
  p.create({...job,maxAttempts:3});
  const j = p.claim('n1').job;
  assert.throws(()=>report(p,j,true,'n2'));
  advance(40_000);
  p.heartbeat({...beat,running:[{id:j.id,lease:j.lease}]});
  advance(10_000);
  assert.equal(p.get(j.id).status,'running');
  advance(36_000);
  assert.equal(p.get(j.id).status,'review');
  p.heartbeat(beat);
  assert.equal(p.claim('n1').job,null);
  p.action(j.id,'retry');
  const next = p.claim('n1').job;
  assert.notEqual(next.lease,j.lease);
  assert.throws(()=>report(p,j));
  report(p,next);
  assert.equal(p.get(j.id).status,'succeeded');
  assert.equal(JSON.stringify(p.state()).includes(next.lease),false);
});
test('explicit bounded retries, cancellation and idempotency conflicts', t=>{
  const {p} = setup(t);
  const {id} = p.create({...job,maxAttempts:2},'request-1');
  assert.equal(p.create({...job,maxAttempts:2},'request-1').id,id);
  assert.throws(()=>p.create(job,'request-1'));
  report(p,p.claim('n1').job,false);
  assert.equal(p.get(id).status,'queued');
  report(p,p.claim('n1').job,false);
  assert.equal(p.get(id).status,'failed');
  assert.equal(p.claim('n1').job,null);
  p.action(id,'retry');
  p.action(id,'cancel');
  assert.equal(p.get(id).status,'cancelled');
});
test('persistent queue and paused state survive controller restart', t=>{
  mkdirSync('.local/tmp',{recursive:true});
  const folder = mkdtempSync('.local/tmp/pool-');
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const file = folder+'/pool.db';
  const a = new Pool({file});
  a.heartbeat(beat);
  a.action('n1','pause');
  const {id} = a.create(job);
  a.close();
  const b = new Pool({file});
  assert.equal(b.get(id).prompt,job.prompt);
  assert.equal(b.nodes()[0].paused,true);
  assert.deepEqual(b.nodes()[0].cpuHistory,[]);
  assert.deepEqual(b.nodes()[0].memoryHistory,[]);
  b.close();
});
test('HTTP role boundaries, payload validation, metrics, no secrets, large multibyte responses',async t=>{
  const admin = 'a'.repeat(40), token = 'b'.repeat(40), metrics = 'c'.repeat(40);
  assert.throws(()=>createPoolServer({admin,workers:{n1:admin}}));
  const {server} = createPoolServer({admin,workers:{n1:token},metrics});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url = 'http://127.0.0.1:'+server.address().port;
  const request = (path,key,data,extra={})=>fetch(url+path,{
    method:data?'POST':'GET',body:JSON.stringify(data),headers:{
      authorization:'Bearer '+key,'content-type':'application/json',...extra
    }
  });
  assert.equal((await request('/api/state',token)).status,401);
  assert.equal((await request('/api/worker/heartbeat',admin,beat)).status,401);
  assert.equal((await request('/api/worker/heartbeat',token,{...beat,id:'n2'})).status,401);
  assert.equal((await request('/api/worker/heartbeat',token,{...beat,mock:true})).status,403);
  const instance='worker-1';
  assert.ok((await request('/api/worker/heartbeat',token,{...beat,instance,machine:{
    fingerprint:'e'.repeat(64),ready:true,gateway:true,agents:[{id:'main'}],skills:[],checkedAt:Date.now()
  }})).ok);
  assert.equal((await request('/api/jobs',admin,{...job,agent:'../bad'})).status,400);
  assert.equal((await request('/api/jobs',admin,{...job,prompt:'x'.repeat(600000)})).status,413);
  assert.equal((await request('/api/jobs',admin,job)).status,201);
  const {job:j} = await (await request('/api/worker/claim',token,{id:beat.id,instance})).json();
  const output = '您好'.repeat(32000);
  assert.ok((await request('/api/worker/finish',token,{id:beat.id,instance,jobId:j.id,lease:j.lease,ok:true,output})).ok);
  assert.equal((await (await request('/api/jobs/'+j.id,admin)).json()).output,output);
  assert.equal((await request('/metrics',token)).status,401);
  assert.match(await (await request('/metrics',metrics)).text(),/clawpool_jobs\{status="succeeded"\} 1/);
  const state = await (await request('/api/state',admin)).text();
  for (const secret of [token,admin,metrics,j.lease]) assert.equal(state.includes(secret),false);
});
test('an explicitly replayable task can fail over after the original worker disappears', t=>{
  const {p,advance} = setup(t);
  p.create({...job,maxAttempts:2,safeToReplay:true});
  const original = p.claim('n1').job;
  advance(46_000);
  p.heartbeat({...beat,id:'n2'});
  assert.equal(p.get(original.id).status,'queued');
  const retry = p.claim('n2').job;
  assert.equal(retry.id,original.id);
  assert.throws(()=>report(p,original));
  advance(46_000);
  assert.equal(p.get(original.id).status,'review');
});
test('control plane can lower the local slot limit without killing active tasks', t=>{
  const {p} = setup(t);
  p.heartbeat({...beat,slots:2});
  p.create(job);
  p.create(job);
  const first=p.claim('n1').job;
  p.capacity('n1',1);
  assert.equal(p.claim('n1').job,null);
  assert.throws(()=>p.capacity('n1',3));
  p.capacity('n1',null);
  assert.ok(p.claim('n1').job);
  assert.equal(p.get(first.id).status,'running');
});
