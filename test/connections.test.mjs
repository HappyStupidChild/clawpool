import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

const start=Date.UTC(2026,10,1,8);
const key=()=>randomBytes(32).toString('base64url');
const heartbeat='worker/heartbeat',other='different-instance';
async function fixture(t){
  const admin=key(),workers={mini:key(),mini2:key()};
  let now=start;
  const {server,pool}=createPoolServer({admin,workers:{...workers},clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port+'/api/';
  const api=async(path,body,token=admin,status=200,code=null,delay=null)=>{
    const r=await fetch(origin+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
      body:body?JSON.stringify(body):undefined});
    const data=await r.json();
    assert.equal(r.status,status,path+' '+(data.error||''));
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.equal(r.headers.get('x-clawpool-heartbeat'),code);
    assert.equal(r.headers.get('retry-after'),delay===null?null:String(delay));
    if(status>=400)assert.deepEqual(Object.keys(data),['error']);
    return data;
  };
  const report=()=>({id:'mini',instance:'original-instance',workerVersion:releaseVersion,
    agents:['writer'],tags:[],cpu:3,memory:9,slots:2,running:[],mock:false,
    machine:{fingerprint:'a'.repeat(64),hostname:'private-host',ready:true,gateway:true,
      checkedAt:now,agents:[{id:'writer'}],skills:[]}});
  const beat=(patch={},...args)=>{
    const body={...report(),...patch};
    return api(heartbeat,body,workers[body.id],...args);
  };
  const state=token=>api('state',undefined,token);
  const list=async token=>{
    const {workerConnections}=await state(token);
    if(workerConnections){
      const text=JSON.stringify(workerConnections);
      for(const secret of [other,'original-instance',...Object.values(workers),admin,'PRIVATE','private-host','a'.repeat(64)])
        assert.ok(!text.includes(secret));
    }
    return workerConnections;
  };
  return {pool,admin,workers,api,state,list,report,beat,at:value=>{now=start+value;}};
}

test('rolling restart waits through the exact deadline and does not let a live old process confirm the new one',async t=>{
  const {pool,workers,api,state,list,beat,at}=await fixture(t);
  await beat({workerVersion:'1.0.0-rc.26'});
  const first=pool.nodes()[0];
  const patch={instance:other,cpu:97};
  at(0);
  await beat(patch,409,'instance_busy',21);
  const expected={id:'mini',code:'instance_busy',firstAt:start,lastAt:start,count:1,recoveredAt:null,
    retryAt:start+20_001,version:releaseVersion};
  assert.deepEqual(await list(),[expected]);
  at(10_000);
  await beat({workerVersion:'1.0.0-rc.26'});
  assert.deepEqual(await list(),[expected]);
  at(20_001);
  await beat(patch,409,'instance_busy',10);
  at(30_000);
  await beat(patch,409,'instance_busy',1);
  Object.assign(expected,{count:3,lastAt:start+30_000,retryAt:start+30_001});
  const before=await state();
  assert.deepEqual(before.workerConnections,[expected]);
  assert.equal(before.nodes[0].online,true);
  assert.equal(before.nodes[0].workerVersion,'1.0.0-rc.26');
  assert.equal(before.nodes[0].cpu,first.cpu);
  assert.equal(before.nodes[0].lastSeen,start+10_000);
  await api('worker/claim',{id:'mini',instance:other},workers.mini,409);
  assert.deepEqual(await list(),[expected]);
  at(30_001);
  await beat(patch);
  expected.recoveredAt=start+30_001;
  assert.deepEqual(await list(),[expected]);
  at(31_000);
  await beat(patch);
  assert.deepEqual(await list(),[expected]);
  assert.equal((await state()).nodes[0].workerVersion,releaseVersion);
  await api('worker/claim',{id:'mini',instance:'original-instance'},workers.mini,409);
  at(32_000);
  await beat({},409,'instance_busy',20);
  assert.deepEqual(await list(),[{...expected,firstAt:start+32_000,lastAt:start+32_000,recoveredAt:null,count:1,retryAt:start+51_001}]);
});

test('typed heartbeat errors describe registered devices only, with no rejected measurements, credentials or operation content',async t=>{
  const {pool,admin,api,report,beat,list,state,at}=await fixture(t);
  await beat();
  const old=pool.nodes()[0];
  const previous=pool.sql('SELECT * FROM maintenance_receipts').all();
  const snapshot=()=>pool.sql('SELECT * FROM inventory').all();
  const inventory=snapshot();
  const credentials=async role=>(await api('users',{role,id:'test-'+role,department:'sales',agents:['writer']},admin,201)).token;
  const operator=await credentials('operator'),viewer=await credentials('viewer'),employee=await credentials('employee');
  const before=await state();
  const cases=[
    [{machine:{...report().machine,fingerprint:'b'.repeat(64)}},409,'fingerprint_changed'],
    [{machine:null,workerVersion:undefined},409,'protocol_old'],
    [{agents:['research']},400,'agent_mismatch'],
    [{mock:true},403,'mock_mismatch'],
    [{workerVersion:'PRIVATE'},400,'invalid_report'],
    [{receipt:{id:'unknown',ok:true,message:'PRIVATE'}},409,'receipt_mismatch']
  ];
  let offset=0;
  for(const [patch,status,code] of cases){
    at(++offset);
    await beat({...patch,cpu:100,memory:100},status,code);
    const expected={id:'mini',code,firstAt:start+offset,lastAt:start+offset,count:1,recoveredAt:null,
      version:['protocol_old','invalid_report'].includes(code)?null:releaseVersion,retryAt:null};
    assert.deepEqual(await list(),[expected]);
    assert.deepEqual(await list(operator),[expected]);
    assert.equal(await list(viewer),undefined);
    assert.equal(await list(employee),undefined);
    const node=pool.nodes()[0];
    for(const prop of ['lastSeen','cpuHistory','memoryHistory','cpu','memory','slots','agents','paused'])
      assert.deepEqual(node[prop],old[prop],prop+' changed on '+code);
    assert.deepEqual(snapshot(),inventory);
    assert.deepEqual(pool.sql('SELECT * FROM maintenance_receipts').all(),previous);
  }
  assert.deepEqual((await state()).events,before.events);
  await beat();
  const [event]=await list();
  assert.equal(event.recoveredAt,start+offset);
  assert.equal(event.code,'receipt_mismatch');
});

test('unauthenticated requests cannot create, overwrite or dismiss observations, duplicate hardware cannot create a second node',async t=>{
  const {workers,api,beat,state,list,report,at}=await fixture(t);
  await api(heartbeat,report(),null,401);
  assert.deepEqual(await list(),[]);
  await beat();
  await beat({id:'mini2',instance:other},409,'device_duplicate');
  const expected={id:'mini2',code:'device_duplicate',firstAt:start,lastAt:start,count:1,recoveredAt:null,
    version:releaseVersion,retryAt:null};
  at(500);
  await api(heartbeat,{...report(),id:'mini2',instance:other},workers.mini,401);
  await api('worker/claim',{id:'mini',instance:other},workers.mini,409);
  await api('worker/finish',{id:'mini',instance:other},workers.mini,409);
  await api('state',undefined,workers.mini2,401);
  assert.deepEqual(await list(),[expected]);
  const s=await state();
  assert.deepEqual(s.registeredNodes,['mini','mini2']);
  assert.deepEqual(s.nodes.map(n=>n.id),['mini']);
  await beat({agents:['other']},400,'agent_mismatch');
  const both=await list();
  assert.deepEqual(both.map(e=>e.id),['mini','mini2']);
  assert.deepEqual(both[1],expected);
  await beat({id:'mini2',instance:other,machine:{...report().machine,fingerprint:'c'.repeat(64)}});
  assert.deepEqual((await list())[1],{...expected,recoveredAt:start+500});
});

test('observations expire 30 minutes after rejection, reset on clock rollback, and never count the previous episode',async t=>{
  const {beat,at,list}=await fixture(t);
  await beat({slots:0},400,'invalid_report');
  at(100);
  await beat({slots:0},400,'invalid_report');
  at(200);
  await beat();
  at(1_800_099);
  assert.equal((await list())[0].count,2);
  at(1_800_100);
  assert.deepEqual(await list(),[]);
  await beat({slots:0},400,'invalid_report');
  assert.equal((await list())[0].count,1);
  at(123);
  assert.deepEqual(await list(),[]);
  await beat({instance:null},400,'invalid_report');
  await beat();
  assert.equal((await list())[0].recoveredAt,null);
});

test('withdrawal, re-enrollment under the same ID and retirement discard transient reports',async t=>{
  const {api,admin,workers,beat,state,list,report}=await fixture(t);
  const id='newMac';
  const register=async()=>{
    const {invitations:[ticket]}=await api('invitations',{ids:[id]},admin,201);
    workers[id]=(await api('enroll',{id,code:ticket.code},null)).token;
    return (await state()).enrollments.find(n=>n.id===id).registrationId;
  };
  const registrationId=await register();
  await beat({id,agents:['research']},400,'agent_mismatch');
  assert.equal((await list()).length,1);
  await api('nodes/'+id+'/withdraw',{registrationId,confirm:id});
  await register();
  assert.deepEqual(await list(),[]);
  await beat({id,machine:{...report().machine,fingerprint:'d'.repeat(64)}});
  await beat({id},409,'fingerprint_changed');
  assert.equal((await list()).length,1);
  await api('nodes/'+id+'/revoke',{});
  assert.deepEqual(await list(),[]);
});

test('separated rejections do not turn into continuous or cross-process incidents',async t=>{
  const {beat,at,list}=await fixture(t);
  const send=(instance=other)=>beat({instance,agents:['research']},400,'agent_mismatch');
  await send();
  at(30_000);await send();
  at(60_000);await send();
  assert.deepEqual((await list()).map(e=>[e.firstAt,e.lastAt,e.count]),[[start,start+60_000,3]]);
  at(90_001);await send();
  const [newer]=await list();
  assert.deepEqual([newer.firstAt,newer.lastAt,newer.count],[start+90_001,start+90_001,1]);
  at(91_000);await send('new-start');
  assert.equal((await list())[0].count,1);
  for(let i=0;i<4;i++)await beat({instance:null},400,'invalid_report');
  assert.equal((await list())[0].count,1);
});
