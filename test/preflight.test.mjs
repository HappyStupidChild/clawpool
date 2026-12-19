import test from 'node:test';
import assert from 'node:assert/strict';
import {checkRoute,Pool} from '../lib/pool.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {inspectDispatch} from '../lib/preflight.mjs';

const start=Date.UTC(2026,11,1);
const docs={name:'docs',enabled:true,eligible:true};
const person=(id,skills=[docs])=>({id,skills,model:'private-model'});
const writer={agent:'writer',byRole:true};
const main={agent:'main'};
const ids=items=>items.map(item=>item.id);

function setup(t,registered='a'){
  let now=start;
  const p=new Pool({clock:()=>now,enabled:new Set(registered)});
  t.after(()=>p.close());
  const f=new Fleet(p);
  const beat=(id='a',{agents=['main'],roster=agents.map(id=>person(id)),machine,...other}={})=>f.heartbeat({
    id,instance:'unit-'+id,tags:['web'],agents,slots:8,cpu:20,memory:20,running:[],mock:false,...other,
    machine:{fingerprint:id.repeat(64),hostname:'private-host',error:'private-log',version:'private-version',
      ready:true,gateway:true,managed:true,agents:roster,skills:[docs],checkedAt:now,...machine}
  });
  const role=(id,agent,limit=null,paused=false)=>f.agentSettings(id,agent,{paused,limit,roles:['writer']},'admin');
  const inspect=(j=main,scope)=>inspectDispatch(p,checkRoute(j),scope);
  const send=(j=main,scope)=>p.create({...j,prompt:'private-command'},null,false,scope).id;
  const run=(node,j=main)=>{
    const id=send({...j,pin:node}),{job}=p.claim(node);
    assert.equal(job?.id,id);
    return job;
  };
  const finish=(id,job)=>p.finish({id,jobId:job.id,lease:job.lease,ok:true,output:'private-result'});
  return {p,f,beat,role,inspect,send,run,finish,advance:ms=>{now+=ms;}};
}

test('manual dispatch and preview validate identical fields, keeping scope restrictions on creation',t=>{
  const {p}=setup(t);
  assert.deepEqual(checkRoute({...main,prompt:'private-command',extra:true}),
    {agent:'main',byRole:false,tag:'',pin:'',skill:'',desktop:false});
  for(const patch of [{agent:0},{tag:'a/b'},{pin:'x'.repeat(65)},{byRole:1},{skill:'a..b'},{skill:false},{desktop:0}]){
    const q={...main,...patch};
    assert.throws(()=>checkRoute(q),{status:400});
    assert.throws(()=>p.create({...q,prompt:'private-command'}),{status:400});
  }
  assert.throws(()=>p.create({...writer,prompt:'x'},null,true),{status:400});
  assert.throws(()=>p.create({...writer,prompt:'x'},null,false,{department:'sales'}),{status:400});
});

test('snapshot is read-only even with queued work and expired leases, and contains no payloads or unrelated agents',t=>{
  const {p,f,beat,inspect,send,run,advance}=setup(t);
  beat('a',{agents:['main','private-peer']});
  f.settings('a',{name:'测试机'});
  const running=run('a'),queued=send();
  advance(46_000);
  const changes=()=>p.sql('SELECT total_changes() changes').get().changes;
  const count=changes();
  p.db.exec('PRAGMA query_only=ON');
  const state=inspect();
  assert.deepEqual(inspect(),state);
  assert.equal(state.now,start+46_000);
  assert.equal(changes(),count);
  assert.equal(p.get(running.id).status,'running');
  assert.equal(p.get(queued).status,'queued');
  assert.equal(state.availability,'unavailable');
  assert.match(state.reason,/离线/);
  const [n]=state.options;
  assert.equal(n.name,'测试机');
  assert.equal(n.active,1);
  assert.equal(n.agents[0].active,1);
  assert.deepEqual(ids(n.agents),['main']);
  assert.doesNotMatch(JSON.stringify(state),/private-|fingerprint|lease|requestKey|hostname|instance|model|error/);
  assert.ok(n.action);
  assert.equal(n.candidate,null);
  assert.equal(n.preferred,false);
  assert.equal(n.freeSlots,0);
});

test('device registration, exact allowed list, department and pin intersect without leaking retired nodes',t=>{
  const {p,f,beat,inspect,send}=setup(t,'abcd');
  for(const id of ['a','b','c','e']){
    beat(id);
    f.settings(id,{department:id==='b'?'HR':'sales',name:id==='e'?'private-retired':id});
  }
  assert.deepEqual(ids(inspect().options),['a','b','c','d']);
  const scope={allowed:['b','c','d','e'],department:'sales'};
  const report=inspect(main,scope);
  assert.deepEqual(ids(report.options),['c']);
  assert.equal(report.summary.preferred,1);
  for(const snapshot of [
    inspect(main,{allowed:[]}),inspect({...main,pin:'a'},scope),inspect({...main,pin:'b'},scope),
    inspect({...main,pin:'d'},scope),inspect({...main,pin:'e'},scope),inspect(main,{department:'missing'})
  ]){
    assert.deepEqual(snapshot.options,[]);
    assert.deepEqual(snapshot.summary,{total:0,ready:0,busy:0,unavailable:0,freeSlots:0,preferred:0});
    assert.equal(snapshot.availability,'unavailable');
  }
  const unknown=inspect(main,{allowed:['d','e','missing']});
  assert.deepEqual(ids(unknown.options),['d','e','missing']);
  assert.match(unknown.options[0].reason,/首次心跳/);
  assert.match(unknown.options[1].reason,/未登记/);
  assert.ok(unknown.options.every(n=>!n.agents.length && n.slots===0 && n.active===0));
  assert.doesNotMatch(JSON.stringify(unknown),/private-retired/);
  assert.match(inspect({...main,pin:'unknown'}).reason,/未登记/);
  const id=send(main,{...scope,owner:'app:test'});
  for(const node of ['a','b','d','e'])assert.equal(p.claim(node).job,null);
  assert.equal(p.claim('c').job.id,id);
});

test('actual Worker selection respects pinned nodes, tags, load ties and the 4500 ms preference window',t=>{
  const {p,beat,inspect,send,finish,advance}=setup(t,'abcd');
  beat('a',{cpu:90,memory:60});
  beat('c',{cpu:0,memory:0,tags:[]});
  beat('b');
  beat('d');
  const query={...main,tag:'web'};
  const r=inspect(query);
  assert.deepEqual(r.summary,{total:4,ready:3,busy:0,unavailable:1,freeSlots:24,preferred:2});
  assert.deepEqual(ids(r.options),['b','d','a','c']);
  assert.deepEqual(r.options.map(x=>x.preferred),[true,true,false,false]);
  assert.match(r.options[3].reason,/标签/);
  for(const node of ['b','d']){
    const id=send(query);
    assert.equal(p.claim('c').job,null);
    assert.equal(p.claim('a').job,null);
    const {job}=p.claim(node);
    assert.equal(job.id,id);
    const active=inspect(query);
    assert.equal(active.summary.preferred,1);
    assert.equal(active.summary.freeSlots,23);
    assert.equal(active.options[0].id,node==='b'?'d':'b');
    finish(node,job);
  }
  const id=send(query);
  advance(4499);
  assert.equal(p.claim('a').job,null);
  advance(1);
  assert.equal(p.claim('a').job.id,id);
  const pinned={...query,pin:'a'};
  assert.equal(inspect(pinned).options[0].preferred,true);
  const pinnedId=send(pinned);
  assert.equal(p.claim('a').job.id,pinnedId);
});

test('role capacity uses only relevant agents, effective limits, shared slots and actual dispatch history',t=>{
  const {beat,role,inspect,run,finish,p}=setup(t);
  beat('a',{agents:['writer','x','main','y'],slots:4});
  role('a','x',2);
  role('a','y',3);
  assert.equal(inspect({agent:'writer'}).options[0].candidate,'writer');
  const check=(candidate,free,perAgent)=>{
    const {options:[n],summary}=inspect(writer);
    assert.equal(n.candidate,candidate);
    assert.equal(n.freeSlots,free);
    assert.equal(summary.freeSlots,free);
    assert.equal(summary.ready,+!!free);
    assert.equal(summary.busy,+!free);
    assert.equal(n.preferred,!!free);
    assert.deepEqual(n.agents.map(a=>[a.id,a.active,a.limit,a.freeSlots]),perAgent);
    if(free){
      assert.equal(n.action,'');
      const job=run('a',writer);
      assert.equal(job.agent,candidate);
      return job;
    }
  };
  const first=check('x',4,[['x',0,2,2],['y',0,3,3]]);
  finish('a',first);
  // A tie on occupancy is won by the least recently dispatched agent.
  check('y',4,[['x',0,2,2],['y',0,3,3]]);
  check('x',3,[['x',0,2,2],['y',1,3,2]]);
  check('y',2,[['x',1,2,1],['y',1,3,2]]);
  check('x',1,[['x',1,2,1],['y',2,3,1]]);
  check(null,0,[['x',2,2,0],['y',2,3,0]]);
  assert.match(inspect(writer).reason,/设备并发/);
  p.create({...writer,prompt:'other'});
  assert.equal(p.claim('a').job,null);
});

test('one desktop per node, including locks held by unrelated agents, and correct sharing of throttled capacity',t=>{
  const {p,f,beat,role,inspect,run,finish}=setup(t,'abc');
  for(const id of 'abc'){
    beat(id,{agents:['x','y','main'],slots:12,memory:90});
    role(id,'x');
    role(id,'y');
    p.capacity(id,10);
    f.settings(id,{group:'web'});
  }
  f.policy({name:'*',maxSlots:9,autoThrottle:true},'admin');
  f.policy({name:'web',maxSlots:8},'admin');
  const desktop={...writer,desktop:true};
  const lock=run('a',{...main,desktop:true});
  run('b');
  run('c');
  const report=inspect(desktop);
  assert.deepEqual(report.summary,{total:3,ready:2,busy:1,unavailable:0,freeSlots:2,preferred:2});
  assert.deepEqual(ids(report.options),['b','c','a']);
  assert.ok(report.options.every(n=>n.slots===4 && n.active===1 && n.agents.every(a=>a.limit===4)));
  assert.ok(report.options[0].agents.every(a=>a.freeSlots===1));
  const locked=report.options[2];
  assert.match(locked.reason,/桌面/);
  assert.ok(locked.agents.every(a=>a.availability==='busy' && !a.freeSlots));
  assert.equal(inspect(writer).summary.freeSlots,9);
  const {id}=p.create({...desktop,pin:'a',prompt:'other'});
  assert.equal(p.claim('a').job,null);
  finish('a',lock);
  assert.equal(inspect(desktop).summary.freeSlots,3);
  assert.equal(p.claim('a').job.id,id);
});

test('local Worker authorizations, paused policies, per-device, global and group scopes block dispatch distinctly',t=>{
  const {p,f,beat,role,inspect,send}=setup(t);
  beat('a',{agents:['x','main'],roster:[person('x'),person('main'),person('locked')]});
  role('a','x');
  const id=send(writer);
  const denied=(q,pattern)=>{
    const snapshot=inspect(q);
    const [n]=snapshot.options;
    assert.equal(snapshot.availability,'unavailable');
    assert.equal(snapshot.summary.freeSlots,0);
    assert.match(n.reason,pattern);
    assert.ok(n.action);
    assert.ok(n.agents.every(a=>a.freeSlots===0 && a.action && a.availability==='unavailable'));
    assert.equal(n.candidate,null);
    assert.equal(p.claim('a').job,null);
  };
  role('a','x',1,true);
  denied({agent:'locked'},/Worker 未授权/);
  denied(writer,/暂停/);
  role('a','x');
  f.settings('a',{group:'sales',allowedAgents:[]});
  denied(writer,/设备授权/);
  f.settings('a',{group:'sales'});
  f.policy({name:'sales',allowedAgents:['main']},'admin');
  denied(writer,/资源池/);
  f.policy({name:'*',allowedAgents:[]},'admin');
  denied(writer,/全局/);
  assert.deepEqual(inspect({agent:'missing'}).options[0].agents,[]);
  assert.deepEqual(inspect({agent:'x',byRole:true}).options[0].agents,[]);
  f.policy({name:'*'},'admin');
  f.policy({name:'sales'},'admin');
  assert.equal(inspect(writer).options[0].candidate,'x');
  assert.equal(p.claim('a').job.id,id);
});

test('independent skill evidence determines eligibility and distinguishes unavailable from busy',t=>{
  const {p,beat,role,inspect,send,finish}=setup(t);
  const target={...writer,skill:'docs'};
  const agents=['main','x','y','z','k'];
  const heartbeat=skills=>beat('a',{agents,roster:[
    person('main',null),person('x',[]),person('y',[{...docs,enabled:false}]),
    person('z',[{...docs,eligible:null}]),person('k',skills)
  ]});
  heartbeat([{...docs,eligible:false}]);
  for(const id of agents)role('a',id,1);
  const first=send(target);
  const blocked=inspect(target);
  assert.equal(blocked.availability,'unavailable');
  const reasons=[/尚未核实/,/缺少/,/未启用/,/尚未就绪/,/尚未就绪/];
  blocked.options[0].agents.forEach((a,i)=>assert.match(a.reason,reasons[i]));
  assert.equal(p.claim('a').job,null);
  heartbeat([docs]);
  const report=inspect(target);
  assert.equal(report.summary.freeSlots,1);
  assert.equal(report.options[0].candidate,'k');
  assert.ok(report.options[0].agents.every(a=>a.id==='k'?!a.action:!!a.action));
  const {job}=p.claim('a');
  assert.equal(job.id,first);
  assert.equal(job.agent,'k');
  const second=send(target);
  const full=inspect(target);
  assert.equal(full.availability,'busy');
  assert.match(full.reason,/智能体并发/);
  assert.equal(full.summary.freeSlots,0);
  assert.equal(full.options[0].agents.filter(a=>a.availability==='busy').length,1);
  assert.equal(p.claim('a').job,null);
  role('a','k',1,true);
  assert.equal(inspect(target).availability,'unavailable');
  role('a','k',1);
  finish('a',job);
  assert.equal(p.claim('a').job.id,second);
});

test('freshness cutoff, Gateway health, blocked delivery, maintenance and pause stop claim and preview together',t=>{
  const {p,f,beat,inspect,send,advance}=setup(t);
  const id=send();
  const denied=pattern=>{
    const {availability,reason,options:[n]}=inspect();
    assert.equal(availability,'unavailable');
    assert.match(reason,pattern);
    assert.equal(n.agents[0].availability,'unavailable');
    assert.equal(n.freeSlots,0);
    assert.ok(n.action);
    assert.equal(p.claim('a').job,null);
  };
  beat('a',{machine:{checkedAt:start-89_999}});
  assert.equal(inspect().availability,'ready');
  advance(1);
  denied(/探测已过期/);
  beat('a',{machine:{gateway:false}});
  denied(/Gateway/);
  beat('a',{machine:{ready:false}});
  denied(/OpenClaw 未就绪/);
  const delivery={pending:1,oldestAt:start,expired:0,fault:false,blocked:true};
  beat('a',{delivery});
  denied(/回传阻塞/);
  beat('a',{delivery:{...delivery,blocked:false,fault:true}});
  denied(/回传异常/);
  beat('a',{machine:{power:{pendingPower:'power.shutdown'}}});
  denied(/维护/);
  beat();
  const admin={id:'admin',role:'admin'};
  const {ids:[operation]}=f.submit({nodes:['a'],kind:'probe'},admin);
  denied(/维护/);
  f.decide(operation,'cancel',admin);
  p.action('a','pause');
  denied(/暂停/);
  p.action('a','resume');
  advance(20_000);
  assert.equal(inspect().availability,'ready');
  advance(1);
  denied(/心跳已过期/);
  beat('a',{delivery:{...delivery,blocked:false}});
  assert.equal(inspect().availability,'ready');
  assert.equal(p.claim('a').job.id,id);
});

test('repeated Worker roster and skills follow the scheduler without double counting a single agent',t=>{
  const {p,beat,role,inspect,send}=setup(t);
  const q={...writer,skill:'docs'};
  const roster=[person('x',[]),person('x',[docs]),person('y',[{...docs,eligible:false},docs]),person('y',[])];
  beat('a',{agents:['x','x','y','y'],roster});
  role('a','x',1);
  role('a','y',2);
  const report=inspect(q);
  assert.deepEqual(report.summary,{total:1,ready:1,busy:0,unavailable:0,freeSlots:2,preferred:1});
  assert.deepEqual(ids(report.options[0].agents),['x','y']);
  assert.equal(report.options[0].candidate,'y');
  assert.equal(report.options[0].agents[0].availability,'unavailable');
  assert.ok(report.options[0].agents[0].action);
  for(let left=2;left;left--){
    assert.equal(inspect(q).summary.freeSlots,left);
    send(q);
    assert.equal(p.claim('a').job.agent,'y');
  }
  send(q);
  assert.equal(inspect(q).availability,'busy');
  assert.equal(p.claim('a').job,null);
});

test('bare Pool and legacy reports keep direct dispatch and count active work when no machine roster exists',t=>{
  const p=new Pool({clock:()=>start});
  t.after(()=>p.close());
  const heartbeat={id:'a',agents:['main'],tags:[],slots:4,cpu:88,memory:9,mock:false,running:[]};
  p.heartbeat(heartbeat);
  p.create({...main,prompt:'legacy'});
  assert.equal(p.claim('a').job.agent,'main');
  const [n]=inspectDispatch(p,main).options;
  assert.equal(n.agents[0].active,1);
  assert.equal(n.freeSlots,3);
  assert.equal(n.candidate,'main');
  assert.equal(inspectDispatch(p,writer).availability,'unavailable');
  assert.equal(inspectDispatch(p,{...main,skill:'docs'}).availability,'unavailable');
  const f=new Fleet(p);
  f.heartbeat(heartbeat);
  assert.match(inspectDispatch(p,main).reason,/未上报 OpenClaw/);
  p.create({...main,prompt:'legacy'});
  assert.equal(p.claim('a').job,null);
});

test('a restored device needs a new heartbeat before its old roster, name or available slots can be shown',t=>{
  const {p,f,beat,inspect}=setup(t);
  beat('a',{agents:['main','old-agent']});
  f.settings('a',{name:'old-identification',department:'sales'});
  p.db.exec(`UPDATE nodes SET lastSeen=0,paused=1;
    UPDATE inventory SET fingerprint=NULL,instance=NULL,machine=NULL,remoteId=NULL;`);
  for(const report of [inspect(),inspect({agent:'old-agent'},{allowed:['a']}),inspect(main,{department:'sales'})]){
    const [n]=report.options;
    assert.match(n.reason,/首次心跳/);
    assert.deepEqual(n.agents,[]);
    assert.equal(n.slots,0);
    assert.equal(n.freeSlots,0);
    assert.equal(n.name,'');
    assert.doesNotMatch(JSON.stringify(report),/old-agent|old-identification/);
  }
  beat('a',{slots:3});
  assert.match(inspect().reason,/暂停/);
  p.action('a','resume');
  assert.equal(inspect().summary.freeSlots,3);
  assert.equal(inspect({agent:'old-agent'}).availability,'unavailable');
});

test('the snapshot timestamp controls freshness for every Mac at the 90 second boundary',t=>{
  const {p,beat,advance}=setup(t,'ab');
  for(const id of ['a','b'])beat(id,{machine:{checkedAt:start-89999}});
  advance(1);
  const state=now=>p.nodes({now,readOnly:true}).map(n=>n.ready);
  assert.deepEqual(state(start),[true,true]);
  assert.deepEqual(state(start+1),[false,false]);
});
