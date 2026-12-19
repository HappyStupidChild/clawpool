import test from 'node:test';
import assert from 'node:assert/strict';
import {Access, master} from '../lib/access.mjs';
import {employeeScope} from '../lib/employee-scopes.mjs';
import {Pool} from '../lib/pool.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {Schedules} from '../lib/schedules.mjs';
import {Templates} from '../lib/templates.mjs';

const start=Date.UTC(2027,0,4,8,55),day=86_400_000;
const role={agent:'writer',byRole:true,prompt:'private task'};
const direct={...role,byRole:false};
const calendar={...role,name:'Daily draft',days:[1,2,3,4,5,6,7],time:'09:00',zone:'UTC',limit:3};
const resume=plan=>({revision:plan.revision,confirm:true,expectedNextAt:plan.slots[0]});

function fixture(t){
  let now=start;
  const p=new Pool({clock:()=>now});
  t.after(()=>p.close());
  const access=new Access(p),fleet=new Fleet(p),s=new Schedules(p,access);
  const employee=(id='alice',agents=[],roles=['writer'])=>{
    access.issue({id,role:'employee',department:'sales',agents,roles},master);
    return access.identity(id);
  };
  function update(user,agents,roles){
    const body={agents,roles,revision:access.identity(user.id).revision};
    const {confirmation,impact}=employeeScope(access,master,user.id,body,true);
    const saved=employeeScope(access,master,user.id,{...body,confirmation},false);
    assert.deepEqual(saved.impact,impact);
    return impact;
  }
  const hello=(id='a',department='sales',agents=['writer','alpha'])=>{
    fleet.heartbeat({id,instance:id,agents,slots:8,cpu:id==='a'?12:1,memory:20,tags:['web'],mock:false,running:[],
      machine:{fingerprint:id.repeat(64),ready:true,checkedAt:now,gateway:true,agents:agents.map(id=>({id})),skills:[]}});
    fleet.settings(id,{department});
  };
  const assign=(node='a',agent='alpha',roles=['writer'],paused=false)=>
    fleet.agentSettings(node,agent,{paused,limit:8,roles},master.id);
  const claim=(id='a')=>p.claim(id).job;
  const finish=(job,ok=true,id='a')=>p.finish({id,jobId:job.id,lease:job.lease,ok,output:'private result'});
  const plan=(user,key,patch={})=>{
    const body={...calendar,...patch};
    return s.create(user,{...body,confirm:true,expectedNextAt:s.preview(user,body).slots[0]},key);
  };
  return {p,access,fleet,s,employee,update,hello,assign,claim,finish,plan,set:value=>now=value};
}

test('role-only employees target current role holders on a permitted Mac in the same department',t=>{
  const {p,access,fleet,employee,hello,assign,claim,finish}=fixture(t);
  const user=employee();
  hello();
  hello('b','design');assign('b');
  hello('c','');assign('c');
  for(const task of [direct,{...direct,agent:'alpha'},{...role,agent:'writer2'},{...role,pin:'a'},{...role,tag:'web'}])
    assert.throws(()=>access.job(user,task),{status:403});
  const grant={owner:'user:alice',department:'sales',employeeRole:true};
  assert.throws(()=>p.create(role,null,false,{...grant,employeeRole:false}),{status:400});
  assert.throws(()=>p.create(role,null,false,{...grant,department:'design'}),{status:403});
  assert.throws(()=>p.create(role,null,false,{...grant,department:null}),{status:403});
  assert.throws(()=>p.create(role,null,false,{...grant,owner:'integration:source'}),{status:400});
  const {id}=access.job(user,{...role,desktop:true,skill:'hidden',priority:9,maxAttempts:3},'key');
  assert.equal(access.job(user,role,'key').duplicate,true);
  assert.equal(p.get(id).maxAttempts,1);
  assert.equal(p.get(id).priority,0);
  assert.equal(p.sql('SELECT job FROM requirements WHERE job=?').get(id),undefined);
  assert.equal(claim('b'),null);
  assert.equal(claim('c'),null);
  assert.equal(claim(),null); // Real Agent named writer has no role.
  assign('a','alpha',['writer'],true);
  assert.equal(claim(),null);
  assign();
  fleet.settings('a',{department:'sales',allowedAgents:['writer']});
  assert.equal(claim(),null);
  fleet.settings('a',{department:'sales',allowedAgents:['alpha']});
  const actual=claim();
  assert.equal(actual.id,id);
  assert.equal(actual.agent,'alpha');
  const row=p.get(id);
  assert.equal(row.byRole,true);
  assert.equal(row.agent,'writer');
  assert.equal(row.assignedAgent,'alpha');
  assert.deepEqual({...p.sql('SELECT agent,node FROM job_attempts WHERE jobId=?').get(id)},{node:'a',agent:'alpha'});
  finish(actual);
  assert.equal(p.get(id).status,'succeeded');
});

test('access to an identically named Agent never grants a role, or vice versa, across updates',t=>{
  const {p,access,employee,update,hello,assign,claim,finish}=fixture(t);
  hello();assign();
  const original=employee('alice',['writer']);
  const a=access.job(original,role,'first'),b=access.job(original,direct,'second');
  assert.throws(()=>access.job(original,direct,'first'),{status:409});
  assert.deepEqual(update(original,['writer'],[]),{queued:1,running:0,schedules:0});
  assert.equal(p.get(a.id).status,'cancelled');
  assert.throws(()=>access.job(original,role),{status:403}); // A stale identity cannot create work.
  const second=claim();
  assert.equal(second.id,b.id);
  assert.equal(second.agent,'writer');
  finish(second);
  update(original,[],['writer']);
  assert.throws(()=>access.job(original,direct),{status:403});
  assert.equal(p.get(a.id).status,'cancelled');
  assert.throws(()=>p.action(a.id,'retry'),{status:409});
  assert.equal(claim(),null);
  const {id}=access.job(access.identity(original.id),role);
  const job=claim();
  assert.equal(job.id,id);
  assert.equal(job.agent,'alpha');
  finish(job);
});

test('a stale queue cannot outlive an employee role or move old work across department boundaries',t=>{
  const {p,access,employee,hello,assign,claim,finish}=fixture(t);
  const user=employee('alice',['writer']);
  hello();assign();
  const old=access.job(user,role),kept=access.job(user,direct);
  // A controller upgrade must also check work left pending without a scope update transaction.
  p.sql("UPDATE employee_scopes SET roles='[]' WHERE id=?").run(user.id);
  const job=claim();
  assert.equal(job.id,kept.id);
  assert.equal(p.get(old.id).status,'cancelled');
  assert.equal(p.get(old.id).attempts,0);
  finish(job);
  const directJob=access.job(user,direct);
  p.sql("UPDATE members SET department='design' WHERE id=?").run(user.id);
  hello('b','design');
  assert.equal(claim('b'),null);
  assert.equal(claim(),null);
  assert.equal(p.get(directJob.id).status,'cancelled');
  assert.equal(p.get(directJob.id).attempts,0);
  assert.throws(()=>access.job(user,direct),{status:403});
  const fresh=access.job(access.identity(user.id),direct);
  assert.equal(claim(),null);
  assert.equal(claim('b').id,fresh.id);
});

test('running work can finish after a restriction but failure and lease loss cannot replay it',t=>{
  const {p,access,employee,update,hello,assign,claim,finish,set}=fixture(t);
  const user=employee('alice',['writer']);
  hello();assign();
  for(let i=0;i<3;i++){
    const {id}=access.job(user,role);
    // Also cover a pre-upgrade row with automatic retry and replay enabled.
    p.sql('UPDATE jobs SET maxAttempts=3 WHERE id=?').run(id);
    p.sql('INSERT INTO replayable VALUES(?)').run(id);
  }
  const success=claim(),failed=claim(),lost=claim();
  assert.deepEqual(update(user,['writer'],[]),{running:3,queued:0,schedules:0});
  finish(success);
  finish(failed,false);
  set(start+45_000);
  p.expire();
  assert.equal(p.get(success.id).status,'succeeded');
  for(const [job,status] of [[failed,'failed'],[lost,'review']]){
    const row=p.get(job.id);
    assert.equal(row.status,status);
    assert.equal(row.attempts,1);
    assert.match(row.retryBlocked,/授权/);
    assert.throws(()=>p.action(job.id,'retry',1),{status:409});
    assert.equal(p.sql('SELECT requeued FROM job_attempts WHERE jobId=?').get(job.id).requeued,0);
  }
  // A pending retry left by an earlier controller remains in review.
  p.sql("UPDATE jobs SET status='queued' WHERE id=?").run(lost.id);
  hello();assign();
  assert.equal(claim(),null);
  assert.equal(p.get(lost.id).status,'review');
  update(user,['writer'],['writer']);
  assert.equal(claim(),null);
  assign('a','alpha',[]);
  p.action(failed.id,'retry',1);
  assert.equal(claim(),null);
  hello('b','sales',['replacement']);assign('b','replacement');
  const retry=claim('b');
  assert.equal(retry.id,failed.id);
  assert.equal(retry.agent,'replacement');
  finish(retry,true,'b');
  assert.equal(p.get(failed.id).status,'succeeded');
  assert.equal(p.get(lost.id).status,'review');
});

test('only affected active schedules pause, and regranting a role does not restart them',t=>{
  const {p,access,s,employee,update,plan,set}=fixture(t);
  const user=employee('alice',['writer']),other=employee('peer');
  const active=plan(user,'role'),literal=plan(user,'direct',{byRole:false});
  const final=plan(user,'final',{limit:1}),peer=plan(other,'peer');
  const paused=plan(user,'paused');
  const manual=s.change(user,paused.id,'pause',{revision:paused.revision});
  const view=entry=>s.detail(user,entry.id);
  set(active.nextAt);s.tick();
  const before=view(active);
  assert.equal(before.used,1);
  assert.equal(view(final).status,'finished');
  assert.deepEqual(update(user,['writer'],[]),{queued:2,running:0,schedules:1});
  const held=view(active);
  assert.equal(held.status,'paused');
  assert.equal(held.revision,before.revision+1);
  assert.equal(held.nextAt,null);
  assert.match(held.reason,/权限/);
  assert.equal(view(final).status,'finished');
  assert.equal(view(paused).revision,manual.revision);
  assert.equal(view(paused).reason,manual.reason);
  for(const {runs:[run]} of [held,view(final)]){
    assert.equal(run.status,'cancelled');
    assert.match(run.reason,/权限/);
    assert.equal(p.sql('SELECT waitingUntil FROM schedule_runs WHERE jobId=?').get(run.jobId).waitingUntil,null);
    assert.throws(()=>p.action(run.jobId,'retry'),{status:409});
  }
  assert.equal(view(literal).status,'active');
  assert.equal(view(literal).runs[0].status,'queued');
  assert.equal(s.detail(other,peer.id).status,'active');
  assert.equal(s.detail(other,peer.id).runs[0].status,'queued');
  assert.throws(()=>s.change(user,held.id,'resume',resume(held)),{status:403});
  assert.throws(()=>s.change(user,manual.id,'resume',resume(manual)),{status:403});
  assert.throws(()=>s.preview(user,calendar),{status:403});
  const once=access.identity(user.id);
  assert.equal(p.transaction(()=>s.restrict(once)),0);
  update(user,['writer'],['writer']);
  set(active.nextAt+day);s.tick();
  assert.equal(view(active).status,'paused');
  assert.equal(view(active).used,1);
  const next=view(active);
  const resumed=s.change(user,next.id,'resume',resume(next));
  assert.equal(resumed.nextAt,active.nextAt+2*day);
  set(resumed.nextAt);s.tick();
  const current=view(active);
  assert.equal(current.used,2);
  assert.equal(current.runs[0].status,'queued');
  assert.equal(p.get(current.runs[0].jobId).byRole,true);
});

test('a scheduled role dispatch follows the latest policy and never grants a manual retry',t=>{
  const {p,s,employee,update,hello,assign,claim,finish,plan,set}=fixture(t);
  const user=employee();
  assert.throws(()=>s.preview(user,{...calendar,pin:'a'}),{status:403});
  const daily=plan(user,'role-only');
  set(daily.nextAt);s.tick();
  hello('b','finance');assign('b');
  hello();assign();
  assert.equal(claim('b'),null);
  const job=claim();
  assert.equal(job.agent,'alpha');
  assert.deepEqual(update(user,['writer'],[]),{queued:0,running:1,schedules:1});
  assert.equal(s.detail(user,daily.id).status,'paused');
  finish(job,false);
  assert.equal(p.get(job.id).status,'failed');
  assert.match(p.get(job.id).retryBlocked,/定时/);
  const held=s.detail(user,daily.id);
  assert.equal(held.nextAt,null);
  assert.match(held.runs[0].reason,/失败/);
  assert.throws(()=>s.change(user,daily.id,'resume',resume(held)),{status:403});
  update(user,[],['writer']);
  assert.throws(()=>p.action(job.id,'retry',1),{status:409});
  set(daily.nextAt+day);s.tick();
  assert.equal(s.detail(user,daily.id).used,1);
});

test('a failed restriction rolls back the grant, schedule revision, cancellation and audit together',t=>{
  const {p,access,s,employee,update,plan,set}=fixture(t);
  const user=employee(),saved=plan(user,'atomic');
  set(saved.nextAt);s.tick();
  const old=s.detail(user,saved.id);
  const count=()=>p.sql('SELECT count(*) n FROM audits').get().n;
  const audited=count();
  p.db.exec(`CREATE TRIGGER stop_audit BEFORE INSERT ON audits
    WHEN NEW.action='权限变化暂停定时派单' BEGIN SELECT RAISE(ABORT,'test'); END`);
  assert.throws(()=>update(user,['writer'],[]),/test/);
  assert.deepEqual(access.identity(user.id),user);
  assert.deepEqual(s.detail(user,saved.id),old);
  assert.equal(count(),audited);
  assert.equal(p.get(old.runs[0].jobId).status,'queued');
  assert.ok(p.sql('SELECT waitingUntil FROM schedule_runs WHERE jobId=?').get(old.runs[0].jobId).waitingUntil>saved.nextAt);
});

test('saved drafts convey no role grant, and a scheduler independently rechecks the latest membership',t=>{
  const {p,access,s,employee,plan,set}=fixture(t);
  const user=employee();
  const drafts=new Templates(p,access);
  const body={name:'My draft',prompt:'private text'};
  assert.throws(()=>drafts.create(user,{...body,...role}),{status:400});
  const saved=drafts.create(user,body);
  const daily=plan(user,'previous',{prompt:body.prompt});
  p.sql("UPDATE employee_scopes SET roles='[]' WHERE id=?").run(user.id);
  p.sql("UPDATE members SET agents='[\"writer\"]' WHERE id=?").run(user.id);
  set(daily.nextAt);s.tick();
  const held=s.detail(user,daily.id);
  assert.equal(held.status,'paused');
  assert.equal(held.used,0);
  assert.deepEqual(held.runs,[]);
  const {prompt}=drafts.get(user,saved.id);
  assert.equal(prompt,body.prompt);
  assert.throws(()=>access.job(user,{...role,prompt}),{status:403});
  assert.throws(()=>s.change(user,daily.id,'resume',resume(held)),{status:403});
  assert.equal(p.sql('SELECT count(*) n FROM jobs').get().n,0);
  const {id}=access.job(access.identity(user.id),{...direct,prompt});
  assert.equal(p.get(id).byRole,false);
  assert.doesNotMatch(JSON.stringify(p.sql('SELECT * FROM audits').all()),/private text/);
});
