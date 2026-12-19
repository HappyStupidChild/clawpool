import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {Pool} from '../lib/pool.mjs';
import {Access,master} from '../lib/access.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {Workflows} from '../lib/business.mjs';
import {Accounting} from '../lib/accounting.mjs';
import {Schedules} from '../lib/schedules.mjs';

const minute=60_000,day=24*60*minute;
const base=Date.UTC(2027,0,4,8,55);
const daily={name:'Daily private label',prompt:'Private draft {{date}} for {{date}}',agent:'main',time:'09:00',
  days:[7,1,2,3,4,5,6],zone:'UTC',limit:6};
const count=(p,name)=>p.sql('SELECT count(*) n FROM '+name).get().n;
const params=query=>new URLSearchParams(query);
const revision=row=>({revision:row.revision});
const resume=row=>({...revision(row),confirm:true,expectedNextAt:row.slots[0]});

function open(clock,file){
  const p=new Pool({file,clock});
  const access=new Access(p),fleet=new Fleet(p),accounting=new Accounting(p,{});
  new Workflows(p);
  const schedules=new Schedules(p,access);
  return {p,access,fleet,accounting,s:schedules};
}
function fixture(t){
  let now=base;
  const ctx=open(()=>now),{p,access,fleet,s,accounting}=ctx;
  t.after(()=>p.close());
  const user=(id,role='employee')=>{
    access.issue({id,role,department:'sales',agents:['main']},master);
    return access.identity(id);
  };
  const prepare=(changes={},u=master)=>{
    const plan={...daily,...changes};
    return {...plan,confirm:true,expectedNextAt:s.preview(u,plan).slots[0]};
  };
  const create=(key='one',changes={},u=master)=>s.create(u,prepare(changes,u),key);
  const hello=(id='a',department='sales')=>{
    fleet.heartbeat({id,instance:id,mock:false,cpu:2,memory:10,agents:['main'],tags:[],slots:2,running:[],
      machine:{fingerprint:id.repeat(64),gateway:true,ready:true,agents:[{id:'main'}],skills:[],checkedAt:now}});
    fleet.settings(id,{department});
  };
  const finish=(job,result={ok:true},node='a')=>{
    const reply={jobId:job.id,id:node,lease:job.lease,output:'private result',usage:{input:2,output:3},...result};
    p.transaction(()=>{p.finish(reply);accounting.record(reply);});
  };
  return {...ctx,user,prepare,create,hello,finish,set:at=>now=at,tick:at=>{now=at;s.tick();}};
}

test('preview enforces a bounded calendar and fixed dispatch fields without creating jobs or reading files',t=>{
  const {p,s,user,prepare}=fixture(t);
  assert.deepEqual(s.preview(master,daily).slots,Array.from({length:5},(_,i)=>base+5*minute+i*day));
  assert.deepEqual(s.preview(master,{...daily,limit:1}).slots,[base+5*minute]);
  for(const changes of [{name:''},{prompt:''},{prompt:'密码=example'},{prompt:'{{date}}'.repeat(1601)},
    {knowledge:['private']},{confirm:true},{safeToReplay:true},{maxAttempts:3},{desktop:true},{role:'main'},
    {limit:'5'},{limit:-1},{limit:1.1},{limit:91},{days:[1,1]},{days:[0]},{zone:'not-a-zone'},{time:'24:00'},
    {agent:'a b'},{pin:null},{byRole:1}]){
    assert.throws(()=>s.preview(master,{...daily,...changes}),{status:400});
  }
  const viewer=user('visitor','viewer'),employee=user('author');
  for(const changes of [{pin:'a'},{agent:'other'},{byRole:true}])
    assert.throws(()=>s.preview(employee,{...daily,...changes}),{status:403});
  assert.throws(()=>s.preview(viewer,daily),{status:403});
  assert.throws(()=>s.create(viewer,prepare(),'key'),{status:403});
  assert.throws(()=>s.list(viewer),{status:403});
  assert.throws(()=>s.create(master,prepare(),''),{status:400});
  for(const changes of [{confirm:false},{confirm:'true'},{expectedNextAt:'0'},{expectedNextAt:undefined},{extra:true}])
    assert.throws(()=>s.create(master,{...prepare(),...changes},'key'),{status:400});
  for(const table of ['jobs','schedules','schedule_runs','audits'])assert.equal(count(p,table),0);
});

test('a confirmation is checked exactly once and is scoped separately from other owners and normal jobs',t=>{
  const {p,s,access,prepare,set,user}=fixture(t);
  const u=user('alice'),v=user('bob');
  const body=prepare({},u);
  const regular=access.job(u,{agent:'main',prompt:'ordinary'},'key');
  const a=s.create(u,body,'key'),b=s.create(v,body,'key');
  assert.notEqual(a.id,b.id);
  assert.equal(access.receipt(u,'key').id,regular.id);
  assert.equal(s.receipt(u,'key').id,a.id);
  assert.throws(()=>s.receipt(master,'key'),{status:404});
  assert.equal(a.name,daily.name);
  assert.equal(a.byRole,false);
  assert.equal(a.pin,'');
  assert.equal(a.used,0);
  assert.deepEqual(a.days,[1,2,3,4,5,6,7]);
  assert.equal(a.createdAt,base);
  assert.equal(a.status,'active');
  set(a.nextAt);
  assert.throws(()=>s.create(u,body,'stale'),{status:409});
  assert.deepEqual(s.create(u,{...body,byRole:false,pin:'',days:a.days},'key'),{...a,duplicate:true});
  for(const changes of [{prompt:'different'},{name:'other'},{limit:2},{days:[2]},{time:'09:01'},
    {expectedNextAt:a.nextAt+day},{zone:'Asia/Shanghai'}])
    assert.throws(()=>s.create(u,{...body,...changes},'key'),{status:409});
  assert.equal(count(p,'audits'),2);
});

test('list caps, scope, state filtering, owner privacy and revision-checked administrative pauses',t=>{
  const {s,user,create}=fixture(t);
  const u=user('alice'),other=user('operator','operator');
  const saved=Array.from({length:20},(_,i)=>create('p'+i,{},u));
  assert.throws(()=>create('next',{},u),{status:409});
  const initial=saved[0];
  assert.throws(()=>s.detail(other,initial.id),{status:404});
  assert.throws(()=>s.list(other,params('scope=all')),{status:403});
  assert.ok(!Object.hasOwn(s.detail(master,initial.id),'prompt'));
  const paused=s.change(master,initial.id,'pause',revision(initial));
  assert.equal(paused.status,'paused');
  assert.equal(paused.nextAt,null);
  assert.ok(!Object.hasOwn(paused,'prompt'));
  assert.throws(()=>s.change(master,initial.id,'archive',revision(paused)),{status:403});
  assert.throws(()=>s.change(master,initial.id,'resume',resume(paused)),{status:403});
  assert.throws(()=>s.change(u,initial.id,'resume',{...resume(paused),...revision(initial)}),{status:409});
  assert.throws(()=>s.change(u,initial.id,'resume',revision(paused)),{status:400});
  assert.throws(()=>s.change(u,initial.id,'archive',{...revision(paused),prompt:'change'}),{status:400});
  assert.equal(s.list(master,params('scope=all&status=paused')).total,1);
  const archived=s.change(u,initial.id,'archive',revision(paused));
  assert.equal(archived.status,'archived');
  assert.deepEqual(archived.slots,[]);
  assert.throws(()=>s.change(u,initial.id,'resume',{...resume(paused),...revision(archived)}),{status:409});
  const newest=create('next',{},u);
  create('other',{},other);
  assert.deepEqual(s.list(master),{items:[],total:0,page:1});
  assert.equal(s.list(master,params('scope=all')).total,22);
  const page=s.list(u);
  assert.equal(page.total,21);
  assert.equal(page.items.length,20);
  assert.equal(page.items[0].id,newest.id);
  for(const item of page.items)for(const field of ['prompt','runs','slots','requestId','initialAt'])assert.ok(!Object.hasOwn(item,field));
  assert.equal(s.list(u,params('page=2')).items[0].id,initial.id);
  assert.equal(s.list(u,params('status=active&page=2')).items.length,0);
  for(const bad of ['status=bogus','owner=admin','scope=x','page=0','page=1&page=1','page=1.1','page=9007199254740991'])
    assert.throws(()=>s.list(master,params(bad)),{status:400});
});

test('automatic jobs honor current grants, use the due local date and never repeat after a clock rollback',t=>{
  const {p,s,user,create,tick,hello,finish,accounting}=fixture(t);
  const u=user('author');
  const plan=create('daily',{zone:'Asia/Shanghai',time:'23:59',limit:2},u);
  p.sql("UPDATE members SET department='design' WHERE id='author'").run();
  tick(plan.nextAt-1);
  assert.equal(count(p,'jobs'),0);
  tick(plan.nextAt+4*minute);
  const current=s.detail(u,plan.id);
  assert.equal(current.used,1);
  assert.equal(current.runs[0].dueAt,plan.nextAt);
  assert.equal(current.runs[0].status,'queued');
  hello('a','sales');hello('b','design');
  assert.equal(p.claim('a').job,null);
  const job=p.claim('b').job;
  assert.equal(job.prompt,'Private draft 2027-01-04 for 2027-01-04');
  assert.equal(p.get(job.id).maxAttempts,1);
  assert.equal(p.get(job.id).safeToReplay,false);
  finish(job,{ok:true},'b');
  assert.equal(accounting.report()[0].tokens,5);
  tick(plan.nextAt-day);tick(plan.nextAt);
  assert.equal(count(p,'jobs'),1);
  assert.equal(s.detail(u,plan.id).runs[0].status,'succeeded');
  assert.doesNotMatch(JSON.stringify([p.sql('SELECT * FROM audits').all(),p.sql('SELECT * FROM events').all()]),
    /Private draft|private label|private result/);
});

test('operator role dispatch stays pinned and direct employee privileges are re-checked each time',t=>{
  const {p,s,fleet,user,create,tick,hello,finish}=fixture(t);
  const op=user('ops','operator'),u=user('author');
  const role=create('ops',{pin:'b',byRole:true,agent:'news'},op);
  const limited=create('author',{},u);
  p.sql("UPDATE members SET agents='[]' WHERE id='author'").run();
  tick(role.nextAt);
  hello('a');hello('b');
  for(const id of ['a','b'])fleet.agentSettings(id,'main',{paused:false,limit:1,roles:['news']},master.id);
  assert.equal(p.claim('a').job,null);
  const job=p.claim('b').job;
  assert.equal(job.agent,'main');
  finish(job,{ok:true},'b');
  assert.equal(s.detail(u,limited.id).status,'paused');
  assert.equal(count(p,'jobs'),1);
  const paused=s.detail(u,limited.id);
  assert.throws(()=>s.change(u,limited.id,'resume',resume(paused)),{status:403});
  assert.throws(()=>s.preview({...u,role:'admin'},daily),{status:403});
});

test('missed dates consume the quota without backfill but today still dispatches inside the grace window',t=>{
  const {p,s,create,tick}=fixture(t);
  const plan=create();
  tick(plan.nextAt+2*day+10*minute-1);
  const report=s.detail(master,plan.id);
  assert.equal(report.used,3);
  assert.equal(report.nextAt,plan.nextAt+3*day);
  assert.deepEqual(report.runs.map(r=>r.status),['queued','skipped','skipped']);
  assert.deepEqual(report.runs.slice(1).map(r=>r.jobId),[null,null]);
  assert.equal(p.get(report.runs[0].jobId).prompt,'Private draft 2027-01-06 for 2027-01-06');
  tick(plan.nextAt+3*day+10*minute);
  assert.equal(s.detail(master,plan.id).runs[0].status,'skipped');
  tick(plan.nextAt+90*day);
  const end=s.detail(master,plan.id);
  assert.equal(end.status,'finished');
  assert.equal(end.used,daily.limit);
  assert.equal(end.nextAt,null);
  assert.deepEqual(end.slots,[]);
  assert.equal(count(p,'jobs'),1);
});

test('a long outage makes bounded progress and cannot exceed ninety occurrences per schedule',t=>{
  const {p,s,create,user,tick}=fixture(t);
  const entries=[];
  for(const actor of [master,user('ops','operator')]){
    for(let i=0;i<12;i++)entries.push(create('outage-'+i,{limit:90},actor));
  }
  tick(base+365*day);
  const processed=()=>s.list(master,params('scope=all&status=finished')).total;
  assert.ok(processed()>0 && processed()<=20);
  for(let i=0;i<entries.length && processed()<entries.length;i++)s.tick();
  assert.equal(processed(),entries.length);
  assert.equal(count(p,'schedule_runs'),90*entries.length);
  assert.equal(count(p,'jobs'),0);
  assert.equal(s.detail(master,entries[0].id).runs.length,90);
});

test('a repeated DST hour and a backwards clock after pause do not produce a second local occurrence',t=>{
  const {s,p,create,set,tick}=fixture(t);
  set(Date.parse('2027-11-07T05:00:00Z'));
  const plan=create('dst',{time:'01:30',zone:'America/New_York'});
  const first=Date.parse('2027-11-07T05:30:00Z');
  assert.equal(plan.nextAt,first);
  tick(first);
  tick(first+60*minute);
  assert.equal(count(p,'jobs'),1);
  set(first-day);
  const latest=s.detail(master,plan.id);
  const paused=s.change(master,plan.id,'pause',revision(latest));
  assert.equal(paused.slots[0],Date.parse('2027-11-08T06:30:00Z'));
  const active=s.change(master,plan.id,'resume',resume(paused));
  tick(first);
  assert.equal(count(p,'jobs'),1);
  assert.equal(active.used,1);
});

test('pause and archive cancel only unclaimed jobs, including an already finished final dispatch',t=>{
  const {s,p,create,tick,hello,finish}=fixture(t);
  const first=create('current'),last=create('last',{limit:1}),other=create('other');
  tick(first.nextAt);
  const detail=row=>s.detail(master,row.id);
  const cancel=(row,verb)=>s.change(master,row.id,verb,revision(detail(row)));
  assert.equal(detail(last).status,'finished');
  assert.equal(cancel(last,'archive').runs[0].status,'cancelled');
  assert.equal(cancel(other,'pause').runs[0].status,'cancelled');
  hello();
  const job=p.claim('a').job;
  assert.equal(job.id,detail(first).runs[0].jobId);
  assert.equal(cancel(first,'pause').runs[0].status,'running');
  assert.equal(cancel(first,'archive').runs[0].status,'running');
  finish(job,{ok:false});
  assert.equal(detail(first).status,'archived');
  assert.equal(detail(first).runs[0].status,'failed');
  tick(first.nextAt+day);
  assert.equal(count(p,'jobs'),3);
});

test('failure and uncertain execution both stop future dispatch until a newly confirmed resume',t=>{
  const {s,p,create,tick,hello,finish}=fixture(t);
  const plan=create();
  let next=plan.nextAt;
  for(const result of [{ok:false},{uncertain:true}]){
    tick(next);
    hello();
    const job=p.claim('a').job;
    finish(job,result);
    const held=s.detail(master,plan.id);
    assert.equal(held.status,'review');
    assert.equal(held.nextAt,null);
    assert.ok(held.reason);
    assert.equal(held.runs[0].status,result.uncertain?'review':'failed');
    assert.equal(held.runs[0].reason,held.reason);
    assert.throws(()=>p.action(job.id,'retry',1),{status:409});
    assert.match(p.get(job.id).retryBlocked,/定时/);
    tick(next+2*day);
    assert.equal(count(p,'jobs'),held.used);
    assert.throws(()=>s.change(master,plan.id,'resume',resume(held)),{status:409});
    const refreshed=s.detail(master,plan.id);
    const active=s.change(master,plan.id,'resume',resume(refreshed));
    assert.equal(active.used,held.used);
    assert.equal(active.reason,'');
    assert.equal(active.status,'active');
    next=active.nextAt;
  }
});

test('30-minute expiry runs before claim, while jobs claimed just in time retain failure handling',t=>{
  const {p,s,create,tick,set,hello,finish}=fixture(t);
  const plan=create(),last=create('final',{limit:1});
  tick(plan.nextAt);
  set(plan.nextAt+30*minute);
  hello();
  assert.equal(p.claim('a').job,null);
  for(const id of [plan.id,last.id]){
    const run=s.detail(master,id).runs[0];
    assert.equal(run.status,'cancelled');
    assert.equal(run.reason,s.expiryReason);
    assert.equal(p.get(run.jobId).attempts,0);
  }
  const dueAt=plan.nextAt+day;
  tick(dueAt);
  set(dueAt+30*minute-1);
  hello();
  const job=p.claim('a').job;
  set(dueAt+30*minute+1);
  p.expire();
  assert.equal(p.get(job.id).status,'running');
  finish(job,{ok:false});
  assert.equal(s.detail(master,plan.id).status,'review');
  assert.match(s.detail(master,plan.id).runs[0].reason,/失败/);
});

test('a lost in-flight attempt skips an overlapping slot and then blocks future automatic dispatch',t=>{
  const {p,s,create,tick,hello}=fixture(t);
  const plan=create();
  tick(plan.nextAt);hello();
  const job=p.claim('a').job;
  // Exercise an independent scheduler before lease cleanup runs.
  tick(plan.nextAt+day);
  const report=s.detail(master,plan.id);
  assert.equal(report.used,2);
  assert.equal(report.runs[0].status,'skipped');
  assert.match(report.runs[0].reason,/上次/);
  assert.equal(count(p,'jobs'),1);
  p.expire();
  assert.equal(p.get(job.id).status,'review');
  assert.equal(s.detail(master,plan.id).status,'review');
  tick(plan.nextAt+2*day);
  assert.equal(count(p,'jobs'),1);
});

test('failed final attempts retain a visible reason without reopening their spent quota',t=>{
  const {p,s,create,tick,hello,finish}=fixture(t);
  const plan=create('last',{limit:1});
  tick(plan.nextAt);hello();
  finish(p.claim('a').job,{ok:false});
  const final=s.detail(master,plan.id);
  assert.equal(final.status,'finished');
  assert.match(final.reason,/失败/);
  assert.equal(final.nextAt,null);
  assert.equal(final.used,1);
  assert.deepEqual(final.slots,[]);
  assert.equal(s.list(master).items[0].reason,final.reason);
  assert.throws(()=>s.change(master,plan.id,'resume',{...revision(final),confirm:true,expectedNextAt:base+day}),{status:409});
});

test('revocation archives queued and running schedules while leaving the active lease valid',t=>{
  const {s,p,user,create,tick,hello,access,finish}=fixture(t);
  const actor=user('staff');
  const one=create('one',{},actor),two=create('two',{},actor);
  tick(one.nextAt);hello();
  const live=p.claim('a').job;
  p.transaction(()=>access.revoke('STAFF',master));
  assert.throws(()=>s.receipt(actor,'one'),{status:403});
  assert.throws(()=>s.detail(actor,one.id),{status:403});
  const plans=[one,two].map(row=>s.detail(master,row.id));
  assert.ok(plans.every(row=>row.status==='archived'&&row.nextAt===null));
  assert.deepEqual(plans.map(row=>row.runs[0].status).sort(),['cancelled','running']);
  finish(live);
  tick(one.nextAt+day);
  assert.equal(count(p,'jobs'),2);
});

test('a failed run insert rolls back the grant, dispatch, audit and cursor even inside an outer transaction',t=>{
  const {s,p,create,set}=fixture(t);
  const plan=create();
  set(plan.nextAt);
  p.db.exec(`CREATE TRIGGER fail_run BEFORE INSERT ON schedule_runs
    BEGIN SELECT RAISE(ABORT,'failed to persist run'); END`);
  p.transaction(()=>{
    assert.throws(()=>s.tick(),/failed to persist run/);
    assert.equal(count(p,'jobs'),0);
    assert.equal(count(p,'grants'),0);
    assert.equal(count(p,'audits'),1);
    assert.equal(s.detail(master,plan.id).used,0);
  });
  p.db.exec('DROP TRIGGER fail_run');
  s.tick();s.tick();
  assert.equal(count(p,'jobs'),1);
  assert.equal(count(p,'schedule_runs'),1);
});

test('two SQLite connections, restart and repeated delivery cannot double-dispatch a due date',t=>{
  const parent=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(parent,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(parent,'schedule-'));
  const file=join(dir,'fixture.db');
  const connections=[];
  t.after(()=>{
    for(const c of connections)c.p.close();
    rmSync(dir,{recursive:true,force:true});
  });
  let now=base;
  const connect=()=>{
    const ctx=open(()=>now,file);
    connections.push(ctx);
    return ctx;
  };
  const first=connect(),second=connect();
  const data={...daily,expectedNextAt:base+5*minute,confirm:true};
  const plan=first.s.create(master,data,'same');
  now=plan.nextAt;
  second.s.tick();first.s.tick();
  assert.equal(count(first.p,'jobs'),1);
  for(const c of connections.splice(0))c.p.close();
  const restarted=connect();
  const receipt=restarted.s.create(master,data,'same');
  assert.equal(receipt.duplicate,true);
  assert.equal(receipt.used,1);
  restarted.s.tick();
  assert.equal(count(restarted.p,'jobs'),1);
  assert.equal(count(restarted.p,'grants'),1);
  assert.equal(restarted.p.sql('PRAGMA integrity_check').get().integrity_check,'ok');
});
