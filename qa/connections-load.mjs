// A single real enrollment batch, simulated reports and a controlled clock.
// Keep registered, accepted and rejected populations independent throughout.
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';

const start=Date.UTC(2026,10,1,0);
let now=start;
const key=()=>randomBytes(32).toString('hex');
const admin=key(),metrics=key();
const {server}=createPoolServer({admin,metrics,workers:{},clock:()=>now,accountingEnv:{},recoveryEnv:{}});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const url='http://127.0.0.1:'+server.address().port;
const ids=Array.from({length:100},(_,i)=>'mini-'+(i+1));
const keys=new Map();
const send=async(route,body,token=admin,status=200,reason=null)=>{
  const r=await fetch(url+'/api/'+route,{method:body?'POST':'GET',headers:{
    'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
    body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(8000),redirect:'error'});
  const result=await r.json();
  assert.equal(r.status,status,route+' '+(result.error||''));
  assert.equal(r.headers.get('x-clawpool-heartbeat'),reason);
  return result;
};
const report=(id,instance='initial',reason=null)=>{
  const mismatch=reason==='agent_mismatch';
  return send('worker/heartbeat',{id,instance,agents:mismatch?['assistant']:['writer','reader'],slots:2,
    workerVersion:instance==='initial'?'1.0.0-rc.26':releaseVersion,
    cpu:5,memory:15,tags:[],running:[],mock:false,machine:{
      agents:[{id:'writer'},{id:'reader'}],checkedAt:now,ready:true,gateway:true,skills:[],
      fingerprint:id.slice(5).padStart(64,'0')}},keys.get(id),mismatch?400:reason?409:200,reason);
};
const group=(i,...args)=>Promise.all(ids.slice(i*20,i*20+20).map(id=>report(id,...args)));
async function check(recent,repeating,recovered,activeNodes){
  const [s,r]=await Promise.all([send('state'),fetch(url+'/metrics',{headers:{Authorization:'Bearer '+metrics}})]);
  assert.equal(r.status,200);
  const counts=(await r.text()).split('\n').filter(line=>line.startsWith('clawpool_worker_heartbeats{'));
  assert.deepEqual(counts.sort(),Object.entries({recent,repeating,recovered}).map(
    ([state,count])=>'clawpool_worker_heartbeats{state="'+state+'"} '+count).sort());
  const reports=s.workerConnections;
  assert.equal(s.registeredNodes.length,100);
  assert.equal(s.nodes.length,activeNodes);
  assert.equal(reports.length,recent);
  assert.equal(new Set(reports.map(r=>r.id)).size,recent);
  assert.equal(reports.filter(r=>r.recoveredAt!==null).length,recovered);
  assert.equal(s.jobs.length,0);
  return s;
}
try{
  const {invitations}=await send('invitations',{ids},admin,201);
  assert.deepEqual((await send('state')).registeredNodes,[]);
  await Promise.all(invitations.map(async({id,code})=>{
    keys.set(id,(await send('enroll',{id,code},null)).token);
  }));
  await check(0,0,0,0);
  // Two groups roll forward, one has a mismatched roster, one stays silent,
  // and one runs the current version without incident.
  await Promise.all([group(0),group(1),group(2,'new','agent_mismatch'),group(4,'new')]);
  await Promise.all([group(0,'new','instance_busy'),group(1,'new','instance_busy')]);
  await check(60,0,0,60);
  for(let i=1;i<=9;i++){
    now=start+i*10_000;
    await Promise.all([group(1),group(4,'new')]);
    await Promise.all([group(0,'new',i<=2?'instance_busy':null),group(1,'new','instance_busy'),
      group(2,'new',i<6?'agent_mismatch':null)]);
    const s=await check(60,i>=6?20:0,(i>2?20:0)+(i>=6?20:0),i>=6?80:60);
    for(const n of s.nodes)assert.equal(n.workerVersion,ids.slice(i<=2?0:20,40).includes(n.id)?'1.0.0-rc.26':releaseVersion);
  }
  now+=20_001;
  await group(1,'new');
  const after=await check(60,0,60,80);
  assert.ok(after.nodes.every(n=>n.workerVersion===releaseVersion));
  now+=30*60_000;
  await check(0,0,0,80);
  console.log('PASS 100 enrolled Macs, 20 silent, 20 normal, 60 rolling or rejected, 20 persistent conflicts, dashboard and metrics agree through recovery and expiry');
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
