import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

const key=()=>randomBytes(32).toString('base64url');
async function fixture(t){
  let now=1700000000000;
  const admin=key(),workers={mac:key(),other:key(),unseen:key()};
  const {pool:p,fleet,server}=createPoolServer({workers,admin,accountingEnv:{},recoveryEnv:{},clock:()=>now});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  const issue=(id,role,extra)=>p.access.issue({id,role,...extra},master).token;
  const operator=issue('other-staff','operator'),viewer=issue('read','viewer');
  const employee=issue('employee','employee',{agents:['writer'],department:'finance'});
  const api=async(path,token=admin,expected=200,body,id)=>{
    const r=await fetch(url+path,{method:body?'POST':'GET',body:body&&JSON.stringify(body),
      headers:{authorization:'Bearer '+token,'Content-Type':'application/json',...(id&&{'Idempotency-Key':id})},
      signal:AbortSignal.timeout(3000),redirect:'error'});
    assert.equal(r.status,expected,path+' '+r.status);
    assert.match(r.headers.get('cache-control'),/no-store/);
    return r.json();
  };
  const beat=(id='mac',model='one',discovered=['writer','main'],agents=discovered)=>fleet.heartbeat({
    id,instance:'worker',workerVersion:releaseVersion,mock:false,cpu:18,memory:37,slots:1,tags:[],agents,running:[],
    delivery:{pending:0,oldestAt:null,expired:0,blocked:false,fault:false},
    machine:{fingerprint:(id==='mac'?'a':'b').repeat(64),hostname:'PRIVATE_HOST',error:'PRIVATE_ERROR',
      model:'fixture/base',checkedAt:now,version:'2026.12.14',ready:true,managed:true,gateway:true,skills:[],
      agents:discovered.map(id=>({id,model:id==='writer'?'fixture/'+model:''}))}});
  beat();beat('other');
  const read=async(extra='',token=admin)=>api('readiness?trialDetails=1'+extra,token);
  const submit=(id,targets,expected=201,token=operator)=>api('trials',token,expected,{confirm:true,targets},id);
  const claim=(node='mac')=>p.claim(node).job;
  const finish=(job,result={ok:true,output:'CLAWPOOL_OK'})=>p.finish({id:'mac',jobId:job.id,lease:job.lease,...result});
  return {p,admin,workers,fleet,api,operator,viewer,employee,beat,read,submit,claim,finish,advance:ms=>now+=ms};
}

const member=(r,id='writer',node='mac')=>r.nodes.find(n=>n.id===node).coverage.find(a=>a.id===id);
const target=(r,agent='writer',node='mac')=>({node,agent,version:r.nodes.find(n=>n.id===node).agents.find(a=>a.id===agent).version});

test('opt-in coverage is scoped and read-only even for an offline node, and unavailable on non-staff accounts',async t=>{
  const {p,api,admin,read,viewer,operator,employee,workers,advance}=await fixture(t);
  for(const token of [viewer,employee,workers.mac])await api('readiness?trialDetails=1',token,token===workers.mac?401:403);
  for(const s of ['true','2','1&trialDetails=0'])await api('readiness?trialDetails='+s,admin,400);
  for(const query of ['','?trialDetails=0']){
    const report=await api('readiness'+query);
    assert.ok(report.nodes.every(n=>!Object.hasOwn(n,'coverage')));
  }
  p.create({agent:'writer',prompt:'PRIVATE_INPUT',pin:'mac'});
  const changes=()=>p.sql('SELECT total_changes() n').get().n;
  const history=()=>p.nodes({readOnly:true}).find(n=>n.id==='mac').cpuHistory;
  assert.deepEqual(history(),[18]);
  advance(21000);
  const before=changes();
  const r=await read('&agent=writer&nodes=mac,unseen,removed',operator);
  assert.deepEqual(r.nodes.map(n=>[n.id,n.coverage.length]),[['mac',1],['unseen',0],['removed',0]]);
  assert.equal(r.nodes[0].trialReady,false);
  assert.equal(member(r).eligible,true);
  assert.equal(member(r).availability,'unavailable');
  assert.equal(member(r).state,'missing');
  assert.equal(member(r).at,null);
  assert.deepEqual(history(),[18]);
  assert.equal(changes(),before);
  assert.doesNotMatch(JSON.stringify(r),/PRIVATE_|fingerprint|hostname|roleName|requestKey|cpuHistory|jobId|owner/);
});

test('coverage explains five distinct exclusions without counting them as failures of effective members',async t=>{
  const {fleet,beat,read,submit,claim,finish,p}=await fixture(t);
  const all=['writer','worker','paused','device','global','group','writer'];
  beat('mac','one',all,all.filter(a=>a!=='worker'));
  fleet.settings('mac',{allowedAgents:['writer','global','group','paused'],group:'team'});
  fleet.agentSettings('mac','paused',{paused:true,limit:null,roles:[]},'admin');
  fleet.agentSettings('mac','writer',{paused:false,limit:1,roles:['report']},'admin');
  fleet.policy({name:'*',allowedAgents:['writer','group']},'admin');
  fleet.policy({name:'team',allowedAgents:['writer']},'admin');
  const inspect=()=>read('&nodes=mac&requireTrials=1');
  const r=await inspect();
  assert.equal(r.nodes[0].coverage.length,6);
  assert.deepEqual(r.nodes[0].agents.map(a=>a.id),['writer']);
  assert.deepEqual(member(r).roles,['report']);
  for(const [id,expect] of Object.entries({worker:/Worker/,paused:/暂停/,device:/设备授权/,global:/全局/,group:/资源池/})){
    const m=member(r,id);
    assert.equal(m.eligible,false);assert.equal(m.availability,'unavailable');
    assert.match(m.reason,expect);assert.ok(m.action);
    assert.equal(m.model,'fixture/base');
  }
  await submit('first',[target(r)]);
  const job=claim();
  assert.equal(member(await inspect()).availability,'busy');
  finish(job);
  p.event('备份完成','fixture');
  const after=await inspect();
  assert.equal(after.automaticPass,true);
  assert.equal(member(after).state,'passed');
  assert.equal(after.nodes[0].agentsRequired,1);
});

test('a competing operator finishing at the same timestamp invalidates the preview without creating any part of the batch',async t=>{
  const {read,p,submit,claim,finish,admin,api}=await fixture(t);
  const old=await read();
  const writer=target(old),other=target(old,'writer','other');
  const batch=await submit('from-other-staff',[writer]);
  const queued=await read();
  assert.equal(member(queued).state,'queued');
  assert.equal(member(queued,'writer','other').state,'missing');
  const job=claim();
  assert.equal(member(await read()).state,'running');
  finish(job,{ok:true,output:'PRIVATE_OUTPUT'});
  const mismatch=await read();
  assert.equal(member(mismatch).state,'mismatch');
  assert.equal(member(mismatch).at,member(queued).at);
  assert.equal(member(mismatch).at,mismatch.nodes[0].agents.find(a=>a.id==='writer').latestSuccess);
  assert.notEqual(target(mismatch).version,writer.version);
  for(const raw of [batch.id,batch.items[0].jobId,'other-staff','PRIVATE_OUTPUT',job.lease])assert.ok(!JSON.stringify(mismatch).includes(raw));
  assert.deepEqual((await api('trials')).items,[]);
  assert.equal((await submit(batch.id,[writer],200)).duplicate,true);
  const stale=()=>submit('second',[other,writer],409,admin);
  await stale();
  assert.equal(p.sql('SELECT count(*) n FROM trial_items').get().n,1);
  await submit('second',[other,target(mismatch)],201,admin);
  finish(claim());
  const next=await read();
  assert.equal(member(next).state,'passed');
  assert.equal(member(next,'writer','other').state,'queued');
  assert.equal(member(next).at,member(mismatch).at);
  assert.equal(p.sql('SELECT count(*) n FROM trial_items').get().n,3);
});

test('current trials distinguish in-flight model changes, expiry, cancellation, failure and review before allowing a new confirmation',async t=>{
  const {p,beat,read,submit,claim,finish,advance,api}=await fixture(t);
  const state=async()=>member(await read('&hours=1')).state;
  const send=async(id,status=201)=>submit(id,[target(await read())],status);
  await send('ok');finish(claim());
  advance(3600000);beat();
  assert.equal(await state(),'passed');
  advance(1);assert.equal(await state(),'expired');
  await send('update');
  const inFlight=claim();beat('mac','two');
  assert.equal(await state(),'running');
  finish(inFlight);assert.equal(await state(),'changed');
  await send('fail');finish(claim(),{ok:false,output:'PRIVATE_FAILURE'});
  assert.equal(await state(),'failed');
  await send('audit');
  const unknown=claim();beat('mac','three');
  finish(unknown,{uncertain:true,output:'PRIVATE_UNKNOWN'});
  assert.equal(await state(),'review');
  await send('guard',409);
  const base=await api('readiness');
  await submit('legacy-guard',[target(base)],409);
  p.resolve(unknown.id,{note:'已完成现场核对',expectedAttempt:1},'admin');
  assert.equal(await state(),'changed');
  const {items:[cancel]}=await send('cancel');
  p.action(cancel.jobId,'cancel');
  assert.equal(await state(),'cancelled');
  const retry=await send('retry');
  assert.equal(retry.items.length,1);
});

test('a repeated legacy roster ID is attributed to the same first entry for versioning and invalidation',async t=>{
  const {p,read,submit,claim,finish,beat}=await fixture(t);
  const repeat=(front,tail)=>{
    const node=p.nodes().find(n=>n.id==='mac');
    p.fleet.heartbeat({id:'mac',instance:'worker',workerVersion:releaseVersion,mock:false,cpu:15,memory:35,
      slots:1,tags:[],agents:['writer'],running:[],machine:{...node.machine,checkedAt:p.clock(),
        agents:[front,tail].map(model=>({id:'writer',model:'fixture/'+model}))}});
  };
  beat();repeat('one','old');
  await submit('first',[target(await read())]);finish(claim());
  const rows=async()=>(await read('&nodes=mac&requireTrials=1')).nodes[0].coverage.map(a=>[a.model,a.state]);
  assert.deepEqual(await rows(),[['fixture/one','passed']]);
  repeat('two','old');
  assert.deepEqual(await rows(),[['fixture/two','changed']]);
  await submit('second',[target(await read())]);finish(claim());
  repeat('two','tail');
  assert.deepEqual(await rows(),[['fixture/two','passed']]);
});
