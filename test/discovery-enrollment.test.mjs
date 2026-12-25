import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const discovery={ids:['mini'],setup:{discover:true,names:['质检机']}};
const expected={agents:['main'],tags:[],slots:2};
const prefix='nodes/mini/',commission=prefix+'commission',preview='invitations/preview';
const request=generation=>({generation,agents:['main','qc'],limit:5});

async function setup(t,persistent=false){
  const root=join(import.meta.dirname,'../.local/tmp');
  if(persistent)mkdirSync(root,{recursive:true,mode:0o700});
  const dir=persistent?mkdtempSync(join(root,'commission-')):null;
  const file=dir?join(dir,'pool.db'):':memory:',admin=key();
  let now=Date.UTC(2026,10,1),server,url,pool;
  const close=async()=>{if(server?.listening)await new Promise(done=>server.close(done));};
  t.after(async()=>{
    await close();
    if(dir)rmSync(dir,{recursive:true,force:true,maxRetries:3});
  });
  async function restart(){
    await close();
    ({server,pool}=createPoolServer({admin,file,workers:{},clock:()=>now,accountingEnv:{},recoveryEnv:{}}));
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    url='http://127.0.0.1:'+server.address().port+'/api/';
  }
  await restart();
  async function api(path,body,status=200,token=admin){
    const res=await fetch(url+path,{method:body===undefined?'GET':'POST',redirect:'error',
      headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
      body:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,status,path+' '+(data.error||''));
    return data;
  }
  async function issue(body=discovery){
    const {revision,items}=await api(preview,body);
    return api('invitations',{...body,revision,replace:items.some(item=>item.state==='active'),confirm:true},201);
  }
  async function enroll({id,code}){
    const {token}=await api('enroll',{id,code},200,null);
    const fingerprint=randomBytes(32).toString('hex'),identity={id,instance:'worker'};
    const beat=({agents=['main'],machine,...rest}={},status=200)=>api('worker/heartbeat',{
      ...identity,agents,tags:[],slots:2,running:[],mock:false,cpu:3,memory:4,...rest,
      machine:machine===null?undefined:{fingerprint,hostname:'Mac',gateway:true,ready:true,checkedAt:now,
        slotCeiling:2,agents:[{id:'main',name:'助理'},{id:'qc',name:'质检'}],skills:[],...machine}
    },status,token);
    const claim=async()=>(await api('worker/claim',identity,200,token)).job;
    const node=async()=>(await api('state')).nodes.find(n=>n.id===id);
    const submit=async(agent='main')=>(await api('jobs',{agent,pin:id,prompt:'test'},201)).id;
    return {beat,claim,node,submit,token};
  }
  const member=async role=>(await api('users',{id:'qa-'+role,role,agents:['main'],department:'QA'},201)).token;
  const audit=()=>pool.sql("SELECT target FROM audits WHERE action='nodes/mini/commission'").all().map(r=>r.target);
  return {admin,api,issue,enroll,member,restart,audit,now:()=>now,advance:ms=>{now+=ms;}};
}

test('discovery setup is checked, bound to the preview and stored only for the issued generation',async t=>{
  const {api,issue,enroll,admin}=await setup(t);
  for(const invalid of [null,{},[],{names:[],discover:true},{names:['a','b'],discover:true},
    {names:['a'],discover:1},{names:['a'],discover:true,unknown:1}])
    await api(preview,{ids:['mini'],setup:invalid},400);
  for(const name of [1,'a\nb','a\u2028b','机'.repeat(65),admin,'token=private',randomBytes(24).toString('base64url')])
    await api(preview,{ids:['mini'],setup:{discover:true,names:[name]}},400);
  await api(preview,{...discovery,expected},400);
  const {revision}=await api(preview,discovery);
  for(const setup of [undefined,{discover:false,names:['质检机']},{discover:true,names:['其他']}])
    await api('invitations',{ids:['mini'],setup,revision,confirm:true,replace:false},409);
  const first=await issue();
  const second=await issue({ids:['mini','other'],expected,setup:{discover:false,names:['办公机','']}});
  const previous=await api('invitations/batches/'+first.batchId);
  assert.deepEqual(previous.items,[{id:'mini',name:'质检机',state:'inactive'}]);
  await api('enroll',first.invitations[0],401,null);
  const {node,beat,submit,claim}=await enroll(second.invitations[0]);
  await beat();
  assert.equal((await node()).name,'办公机');
  assert.equal((await node()).setupPending,undefined);
  assert.equal((await api(prefix+'enrollment')).discover,undefined);
  assert.deepEqual((await api('invitations/batches/'+second.batchId)).items.map(i=>i.name),['办公机','']);
  await api(commission,request(second.invitations[0].inviteId),409);
  await api(prefix+'settings',{name:'更新后'});
  await beat();
  assert.equal((await node()).name,'更新后');
  const job=await submit();
  assert.equal((await claim()).id,job);
  const legacy=await api('invitations',{ids:['legacy']},201);
  assert.deepEqual((await api('invitations/batches/'+legacy.batchId)).items,[{id:'legacy',state:'waiting'}]);
});

test('pending discovery survives restart and pause/resume, commissioning preserves independent policies and local grants',async t=>{
  const {api,issue,enroll,restart,audit}=await setup(t,true);
  const {batchId,invitations:[ticket]}=await issue();
  const {node,beat,submit,claim}=await enroll(ticket);
  const generation=(await api('state')).enrollmentRefs.mini;
  assert.equal(generation,ticket.inviteId);
  const config=request(generation);
  await api(commission,config,409);
  await beat({machine:{agents:[]}},400);
  assert.equal(await node(),undefined);
  await beat();
  assert.equal((await api(prefix+'enrollment')).discover,true);
  const current=await node();
  assert.equal(current.name,'质检机');
  assert.equal(current.setupPending,true);
  const check=(await api('device-config/overview',{nodes:['mini']})).items[0];
  assert.equal(check.state,'attention');
  assert.ok(check.issues.includes('待确认接单设置'));
  assert.deepEqual(current.agents,[]);
  assert.deepEqual(current.reportedAgents,['main']);
  assert.equal(current.ready,false);
  assert.equal(current.freeSlots,0);
  assert.match(current.machine.agents[0].dispatch.reason,/待管理员勾选/);
  const statusAlert=(await api('state')).alerts.find(item=>item.node==='mini');
  assert.equal(statusAlert.level,'warn');
  assert.match(statusAlert.message,/接单设置/);
  const status=(await api('invitations/batches/'+batchId)).items[0];
  assert.deepEqual([status.state,status.reason],['review','setup']);
  const id=await submit();
  await api(prefix+'pause',{});
  await api('nodes/intake',{ids:['mini'],paused:false});
  await api(prefix+'resume',{});
  await api(prefix+'settings',{allowedAgents:['main']},409);
  await api(prefix+'capacity',{limit:6,defer:true},409);
  await api(prefix+'settings',{name:'现场设备',group:'ops',department:'QA',autoThrottle:true});
  await api(prefix+'agents/main',{paused:false,limit:1,roles:['reader']});
  assert.equal((await beat()).dispatchRequest,undefined);
  assert.equal(await claim(),null);
  await restart();
  await beat();
  assert.equal((await node()).setupPending,true);
  assert.equal(await claim(),null);
  await api(prefix+'pause',{});
  assert.deepEqual(await api(commission,config),{ok:true});
  await api(commission,config,409);
  assert.deepEqual(audit(),['mini']);
  assert.deepEqual(await beat(),{ok:true,dispatchLimit:2,dispatchRequest:{slots:5,agents:['qc']}});
  const commissioned=await node();
  assert.equal(commissioned.setupPending,undefined);
  assert.deepEqual([commissioned.name,commissioned.group,commissioned.department,commissioned.localThrottle],
    ['现场设备','ops','QA',true]);
  assert.deepEqual(commissioned.allowedAgents,['main','qc']);
  assert.deepEqual(commissioned.agents,['main']);
  assert.deepEqual(commissioned.machine.agents[0].policy,{paused:false,limit:1,roles:['reader']});
  assert.deepEqual([commissioned.cap,commissioned.slots,commissioned.paused],[5,2,true]);
  assert.equal(await claim(),null);
  await restart();
  await beat();
  assert.equal((await node()).setupPending,undefined);
  await api(prefix+'resume',{});
  assert.equal((await claim()).id,id);
  const qc=await submit('qc');
  assert.equal(await claim(),null);
  assert.deepEqual(await beat({agents:['main','qc'],machine:{slotCeiling:6}}),{ok:true,dispatchLimit:5});
  assert.equal((await claim()).id,qc);
});

test('commission requires admin, exact generation and fresh inventory, including when no agents are pre-authorized',async t=>{
  const {api,issue,enroll,member,audit,advance,now}=await setup(t);
  const old=await issue(),{invitations:[ticket]}=await issue();
  const {node,beat,token}=await enroll(ticket);
  const config=request(ticket.inviteId);
  await beat({machine:null});
  assert.equal((await node()).setupPending,true);
  await api(commission,config,409);
  await beat({agents:[]});
  for(const role of ['viewer','employee','operator'])await api(commission,config,403,await member(role));
  for(const key of [null,token])await api(commission,config,401,key);
  await api(commission,request(old.invitations[0].inviteId),409);
  await api(commission+'?extra=1',config,400);
  for(const changed of [{extra:true},{generation:null},{agents:[]},{agents:['main','main']},{agents:['qc','']},
    {agents:Array.from({length:257},(_,i)=>'a'+i)},{limit:0},{limit:65},{limit:'2'},{limit:1.5}])
    await api(commission,{...config,...changed},400);
  await api(commission,{...config,agents:['main','absent']},409);
  advance(21000);
  await api(commission,config,409);
  for(const checkedAt of [now()-90_000,now()+90_000]){
    await beat({agents:[],machine:{checkedAt}});
    await api(commission,config,409);
  }
  assert.equal((await node()).setupPending,true);
  assert.equal((await node()).cap,null);
  assert.deepEqual(audit(),[]);
  await beat({agents:[],machine:{checkedAt:now()+5000}});
  await api(commission,{...config,limit:1},200,await member('admin'));
  assert.deepEqual(await beat({agents:[]}),{ok:true,dispatchLimit:1,dispatchRequest:{slots:null,agents:['main','qc']}});
  assert.equal((await node()).ready,false);
});


test('identical display names and agent IDs do not share a commissioning decision',async t=>{
  const {api,issue,enroll,audit}=await setup(t);
  const {invitations:[a,b]}=await issue({ids:['mini','other'],setup:{discover:true,names:['同名','同名']}});
  const left=await enroll(a),right=await enroll(b);
  await left.beat();
  await right.beat();
  assert.equal((await left.node()).name,(await right.node()).name);
  await api(commission,request(b.inviteId),409);
  await api(commission,{...request(a.inviteId),agents:['main'],limit:2});
  const queued=await right.submit(),available=await left.submit();
  assert.equal(await right.claim(),null);
  assert.equal((await left.claim()).id,available);
  assert.equal((await right.node()).setupPending,true);
  assert.equal((await right.node()).cap,null);
  assert.deepEqual(audit(),['mini']);
  await api('nodes/other/commission',request(b.inviteId));
  assert.equal((await right.claim()).id,queued);
});
