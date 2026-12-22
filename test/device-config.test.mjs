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
  function beat(configuration=report(),id=node){
    return pool.transaction(()=>fleet.heartbeat({id,instance:'qa',mock:false,cpu:0,memory:0,slots:1,
      agents:['main'],tags:[],running:[],machine:{configuration,fingerprint:(id===node?'b':'c').repeat(64),hostname:'safe',
        agents:[{id:'main',model:'work/one'}],skills:[],checkedAt:Date.now(),ready:true,managed:true,gateway:true}}));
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
