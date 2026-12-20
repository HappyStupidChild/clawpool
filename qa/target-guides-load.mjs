// In-memory controller on loopback. All inventory, employees and names are synthetic.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const now=Date.UTC(2027,3,23);
const departments=['财务部','内容部','运营部'];
const workers=Object.fromEntries(Array.from({length:30},(_,i)=>['mini-'+i,key()]));
const skills=Array.from({length:40},(_,i)=>({name:'skill-'+i,eligible:true,enabled:true,editable:false}));
const ids=Array.from({length:256},(_,i)=>'task-'+String(i).padStart(3,'0'));
const labels=(department,agent,byRole)=>{
  const name=department+(byRole?'岗位':'智能体')+agent;
  return {name,description:'只处理'+name+'的模拟数据'};
};
const admin=key();
const {pool,server,fleet,targetGuides}=createPoolServer({
  admin,workers,file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
try{
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const api=async(path,token,body,status=200)=>{
    const res=await fetch(base+path,{method:body===undefined?'GET':'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
    const payload=await res.json();
    assert.equal(res.status,status,path+' '+(payload.error??res.status));
    return payload;
  };
  // Each department has 200 installed agents, 56 future grants and 20
  // machine-only roles. Same-name agents and roles use different machines.
  for(const [i,id] of Object.keys(workers).entries()){
    const start=(i%10)*20,agents=ids.slice(start,start+20);
    fleet.heartbeat({id,instance:id,agents,mock:false,tags:[],slots:5,cpu:10,memory:50,running:[],
      machine:{gateway:true,ready:true,fingerprint:i.toString(16).padStart(64,'0'),
        checkedAt:now,agents:agents.map(id=>({id,skills})),skills}});
    fleet.settings(id,{department:departments[Math.floor(i/10)]});
    for(const [j,agent] of agents.entries())fleet.agentSettings(id,agent,{
      paused:false,limit:2,roles:[ids[(start+j+20)%200],'internal-'+j]
    },master.id);
  }
  const people=Array.from({length:150},(_,i)=>{
    const department=departments[i%3];
    const {token}=pool.access.issue({id:'author-'+i,role:'employee',department,agents:ids,roles:ids},master);
    return {department,token};
  });
  pool.transaction(()=>{
    for(const department of departments){
      for(const agent of ids)for(const byRole of [false,true]){
        const row=targetGuides.save(master,{department,agent,byRole,...labels(department,agent,byRole),revision:0});
        assert.equal(row.revision,1);
      }
      targetGuides.save(master,{department,agent:'internal-0',byRole:true,name:'内部专用',description:'',revision:0});
    }
  });
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes();
  const list=(department,page,filter='all',q='')=>api('users/target-guides/list',admin,{department,page,filter,q});
  for(const department of departments){
    const seen=new Set();
    for(let page=1;page<=27;page++){
      const result=await list(department,page);
      assert.equal(result.total,532);
      assert.equal(result.items.length,page===27?12:20);
      for(const {agent,byRole,active,revision,name,description} of result.items){
        seen.add(JSON.stringify([agent,byRole]));
        assert.equal(active,true);
        if(agent.startsWith('internal-')){
          assert.equal(byRole,true);
          assert.equal(name,agent==='internal-0'?'内部专用':'');
          assert.equal(revision,agent==='internal-0'?1:0);
        }else{
          assert.equal(revision,1);
          assert.deepEqual({name,description},labels(department,agent,byRole));
        }
      }
    }
    assert.equal(seen.size,532);
  }

  const sample={department:departments[0],agent:ids[199],byRole:true};
  const read=async({token,department},cleared=false)=>{
    const state=await api('state',token);
    assert.deepEqual(state.nodes,[]);
    assert.equal(state.employeeTargets.length,512);
    assert.doesNotMatch(JSON.stringify(state),/内部专用|internal-/);
    for(const [i,row] of state.employeeTargets.entries()){
      const agent=ids[i%256],byRole=i>=256;
      const status=i%256<200?'ready':'missing';
      const blank=cleared&&department===sample.department&&agent===sample.agent&&byRole;
      assert.deepEqual(row,{agent,byRole,status,...(blank?{}:labels(department,agent,byRole))});
    }
  };
  const start=performance.now();
  for(const person of people)await read(person);
  const elapsed=Math.round(performance.now()-start);
  assert.equal(changes(),before);

  const save='users/target-guides/save';
  const reset={...sample,name:'',description:'',revision:1};
  assert.deepEqual(await api(save,admin,reset),{...reset,revision:2,active:true});
  await api(save,admin,{...reset,name:'陈旧说明'},409);
  const cleared=await list(sample.department,1,'unnamed',sample.agent);
  assert.deepEqual(cleared.items,[{agent:sample.agent,byRole:true,name:'',description:'',revision:2,active:true}]);
  for(const person of people.slice(0,3))await read(person,true);
  const restored={...sample,...labels(sample.department,sample.agent,true),revision:2};
  assert.deepEqual(await api(save,admin,restored),{...restored,revision:3,active:true});
  await read(people[0]);
  // Pausing task-199 removes only the local agent. Its namesake role is on mini-8.
  fleet.agentSettings('mini-9',sample.agent,{paused:true,limit:2,roles:[ids[19],'internal-19']},master.id);
  const {employeeTargets}=await api('state',people[0].token);
  assert.deepEqual(employeeTargets.filter(r=>r.agent===sample.agent),[false,true].map(byRole=>({
    agent:sample.agent,byRole,status:byRole?'ready':'missing',...labels(sample.department,sample.agent,byRole)
  })));
  await read(people[1]);
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,0);
  console.log('PASS 30 simulated Macs, 600 agents, 3 departments, 150 employees × 512 targets in '+elapsed+
    ' ms for sequential state reads, isolated same-name guides, clear, stale edit and restore');
}finally{
  const closed=once(server,'close');
  server.close();
  await closed;
}
