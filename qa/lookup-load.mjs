// A busy deployment's historical jobs, including shared targets and application
// request numbers. Query the actual HTTP endpoint on an ephemeral loopback port.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const mac='private-mac',admin=key(),agent='Report_Editor',capability='Publish';
const prompt='private-instruction',query={q:'pOrT_EdI'};
const series=(n,fn)=>Array.from({length:n},(_,i)=>fn(i));
let now=Date.UTC(2027,0,4,8);
const {pool,server,apps,fleet}=createPoolServer({admin,workers:{[mac]:key()},
  clock:()=>now,file:':memory:',accountingEnv:{},recoveryEnv:{}});
const jobs=[],employees=[],matches=[];
const ref='private-Order_0';
function seed(){
  fleet.heartbeat({id:mac,instance:'private-runtime',mock:false,cpu:3,memory:22,tags:[],slots:4,running:[],agents:[agent],
    machine:{fingerprint:'f'.repeat(64),ready:true,gateway:true,checkedAt:now,skills:[],agents:[{id:agent}]}});
  fleet.settings(mac,{department:'private-team'});
  fleet.agentSettings(mac,agent,{roles:[agent],limit:2,paused:false},master.id);
  for(let i=0;i<20;i++){
    const id='person-'+i;
    const {token}=pool.access.issue({id,role:'employee',agents:[agent],roles:[agent],department:'private-team'},master);
    employees.push({actor:pool.access.identity(id),token,rows:[]});
  }
  // One creation timestamp per batch. Requests and target IDs intentionally
  // collide between employees. The job ID itself must always stay unique.
  for(let round=0;round<401;round++){
    for(const [i,person] of employees.entries()){
      const byRole=(i+round)%2===0;
      const {id}=pool.access.job(person.actor,{agent,byRole,prompt},'private-'+round);
      const cancelled=(round+i)%13===0;
      if(cancelled)pool.action(id,'cancel');
      const row={id,agent,byRole,status:cancelled?'cancelled':'queued',createdAt:now};
      jobs.push(row);
      person.rows.push(row);
    }
    now++;
  }
  const clients=series(43,i=>{
    const id='channel-'+i;
    const {token}=apps.issue({id,name:'private-platform',maxActive:50,capabilities:[
      {id:capability,agent,byRole:i%2===0,nodes:[mac],description:'private-contract',approval:i%3===0}
    ]});
    return apps.authenticate('Bearer '+token);
  });
  for(let round=0;round<40;round++){
    // Each app uses the same case-sensitive request number for this round.
    const requestId=round===1?ref.toLowerCase():'private-Order_'+round;
    for(const [index,app] of clients.entries()){
      const {id}=apps.submit(app,{capability,prompt,requestId});
      const row={id,agent,byRole:index%2===0,status:index%3===0?'pending':'queued',createdAt:now};
      jobs.push(row);
      if(requestId===ref)matches.push({...row,appId:app.id,capability});
    }
    now++;
  }
  for(let i=0;i<271;i++){
    const byRole=i%2===0;
    const {id}=pool.access.job(master,{agent,byRole,prompt});
    jobs.push({id,agent,byRole,status:'queued',createdAt:now});
  }
}

try{
  pool.transaction(seed);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  const {token:operator}=pool.access.issue({id:'operator',role:'operator'},master);
  const oldest=jobs[0],alice=employees[0],peer=employees[1];
  for(const token of [admin,alice.token]){
    const r=await fetch(url+'state',{headers:{authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(8000)});
    assert.equal(r.status,200);
    const recent=(await r.json()).jobs;
    assert.equal(recent.length,200);
    assert.ok(!recent.some(row=>row.id===oldest.id));
  }
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes(),then=performance.now();
  let maxBytes=0;
  async function read(body,token=admin){
    const r=await fetch(url+'jobs/lookup',{method:'POST',headers:{authorization:'Bearer '+token,
      'content-type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(8000)});
    assert.equal(r.status,200);
    assert.equal(r.headers.get('cache-control'),'no-store');
    const text=await r.text();
    maxBytes=Math.max(maxBytes,Buffer.byteLength(text));
    assert.doesNotMatch(text,/private-|prompt|output|assignedAgent|owner|department|requestId|requestKey/);
    return JSON.parse(text);
  }
  async function scan(body,expected,token){
    const total=expected.length,seen=new Set(),pages=Math.ceil(total/20);
    for(let page=1;page<=pages+1;page++){
      const result=await read({...body,page},token);
      assert.deepEqual(result,{now,demo:false,mode:body.mode||'job',page,pageSize:20,total,
        items:expected.slice(20*(page-1),20*page)});
      for(const r of result.items)seen.add(r.id);
    }
    assert.equal(seen.size,total);
    return pages;
  }
  assert.equal(jobs.length,10011);
  const pages=await scan(query,jobs.toReversed(),operator);
  await scan(query,alice.rows.toReversed(),alice.token);
  await scan({mode:'request',q:ref},matches.toReversed(),admin);
  await Promise.all(employees.map(async({token,rows})=>{
    const last=await read({...query,page:21},token);
    assert.equal(last.total,401);
    assert.deepEqual(last.items,[rows[0]]);
  }));
  for(const token of [admin,operator,alice.token]){
    assert.deepEqual((await read({q:oldest.id.toUpperCase()},token)).items,[oldest]);
    assert.equal((await read({q:prompt},token)).total,0);
  }
  assert.equal((await read({q:oldest.id},peer.token)).total,0);
  assert.equal((await read({q:ref})).total,0);
  assert.equal((await read({q:ref.slice(0,-1),mode:'request'})).total,0);
  assert.equal(changes(),before);
  console.log('PASS '+jobs.length+' jobs across '+pages+' pages, '+employees.length+
    ' employees, '+matches.length+' apps with the same request number, no writes or duplicates, largest response '+
    maxBytes+' bytes, lookups '+Math.round(performance.now()-then)+' ms');
}finally{
  server.closeAllConnections();
  await new Promise(done=>server.close(done));
}
