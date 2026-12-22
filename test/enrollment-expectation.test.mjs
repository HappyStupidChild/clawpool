import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';

const receipt='nodes/mini/enrollment',update=receipt+'/expectation';
const expected={agents:['main'],tags:['old'],slots:2};
const reported={agents:['main','qc'],tags:['web','reports'],slots:5};
const fields=['agents','tags','slots'];

async function setup(t,persistent=false){
  const root=join(import.meta.dirname,'../.local/tmp');
  if(persistent)mkdirSync(root,{recursive:true,mode:0o700});
  const dir=persistent?mkdtempSync(join(root,'expectation-')):null;
  const file=dir?join(dir,'pool.db'):':memory:',admin=randomBytes(32).toString('base64url');
  let server,url,now=Date.UTC(2027,0,1);
  const close=async()=>{if(server?.listening)await new Promise(done=>server.close(done));};
  t.after(async()=>{
    await close();
    if(dir)rmSync(dir,{recursive:true,force:true,maxRetries:3});
  });
  async function restart(){
    await close();
    ({server}=createPoolServer({admin,file,workers:{},clock:()=>now,accountingEnv:{},recoveryEnv:{}}));
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    url='http://127.0.0.1:'+server.address().port+'/api/';
  }
  await restart();
  async function api(path,body,status=200,token=admin){
    const r=await fetch(url+path,{method:body===undefined?'GET':'POST',redirect:'error',
      headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
    const result=await r.json();
    if(status==='invalid')assert.ok(r.status>=400&&r.status<500,path);
    else assert.equal(r.status,status,path+' '+(result.error||''));
    return result;
  }
  const draft={ids:['mini','peer'],expected};
  const {revision}=await api('invitations/preview',draft);
  const {batchId,invitations}=await api('invitations',{...draft,revision,confirm:true,replace:false},201);
  const tokens={};
  for(const {id,code} of invitations)tokens[id]=(await api('enroll',{id,code},200,null)).token;
  async function beat(id='mini',settings=reported){
    await api('worker/heartbeat',{id,instance:'worker',mock:false,cpu:5,memory:20,running:[],...settings,
      machine:{fingerprint:(id==='mini'?'a':'b').repeat(64),gateway:true,ready:true,checkedAt:now,skills:[],
        agents:[{id:'main',name:'助理'},{id:'qc',name:'质检'},{id:'local',name:'仅本机'}]}},200,tokens[id]);
  }
  const member=async role=>(await api('users',{id:'qa-'+role,role,agents:['main'],department:'QA'},201)).token;
  const batch=()=>api('invitations/batches/'+batchId);
  const node=async()=>(await api('state')).nodes.find(n=>n.id==='mini');
  const accept={generation:invitations[0].inviteId,revision:0,action:'accept',fields,reported};
  return {api,accept,beat,batch,member,node,restart,tokens,now:()=>now,advance:ms=>{now+=ms;}};
}

test('enrollment expectations follow only selected heartbeat fields on one Mac, with reset and renewed drift',async t=>{
  const {api,accept,beat,batch,member,restart,now}=await setup(t,true);
  const admin=await member('admin');
  await beat();await beat('peer');
  const original=await api(receipt),peer=await api('nodes/peer/enrollment');
  assert.equal((await batch()).counts.review,2);
  await api(update,{...accept,fields:['agents']},200,admin);
  const first=await api(receipt);
  assert.equal(first.adjustment.actor,'qa-admin');
  assert.equal(first.adjustment.at,now());
  assert.ok(Number.isSafeInteger(first.adjustment.revision)&&first.adjustment.revision>0);
  assert.deepEqual(first.adjustment.expected,{...expected,agents:reported.agents});
  assert.deepEqual(first.expected,original.expected);
  const partial=(await batch()).items[0];
  assert.equal(partial.mismatch,true);
  assert.deepEqual(partial.extraAgents,[]);
  assert.deepEqual(partial.missingTags,['old']);
  await api(update,{...accept,revision:first.adjustment.revision,fields:['tags','slots']});
  const adjusted=await api(receipt);
  assert.ok(adjusted.adjustment.revision>first.adjustment.revision);
  assert.deepEqual(adjusted.adjustment.expected,reported);
  assert.equal(adjusted.generation,original.generation);
  assert.deepEqual(await api('nodes/peer/enrollment'),peer);
  const detail=await batch();
  assert.deepEqual(detail.expected,expected);
  assert.deepEqual(detail.items.map(i=>[i.id,i.mismatch,i.state]),[['mini',false,'ready'],['peer',true,'review']]);
  await restart();
  assert.deepEqual(await api(receipt),adjusted);
  await beat('mini',{agents:['qc','main'],tags:['reports','web'],slots:5});
  assert.equal((await batch()).items[0].mismatch,false);
  await beat('mini',expected);
  const changed=(await batch()).items[0];
  assert.equal(changed.mismatch,true);
  assert.deepEqual(changed.missingAgents,['qc']);
  await api(update,{...accept,revision:adjusted.adjustment.revision,action:'reset',fields:[],reported:expected});
  const reset=await api(receipt);
  assert.equal(reset.adjustment.expected,null);
  assert.ok(reset.adjustment.revision>adjusted.adjustment.revision);
  assert.deepEqual(reset.expected,expected);
  assert.equal((await batch()).items[0].state,'ready');
  await beat();
  assert.equal((await batch()).items[0].mismatch,true);
  await api(update,accept,409);
});

test('accepting an expectation neither grants dispatch access nor replaces worker identity',async t=>{
  const {api,accept,beat,batch,node}=await setup(t);
  await beat();
  await api('nodes/mini/settings',{allowedAgents:['main']});
  await api('nodes/mini/capacity',{limit:1});
  const before=await node();
  assert.deepEqual(before.agents,['main']);
  assert.equal(before.slots,1);
  const reversed={...reported,agents:['qc','main'],tags:['reports','web']};
  await api(update,{...accept,reported:reversed});
  // Reuse the very same worker token and instance.
  await beat();
  const after=await node();
  for(const k of ['agents','reportedAgents','allowedAgents','cap','localSlots','slots','paused'])
    assert.deepEqual(after[k],before[k],k);
  const row=(await batch()).items[0];
  assert.deepEqual([row.mismatch,row.state,row.reason,row.restricted],[false,'review','policy',['qc']]);
  assert.equal((await api(receipt)).generation,accept.generation);
});

test('expectation changes reject stale reports, generations, revisions, offline devices and non-admin requests',async t=>{
  const {api,accept,beat,member,advance,tokens}=await setup(t);
  await beat();
  const original=await api(receipt);
  for(const role of ['employee','viewer','operator'])await api(update,accept,403,await member(role));
  for(const token of [null,tokens.mini])await api(update,accept,401,token);
  for(const invalid of [{fields:[]},{fields:['tags','tags']},{fields:['allowedAgents']},{other:true},
    {action:'replace'},{revision:-1},{reported:{...reported,agents:['main','main']}}])
    await api(update,{...accept,...invalid},'invalid');
  const peer=await api('nodes/peer/enrollment');
  await api(update,{...accept,generation:peer.generation},409);
  await api(update,{...accept,reported:{...reported,agents:['main','local']}},409);
  await beat('mini',{...reported,slots:6});
  await api(update,accept,409);
  await beat();
  advance(30000);
  await api(update,accept,409);
  assert.deepEqual(await api(receipt),original);
  await beat();
  await api(update,{...accept,fields:['tags']});
  const saved=await api(receipt);
  await api(update,{...accept,fields:['slots']},409);
  assert.deepEqual(await api(receipt),saved);
});
