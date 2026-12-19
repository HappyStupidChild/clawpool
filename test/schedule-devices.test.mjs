import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';

const secret=()=>randomBytes(32).toString('base64url');
const start=Date.UTC(2027,0,4,8,58);
const daily={name:'fixture',prompt:'test {{date}}',agent:'main',time:'09:00',days:[1,2,3,4,5,6,7],zone:'UTC',limit:4};
const pinned={...daily,pin:'mini'};
const path=plan=>'schedules/'+plan.id;

async function fixture(t,{disk=false,workers={}}={}){
  const admin=secret();
  let dir,file,instance,origin,now=start;
  if(disk){
    const root=join(import.meta.dirname,'../.local/tmp');
    mkdirSync(root,{mode:0o700,recursive:true});
    dir=mkdtempSync(join(root,'plan-devices-'));
    file=join(dir,'controller.db');
  }
  async function stop(){
    if(instance?.server.listening)await new Promise(resolve=>instance.server.close(resolve));
  }
  t.after(async()=>{
    await stop();
    if(dir)rmSync(dir,{recursive:true,force:true});
  });
  async function restart(devices=workers){
    await stop();
    instance=createPoolServer({admin,workers:devices,file,clock:()=>now,recoveryEnv:{}});
    instance.server.listen(0,'127.0.0.1');
    await once(instance.server,'listening');
    origin='http://127.0.0.1:'+instance.server.address().port+'/api/';
  }
  await restart();
  async function api(route,body,status=200,token=admin,key){
    const headers={'content-type':'application/json'};
    if(token)headers.authorization='Bearer '+token;
    if(key)headers['idempotency-key']=key;
    const res=await fetch(origin+route,{method:body?'POST':'GET',headers,
      body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(5000)});
    const result=await res.json();
    assert.equal(res.status,status,route+' '+(result.error??''));
    return result;
  }
  async function enroll(){
    const {invitations:[ticket]}=await api('invitations',{ids:['mini']},201);
    return (await api('enroll',{id:'mini',code:ticket.code},200,null)).token;
  }
  const hello=(token,status=200)=>api('worker/heartbeat',{id:'mini',instance:'worker',agents:['main'],tags:[],
    slots:2,cpu:15,memory:20,running:[],mock:false,machine:{fingerprint:'a'.repeat(64),checkedAt:now,
      ready:true,gateway:true,agents:[{id:'main'}],skills:[]}},status,token);
  async function create(key,config=pinned){
    const {slots}=await api('schedules/preview',config);
    return api('schedules',{...config,confirm:true,expectedNextAt:slots[0]},201,admin,key);
  }
  const resume=plan=>({confirm:true,revision:plan.revision,expectedNextAt:plan.slots[0]});
  async function assertDetached(plan){
    const held=await api(path(plan));
    assert.equal(held.status,'paused');
    assert.equal(held.nextAt,null);
    assert.ok(held.revision>plan.revision);
    assert.match(held.reason,/设备|节点|指定|登记/);
    assert.equal(held.runs.length,1);
    assert.equal(held.runs[0].status,'cancelled');
    assert.ok(held.runs[0].reason);
    const job=await api('jobs/'+held.runs[0].jobId);
    assert.equal(job.status,'cancelled');
    assert.equal(job.attempts,0);
    // Use a fresh time from the same calendar, so a stale preview cannot
    // accidentally satisfy the expected 409 after removing the target.
    const {slots}=await api('schedules/preview',daily);
    await api('schedules/preview',pinned,409);
    await api('schedules',{...pinned,confirm:true,expectedNextAt:slots[0]},409,admin,'detached');
    await api(path(plan)+'/resume',{...resume(held),expectedNextAt:slots[0]},409);
    assert.deepEqual(await api(path(plan)),held);
    return held;
  }
  return {api,create,hello,enroll,restart,assertDetached,resume,get instance(){return instance;},
    set:at=>{now=at;},tick:at=>{
      now=at;
      // A busy disk can consume the 40 ms maintenance slice on one write.
      // Check the real limit (at least one due plan per pass), not wall time.
      const query=instance.pool.sql("SELECT count(*) n FROM schedules WHERE status='active' AND nextAt<=?");
      let due=query.get(now).n;
      do{
        instance.schedules.tick();
        const left=query.get(now).n;
        assert.ok(!left||left<due,'each maintenance pass must make progress');
        due=left;
      }while(due);
    }};
}

test('a registered offline Mac remains eligible through restart, but revocation pauses only pinned work',async t=>{
  const f=await fixture(t,{disk:true});
  const token=await f.enroll();
  await f.hello(token);
  f.set(start+21000);
  assert.equal((await f.api('state')).nodes[0].online,false);
  const specific=await f.create('pinned'),shared=await f.create('shared',daily);
  f.tick(specific.nextAt);
  const queued=await f.api(path(specific)),unchanged=await f.api(path(shared));
  assert.equal(queued.status,'active');
  assert.equal(queued.runs[0].status,'queued');
  assert.equal(unchanged.runs[0].status,'queued');
  await f.restart();
  assert.deepEqual(await f.api(path(specific)),queued);
  await f.api('nodes/mini/revoke',{});
  await f.assertDetached(queued);
  await f.hello(token,401);
  assert.deepEqual(await f.api(path(shared)),unchanged);
  f.tick(queued.nextAt);
  assert.equal((await f.api(path(specific))).used,1);
  assert.equal((await f.api(path(shared))).used,2);
});

test('withdrawal before the first heartbeat suspends the plan even when the ID is registered again',async t=>{
  const f=await fixture(t);
  const token=await f.enroll();
  const state=await f.api('state');
  assert.equal(state.nodes.length,0);
  const {registrationId}=state.enrollments.find(item=>item.id==='mini'&&item.claimed);
  const plan=await f.create('waiting');
  f.tick(plan.nextAt);
  const queued=await f.api(path(plan));
  assert.equal(queued.runs[0].status,'queued');
  await f.api('nodes/mini/withdraw',{confirm:'mini',registrationId:'stale'},409);
  assert.deepEqual(await f.api(path(plan)),queued);
  await f.api('nodes/mini/withdraw',{confirm:'mini',registrationId});
  await f.assertDetached(queued);
  await f.hello(token,401);
  const replacement=await f.enroll();
  await f.hello(replacement);
  f.tick(queued.nextAt);
  const old=await f.api(path(plan));
  assert.equal(old.status,'paused');
  assert.equal(old.used,1);
  assert.equal((await f.api('worker/claim',{id:'mini',instance:'worker'},200,replacement)).job,null);
});

test('removing a static registration on disk survives re-addition until the owner explicitly resumes',async t=>{
  const workers={mini:secret()};
  const f=await fixture(t,{disk:true,workers});
  await f.hello(workers.mini);
  const plan=await f.create('static');
  const last=await f.create('last',{...pinned,limit:1});
  f.tick(plan.nextAt);
  const queued=await f.api(path(plan));
  assert.equal(queued.runs[0].status,'queued');
  const spent=await f.api(path(last));
  assert.equal(spent.status,'finished');
  assert.equal(spent.runs[0].status,'queued');
  await f.restart({});
  await f.assertDetached(queued);
  // A final dispatch can still be waiting after its plan exhausted its budget.
  const stopped=await f.api(path(last));
  assert.equal(stopped.status,'finished');
  assert.equal(stopped.runs[0].status,'cancelled');
  assert.ok(stopped.runs[0].reason);
  const replacement=secret();
  await f.restart({mini:replacement});
  f.tick(queued.nextAt);
  await f.hello(replacement);
  const stillHeld=await f.api(path(plan));
  assert.equal(stillHeld.used,1);
  assert.equal(stillHeld.status,'paused');
  assert.equal((await f.api('worker/claim',{id:'mini',instance:'worker'},200,replacement)).job,null);
  const active=await f.api(path(plan)+'/resume',f.resume(stillHeld));
  assert.equal(active.status,'active');
  assert.ok(active.nextAt>queued.nextAt);
  f.tick(active.nextAt);
  await f.hello(replacement);
  const latest=await f.api(path(plan));
  const {job}=await f.api('worker/claim',{id:'mini',instance:'worker'},200,replacement);
  assert.equal(job.id,latest.runs[0].jobId);
  assert.notEqual(job.id,queued.runs[0].jobId);
});

test('a queued schedule reaching its deadline between cleanup and actual claim is cancelled without an attempt',async t=>{
  const workers={mini:secret()};
  const f=await fixture(t,{workers});
  const plan=await f.create('edge');
  f.tick(plan.nextAt);
  const queued=await f.api(path(plan));
  const id=queued.runs[0].jobId;
  const {pool,schedules}=f.instance;
  const deadline=plan.nextAt+30*60_000;
  f.set(deadline-1);
  await f.hello(workers.mini);
  // Advance the clock one millisecond per read after the first real sweep.
  // Earlier unrelated housekeeping must not push that sweep over the edge.
  const expire=schedules.expire.bind(schedules),clock=pool.clock;
  let cursor=deadline-1,checked=false;
  schedules.expire=(at=pool.clock())=>{
    const result=expire(at);
    if(!checked){
      assert.equal(at,deadline-1);
      assert.equal(pool.get(id).status,'queued');
      checked=true;
      pool.clock=()=>++cursor;
    }
    return result;
  };
  try{
    assert.equal(pool.claim('mini').job,null);
    assert.ok(checked);
    assert.ok(cursor>=deadline);
  }finally{
    schedules.expire=expire;
    pool.clock=clock;
  }
  f.set(cursor);
  const cancelled=await f.api('jobs/'+id);
  assert.equal(cancelled.status,'cancelled');
  assert.equal(cancelled.attempts,0);
  assert.equal((await f.api(path(plan))).runs[0].reason,schedules.expiryReason);
});
