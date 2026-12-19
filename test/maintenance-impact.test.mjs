import test from 'node:test';
import assert from 'node:assert/strict';
import {Pool} from '../lib/pool.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {Access,master} from '../lib/access.mjs';
import {Applications} from '../lib/apps.mjs';
import {Schedules} from '../lib/schedules.mjs';
import {prepareTrials,startTrials} from '../lib/trials.mjs';
import {trialVersion} from '../lib/trial-target.mjs';
import {maintenanceImpact} from '../lib/maintenance-impact.mjs';

const start=Date.UTC(2027,0,4,8,59,55);
const empty={queued:0,pending:0,schedules:0,pinned:0,covered:0,busy:0,uncovered:0};
const main={agent:'main'},role={agent:'editor',byRole:true};
const docs={name:'docs',enabled:true,eligible:true};
const ids=items=>items.map(item=>item.id);

function setup(t){
  let now=start;
  const p=new Pool({clock:()=>now,enabled:new Set('abcdef')});
  t.after(()=>p.close());
  const access=new Access(p),fleet=new Fleet(p),apps=new Applications(p,access),s=new Schedules(p,access);
  const beat=(id,{agents=['main'],skills=[docs],machine,...options}={})=>fleet.heartbeat({
    id,instance:'private-'+id,mock:false,tags:['web'],slots:8,cpu:10,memory:10,running:[],agents,...options,
    machine:{fingerprint:id.repeat(64),gateway:true,checkedAt:now,managed:true,ready:true,hostname:'private-host',
      skills:[docs],agents:agents.map(id=>({id,skills})),...machine}
  });
  const assign=(id,agent='main',patch={})=>fleet.agentSettings(id,agent,{roles:['editor'],paused:false,limit:null,...patch},'admin');
  const impact=(selected='a',nodes=p.nodes({now,readOnly:true}))=>maintenanceImpact(p,nodes,new Set(selected));
  const queue=(query=main,scope)=>p.create({prompt:'private-message',...query},null,false,scope).id;
  const schedule=(key,query=main,user=master)=>{
    const plan={limit:4,...query,name:'private-name',prompt:'private-plan',zone:'UTC',time:'09:00',days:[1,2,3,4,5,6,7]};
    return s.create(user,{...plan,confirm:true,expectedNextAt:s.preview(user,plan).slots[0]},key);
  };
  const submit=(id,nodes,query=main,approval=true,days=2)=>{
    const {token}=apps.issue({id,name:'private-app',days,capabilities:[
      {...query,id:'brief',nodes,description:'private-capability',approval}
    ]});
    return apps.submit(apps.authenticate('Bearer '+token),{capability:'brief',prompt:'private-job',requestId:'private-key'}).id;
  };
  return {p,fleet,access,s,apps,beat,assign,impact,queue,schedule,submit,advance:ms=>{now+=ms;}};
}

test('assess a joint drain and an already paused member without dispatching, approving or returning private details',t=>{
  const {p,beat,assign,impact,queue,submit,schedule}=setup(t);
  beat('a',{agents:['main','unique','desk']});
  beat('b',{agents:['main','unique','solo']});
  beat('c',{agents:['main','desk']});
  beat('d',{agents:['alternative','other']});
  assign('a');assign('c');assign('d','alternative');
  const running=queue({...main,pin:'c',desktop:true});
  assert.equal(p.claim('c').job.id,running);
  p.action('b','pause');
  const pinned=queue({agent:'absent',pin:'b'}),unique=queue({agent:'unique'});
  const shared=queue({...role,tag:'web',skill:'docs',desktop:true});
  const locked=queue({agent:'desk',desktop:true});
  const pending=submit('private-client',['b','c']);
  const plan=schedule('daily',{agent:'solo'});
  queue({...main,pin:'c'});
  queue({...role,tag:'wrong'});
  queue({...main,skill:'missing'});
  queue({agent:'other'});
  submit('private-external',['c']);
  schedule('else',{agent:'other'});
  const changes=()=>p.sql('SELECT total_changes() n').get().n;
  const count=changes();
  p.db.exec('PRAGMA query_only=ON');
  const r=impact('ab');
  assert.deepEqual(r,impact('ba',p.nodes({readOnly:true}).reverse()));
  assert.deepEqual(r.summary,{queued:4,pending:1,schedules:1,pinned:1,uncovered:2,covered:2,busy:1});
  assert.deepEqual(r.items.map(x=>[x.id,x.kind,x.status,x.alternatives,x.candidate]),[
    [pinned,'queued','pinned',0,null],[unique,'queued','uncovered',0,null],
    [plan.id,'schedule','uncovered',0,null],[locked,'queued','busy',1,null],
    [shared,'queued','covered',2,'d'],[pending,'pending','covered',1,'c']
  ]);
  assert.deepEqual(r.items[4],{id:shared,kind:'queued',...role,tag:'web',pin:'',skill:'docs',desktop:true,
    nextAt:null,status:'covered',alternatives:2,candidate:'d'});
  assert.equal(r.items[2].nextAt,plan.nextAt);
  assert.match(r.revision,/^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(r),/private-|hostname|fingerprint|lease|prompt|owner/);
  assert.equal(p.get(pending).status,'pending');
  assert.equal(p.get(running).status,'running');
  assert.equal(changes(),count);
  // Simultaneously selected nodes cannot be each other's fallback.
  assert.equal(impact('b').items.find(x=>x.id===unique).candidate,'a');
  assert.deepEqual(impact('').summary,empty);
});

test('qualified alternates include saturated agents and hosts, excluding offline, maintenance, policy and skill failures',t=>{
  const {p,fleet,beat,assign,impact,queue,advance}=setup(t);
  for(const id of 'abcdef'){beat(id);assign(id);}
  p.action('c','pause');
  fleet.submit({nodes:['d'],kind:'probe'},{id:'admin',role:'admin'});
  beat('e',{delivery:{pending:1,expired:0,oldestAt:start,fault:true,blocked:false}});
  beat('f',{machine:{gateway:false}});
  queue({...main,pin:'b'});
  const active=p.claim('b').job;
  assign('b','main',{limit:1});
  const query={...role,skill:'docs',tag:'web'};
  const id=queue(query);
  const check=(status,alternatives,candidate=null)=>{
    const {items}=impact();
    assert.deepEqual(items.map(i=>[i.id,i.status,i.alternatives,i.candidate]),[[id,status,alternatives,candidate]]);
  };
  check('busy',1);
  assign('b','main',{paused:true});
  check('uncovered',0);
  assign('b');
  p.capacity('b',1);
  check('busy',1);
  p.capacity('b',2);
  check('covered',1,'b');
  beat('b',{skills:[{...docs,eligible:null}]});
  check('uncovered',0);
  beat('b',{agents:[]});
  check('uncovered',0);
  beat('b',{tags:[]});
  check('uncovered',0);
  beat('b');
  fleet.settings('b',{group:'dev'});
  fleet.policy({name:'dev',allowedAgents:[]},'admin');
  check('uncovered',0);
  fleet.policy({name:'dev'},'admin');
  advance(20_001);
  beat('a');
  check('uncovered',0);
  beat('b');
  check('covered',1,'b');
  p.finish({id:'b',jobId:active.id,lease:active.lease,ok:true,output:'private-output'});
  p.action('a','pause');
  check('covered',1,'b');
  // Eligibility of selected nodes still matters. They cannot lose work
  // they were not allowed or able to take in the first place.
  assign('a','main',{paused:true});
  assert.deepEqual(impact().summary,empty);
  assign('a');
  beat('a',{machine:{checkedAt:start-90_000}});
  assert.deepEqual(impact().summary,empty);
  beat('a');
  const {job}=p.claim('b');
  assert.equal(job.id,id);
  assert.equal(job.agent,'main');
  assert.deepEqual(impact().summary,empty);
});

test('employee assignments and active plans use current identity, original task department and exact connector allowlists',t=>{
  const {p,fleet,access,beat,assign,impact,queue,schedule,submit}=setup(t);
  for(const id of 'abc'){
    beat(id);
    assign(id);
    fleet.settings(id,{department:id==='c'?'other':'sales'});
  }
  access.issue({id:'private-user',role:'employee',department:'sales',agents:['main'],roles:['editor']},master);
  const employee=access.identity('private-user');
  const job=access.job(employee,{...role,prompt:'private-job'}).id;
  const plan=schedule('staff',role,employee);
  const bridge=queue(main,{owner:'integration:private-integration',allowed:['a','c']});
  queue(main,{owner:'integration:elsewhere',allowed:['b']});
  queue(main,{owner:'integration:empty',allowed:[]});
  const pending=submit('private-app',['a']);
  const r=impact();
  assert.deepEqual(r.summary,{...empty,queued:2,pending:1,schedules:1,covered:3,uncovered:1});
  const item=id=>r.items.find(item=>item.id===id);
  assert.equal(item(job).candidate,'b');
  assert.equal(item(plan.id).candidate,'b');
  assert.equal(item(bridge).candidate,'c');
  assert.equal(item(pending).status,'uncovered');
  assert.doesNotMatch(JSON.stringify(r),/sales|private-/);
  assert.deepEqual(ids(impact('c').items),[bridge]);
  assert.equal(impact('ab').summary.uncovered,4);
  // Simulate a queue left over from an older controller after a grant change.
  p.sql("UPDATE employee_scopes SET roles='[]'").run();
  const stale=impact();
  assert.equal(stale.summary.schedules,0);
  assert.deepEqual(ids(stale.items),[pending,bridge]);
  p.sql('UPDATE employee_scopes SET roles=?').run(JSON.stringify(['editor']));
  p.sql("UPDATE members SET department='other'").run();
  assert.deepEqual(ids(impact().items),[pending,bridge]);
  const moved=impact('c');
  assert.deepEqual(ids(moved.items),[plan.id,bridge]);
  p.sql('UPDATE members SET token=NULL').run();
  assert.deepEqual(ids(impact('c').items),[bridge]);
});

test('app, trial and scheduled wait deadlines are respected without changing persisted requests',t=>{
  const {p,beat,impact,submit,schedule,s,advance}=setup(t);
  prepareTrials(p);
  beat('a');
  const plan=schedule('final',{...main,pin:'a',limit:1});
  advance(5000);s.tick();
  assert.equal(s.detail(master,plan.id).status,'finished');
  const target={node:'a',agent:'main',version:trialVersion(p.nodes()[0],'main')};
  const trial=startTrials(p,master,{targets:[target],confirm:true},'private-test').items[0].jobId;
  const pending=submit('private-review',['a']),queued=submit('private-queue',['a'],main,false);
  assert.deepEqual(impact().summary,{...empty,queued:3,pending:1,pinned:2,uncovered:2});
  advance(600_000-1);beat('a');
  assert.equal(impact().summary.pinned,2);
  advance(1);
  assert.equal(impact().summary.pinned,1);
  advance(1_200_000);beat('a');
  assert.equal(impact().summary.pinned,0);
  assert.equal(impact().summary.pending,1);
  advance(1_800_000);beat('a');
  assert.deepEqual(ids(impact().items),[queued]);
  advance(86400000-3600000);beat('a');
  assert.deepEqual(impact().summary,empty);
  for(const id of [trial,queued,s.detail(master,plan.id).runs[0].jobId])assert.equal(p.get(id).status,'queued');
  assert.equal(p.get(pending).status,'pending');
  // Actual claim expires these records before checking for work.
  assert.equal(p.claim('a').job,null);
  for(const id of [trial,queued,pending])assert.equal(p.get(id).status,'cancelled');
});

test('retry eligibility and short prior-node avoidance agree with claim, and a held retry is never advertised',t=>{
  const {p,beat,impact,queue,advance}=setup(t);
  beat('a',{cpu:80});
  beat('b',{cpu:5});
  beat('c',{cpu:40});
  const id=queue({...main,maxAttempts:2},{owner:'integration:private-app',allowed:['a','b','c']});
  const {job}=p.claim('b');
  assert.equal(job.id,id);
  p.finish({id:'b',jobId:id,lease:job.lease,ok:false,output:'private-failure'});
  assert.equal(impact().items[0].candidate,'c');
  assert.equal(p.claim('b').job,null);
  advance(4500);
  assert.equal(impact().items[0].candidate,'b');
  p.sql('INSERT INTO integration_holds(job) VALUES(?)').run(id);
  assert.deepEqual(impact().summary,empty);
  assert.equal(p.claim('a').job,null);
  assert.equal(p.get(id).status,'review');
});

test('revision covers actual spare and ready sets and plan revisions, not load or heartbeat churn',t=>{
  const {p,beat,impact,queue,s,schedule,advance}=setup(t);
  for(const id of 'abcd')beat(id);
  p.action('d','pause');
  queue();
  const plan=schedule('cycle');
  const first=impact();
  assert.equal(first.items[0].candidate,'b');
  advance(1_000);beat('b',{cpu:95});
  assert.equal(impact().items[0].candidate,'c');
  assert.equal(impact().revision,first.revision);
  p.action('d','resume');
  p.action('b','pause');
  const swapped=impact();
  assert.deepEqual(swapped.summary,first.summary);
  assert.equal(swapped.items[0].alternatives,2);
  assert.notEqual(swapped.revision,first.revision);
  const paused=s.change(master,plan.id,'pause',{revision:plan.revision});
  assert.equal(impact().summary.schedules,0);
  s.change(master,plan.id,'resume',{revision:paused.revision,confirm:true,expectedNextAt:paused.slots[0]});
  const revised=impact();
  assert.deepEqual(revised.items,swapped.items);
  assert.notEqual(revised.revision,swapped.revision);
  // Busy alternatives still count. A different set of ready alternatives
  // requires confirmation even if some other node can still take the job.
  const limited=queue({...main,pin:'d',priority:9});
  assert.equal(p.claim('d').job.id,limited);
  p.capacity('d',1);
  const changes=impact();
  assert.deepEqual(changes.items,revised.items);
  assert.notEqual(changes.revision,revised.revision);
});

test('all outstanding items contribute even past the history and detail limits, with the most critical listed first',t=>{
  const {p,beat,impact,queue,submit,schedule,advance}=setup(t);
  beat('a',{agents:['main','only']});
  beat('b');
  const jobs=p.transaction(()=>Array.from({length:1220},()=>queue()));
  advance(1);
  const extra=queue();
  const pending=submit('private-pending',['a']);
  const scheduleId=schedule('pinned',{...main,pin:'a'}).id;
  const solo=queue({agent:'only'});
  const latePin=queue({...main,pin:'a'});
  const a=impact();
  assert.deepEqual(a.summary,{...empty,queued:1223,pending:1,schedules:1,pinned:2,uncovered:2,covered:1221});
  assert.equal(a.items.length,100);
  assert.deepEqual(ids(a.items.slice(0,4)),[latePin,scheduleId,solo,pending]);
  assert.deepEqual(ids(a.items.slice(4)),jobs.sort().slice(0,96));
  p.action(extra,'cancel');
  queue();
  const b=impact();
  assert.deepEqual(b.summary,a.summary);
  assert.deepEqual(b.items,a.items);
  assert.notEqual(b.revision,a.revision);
});

test('an isolated Pool can inspect actual direct claims without requiring optional modules',t=>{
  const p=new Pool({clock:()=>start});
  t.after(()=>p.close());
  for(const id of ['a','b'])p.heartbeat({id,agents:['main'],tags:[],cpu:0,memory:0,slots:1,running:[],mock:false});
  const {id}=p.create({...main,prompt:'private-job'});
  const inspect=()=>maintenanceImpact(p,p.nodes({readOnly:true}),new Set(['a']));
  assert.deepEqual(inspect().summary,{...empty,queued:1,covered:1});
  p.action('a','pause');
  assert.equal(inspect().items[0].candidate,'b');
  assert.equal(p.claim('b').job.id,id);
  assert.deepEqual(inspect().summary,empty);
});

test('a busy selected machine is still relevant to future work even while all its positions and desktop are held',t=>{
  const {p,beat,assign,impact,queue}=setup(t);
  for(const id of 'ab'){beat(id,{slots:1});assign(id,'main',{limit:1});}
  const desktop={...role,desktop:true};
  queue({...desktop,pin:'a'});
  const {job}=p.claim('a');
  const next=queue(desktop);
  const current=impact();
  assert.deepEqual(current.summary,{...empty,queued:1,covered:1});
  assert.equal(current.items[0].id,next);
  assert.equal(current.items[0].candidate,'b');
  p.action('a','pause');
  assert.deepEqual(impact(),current);
  assert.equal(p.get(job.id).status,'running');
  assert.equal(p.claim('b').job.id,next);
});

test('operators see only their own schedules while hidden plans count in totals, revision and restricted before the detail cap',t=>{
  const {p,s,beat,schedule,queue,access,impact}=setup(t);
  beat('a');beat('b');
  for(const id of ['Alice','Bob'])access.issue({id,role:'operator'},master);
  const alice=access.identity('Alice'),bob=access.identity('Bob');
  const pinned={...main,pin:'a'};
  const mine=schedule('my-plan',pinned,alice);
  const other=schedule('peer-plan',pinned,bob);
  const admin=schedule('admin-plan',pinned);
  schedule('out-of-scope',{...main,pin:'b'},bob);
  for(let i=0;i<110;i++)queue();
  const inspect=user=>maintenanceImpact(p,p.nodes({readOnly:true}),new Set(['a']),user);
  const all=inspect(master),r=inspect(alice);
  assert.deepEqual(all,impact());
  assert.equal(all.restricted,0);
  assert.equal(r.restricted,2);
  assert.deepEqual(r.summary,all.summary);
  assert.equal(r.summary.schedules,3);
  assert.equal(r.summary.pinned,3);
  assert.equal(r.items.length,100);
  assert.deepEqual(ids(r.items.filter(i=>i.kind==='schedule')),[mine.id]);
  for(const secret of [other.id,admin.id,'Bob','private-plan'])assert.ok(!JSON.stringify(r).includes(secret));
  assert.deepEqual(ids(inspect(bob).items.filter(i=>i.kind==='schedule')),[other.id]);
  const paused=s.change(bob,other.id,'pause',{revision:other.revision});
  assert.equal(inspect(alice).restricted,1);
  s.change(bob,other.id,'resume',{revision:paused.revision,confirm:true,expectedNextAt:paused.slots[0]});
  const revised=inspect(alice);
  assert.deepEqual(revised.items,r.items);
  assert.deepEqual(revised.summary,r.summary);
  assert.notEqual(revised.revision,r.revision);
});
