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
  return {api,operator,pool,beat};
}

const make=async api=>api('runtime-templates/save',{id:'',version:0,name:'通用办公',change:{type:'runtime',maxConcurrent:3}});
test('template versioning, stale preview, actor isolation, drift and explicit local overrides',async t=>{
  const {api,operator,pool,beat}=await setup(t);
  const request=(name,body={},status=200,key)=>api('runtime-templates/'+name,body,status,key);
  await request('list',{},403,operator);
  await request('save',{id:'',version:0,name:'敏感',change:{type:'provider',keyAction:'clear'}},400);
  const first=await make(api);
  const spec={...first,nodes:['mac'],overrides:{}};
  const old=await request('preview',spec);
  assert.equal(old.targets[0].blocked,'');
  beat({...report(),revision:'c'.repeat(64)});
  await request('apply',{spec,revision:old.revision,requestId:randomUUID()},409);
  const preview=await request('preview',spec);
  const task={spec,revision:preview.revision,requestId:randomUUID()};
  const receipt=await request('apply',task);
  assert.equal(receipt.ids.length,1);
  assert.equal((await request('apply',task)).duplicate,true);
  const cmd=beat({...report(),revision:'c'.repeat(64)}).command;
  assert.equal(cmd.id,receipt.ids[0]);
  const saved=report();saved.claw.defaults.maxConcurrent=3;
  beat(saved,'mac',{receipt:{id:cmd.id,ok:true}});
  let view=await request('list');
  assert.deepEqual(view.nodes[0].assignment.different,[]);
  assert.ok(!JSON.stringify(view).includes(url));
  assert.ok(!JSON.stringify(view).includes(auth));
  const changed={...report(),revision:'d'.repeat(64)};
  changed.claw.defaults.maxConcurrent=4;beat(changed);
  view=await request('list');
  const b=view.nodes[0].assignment;
  assert.deepEqual(b.different,['maxConcurrent']);
  const accept={node,revision:b.revision,deviceRevision:changed.revision,action:'accept',fields:['maxConcurrent']};
  await request('adjust',accept);
  await request('adjust',accept,409);
  view=await request('list');
  assert.deepEqual(view.nodes[0].assignment.overrides,{maxConcurrent:4});
  const next={...first,name:'办公新版本',change:{type:'runtime',maxConcurrent:4}};
  assert.equal((await request('save',next)).version,2);
  await request('save',next,409);
  const restore=await request('preview',spec);
  assert.equal(restore.targets[0].replacesOverrides,true);
  assert.equal(restore.change.maxConcurrent,3);
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,1);
  await request('adjust',{node,revision:view.nodes[0].assignment.revision,action:'detach'});
  assert.equal((await request('list')).nodes[0].assignment,null);
});
test('blocked member prevents partial dispatch and a single target may override a template field',async t=>{
  const {api,beat,pool}=await setup(t);
  const template=await make(api);
  const r=report();r.permissions.runtime=false;beat(r,'other');
  const spec={...template,nodes:['mac','other'],overrides:{}};
  const preview=await api('runtime-templates/preview',spec);
  assert.match(preview.targets[1].blocked,/授权/);
  await api('runtime-templates/apply',{spec,revision:preview.revision,requestId:randomUUID()},409);
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,0);
  spec.overrides={maxConcurrent:5};
  await api('runtime-templates/preview',spec,400);
  spec.nodes=['mac'];
  assert.equal((await api('runtime-templates/preview',spec)).change.maxConcurrent,5);
  await api('runtime-templates/preview',{...spec,overrides:{model:'work/one'}},400);
});

const grants={create:true,models:false,skills:true,agents:false,slots:false,upgrades:false,
  allowedAgents:['main'],allowedModels:['work/one'],availableModels:['work/one'],allowedSkills:['report'],removable:[]};
const transferSpec={source:'mac',agent:'main',target:'other',member:'analyst',skills:false,move:true};
test('agent transfers hold the destination through setup and skill verification until manual handoff',async t=>{
  const {api,pool,beat,operator}=await setup(t);
  const skill={name:'report',enabled:true,eligible:true,editable:true};
  const primary={id:'main',model:'work/one',skills:[skill]};
  const heartbeat=(node,active=false,receipt,enabled=false)=>{
    const agents=active?[primary,{id:'analyst',model:'work/one',skills:[{...skill,enabled}]}]:[primary];
    return pool.transaction(()=>pool.fleet.heartbeat({id:node,instance:'qa',receipt,mock:false,cpu:0,memory:0,slots:2,
      agents:agents.map(a=>a.id),tags:[],running:[],machine:{fingerprint:(node==='mac'?'b':'c').repeat(64),
      agents,skills:[skill],delegation:{...grants,allowedAgents:agents.map(a=>a.id)},checkedAt:Date.now(),ready:true,managed:true,gateway:true}}));
  };
  heartbeat('mac');heartbeat('other');
  const spec={...transferSpec,skills:true};
  const request=(path,data={},status=200,key)=>api('agent-transfers/'+path,data,status,key);
  await request('preview',spec,403,operator);
  await request('preview',{...spec,member:'main'},400);
  await request('preview',{...spec,source:'other'},400);
  const {revision}=await request('preview',spec);
  const task={spec,revision,requestId:randomUUID()};
  const {id}=await request('start',task);
  assert.equal((await request('start',task)).duplicate,true);
  await request('start',{...task,spec:{}},409);
  const add=heartbeat('other').command;
  assert.equal(add.kind,'agent.add');
  heartbeat('other',true,{id:add.id,ok:true});
  const roster=id=>pool.nodes().find(n=>n.id===id).agents;
  assert.deepEqual(roster('other'),['main']);
  const item=async()=>(await request('list')).items[0];
  for(const kind of ['agent.remove','agent.skills','model.set']){
    const args={agent:'analyst',...(kind==='agent.skills'?{skills:['report']}:kind==='model.set'?{model:'work/one'}:{})};
    assert.throws(()=>pool.fleet.submit({kind,args,nodes:['other'],requestId:randomUUID()},master),/正在迁移/);
  }
  assert.equal((await item()).next,'skills',(await item()).reason);
  await request('advance',{id,operation:add.id,action:'complete'},409);
  await request('advance',{id,operation:add.id,action:'skills'});
  const set=heartbeat('other',true).command;
  assert.equal(set.kind,'agent.skills');
  heartbeat('other',true,{id:set.id,ok:true},true);
  assert.deepEqual(roster('other'),['main']);
  assert.equal((await item()).next,'complete',(await item()).reason);
  await request('advance',{id,operation:add.id,action:'complete'},409);
  await request('advance',{id,operation:set.id,action:'complete'});
  assert.deepEqual(roster('other'),['main','analyst']);
  assert.deepEqual(roster('mac'),[]);
  assert.equal((await item()).stage,'done');
  assert.equal(pool.sql("SELECT count(*) n FROM operations WHERE kind='agent.remove'").get().n,0);
});
test('legacy target, unauthorized model, secrets and incompatible device are rejected before creation',async t=>{
  const {api,pool,beat}=await setup(t);
  const preview=(s,status)=>api('agent-transfers/preview',s,status);
  beat(report(),'other');
  await preview(transferSpec,409);
  beat(report(),'other',{delegation:{...grants,allowedModels:[]}});
  await preview(transferSpec,409);
  await preview({...transferSpec,credentials:'no'},400);
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,0);
});

test('reported provider IDs can be drafted without a worker grant and remain blocked for application',async t=>{
  const {api,beat}=await setup(t);
  beat({...report(),models:[]});
  const n=(await api('runtime-templates/list',{})).nodes[0];
  assert.deepEqual(n.models,[]);
  assert.ok(n.discoveredModels.includes('work/one'));
  const template=await api('runtime-templates/save',{id:'',version:0,name:'待授权',change:{type:'runtime',model:'work/one'}});
  const spec={...template,nodes:[n.node],overrides:{}};
  const view=await api('runtime-templates/preview',spec);
  assert.match(view.targets[0].blocked,/WORKER_MODELS/);
  await api('runtime-templates/apply',{spec,requestId:randomUUID(),revision:view.revision},409);
});
