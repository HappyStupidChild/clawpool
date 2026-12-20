// Core invariants using synthetic jobs only. No network listener is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {Pool} from '../lib/pool.mjs';
import {Access,master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {canFollow,changeFollows,followList,prepareFollows} from '../lib/follows.mjs';
import {snapshot,recover} from '../lib/snapshot.mjs';
import {startTrials} from '../lib/trials.mjs';
import {trialVersion} from '../lib/trial-target.mjs';

const key=()=>randomBytes(32).toString('base64url');
const start=Date.UTC(2027,0,4,11,59,55),node='mac-tests',department='市场组';
const agent='writer',task={agent,prompt:'内部指令'},title='下周跟进';
const follow=id=>({action:'follow',id});
const seen=(...items)=>({action:'seen',items});
const remove=item=>({action:'unfollow',items:[item]});
const stamp=({id,revision})=>({id,revision});
const result=(action,changed=1)=>({ok:true,action,changed});
const open=(file=':memory:',clock=()=>start)=>createPoolServer({
  admin:key(),workers:{[node]:key()},file,clock,accountingEnv:{},recoveryEnv:{}
});
const close=async({server})=>{
  const done=once(server,'close');
  server.close();
  await done;
};

function fixture(t){
  let now=start;
  const app=open(':memory:',()=>now),{pool:p,fleet}=app;
  t.after(()=>close(app));
  const issue=(id,role='employee')=>{
    p.access.issue({id,role,department,agents:[agent],roles:role==='employee'?['brief']:[]},master);
    return p.access.identity(id);
  };
  fleet.heartbeat({id:node,instance:'simulation',agents:[agent],tags:[],slots:3,cpu:10,memory:40,
    running:[],mock:false,machine:{fingerprint:'a'.repeat(64),ready:true,gateway:true,managed:true,
      checkedAt:now,skills:[],agents:[{id:agent}]}});
  fleet.settings(node,{department});
  const user=issue('Alice');
  const submit=(actor=user,changes={})=>app.jobInputs.submit(actor,{...task,...changes}).id;
  const mutate=(body,actor=user)=>changeFollows(p,actor,body);
  const list=(actor=user,compact=false)=>followList(p,actor,compact);
  return {...app,p,user,issue,submit,mutate,list,set:value=>{now=value;}};
}

test('personal projections never expose job bodies and reads and duplicate follows preserve unread status',t=>{
  const {p,user,submit,mutate,list}=fixture(t);
  const id=submit(user,{title});
  assert.deepEqual(list(),{now:start,limit:30,total:0,unread:0,items:[]});
  const jobs=()=>p.sql('SELECT * FROM jobs').all();
  const original=jobs();
  assert.equal(canFollow(p,user,id),true);
  assert.deepEqual(mutate(follow(id)),result('follow'));
  const writes=()=>p.sql('SELECT total_changes() n').get().n;
  const before=writes();
  const {revision}=list().items[0];
  assert.match(revision,/^[a-f0-9]{64}$/);
  const metadata={now:start,limit:30,total:1,unread:0};
  const badge={id,revision,unread:false};
  assert.deepEqual(list(user,true),{...metadata,items:[badge]});
  assert.deepEqual(list(),{...metadata,items:[{...badge,agent,title,byRole:false,
    status:'queued',attempts:0,createdAt:start,updatedAt:start,resolved:false,source:'manual',followedAt:start}]});
  assert.deepEqual(mutate(follow(id)),result('follow',0));
  assert.equal(writes(),before);
  assert.deepEqual(jobs(),original);
  const job=p.claim(node).job;
  assert.equal(job.id,id);
  const running=list().items[0];
  assert.notEqual(running.revision,revision);
  assert.equal(running.unread,true);
  assert.equal(running.status,'running');
  assert.equal(running.attempts,1);
  assert.equal(running.updatedAt,start);
  p.sql('UPDATE jobs SET expires=expires+1 WHERE id=?').run(id);
  assert.deepEqual(mutate(follow(id)),result('follow',0));
  assert.deepEqual(list().items[0],running);
  assert.deepEqual(mutate(seen(stamp(running))),result('seen'));
  assert.deepEqual(mutate(seen(stamp(running))),result('seen',0));
  assert.deepEqual(list().items[0],{...running,unread:false});
  p.finish({id:node,jobId:id,lease:job.lease,ok:true,output:'内部结果'});
  const complete=list().items[0];
  assert.notEqual(complete.revision,running.revision);
  assert.equal(complete.status,'succeeded');
  assert.equal(complete.unread,true);
  assert.equal(list().unread,1);
  assert.doesNotMatch(JSON.stringify(list()),/内部|mac-tests|Alice|市场组/);
  assert.throws(()=>mutate(seen(stamp(running))),{status:409});
  assert.throws(()=>mutate(remove(stamp(running))),{status:409});
  assert.deepEqual(list().items[0],complete);
  assert.deepEqual(mutate(remove(stamp(complete))),result('unfollow'));
  assert.throws(()=>mutate(remove(stamp(complete))),{status:409});
  assert.deepEqual(mutate(follow(id)),result('follow'));
  const again=list().items[0];
  assert.notEqual(again.revision,complete.revision);
  assert.equal(again.unread,false);
  assert.throws(()=>mutate(seen(stamp(complete))),{status:409});
  assert.equal(p.sql('SELECT count(*) n FROM job_attempts').get().n,1);
});

test('same-clock attempts and resolution invalidate older screens, including a transition back to the same status',t=>{
  const {p,submit,mutate,list}=fixture(t);
  const id=submit();
  mutate(follow(id));
  const original=list().items[0];
  p.sql("UPDATE jobs SET status='running' WHERE id=?").run(id);
  p.sql("UPDATE jobs SET status='queued' WHERE id=?").run(id);
  const roundtrip=list().items[0];
  assert.notEqual(roundtrip.revision,original.revision);
  assert.deepEqual({...roundtrip,revision:original.revision,unread:false},original);
  // Guard each signal independently, without introducing a fake attempt
  // into the subsequent claim and retry sequence.
  assert.throws(()=>p.transaction(()=>{
    for(const statement of [
      'UPDATE jobs SET attempts=attempts+1 WHERE id=?',
      'UPDATE jobs SET updatedAt=updatedAt+1 WHERE id=?',
      "INSERT INTO resolutions VALUES(?,'operator','private',1)"
    ]){
      const old=stamp(list().items[0]);
      mutate(seen(old));
      p.sql(statement).run(id);
      assert.equal(list().unread,1);
      assert.throws(()=>mutate(seen(old)),{status:409});
    }
    throw Error('reset fixture');
  }),/reset fixture/);
  assert.deepEqual(list().items[0],roundtrip);
  const first=p.claim(node).job;
  p.finish({id:node,jobId:id,lease:first.lease,ok:false,output:'内部失败原因'});
  const failed=list().items[0];
  assert.equal(failed.status,'failed');
  mutate(seen(stamp(failed)));
  p.action(id,'retry',1);
  const retry=list().items[0];
  assert.equal(retry.status,'queued');
  assert.equal(retry.unread,true);
  assert.notEqual(retry.revision,failed.revision);
  const second=p.claim(node).job;
  p.finish({id:node,jobId:id,lease:second.lease,uncertain:true,output:'待人工核实'});
  const review=list().items[0];
  assert.equal(review.status,'review');
  assert.equal(review.attempts,2);
  mutate(seen(stamp(review)));
  p.resolve(id,{expectedAttempt:2,note:'人工核实结果'},'tester');
  const resolved=list().items[0];
  assert.equal(resolved.status,'cancelled');
  assert.equal(resolved.resolved,true);
  assert.equal(resolved.unread,true);
  assert.doesNotMatch(JSON.stringify(resolved),/人工|内部|tester/);
  assert.throws(()=>mutate(seen(stamp(review))),{status:409});
});

test('batch acknowledgements validate all versions and roll back together with any enclosing write',t=>{
  const {p,submit,list,mutate,set}=fixture(t);
  const one=submit(),two=submit();
  mutate(follow(one));
  mutate(follow(two));
  set(start+2000);
  const three=submit();
  mutate(follow(three));
  set(start+1000);
  p.action(two,'cancel');
  const prior=list();
  assert.deepEqual(prior.items.map(j=>j.id),[two,three,one]);
  const old=prior.items.map(stamp);
  assert.throws(()=>p.transaction(()=>{
    p.action(one,'cancel');
    mutate(seen(old[0]));
    mutate(remove(old[1]));
    throw Error('rollback');
  }),/rollback/);
  assert.deepEqual(list(),prior);
  set(start+2000);
  p.action(one,'cancel');
  const current=list();
  assert.deepEqual(current.items.map(j=>j.id),[one,two,three]);
  assert.equal(current.unread,2);
  assert.throws(()=>mutate(seen(...old)),{status:409});
  assert.throws(()=>mutate(seen(old[0],{...old[1],id:'not-found'})),{status:404});
  assert.deepEqual(list(),current);
  const all=seen(...current.items.map(stamp));
  assert.deepEqual(mutate(all),result('seen',2));
  assert.deepEqual(mutate(all),result('seen',0));
  assert.deepEqual(list().items.map(j=>j.id),[three,one,two]);
});

test('the 30-task limit is per account and enforced atomically, with bounded, explicit mutations',t=>{
  const {p,user,issue,submit,list,mutate}=fixture(t);
  const other=issue('Bob');
  const ids=Array.from({length:31},()=>submit());
  for(const id of ids.slice(0,30))mutate(follow(id));
  assert.deepEqual(mutate(follow(ids[0])),result('follow',0));
  assert.throws(()=>mutate(follow(ids[30])),{status:409});
  assert.deepEqual(mutate(follow(submit(other)),other),result('follow'));
  assert.equal(list(other).total,1);
  const before=list(),a=stamp(before.items[0]),b=stamp(before.items[1]);
  assert.equal(before.total,30);
  assert.deepEqual(before.items.map(j=>j.id),ids.slice(0,30).reverse());
  for(const body of [null,[],{},false,{action:'reset'},follow(''),follow(null),follow('../a'),follow('a'.repeat(65)),
    {...follow(a.id),owner:user.id},{...seen(a),owner:user.id},{action:'unfollow',items:[a,b]},
    seen(),seen(a,a),seen(...Array(31).fill(a)),seen({id:a.id}),seen({...a,source:'manual'}),
    seen({...a,revision:'A'.repeat(64)}),seen({...a,revision:[]}),seen({...a,revision:a.revision.slice(1)}),
    seen({...a,id:10}),seen(null),{action:'seen',items:Array(1)},{action:'seen',items:'all'}]){
    assert.throws(()=>mutate(body),{status:400});
  }
  assert.deepEqual(list(),before);
  for(const id of ids.slice(0,30))p.action(id,'cancel');
  assert.deepEqual(mutate(seen(...list().items.map(stamp))),result('seen',30));
  mutate(remove(stamp(list().items[0])));
  assert.deepEqual(mutate(follow(ids[30])),result('follow'));
  assert.equal(list().total,30);
  assert.equal(list().unread,0);
});

test('scope follows the active canonical user, original department and personal grants, even for administrators',t=>{
  const {p,user,issue,submit,list,mutate}=fixture(t);
  const peer=issue('Bob'),viewer=issue('Viewer','viewer');
  const id=submit(user,{title,agent:'brief',byRole:true});
  mutate(follow(id));
  const item=list().items[0];
  assert.equal(item.byRole,true);
  assert.equal(item.agent,'brief');
  for(const actor of [peer,master,issue('Lead','admin'),issue('Ops','operator')]){
    assert.equal(canFollow(p,actor,id),false);
    assert.throws(()=>mutate(follow(id),actor),{status:404});
    assert.throws(()=>mutate(seen(stamp(item)),actor),{status:404});
    assert.throws(()=>mutate(remove(stamp(item)),actor),{status:404});
    const mine=submit(actor);
    assert.equal(canFollow(p,actor,mine),true);
    mutate(follow(mine),actor);
    assert.deepEqual(list(actor).items.map(j=>j.id),[mine]);
  }
  for(const actor of [null,viewer,{...user,role:'admin'},{...user,id:'alice'},{...user,department:'其他部门'}]){
    assert.equal(canFollow(p,actor,id),false);
    assert.throws(()=>followList(p,actor),{status:403});
    assert.throws(()=>changeFollows(p,actor,follow(id)),{status:403});
  }
  p.sql('UPDATE grants SET department=? WHERE job=?').run('其他部门',id);
  assert.equal(canFollow(p,user,id),false);
  assert.equal(list().total,0);
  assert.equal(list(user,true).total,0);
  assert.throws(()=>mutate(seen(stamp(item))),{status:404});
  p.sql('UPDATE grants SET owner=?,department=? WHERE job=?').run('user:Bob',department,id);
  assert.throws(()=>mutate(follow(id)),{status:404});
  assert.equal(list().total,0);
  assert.equal(list(peer).total,1);
  mutate(follow(id),peer);
  assert.equal(list(peer).items.find(j=>j.id===id).title,'');
  assert.throws(()=>mutate(remove(stamp(item)),peer),{status:409});
});

test('individual schedule runs can be followed, without subscribing to a schedule, trials, apps or workflows',t=>{
  const {p,schedules,apps,workflows,user,set,mutate,list}=fixture(t);
  const plan={...task,name:'个人计划',zone:'UTC',time:'12:00',days:[1,2],limit:2};
  const {slots}=schedules.preview(user,plan);
  schedules.create(user,{...plan,confirm:true,expectedNextAt:slots[0]},'daily');
  set(slots[0]);
  schedules.tick();
  const scheduled=p.sql('SELECT jobId FROM schedule_runs').get().jobId;
  assert.equal(canFollow(p,user,scheduled),true);
  mutate(follow(scheduled));
  assert.equal(list().items[0].source,'schedule');
  assert.equal(list().items[0].title,'');
  const version=trialVersion(p.nodes()[0],agent);
  const trial=startTrials(p,master,{confirm:true,targets:[{node,agent,version}]},'test-batch').items[0].jobId;
  workflows.start({name:'周一',steps:[task,task]},master.id);
  const step=workflows.list()[0].jobId;
  const {token}=apps.issue({id:'flow',name:'外部',capabilities:[
    {id:'brief',agent,nodes:[node],approval:false,description:'测试'}
  ]});
  const app=apps.submit(apps.authenticate('Bearer '+token),{capability:'brief',prompt:task.prompt,requestId:'one'});
  const integration=p.create(task,'request',false,{owner:'integration:bridge',allowed:[node]});
  for(const id of [scheduled,trial,step,app.id,integration.id,p.create(task).id]){
    assert.equal(canFollow(p,master,id),false);
    assert.throws(()=>mutate(follow(id),master),{status:404});
  }
  // A user grant alone cannot override the source exclusions.
  for(const id of [step,app.id]){
    p.sql('INSERT OR REPLACE INTO grants(job,owner) VALUES(?,?)').run(id,'user:admin');
    assert.equal(canFollow(p,master,id),false);
  }
  set(slots[1]);
  schedules.tick();
  assert.equal(p.sql('SELECT count(*) n FROM schedule_runs WHERE jobId IS NOT NULL').get().n,2);
  const after=list();
  assert.equal(after.total,1);
  assert.equal(after.items[0].id,scheduled);
  assert.equal(after.items[0].status,'cancelled');
  assert.equal(after.unread,1);
});

test('rotation keeps state, revocation removes only the departing account and rejects stale actors',t=>{
  const {p,user,issue,submit,mutate,list}=fixture(t);
  const peer=issue('Bob','operator');
  const id=submit();
  mutate(follow(id));
  mutate(follow(submit(peer)),peer);
  const mine=list(),theirs=list(peer);
  const {token}=p.access.rotate(user.id,master,{confirmId:user.id,version:1});
  assert.deepEqual(list(p.access.authenticate('Bearer '+token)),mine);
  assert.throws(()=>p.transaction(()=>{
    p.access.revoke(user.id,master);
    throw Error('abort revocation');
  }),/abort revocation/);
  assert.deepEqual(list(),mine);
  p.access.revoke(user.id,master);
  assert.equal(canFollow(p,user,id),false);
  assert.throws(()=>list(),{status:403});
  assert.throws(()=>mutate(follow(id)),{status:403});
  assert.equal(p.sql('SELECT count(*) n FROM job_follows WHERE owner=?').get(user.id).n,0);
  assert.deepEqual(list(peer),theirs);
});

test('existing jobs survive installation, follows persist on restart, restored snapshots discard every follow',async t=>{
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const temp=process.env.TMPDIR?.startsWith(root+'/')?process.env.TMPDIR:root;
  const dir=mkdtempSync(join(temp,'follows-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'state.db');
  const env={SNAPSHOT_DIR:join(dir,'archive'),SNAPSHOT_KEY:randomBytes(32).toString('hex')};
  const legacy=new Pool({file,clock:()=>start});
  let old,prior,archive;
  try{
    old=new Access(legacy).job(master,task,'original').id;
  }finally{legacy.close();}
  const first=open(file);
  try{
    prepareFollows(first.pool);
    changeFollows(first.pool,master,follow(old));
    first.pool.action(old,'cancel');
    const newer=first.jobInputs.submit(master,task).id;
    changeFollows(first.pool,master,follow(newer));
    prior=followList(first.pool,master);
    assert.equal(prior.total,2);
    assert.equal(prior.unread,1);
  }finally{await close(first);}
  const second=open(file);
  try{
    assert.deepEqual(followList(second.pool,master),prior);
    archive=await snapshot(second.pool.db,env);
    changeFollows(second.pool,master,seen(stamp(prior.items[0])));
  }finally{await close(second);}
  const {output}=await recover(archive,join(dir,'restore'),env);
  const restored=open(output);
  try{
    const p=restored.pool;
    assert.deepEqual(followList(p,master),{now:start,limit:30,total:0,unread:0,items:[]});
    assert.equal(p.sql('SELECT count(*) n FROM jobs').get().n,2);
    assert.throws(()=>changeFollows(p,master,seen(stamp(prior.items[0]))),{status:409});
    assert.deepEqual(changeFollows(p,master,follow(old)),result('follow'));
    assert.notEqual(followList(p,master).items[0].revision,prior.items[0].revision);
  }finally{await close(restored);}
});
