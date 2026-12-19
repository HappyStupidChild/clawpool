import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion,trialPrompt} from '../lib/protocol.mjs';

const key=()=>randomBytes(32).toString('base64url');
async function setup(t){
  const admin=key(),worker=key();
  const {pool,server}=createPoolServer({workers:{mini:worker},admin,recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const issue=(role,other={})=>pool.access.issue({id:role,role,...other},master).token;
  const ops=issue('operator'),view=issue('viewer'),employee=issue('employee',{agents:['main'],department:'office'});
  async function call(path,token=admin,body,status=200,id){
    const r=await fetch(base+path,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json',...(id?{'Idempotency-Key':id}:{})},
      ...(body?{body:JSON.stringify(body)}:{})});
    assert.equal(r.status,status,path);
    assert.match(r.headers.get('cache-control'),/no-store/);
    return r.json();
  }
  const beat=(id='mini',model='fixture/one',workerVersion=releaseVersion)=>({
    id,instance:'worker',workerVersion,agents:['main','writer'],tags:[],slots:3,cpu:19,memory:25,running:[],mock:false,
    delivery:{pending:0,oldestAt:null,blocked:false,fault:false,expired:0},
    machine:{fingerprint:(id==='mini'?'a':'b').repeat(64),ready:true,gateway:true,managed:true,version:'2026.12.14',
      checkedAt:Date.now(),hostname:'PRIVATE_HOST',agents:[{id:'main',model},{id:'writer',model:'fixture/two'}],skills:[]}
  });
  return {pool,call,admin,ops,view,employee,worker,beat};
}

test('read-only report validates scope and role, without reading raw work or advancing the queue',async t=>{
  const {pool,call,admin,ops,view,employee,worker,beat}=await setup(t);
  assert.equal(JSON.parse(readFileSync(new URL('../package.json',import.meta.url))).version,releaseVersion);
  await call('worker/heartbeat',worker,beat('mini','fixture/model','unparsed value'),400);
  await call('worker/heartbeat',worker,beat());
  for(const key of [view,employee]){
    const s=await call('state',key);
    assert.equal(s.registeredNodes,undefined);
    assert.equal(s.controllerVersion,undefined);
    assert.ok(s.nodes.every(n=>!n.workerVersion && !n.machine?.workerVersion));
    for(const path of ['readiness','trials','trials/none'])await call(path,key,null,403);
    await call('trials',key,{},403,'new');
  }
  await call('readiness',worker,null,401);
  await call('readiness?requirePowerStatus=1',ops,null,403);
  for(const params of ['nodes=','nodes=mini,mini','nodes=mini%20','hours=00','hours=8761','agent=main&allAgents=1',
    'hours=1&hours=2','requirePowerStatus=true','requireTrials=2','requireVersion=0&requireVersion=1',
    'unknown=1','__proto__=1','agent=','nodes='+Array.from({length:101},(_,i)=>'m'+i).join(',')]){
    await call('readiness?'+params,admin,null,400);
  }
  pool.create({agent:'main',pin:'mini',prompt:'PRIVATE_TASK'});
  const original=pool.history;
  pool.history=()=>assert.fail('preflight must not load job bodies');
  const changes=()=>pool.sql('SELECT total_changes() total').get().total;
  const before=changes();
  const r=await call('readiness?nodes=mini&agent=main&hours=1',ops);
  assert.equal(changes(),before);
  pool.history=original;
  assert.doesNotMatch(JSON.stringify(r),/PRIVATE_|fixture\/|a{64}|registrationId/);
  assert.equal(r.controllerVersion,releaseVersion);
  assert.equal(r.nodes[0].workerVersion,releaseVersion);
  assert.equal(r.nodes[0].rustDesk,'角色不可见');
  assert.equal(r.nodes[0].trialReady,true);
  assert.deepEqual(r.nodes[0].agents.map(a=>a.id),['main']);
  assert.equal(pool.state().counts.queued,1);
});

test('pending registration withdrawal applies only before first heartbeat and only to the exact enrollment',async t=>{
  const {pool,call,admin,ops,beat}=await setup(t);
  const id='join',path='nodes/join/withdraw';
  const enroll=async()=>{
    const {invitations:[ticket]}=await call('invitations',admin,{ids:[id]},201);
    const {token}=await call('enroll',admin,ticket);
    const s=await call('state');
    const {registrationId}=s.enrollments.find(t=>t.id===id&&t.claimed);
    assert.ok(registrationId && !JSON.stringify(s).includes(token));
    assert.ok(!JSON.stringify(await call('state',ops)).includes(registrationId));
    const report=await call('readiness',ops);
    assert.match(report.nodes.find(n=>n.id===id).issues[0],/首次心跳/);
    assert.equal(report.automaticPass,false);
    return {token,body:{confirm:id,registrationId}};
  };
  const first=await enroll();
  await call(path,ops,first.body,403);
  await call(path,admin,{...first.body,confirm:'other'},400);
  await call('nodes/mini/withdraw',admin,{...first.body,confirm:'mini'},409);
  assert.ok(pool.enabled.has(id));
  await call(path,admin,first.body);
  assert.ok(!pool.enabled.has(id));
  await call('worker/heartbeat',first.token,beat(id),401);
  const again=await enroll();
  assert.notEqual(first.body.registrationId,again.body.registrationId);
  await call(path,admin,first.body,409);
  await call('worker/heartbeat',again.token,beat(id));
  await call(path,admin,again.body,409);
  await call('worker/heartbeat',again.token,beat(id));
  assert.equal((await call('state')).enrollments.length,0);
  const audit=(await call('audit/history?action=withdraw')).rows;
  assert.deepEqual(audit.map(a=>a.target),[id]);
  assert.ok(!JSON.stringify(audit).includes(first.body.registrationId));
});

test('a stale confirmation cannot send to a different model, and only a matching trial grants evidence',async t=>{
  const {pool,call,worker,admin,ops,beat}=await setup(t);
  const send=data=>call('worker/heartbeat',worker,data);
  const check=()=>call('readiness?requireTrials=1',ops);
  await send(beat());
  pool.event('备份完成','isolated fixture');
  const body=async()=>({targets:(await check()).nodes[0].agents.map(({id,version})=>({node:'mini',agent:id,version})),confirm:true});
  const stale=await body();
  await send(beat('mini','fixture/new'));
  await call('trials',ops,stale,409,'cancelled');
  assert.equal(pool.state().jobs.length,0);
  const selected=await body();
  const batch=await call('trials',ops,selected,201,'one-batch');
  await call('trials/one-batch',admin,null,404);
  assert.equal((await call('trials',admin)).items.length,0);
  const origin={id:'mini',instance:'worker'};
  for(const item of batch.items){
    const {job}=await call('worker/claim',worker,origin);
    assert.equal(job.id,item.jobId);
    assert.equal(job.prompt,trialPrompt);
    await call('worker/finish',worker,{...origin,jobId:job.id,lease:job.lease,ok:true,durable:true,
      output:item.agent==='main'?' CLAWPOOL_OK\n':'PRIVATE_MISMATCH'});
  }
  const own=await call('trials/one-batch',ops);
  assert.deepEqual(own.items.map(i=>i.matched),[true,false]);
  assert.doesNotMatch(JSON.stringify(own),/PRIVATE|CLAWPOOL_OK|version|lease/);
  assert.equal((await call('readiness')).automaticPass,true);
  assert.equal((await check()).automaticPass,false);
  assert.equal((await check()).nodes[0].agentsPassed,1);
  await send(beat('mini','fixture/another'));
  assert.equal((await check()).nodes[0].agentsPassed,0);
  assert.equal((await call('trials',ops,selected,200,'one-batch')).duplicate,true);
  assert.equal(pool.state().jobs.length,2);
  assert.equal((await call('audit/history?action='+encodeURIComponent('发送验收试单'))).rows.length,2);
});
