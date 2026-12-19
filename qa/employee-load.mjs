// One shared role, three isolated departments, synthetic heartbeats and no model calls.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {master} from '../lib/access.mjs';
import {previewDispatch} from '../lib/dispatch-preview.mjs';
import {employeeScope} from '../lib/employee-scopes.mjs';
import {createPoolServer} from '../lib/http.mjs';

const token=()=>randomBytes(32).toString('base64url');
const workers=Object.fromEntries(Array.from({length:30},(_,i)=>['mini-'+i,token()]));
const agents=Array.from({length:20},(_,i)=>'writer-'+i);
const departments=['运营部','内容部','研究部'];
let now=Date.parse('2027-01-01T00:00:00Z');
const {pool,fleet,server}=createPoolServer({admin:token(),workers,clock:()=>now,recoveryEnv:{},accountingEnv:{}});
try{
  const access=pool.access;
  const users=departments.map((department,i)=>{
    const id='author-'+i;
    access.issue({id,role:'employee',department,roles:['brief']},master);
    return access.identity(id);
  });
  const nodes=Object.keys(workers);
  for(const [index,id] of nodes.entries()){
    fleet.heartbeat({id,instance:id,mock:false,tags:[],slots:5,cpu:10,memory:20,running:[],agents,
      machine:{gateway:true,ready:true,fingerprint:createHash('sha256').update(id).digest('hex'),
        checkedAt:now,agents:agents.map(id=>({id})),skills:[]}});
    fleet.settings(id,{department:departments[index%3]});
    for(const a of agents)fleet.agentSettings(id,a,{paused:false,limit:1,roles:['brief']},master.id);
  }
  const role={agent:'brief',byRole:true};
  const preview=body=>previewDispatch(pool,master,body);
  const personal=user=>preview({...role,employeeId:user.id});
  const all=preview(role);
  assert.deepEqual(all.summary,{total:30,ready:30,busy:0,unavailable:0,preferred:30,freeSlots:150});
  assert.equal(all.options.reduce((n,item)=>n+item.agents.length,0),600);
  assert.equal(preview({...role,desktop:true}).summary.freeSlots,30);
  const allowed=nodes.slice(0,6);
  const draft={...role,nodes:allowed};
  assert.equal(preview(draft).summary.freeSlots,30);
  pool.apps.issue({id:'test-suite',name:'Synthetic app',capabilities:[
    {...draft,id:'make-brief',description:'Local fixture'}
  ]});
  const grant={appId:'test-suite',capability:'make-brief'};
  assert.deepEqual(preview(grant).options,preview(draft).options);
  for(const user of users){
    const scope=personal(user);
    assert.equal(scope.summary.freeSlots,50);
    assert.equal(scope.summary.total,10);
    for(const n of scope.options)assert.equal(departments[nodes.indexOf(n.id)%3],user.department);
  }
  const status=(user,expected)=>{
    const state={nodes:pool.nodes()};
    access.scopeJobs(user,state);
    assert.deepEqual(state.nodes,[]);
    assert.deepEqual(state.employeeTargets,[{agent:'brief',byRole:true,status:expected}]);
    assert.ok(state.jobs.every(j=>j.agent==='brief'&&j.byRole&&!j.node&&!j.assignedAgent));
    return state.counts;
  };
  for(const user of users){
    status(user,'ready');
    for(let i=0;i<100;i++)access.job(user,{agent:'brief',byRole:true,prompt:user.department},'repeat-'+i);
  }
  const wave=ids=>{
    now+=5000;
    const leases=[];
    for(const id of ids){
      const active=new Set();
      const target={...role,pin:id};
      for(let i=0;i<5;i++){
        const [prediction]=preview(target).options;
        assert.equal(prediction.freeSlots,5-i);
        const {job}=pool.claim(id);
        assert.equal(job.agent,prediction.candidate);
        assert.equal(job.prompt,departments[nodes.indexOf(id)%3]);
        assert.ok(agents.includes(job.agent)&&!active.has(job.agent));
        active.add(job.agent);
        leases.push({id,jobId:job.id,lease:job.lease,output:'ok',ok:true});
      }
      assert.equal(pool.claim(id).job,null);
    }
    return leases;
  };
  const first=wave(nodes);
  assert.equal(first.length,150);
  assert.deepEqual(preview(role).summary,{total:30,ready:0,busy:30,unavailable:0,preferred:0,freeSlots:0});
  assert.equal(preview(grant).summary.busy,6);
  for(const user of users)assert.equal(personal(user).summary.freeSlots,0);
  for(const user of users)assert.deepEqual(status(user,'busy'),{queued:50,running:50});
  const change={revision:1,agents:['writer-0'],roles:[]};
  const changeOne=(body,preview)=>employeeScope(access,master,users[0].id,body,preview);
  const {confirmation,impact}=changeOne(change,true);
  assert.deepEqual(impact,{queued:50,running:50,schedules:0});
  changeOne({...change,confirmation},false);
  assert.throws(()=>personal(users[0]),{status:403});
  for(const receipt of first)pool.finish(receipt);
  assert.equal(preview({employeeId:users[0].id,agent:'writer-0'}).summary.freeSlots,10);
  for(const id of nodes.filter((_,i)=>i%3===0))assert.equal(pool.claim(id).job,null);
  const second=wave(nodes.filter((_,i)=>i%3!==0));
  assert.equal(second.length,100);
  assert.equal(preview(role).summary.freeSlots,50);
  for(const receipt of second)pool.finish(receipt);
  assert.equal(preview(role).summary.freeSlots,150);
  for(const user of users.slice(1))assert.deepEqual(status(user,'ready'),{succeeded:100});
  assert.deepEqual(pool.state().counts,{succeeded:250,cancelled:50});
  assert.equal(pool.sql(`SELECT count(*) n FROM jobs j JOIN grants g ON j.id=g.job
    JOIN inventory i ON i.node=j.node WHERE g.department<>i.department`).get().n,0);
  console.log('PASS 30 simulated Macs, 600 agents, 3 departments, 150 concurrent leases, all 250 preview choices matched their leases, 250 completed and 50 withdrawn');
}finally{server.close();}
