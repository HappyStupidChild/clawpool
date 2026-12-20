// Synthetic fleet and a real loopback HTTP controller. No jobs are needed:
// one grant can target twenty agents per Mac but only five shared slots.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash,randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

const key=()=>randomBytes(32).toString('hex');
const series=(size,fn)=>Array.from({length:size},(_,i)=>fn(i));
const groups=series(5,d=>series(6,i=>'mini-'+d+'-'+i));
const workers=Object.fromEntries(groups.flat().map(id=>[id,key()]));
const admin=key(),employees=251,applications=83;
let now=Date.UTC(2027,0,1);
const {server,pool,fleet,apps}=createPoolServer({admin,workers,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const expected=new Map();
const identity=({kind,owner,agent,byRole,capability})=>[kind,owner,agent,byRole,capability].join('/');
function seed(){
  for(const [d,nodes] of groups.entries()){
    for(const [index,id] of nodes.entries()){
      const agents=[...series(19,i=>'writer'+i),index?'backup'+index:'local'];
      fleet.heartbeat({id,instance:id,mock:false,tags:[],slots:5,cpu:10,memory:20,running:[],agents,
        machine:{agents:agents.map(id=>({id})),gateway:true,ready:true,checkedAt:now,skills:[],
          fingerprint:createHash('sha256').update(id).digest('hex')}});
      fleet.settings(id,{department:'dept-'+d});
      for(const agent of agents){
        const roles=agent==='backup1'?['pool','secondary']:['pool'];
        fleet.agentSettings(id,agent,{roles,limit:1,paused:false},master.id);
      }
    }
  }
  for(let i=0;i<employees;i++){
    const d=i%groups.length,nodes=groups[d],owner='user-'+i,department='dept-'+d;
    const agents=['writer1','writer2','local','missing'],roles=['pool','secondary'];
    pool.access.issue({role:'employee',id:owner,department,agents,roles},master);
    for(const agent of [...agents,...roles]){
      const byRole=roles.includes(agent);
      const hosts=agent==='missing'?[]:agent==='local'?[nodes[0]]:agent==='secondary'?[nodes[1]]:nodes;
      const id=identity({kind:'employee',owner,agent,byRole,capability:''});
      expected.set(id,{hosts,slots:agent==='pool'?5:1,department,approval:false});
    }
  }
  for(let i=0;i<applications;i++){
    const nodes=groups[i%groups.length],owner='app-'+i;
    const capabilities=[
      {id:'desktop',agent:'pool',byRole:true,approval:true,desktop:true,nodes},
      {id:'pair',agent:'pool',byRole:true,approval:false,nodes:[nodes[0],nodes[5]]},
      {id:'dedicated',agent:'writer2',byRole:false,approval:false,nodes:[nodes[0]]}
    ];
    apps.issue({id:owner,name:'private-name',
      capabilities:capabilities.map(c=>({...c,description:'private-description'}))});
    for(const {id,agent,byRole,approval,nodes:hosts} of capabilities){
      const route=identity({kind:'application',owner,capability:id,agent,byRole});
      expected.set(route,{hosts,slots:id==='pair'?5:1,department:'',approval});
    }
  }
}

server.listen(0,'127.0.0.1');
await once(server,'listening');
const url='http://127.0.0.1:'+server.address().port+'/api/dispatch/coverage';
async function read(body){
  const res=await fetch(url,{method:'POST',headers:{authorization:'Bearer '+admin,'content-type':'application/json'},
    body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(8000)});
  const text=await res.text();
  assert.equal(res.status,200);
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.doesNotMatch(text,/private-|fingerprint|lastUsedAt|requestId/);
  return JSON.parse(text);
}
const exclude=groups.map(nodes=>nodes[0]);
const all=employees*6+applications*3,approval=applications;
const base={all,employees,applications,approval,busy:0,quota:0,lost:0,affected:0,
  unavailable:employees,single:employees*2+applications,multiple:employees*3+applications*2,ready:all-employees};
const lost=employees+applications;
const after={...base,lost,affected:employees*4+applications*3,unavailable:employees+lost,
  single:employees+applications,multiple:employees*3+applications,ready:all-employees-lost};
const pages=Math.ceil(all/20);
function checkCoverage(result,hosts,slots){
  assert.equal(result.ready,hosts.length);
  assert.equal(result.eligible,hosts.length);
  assert.equal(result.busy,0);
  assert.equal(result.freeSlots,hosts.length*slots);
  assert.equal(result.availability,hosts.length?'ready':'unavailable');
  assert.equal(result.only,hosts.length===1?hosts[0]:'');
}
try{
  pool.transaction(seed);
  assert.equal(expected.size,all);
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes(),baseline=await read({});
  assert.deepEqual(baseline.counts,base);
  let rank=-1;
  for(let page=1;page<=pages;page++){
    const out=await read({exclude,page});
    assert.equal(out.page,page);
    assert.equal(out.pageSize,20);
    assert.equal(out.total,all);
    assert.deepEqual(out.counts,after);
    assert.equal(out.items.length,Math.min(expected.size,20));
    for(const row of out.items){
      const id=identity(row);
      assert.ok(expected.has(id),'duplicate or unknown grant '+id);
      const {department,approval,hosts,slots}=expected.get(id);
      expected.delete(id);
      assert.equal(row.department,department);
      assert.equal(row.approval,approval);
      const remaining=hosts.filter(id=>!exclude.includes(id));
      checkCoverage(row.current,hosts,slots);
      checkCoverage(row.after,remaining,slots);
      assert.equal(row.lost,hosts.length>0&&!remaining.length);
      assert.equal(row.affected,hosts.length>remaining.length);
      const bucket=row.lost?0:!remaining.length?1:remaining.length===1?2:3;
      assert.ok(bucket>=rank);
      rank=bucket;
    }
  }
  assert.equal(expected.size,0);
  const last=await read({exclude,filter:'lost',page:Math.ceil(lost/20)});
  assert.equal(last.total,lost);
  assert.deepEqual(last.counts,after);
  assert.equal(last.items.length,lost%20||20);
  assert.ok(last.items.every(row=>row.lost));
  assert.deepEqual(await read({}),baseline);
  now+=20_001;
  const stale=await read({exclude,filter:'lost'});
  assert.deepEqual(stale.counts,{...base,unavailable:all,single:0,multiple:0,ready:0});
  assert.equal(stale.total,0);
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,0);
  assert.equal(changes(),before);
  console.log('PASS 30 simulated Macs, 600 agents, 5 departments, 251 employees and 83 apps, '+all+
    ' grants across '+pages+' pages, 5 exclusions, '+lost+' lost, '+after.affected+' affected, no writes');
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
