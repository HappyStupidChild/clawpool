import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createPoolServer} from '../lib/http.mjs';
import {recover,snapshot} from '../lib/snapshot.mjs';

const key=()=>randomBytes(32).toString('base64url');
const start=Date.parse('2027-01-03T23:59:55Z');
const proposal={name:'内部周报',agent:'writer',prompt:'整理 {{date}} 的公开成果。',limit:3,
  zone:'Asia/Shanghai',time:'08:00',days:[1,3,5]};
async function fixture(t,file,initial=start) {
  const admin=key(),workers={sales:key(),design:key()};
  let now=initial;
  const {pool,server,schedules}=createPoolServer({file,admin,workers,clock:()=>now,recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const stop=()=>server.listening?new Promise(resolve=>server.close(resolve)):undefined;
  t.after(stop);
  const address='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,token=admin,body,status=200,requestId) {
    const headers={'Content-Type':'application/json'};
    if(token)headers.Authorization='Bearer '+token;
    if(requestId)headers['Idempotency-Key']=requestId;
    const r=await fetch(address+path,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(5000)});
    const data=await r.json();
    assert.equal(r.status,status,path+' '+r.status+' '+(data.error||''));
    return data;
  }
  const member=async(id,role='employee')=>(await api('users',admin,{id,role,department:'sales',agents:['writer']},201)).token;
  const prepare=async(token,body=proposal)=>{
    const {slots}=await api('schedules/preview',token,body);
    return {...body,expectedNextAt:slots[0],confirm:true};
  };
  const enroll=async id=>{
    await api('worker/heartbeat',workers[id],{id,instance:id,mock:false,slots:2,cpu:10,memory:20,agents:['writer','reader'],tags:[],running:[],
      machine:{ready:true,gateway:true,checkedAt:now,fingerprint:createHash('sha256').update(id).digest('hex'),agents:[{id:'writer'},{id:'reader'}],skills:[]}});
    await api('nodes/'+id+'/settings',admin,{department:id});
  };
  const claim=async id=>(await api('worker/claim',workers[id],{id,instance:id})).job;
  return {api,admin,workers,member,prepare,enroll,claim,pool,stop,set:ms=>{now=ms;},tick:ms=>{now=ms;schedules.tick();}};
}

test('only a confirmed, current plan may be saved and a lost HTTP response never requires resubmission',async t=>{
  const {api,admin,member,prepare,workers,pool,set}=await fixture(t);
  const author=await member('author'),peer=await member('peer'),reader=await member('viewer','viewer');
  for(const token of [null,workers.sales,reader]){
    await api('schedules',token,null,token===reader?403:401);
    await api('schedules/preview',token,proposal,token===reader?403:401);
  }
  for(const attrs of [{pin:'sales'},{byRole:true},{agent:'reader'}])
    await api('schedules/preview',author,{...proposal,...attrs},403);
  for(const attrs of [{prompt:'my '+author},{limit:91},{safeToReplay:true},{zone:'+08:00'},{days:[1,1]}])
    await api('schedules/preview',author,{...proposal,...attrs},400);
  const body=await prepare(author);
  assert.equal(body.expectedNextAt,start+5000);
  assert.equal((await api('schedules',author)).total,0);
  await api('schedules',author,body,400);
  await api('schedules',author,{...body,confirm:false},400,'week');
  await api('schedules?test=1',author,body,400,'week');
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,0);
  const first=await api('schedules',author,body,201,'week');
  assert.equal(first.status,'active');
  assert.equal(first.prompt,proposal.prompt);
  set(body.expectedNextAt+1000);
  await api('schedules',author,body,409,'changed-time');
  const duplicate=await api('schedules',author,body,200,'week');
  assert.ok(duplicate.duplicate);
  assert.equal(duplicate.id,first.id);
  await api('schedules',author,{...body,name:'不同内容'},409,'week');
  assert.equal((await api('schedules/receipt',author,null,200,'week')).id,first.id);
  await api('schedules/receipt',peer,null,404,'week');
  await api('schedules/'+first.id,peer,null,404);
  await api('schedules?scope=all',peer,null,403);
  const all=await api('schedules?scope=all',admin);
  assert.equal(all.total,1);
  for(const item of [all.items[0],await api('schedules/'+first.id,admin)])assert.ok(!Object.hasOwn(item,'prompt'));
  const audit=JSON.stringify(await api('audit',admin));
  assert.ok(audit.includes(first.id));
  assert.doesNotMatch(audit,/内部周报|公开成果/);
});

test('controller timer dispatches on the owner’s department, links job sources and freezes on uncertain delivery',async t=>{
  const {api,admin,member,prepare,set,enroll,workers,claim}=await fixture(t);
  const author=await member('staff'),ops=await member('ops','operator'),reader=await member('read','viewer');
  const plan=await api('schedules',author,await prepare(author),201,'staff-1');
  const path='schedules/'+plan.id;
  await enroll('sales');
  await enroll('design');
  set(plan.nextAt);
  // Intentionally no tick() here. Exercise the real controller maintenance timer.
  let run;
  for(let i=0;i<60&&!run;i++){
    run=(await api(path,author)).runs[0];
    if(!run)await sleep(80);
  }
  assert.equal(run?.status,'queued');
  assert.equal(await claim('design'),null);
  const task=await claim('sales');
  assert.equal(task.id,run.jobId);
  assert.equal(task.prompt,'整理 2027-01-04 的公开成果。');
  const detail='jobs/'+task.id;
  for(const user of [author,admin,ops]){
    for(const item of [(await api('state',user)).jobs[0],(await api('jobs',user)).jobs[0],await api(detail,user)]){
      assert.equal(item.scheduleDueAt,plan.nextAt);
      assert.equal(item.scheduleId,user===ops?undefined:plan.id);
    }
  }
  assert.equal((await api('state',reader)).jobs[0].scheduleDueAt,undefined);
  const finish={id:'sales',instance:'sales',jobId:task.id,lease:task.lease,uncertain:true,output:'no receipt'};
  await api('worker/finish',workers.sales,finish);
  const held=await api(path,author);
  assert.equal(held.status,'review');
  assert.equal(held.used,1);
  for(const token of [author,admin])assert.equal((await api('state',token)).scheduleReviewCount,1);
  assert.equal((await api('state',ops)).scheduleReviewCount,0);
  assert.equal((await api('state',reader)).scheduleReviewCount,undefined);
  assert.equal((await api('schedules?scope=all&status=review',admin)).items[0].id,plan.id);
  assert.equal((await api('schedules?status=review',ops)).total,0);
  assert.equal(held.runs[0].status,'review');
  assert.ok((await api(detail,admin)).retryBlocked);
  await api(detail+'/retry',admin,{expectedAttempt:1},409);
  await api(detail+'/resolve',admin,{expectedAttempt:1,note:'人工确认未收到结果'});
  const reviewed=await api(path,author);
  assert.equal(reviewed.status,'review');
  assert.match(reviewed.runs[0].reason,/结案/);
  assert.doesNotMatch(JSON.stringify(reviewed),/人工确认未收到结果/);
  const input={revision:held.revision,confirm:true,expectedNextAt:held.slots[0]};
  await api(path+'/resume',admin,input,403);
  const active=await api(path+'/resume',author,input);
  assert.equal(active.status,'active');
  assert.ok(active.nextAt>plan.nextAt);
  await api(path+'/pause',admin,{revision:held.revision},409);
  assert.equal((await api(path+'/pause',admin,{revision:active.revision})).status,'paused');
});

test('revoking a schedule owner cancels waiting work and leaves no future dispatch',async t=>{
  const {api,admin,member,prepare,tick,enroll,claim}=await fixture(t);
  const author=await member('staff');
  const plan=await api('schedules',author,await prepare(author),201,'staff-1');
  tick(plan.nextAt);
  const path='schedules/'+plan.id;
  const item=(await api(path,author)).runs[0];
  await api('users/STAFF/revoke',admin,{});
  await api('schedules',author,null,401);
  assert.equal((await api('jobs/'+item.jobId,admin)).status,'cancelled');
  tick(plan.nextAt+7*86_400_000);
  await enroll('sales');
  assert.equal(await claim('sales'),null);
  const final=await api(path,admin);
  assert.equal(final.runs.length,1);
  assert.equal(final.nextAt,null);
});

test('a restored controller archives all reusable dispatch authority, retaining job evidence and rejecting old confirmations',async t=>{
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(root,'plan-recovery-'));
  const file=join(dir,'source.db');
  try{
    const f=await fixture(t,file);
    const env={SNAPSHOT_DIR:join(dir,'snapshots'),SNAPSHOT_KEY:randomBytes(32).toString('hex')};
    const token=await f.member('operator','operator');
    const plan=await f.api('schedules',f.admin,await f.prepare(f.admin),201,'root');
    const other=await f.api('schedules',token,await f.prepare(token),201,'other');
    const paused=await f.api('schedules/'+other.id+'/pause',token,{revision:other.revision});
    f.tick(plan.nextAt);
    const archive=await snapshot(f.pool.db,env);
    await f.stop();
    const {output}=await recover(archive,join(dir,'restored'),env);
    const r=await fixture(t,output,plan.nextAt);
    const restored=await r.api('schedules?scope=all');
    assert.equal(restored.total,2);
    for(const p of restored.items){
      assert.equal(p.status,'archived');
      assert.equal(p.nextAt,null);
      assert.match(p.reason,/灾备/);
    }
    assert.equal((await r.api('schedules/'+plan.id)).runs[0].status,'cancelled');
    await r.api('schedules/'+other.id+'/resume',token,{revision:paused.revision,expectedNextAt:paused.slots[0],confirm:true},401);
    r.tick(plan.nextAt+2*86_400_000);
    assert.deepEqual((await r.api('state')).counts,{cancelled:1});
    await r.stop();
  }finally{rmSync(dir,{recursive:true,force:true});}
});
