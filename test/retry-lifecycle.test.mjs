import test from 'node:test';
import assert from 'node:assert/strict';
import {Pool} from '../lib/pool.mjs';
import {Access,master} from '../lib/access.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {Workflows} from '../lib/business.mjs';
import {quarantine} from '../lib/snapshot.mjs';

const task={agent:'main',prompt:'test'};
const flow={name:'flow',steps:[task,task]};
const replay={...task,maxAttempts:3,safeToReplay:true};
function setup(t,{standalone=false}={}){
  let now=100000;
  const p=new Pool({clock:()=>now});
  t.after(()=>p.close());
  const fleet=standalone?null:new Fleet(p);
  const a=standalone?null:new Access(p);
  const w=standalone?null:new Workflows(p);
  const user=(id,role='operator')=>{
    const {token}=a.issue({id,role,department:'editorial',agents:['main']},master);
    return a.authenticate('Bearer '+token);
  };
  const beat=()=>{
    const msg={id:'n',agents:['main'],tags:[],slots:4,mock:false,cpu:2,memory:5,running:[]};
    if(!fleet) return p.heartbeat(msg);
    fleet.heartbeat({...msg,instance:'worker',machine:{fingerprint:'a'.repeat(64),ready:true,
      gateway:true,managed:true,checkedAt:now,skills:[],agents:[{id:'main',skills:[]}]}});
  };
  beat();
  if(fleet) fleet.settings('n',{department:'editorial'});
  const claim=()=>p.claim('n').job;
  const finish=(job,ok=false)=>{
    p.finish({id:'n',jobId:job.id,lease:job.lease,ok,output:'done'});
    return p.sql('SELECT status FROM jobs WHERE id=?').get(job.id);
  };
  const lose=()=>{now+=50000;p.expire();beat();};
  const blocked=(job,status,reason)=>{
    const detail=p.get(job.id);
    assert.equal(detail.status,status);
    assert.match(detail.retryBlocked,reason);
    for(const page of [p.history({status}),p.state()])
      assert.equal(page.jobs.find(j=>j.id===job.id)?.retryBlocked,detail.retryBlocked);
    assert.throws(()=>p.action(job.id,'retry'),{status:409,message:detail.retryBlocked});
    assert.equal(p.get(job.id).status,status);
  };
  return {p,a,w,user,beat,claim,finish,lose,blocked};
}

test('a revoked employee or operator cannot have old work replayed by staff',t=>{
  const {p,a,user,claim,finish,lose,blocked}=setup(t);
  const employee=user('alice','employee'),operator=user('ops');
  a.job(employee,task);
  const failed=claim();
  finish(failed);
  a.job(operator,task);
  const lost=claim();
  lose();
  for(const u of [employee,operator]) a.revoke(u.id,master);
  blocked(failed,'failed',/用户已停用/);
  blocked(lost,'review',/用户已停用/);
  assert.equal(claim(),null);
  p.resolve(lost.id,{note:'核实任务结果',expectedAttempt:1},master.id);
  assert.equal(p.get(lost.id).status,'cancelled');
});

test('revocation leaves failed work failed, expired attempts in review and successful results intact',t=>{
  const {p,a,user,claim,finish,lose,blocked}=setup(t);
  const owner=user('ops');
  for(let i=0;i<4;i++) a.job(owner,replay);
  const failed=claim(),lost=claim(),completed=claim();
  a.revoke(owner.id,master);
  assert.equal(finish(failed).status,'failed');
  assert.equal(finish(completed,true).status,'succeeded');
  lose();
  blocked(failed,'failed',/用户已停用/);
  blocked(lost,'review',/用户已停用/);
  assert.equal(p.get(lost.id).attempts,1);
  assert.equal(p.state().counts.cancelled,1);
  assert.equal(claim(),null);
  // A queue written by an earlier version must not leak through the next Worker poll.
  p.sql("UPDATE jobs SET status='queued' WHERE id=?").run(failed.id);
  assert.equal(claim(),null);
  blocked(failed,'review',/用户已停用/);
});

test('active owners keep bounded automatic retries, loss replay and manual retry',t=>{
  const {p,a,user,claim,finish,lose}=setup(t);
  a.job(user('ops'),replay);
  const first=claim();
  assert.equal(finish(first).status,'queued');
  assert.equal(claim().id,first.id);
  lose();
  const third=claim();
  assert.equal(third.id,first.id);
  assert.equal(finish(third).status,'failed');
  assert.equal(p.get(first.id).retryBlocked,undefined);
  p.action(first.id,'retry');
  assert.equal(finish(claim(),true).status,'succeeded');
  a.job(master,task);
  const root=claim();
  finish(root);
  p.action(root.id,'retry');
  assert.equal(claim().id,root.id);
});

test('a failed workflow step stops immediately, including before the workflow tick',t=>{
  const {w,claim,finish,blocked}=setup(t);
  w.start(flow,master.id);
  const j=claim();
  finish(j);
  blocked(j,'failed',/工作流/);
  w.tick();
  assert.equal(w.list()[0].status,'failed');
  blocked(j,'failed',/工作流/);
  assert.equal(claim(),null);
});

test('only the current review step of a live workflow can be retried',t=>{
  const {p,w,claim,finish,lose,blocked}=setup(t);
  const {id}=w.start(flow,master.id);
  const first=claim();
  lose(); w.tick();
  assert.equal(w.list()[0].status,'review');
  assert.equal(p.get(first.id).retryBlocked,undefined);
  p.action(first.id,'retry');
  finish(claim(),true); w.tick();
  const second=claim();
  assert.notEqual(second.id,first.id);
  lose(); w.tick();
  w.cancel(id);
  blocked(second,'review',/工作流/);
  assert.equal(claim(),null);
});

test('cancelling a running flow or disabling its actor cannot leave a runnable orphan',t=>{
  const {a,w,user,claim,finish,lose,blocked}=setup(t);
  const owner=user('ops');
  const {id}=w.start(flow,master.id);
  const first=claim();
  w.cancel(id);
  finish(first);
  w.start(flow,owner.id);
  const second=claim();
  a.revoke(owner.id,master);
  lose(); w.tick();
  blocked(first,'failed',/工作流/);
  blocked(second,'review',/工作流/);
  assert.equal(claim(),null);
});

test('restore isolates old attempts even for a bare Pool, with repeated restores and clock skew',t=>{
  const {p,beat,claim,finish,blocked}=setup(t,{standalone:true});
  p.create(task);
  const failed=claim();
  finish(failed);
  p.create(replay);
  const running=claim();
  const resume=()=>{beat();p.action('n','resume');};
  assert.equal(quarantine(p.db).jobs,1);
  resume();
  blocked(failed,'failed',/灾备恢复/);
  blocked(running,'review',/灾备恢复/);
  assert.equal(claim(),null);
  // The simulated clock predates the restore. A date-only cutoff would block legitimate new work.
  p.create(task);
  const fresh=claim();
  finish(fresh);
  assert.equal(p.get(fresh.id).retryBlocked,undefined);
  p.action(fresh.id,'retry');
  assert.equal(finish(claim()).status,'failed');
  quarantine(p.db); resume();
  blocked(fresh,'failed',/灾备恢复/);
  blocked(running,'review',/灾备恢复/);
  assert.equal(claim(),null);
});

test('a legacy restored database is migrated once and preserves work submitted after recovery',t=>{
  const {p,claim,finish,blocked}=setup(t,{standalone:true});
  p.create(task);
  const old=claim();
  finish(old);
  p.db.exec('DROP TABLE restored_jobs');
  p.event('灾备恢复','legacy');
  // The job before and the job after recovery share a timestamp.
  p.create(task);
  const fresh=claim();
  finish(fresh);
  p.prepareRetryHistory();
  blocked(old,'failed',/灾备恢复/);
  assert.equal(p.get(fresh.id).retryBlocked,undefined);
  p.action(fresh.id,'retry');
  assert.equal(claim().id,fresh.id);
});
