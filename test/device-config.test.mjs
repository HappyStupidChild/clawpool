import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {inspectClaw} from '../lib/claw-config.mjs';
import {validSeal,validChange,changeIssue,validPermissions} from '../lib/device-settings.mjs';
import {operationDetail} from '../lib/operation-history.mjs';

const token=()=>randomBytes(32).toString('base64url'),node='mac',url='https://gateway.example.invalid/v1';
const auth=token(),revision='a'.repeat(64);
function report(){
  const r={protocol:1,checkedAt:Date.now(),revision,writable:true,publicKey:'',reason:'',
    permissions:{runtime:true,mac:false,providers:[{id:'work',urls:[url],keys:true}]},models:['work/one'],
    claw:inspectClaw({models:{providers:{work:{baseUrl:url,apiKey:auth,api:'openai-completions',models:[{id:'one'}]}}}})};
  return r;
}
async function setup(t){
  const admin=token();
  const {server,pool,fleet}=createPoolServer({file:':memory:',admin,workers:{mac:token(),other:token()}});
  const operator=pool.access.issue({id:'staff',role:'operator'},master).token;
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(r=>server.close(r)));
  function beat(configuration=report(),id=node,{receipt,...state}={}){
    return pool.transaction(()=>fleet.heartbeat({id,instance:'qa',receipt,mock:false,cpu:0,memory:0,slots:1,
      agents:['main'],tags:[],running:[],machine:{configuration,fingerprint:(id===node?'b':'c').repeat(64),hostname:'safe',
        agents:[{id:'main',model:'work/one'}],skills:[],checkedAt:Date.now(),ready:true,managed:true,gateway:true,...state}}));
  }
  const api=async(path,data,expected=200,key=admin)=>{
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      headers:{authorization:'Bearer '+key,'content-type':'application/json'},
      method:data?'POST':'GET',body:data?JSON.stringify(data):undefined});
    const raw=await r.text();
    assert(!raw.includes(auth));
    assert.equal(r.status,expected,path+' '+(r.ok?'':JSON.parse(raw).error));
    return JSON.parse(raw);
  };
  const prepared=report();
  prepared.claw.providers[0].apiKey=auth;prepared.claw.gateway.token=auth;prepared.reason=auth;
  beat(prepared);
  return {api,operator,pool,beat,fleet};
}
const plan=()=>({targets:[{node,revision}],change:{type:'runtime',maxConcurrent:4},requestId:randomUUID()});
test('config inventory is admin-only and isolated from the standard inventory and history',async t=>{
  const {api,operator,pool}=await setup(t);
  const data={nodes:[node]};
  await api('device-config/read',data,403,operator);
  await api('device-config/apply',plan(),403,operator);
  const r=await api('device-config/read',data);
  assert.equal(r.items[0].configuration.claw.providers[0].baseUrl,url);
  assert(!JSON.stringify(await api('state')).includes(url));
  assert(!pool.sql('SELECT machine FROM inventory WHERE node=?').get(node).machine.includes(url));
  await api('commands',{kind:'config.apply',args:{},nodes:[node]},400);
  await api('device-config/apply',{...plan(),change:{type:'runtime',apiKey:auth}},400);
  const b=plan();b.targets[0].seal=auth;
  await api('device-config/apply',b,409);
  assert.equal(pool.sql('SELECT COUNT(*) n FROM operations').get().n,0);
});
test('a stale batch member blocks all writes, revisions are checked again at dispatch, private payload expires',async t=>{
  const {api,beat,pool}=await setup(t);
  beat(report(),'other');
  const b=plan();
  b.targets.push({node:'other',revision:'0'.repeat(64)});
  await api('device-config/apply',b,409);
  assert.equal(pool.sql('SELECT COUNT(*) n FROM operations').get().n,0);
  b.targets[1].revision=revision;
  const receipt=await api('device-config/apply',b);
  assert((await api('device-config/apply',b)).duplicate);
  assert.equal((await api('commands/receipt',{requestId:b.requestId})).batchId,receipt.batchId);
  assert.deepEqual(beat().command.args,{revision,change:b.change});
  assert.equal(beat({...report(),revision:'1'.repeat(64)},'other').command,undefined);
  assert.equal(operationDetail(pool,receipt.ids[1]).status,'cancelled');
  assert.equal(pool.sql('SELECT COUNT(*) n FROM configuration_writes').get().n,0);
  assert(!JSON.stringify(operationDetail(pool,receipt.ids[0])).includes(revision));
});
test('local policy cannot grant arbitrary URLs or send an existing key to another destination',()=>{
  const r=report();
  const c={type:'provider',id:'work',baseUrl:'https://new.example.invalid/v1',keyAction:'keep'};
  assert(changeIssue(r,c));
  r.permissions.providers[0].urls.push(c.baseUrl);
  assert(changeIssue(r,c));
  assert(changeIssue(r,{...c,keyAction:'rotate'}));
  for(const baseUrl of ['http://example.invalid/','https://x.invalid/a?token=a','file:///etc','https://user@test.invalid']){
    assert(!validChange({...c,baseUrl}));
    assert(!validPermissions({...r.permissions,providers:[{id:'work',urls:[baseUrl],keys:true}]}));
  }
  assert(!validSeal({wrapped:auth,iv:'bad',data:'bad'}));
  assert(changeIssue(r,{type:'runtime',model:'unlisted/model'}));
  assert(changeIssue(r,{type:'provider',id:'work',keyAction:'keep',model:{id:'one',maxTokens:1000,contextWindow:500}}));
  assert(!changeIssue(r,{type:'runtime',timeoutSeconds:120}));
  assert(changeIssue(r,{type:'mac',action:{awakeMinutes:30}}));
});

test('diagnostics track dispatch, acknowledgement, file verification, runtime proof and local changes independently',async t=>{
  const {api,beat,pool,operator}=await setup(t);
  const inspect=async()=> (await api('device-config/read',{nodes:[node]})).items[0].diagnostics;
  const pick=async field=>(await inspect()).rows.find(r=>r.key===field);
  const state={slotCeiling:8,followAgents:false,activation:{agents:['main'],limit:1,follow:false,cli:'work/two'}};
  const r=report();
  r.claw.defaults.maxConcurrent=2;
  r.claw.defaults.model='work/one';
  beat(r,node,state);
  assert.equal((await pick('model')).status,'pending');
  assert.equal((await pick('slots')).status,'matched');
  const submission=await api('device-config/apply',plan());
  const id=submission.ids[0];
  assert.equal((await pick('maxConcurrent')).status,'queued');
  assert.equal(beat(r,node,state).command.id,id);
  assert.equal((await pick('maxConcurrent')).status,'running');
  beat(r,node,{...state,activation:{...state.activation,applying:id}});
  assert.equal((await pick('maxConcurrent')).status,'received');
  r.claw.defaults.maxConcurrent=4;
  r.revision='2'.repeat(64);
  beat(r,node,{...state,receipt:{id,ok:true,message:'已回读'}});
  const item=await pick('maxConcurrent');
  assert.equal(item.status,'unverified');
  assert.equal(item.receipt,'done');
  assert.equal(item.rollback,2);
  const old=(await inspect()).revision;
  r.claw.defaults.maxConcurrent=6;
  r.revision='3'.repeat(64);
  beat(r,node,state);
  const drift=await pick('maxConcurrent');
  assert.equal(drift.status,'drift');
  assert.equal(drift.restore,4);
  const reconcile={action:'except',field:'maxConcurrent',node,revision:old};
  await api('device-config/reconcile',reconcile,409);
  reconcile.revision=(await inspect()).revision;
  await api('device-config/reconcile',reconcile,403,operator);
  await api('device-config/reconcile',reconcile);
  assert.equal((await pick('maxConcurrent')).status,'except');
  await api('device-config/reconcile',{...reconcile,action:'accept'},409);
  await api('device-config/reconcile',{...reconcile,action:'accept',revision:(await inspect()).revision});
  assert.equal((await pick('maxConcurrent')).target,6);
  assert.equal((await inspect()).history[0].field,'maxConcurrent');
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,1);
  for(const tab of ['config_observed','config_drift','config_targets']){
    const raw=JSON.stringify(pool.sql('SELECT * FROM '+tab).all());
    assert(!raw.includes(url)&&!raw.includes(auth));
  }
  pool.sql('DELETE FROM inventory WHERE node=?').run(node);
  assert.equal(pool.sql('SELECT count(*) n FROM config_targets').get().n,0);
});

test('stale or absent evidence cannot be accepted, and older Worker reports do not imply runtime success',async t=>{
  const {api,beat}=await setup(t);
  const inspect=async()=> (await api('device-config/read',{nodes:[node]})).items[0].diagnostics;
  assert.equal((await inspect()).rows.find(r=>r.key==='slots').status,'unverified');
  const stale=report();
  stale.checkedAt-=180000;
  beat(stale);
  const d=await inspect();
  assert.equal(d.complete,false);
  await api('device-config/reconcile',{node,field:'model',action:'accept',revision:d.revision},409);
  assert.equal(d.rows.find(r=>r.key==='model').status,'stale');
  beat(report(),node,{slotCeiling:2,activation:{agents:['main'],limit:4,follow:false}});
  assert.equal((await inspect()).workerEvidence,false);
});

test('fleet overview separates partial reports and runtime differences without serializing credential details',async t=>{
  const {api,beat,operator,fleet}=await setup(t);
  const r=report();
  r.claw.defaults.model='work/one';
  const body={nodes:[node,'other','new']};
  const extra={slotCeiling:4,followAgents:false,activation:{limit:1,agents:['main'],follow:false,cli:'work/two'}};
  beat(r,node,extra);
  beat(report(),'other');
  await api('device-config/overview',body,403,operator);
  await api('device-config/overview',{nodes:Array.from({length:51},(_,i)=>'n'+i)},400);
  const result=await api('device-config/overview',body);
  assert.deepEqual(result.items.map(i=>i.state),['attention','partial','offline']);
  assert.ok(!JSON.stringify(result).includes(url));
  assert.ok(!JSON.stringify(result).includes('work/'));
  extra.activation.cli='work/one';
  beat(r,node,extra);
  assert.equal((await api('device-config/overview',body)).items[0].state,'observed');
  fleet.agentSettings(node,'main',{paused:true,limit:null,roles:[]},master.id);
  const paused=(await api('device-config/overview',body)).items[0];
  assert.equal(paused.state,'attention');
  assert.ok(paused.issues.includes('当前策略下没有接单智能体'));
  fleet.agentSettings(node,'main',{paused:false,limit:null,roles:[]},master.id);
  const {diagnostics}= (await api('device-config/read',{nodes:[node]})).items[0];
  const proposal=plan();
  proposal.targets[0].diagnosisRevision=diagnostics.revision;
  await api('device-config/reconcile',{node,action:'accept',field:'model',revision:diagnostics.revision});
  await api('device-config/apply',proposal,409);
});
