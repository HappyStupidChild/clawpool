// Only an in-memory controller and authenticated loopback requests. Heartbeats below
// report synthetic operation receipts; no command is executed on the host.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash,randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const token=()=>randomBytes(32).toString('base64url');
const start=Date.UTC(2027,5,10,12),minute=60_000,wait=30*minute,run=15*minute;
const empty={pending:0,queued:0,running:0,review:0,done:0,failed:0,rejected:0,cancelled:0};
const ids=result=>result.items.map(o=>o.id);
const backup={nodes:['a'],kind:'backup'};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hidden=/private-|fingerprint|instance|requestId|credential|remoteId|hostname/;
const power=['power.shutdown','power.restart','power.autorestart','power.schedule'];

async function fixture(t,nodes=['a','b','c']){
  t.mock.timers.enable({apis:['setInterval']});
  let now=start;
  const admin=token(),workers=Object.fromEntries(nodes.map(id=>[id,token()]));
  const {pool,server}=createPoolServer({admin,workers,clock:()=>now,file:':memory:',accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,body,key=admin,status=200,requestId){
    const headers={'Content-Type':'application/json'};
    if(key)headers.Authorization='Bearer '+key;
    if(requestId!==undefined)headers['Idempotency-Key']=requestId;
    const result=await fetch(base+path,{method:body===undefined?'GET':'POST',headers,body:JSON.stringify(body),
      redirect:'error',signal:AbortSignal.timeout(5000)});
    const data=await result.json();
    assert.equal(result.headers.get('cache-control'),'no-store');
    if(Array.isArray(status)){
      assert.ok(status.includes(result.status),path+' '+result.status+' '+(data.error??''));
      return {code:result.status,data};
    }
    assert.equal(result.status,status,path+' '+(data.error??''));
    return data;
  }
  const heartbeat=(id,receipt,changes={})=>({
    id,instance:'private-instance-'+id,cpu:12,memory:8,slots:2,agents:['writer'],tags:[],running:[],mock:false,receipt,
    machine:{agents:[{id:'writer'}],skills:[],hostname:'private-host',error:'private-log',power:{operations:power},
      fingerprint:createHash('sha256').update(id).digest('hex'),checkedAt:now,ready:true,gateway:true,managed:true,...changes}
  });
  const beat=(id,receipt,status=200,changes)=>api('worker/heartbeat',heartbeat(id,receipt,changes),workers[id],status);
  const directBeat=(id,receipt)=>pool.transaction(()=>pool.fleet.heartbeat(heartbeat(id,receipt)));
  for(const node of nodes)await beat(node);
  const member=async(role='operator',id='user-'+role)=>(await api('users',{id,role,department:'sales',agents:['writer']},admin,201)).token;
  const submit=(input,key,status=201,requestId)=>api('commands',input,key,status,requestId);
  const detail=(id,key,status)=>api('commands/'+id,undefined,key,status);
  const history=(body={},key,status)=>api('commands/history',body,key,status);
  const receipt=(requestId,key,status)=>api('commands/receipt',{requestId},key,status);
  const decide=(id,verb,expectedStatus,key,status)=>api('commands/'+id+'/'+verb,{expectedStatus},key,status);
  return {api,admin,pool,workers,member,beat,directBeat,submit,detail,history,receipt,decide,advance:ms=>{now+=ms;}};
}

test('only staff see operation data and expiry reads are isolated from Worker state and writes',async t=>{
  const {api,admin,pool,workers,member,submit,detail,history,receipt,decide,advance}=await fixture(t);
  const op=await member(),viewer=await member('viewer'),employee=await member('employee');
  const {token:app}=await api('apps',{id:'external',name:'fixture',capabilities:[
    {id:'draft',agent:'writer',description:'fixture',nodes:['a']}
  ]},admin,201);
  const requestId='private-key';
  const r=await submit({...backup,requestId},op);
  const [id]=r.ids;
  for(const key of [viewer,employee,workers.a,app,null]){
    const status=key===viewer||key===employee?403:401;
    await submit(backup,key,status);
    await history({},key,status);
    await detail(id,key,status);
    await receipt(requestId,key,status);
    await decide(id,'approve','pending',key,status);
  }
  for(const key of [viewer,employee]){
    const state=await api('state',undefined,key);
    assert.deepEqual(state.commands,[]);
    assert.ok(!Object.hasOwn(state,'commandCounts'));
    assert.ok(state.nodes.every(n=>!Object.hasOwn(n,'openCommand')));
  }
  const item={id,node:'a',kind:'backup',actor:'user-operator',args:{},message:'',status:'pending',
    createdAt:start,updatedAt:start,batchId:r.batchId,deadlineAt:start+wait};
  const state=await api('state',undefined,op);
  assert.deepEqual(state.commands,[item]);
  assert.deepEqual(state.nodes.find(n=>n.id==='a').openCommand,{id,status:'pending'});
  assert.equal(state.nodes.find(n=>n.id==='b').openCommand,null);
  assert.deepEqual(state.commandCounts,{...empty,pending:1});
  advance(wait);
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes();
  pool.db.exec('PRAGMA query_only=ON');
  try{
    const list=await history(),row=await detail(id);
    assert.deepEqual(list,{now:start+wait,page:1,pageSize:25,total:1,counts:state.commandCounts,items:[item]});
    assert.deepEqual(row,{...item,now:start+wait,decisions:[]});
    assert.deepEqual(await history({},op),list);
    assert.deepEqual(await detail(id,op),row);
    assert.deepEqual(await receipt(requestId,op),r);
    await receipt(requestId,admin,404);
    const text=JSON.stringify([r,list,row]);
    assert.doesNotMatch(text,hidden);
    for(const key of [op,viewer,employee,admin,workers.a,app])assert.ok(!text.includes(key));
    assert.equal(changes(),before);
  }finally{pool.db.exec('PRAGMA query_only=OFF');}
});

test('racing batch submissions audit once per device and replay the original actor receipt and initial status after changes',async t=>{
  const {api,admin,member,submit,detail,history,receipt,decide}=await fixture(t);
  const op=await member(),other=await member('operator','West');
  const requestId='private-batch';
  const input={nodes:['b','a'],kind:'model.set',args:{model:'vendor/Sales',agent:'writer'}};
  const both={...input,requestId},status=[200,201];
  const results=await Promise.all([
    submit(input,op,status,requestId),submit(both,op,status),submit(both,op,status,requestId)
  ]);
  assert.deepEqual(results.map(r=>r.code).sort(),[200,200,201]);
  const created=results.find(r=>r.code===201).data;
  const {ids:[b,a],batchId}=created;
  assert.match(batchId,uuid);
  assert.notEqual(a,b);
  assert.deepEqual(created,{ids:[b,a],batchId,status:'pending'});
  for(const r of results.filter(r=>r.code===200))assert.deepEqual(r.data,{...created,duplicate:true});
  assert.equal((await detail(b)).node,'b');
  assert.equal((await detail(a)).node,'a');
  await receipt(requestId,other,404);
  await receipt(requestId,admin,404);
  await receipt(requestId.toUpperCase(),op,404);
  await decide(b,'approve','pending');
  await decide(a,'reject','pending');
  assert.deepEqual(await receipt(requestId,op),created);
  assert.deepEqual(await submit({...both,args:{agent:'writer',model:'vendor/Sales'}},op,200),{...created,duplicate:true});
  assert.deepEqual(ids(await history({batchId})),[b,a]);
  for(const patch of [{nodes:['a','b']},{nodes:['c']},{args:{...input.args,model:'vendor/Other'}},{kind:'probe',args:{}}])
    await submit({...both,...patch},op,409);
  await submit(both,op,400,'other-request');
  await receipt('other-request',op,404);
  const distinct=await submit(backup,admin,201,requestId);
  assert.equal(distinct.status,'queued');
  assert.notEqual(distinct.batchId,batchId);
  assert.deepEqual(await receipt(requestId,admin),distinct);
  assert.equal((await history({mine:true},admin)).total,1);
  assert.equal((await history({mine:true},op)).total,2);
  assert.deepEqual((await history({mine:true},other)).counts,empty);
  assert.deepEqual((await history()).counts,{...empty,queued:2,rejected:1});
  const audit=await api('audit');
  assert.deepEqual(audit.filter(r=>r.action==='commands').map(r=>r.target),['b / '+b,'a / '+a,'a / '+distinct.ids[0]]);
  assert.doesNotMatch(JSON.stringify(audit),/private-|vendor|writer/);
});

test('atomic validation of all targets leaves no partial batch or reserved request ID',async t=>{
  const {api,admin,submit,history,receipt,decide}=await fixture(t);
  const requestId='attempt';
  const active=await submit(backup);
  for(const node of ['a','unknown']){
    await submit({nodes:['b',node],kind:'gateway.start',requestId},admin,409);
    await receipt(requestId,admin,404);
    assert.equal((await history({node:'b'})).total,0);
  }
  await decide(active.ids[0],'cancel','queued');
  const result=await submit({nodes:['b','a'],kind:'gateway.start',requestId});
  assert.deepEqual(await receipt(requestId),result);
  assert.equal((await history()).total,3);
  assert.equal((await api('audit')).filter(a=>a.action==='commands').length,3);
});

test('a full Mac blocks the entire addition batch and cancels a queued addition before execution without pausing other work',async t=>{
  const {api,admin,workers,submit,beat,detail,receipt,history}=await fixture(t,['a','b']);
  const agents=[{id:'writer'},...Array.from({length:511},(_,i)=>({id:'id'+i}))];
  const request={nodes:['a','b'],kind:'agent.add',args:{agent:'editor'},requestId:'create-editor'};
  await beat('b',undefined,200,{agents});
  assert.match((await submit(request,admin,409)).error,/512/);
  await receipt(request.requestId,admin,404);
  assert.equal((await history()).total,0);
  await beat('b',undefined,200,{agents:agents.slice(0,-1)});
  const issued=await submit({...request,nodes:['b']});
  const [id]=issued.ids;
  assert.equal((await beat('b',undefined,200,{agents})).command,undefined);
  const cancelled=await detail(id);
  assert.equal(cancelled.status,'cancelled');
  assert.match(cancelled.message,/512/);
  assert.equal((await api('state')).nodes.find(n=>n.id==='b').paused,false);
  assert.deepEqual(await receipt(request.requestId),issued);
  const machine={agents:[],skills:[],checkedAt:start,inventoryOverflow:true,ready:false,gateway:true,managed:true,
    fingerprint:createHash('sha256').update('b').digest('hex'),error:'超过 512 个'};
  await api('worker/heartbeat',{id:'b',instance:'private-instance-b',machine,agents:[],cpu:12,memory:8,slots:2,tags:[],running:[],mock:false},workers.b);
  const blocked=(await api('state')).nodes.find(n=>n.id==='b');
  assert.equal(blocked.machine.inventoryOverflow,true);
  assert.equal(blocked.ready,false);
  await submit({...request,requestId:'after-overflow'},admin,409);
  await beat('b');
  assert.equal((await api('state')).nodes.find(n=>n.id==='b').machine.inventoryOverflow,undefined);
  assert.equal((await submit({...request,requestId:'after-overflow'})).ids.length,2);
});

test('only permitted actors can decide a single current operation; completed transitions retain ordered human decisions',async t=>{
  const {api,admin,member,submit,detail,history,decide}=await fixture(t);
  const op=await member(),other=await member('operator','West'),boss=await member('admin','Boss');
  const batch=await submit({nodes:['a','b','c'],kind:'gateway.restart'},op);
  const [a,b,c]=batch.ids;
  await decide(a,'approve','pending',op,403);
  await decide(a,'reject','pending',other,403);
  await decide(a,'cancel','pending',other,403);
  await decide(a,'approve','queued',admin,409);
  await api('commands/'+a+'/approve',{ids:[a,b]},admin,400);
  await decide(batch.batchId,'approve','pending',admin,409);
  assert.deepEqual((await detail(a)).decisions,[]);
  assert.deepEqual(await decide(a,'approve','pending',boss),{ok:true});
  await decide(a,'cancel','pending',op,409);
  assert.equal((await detail(a)).status,'queued');
  await decide(a,'cancel','queued',op);
  assert.deepEqual((await detail(a)).decisions,[
    {actor:'Boss',verb:'approve',at:start},{actor:'user-operator',verb:'cancel',at:start}
  ]);
  const race=await Promise.all([admin,boss].map(key=>decide(b,'reject','pending',key,[200,409])));
  assert.deepEqual(race.map(r=>r.code).sort(),[200,409]);
  const winner=race[0].code===200?'admin':'Boss';
  assert.deepEqual((await detail(b)).decisions,[{actor:winner,verb:'reject',at:start}]);
  await api('commands/'+c+'/cancel',{},op); // compatibility with older clients
  assert.deepEqual((await detail(c)).decisions,[{actor:'user-operator',verb:'cancel',at:start}]);
  assert.deepEqual((await history({batchId:batch.batchId})).counts,{...empty,rejected:1,cancelled:2});
  const probe=await submit({nodes:['a'],kind:'probe'},op);
  assert.equal(probe.status,'queued');
  await decide(probe.ids[0],'cancel','queued',other,403);
  const audit=await api('audit');
  assert.equal(audit.filter(r=>r.action==='commands/'+b+'/reject').length,1);
});

test('approval resets the 30-minute deadline, delivery starts a 15-minute deadline and an ambiguous result never triggers replay',async t=>{
  const {api,admin,member,beat,submit,detail,history,receipt,decide,advance}=await fixture(t);
  const op=await member(),requestId='lost-reply';
  const input={...backup,requestId};
  const result=await submit(input,op),[id]=result.ids;
  assert.equal((await detail(id)).deadlineAt,start+wait);
  advance(wait-1);
  await decide(id,'approve','pending');
  const approvedAt=start+wait-1;
  const queued=await detail(id);
  assert.equal(queued.deadlineAt,approvedAt+wait);
  assert.equal(queued.updatedAt,approvedAt);
  advance(wait-1);
  const dispatch=await beat('a');
  assert.deepEqual(dispatch.command,{id,kind:'backup',args:{}});
  assert.equal((await beat('a')).command,undefined);
  const running=await detail(id);
  assert.equal(running.status,'running');
  assert.equal(running.deadlineAt,approvedAt+wait-1+run);
  await decide(id,'cancel','queued',op,409);
  advance(run-1);
  assert.equal((await beat('a')).command,undefined);
  assert.equal((await detail(id)).status,'running');
  advance(1);
  assert.equal((await beat('a')).command,undefined);
  const review=await detail(id);
  assert.equal(review.status,'review');
  assert.equal(review.updatedAt,running.deadlineAt);
  assert.equal(review.deadlineAt,null);
  assert.equal((await api('state')).nodes.find(n=>n.id==='a').paused,true);
  assert.deepEqual(await receipt(requestId,op),result);
  assert.deepEqual(await submit(input,op,200),{...result,duplicate:true});
  const late={id,ok:true,message:'private-stale'};
  assert.equal((await beat('a',late)).ack,id);
  assert.deepEqual(await detail(id),review);
  await decide(id,'resolve','review',op,403);
  await decide(id,'resolve','running',admin,409);
  advance(1);
  await decide(id,'resolve','review');
  const resolved=await detail(id);
  assert.equal(resolved.status,'failed');
  assert.deepEqual(resolved.decisions,[{actor:'admin',verb:'approve',at:approvedAt},
    {actor:'admin',verb:'resolve',at:running.deadlineAt+1}]);
  assert.deepEqual(await submit(input,op,200),{...result,duplicate:true});
  assert.equal((await beat('a')).command,undefined);
  assert.deepEqual((await history()).counts,{...empty,failed:1});
});

test('at the exact deadline both legacy and guarded decisions fail before cleanup and timed-out batches stay queryable',async t=>{
  const {admin,member,beat,submit,detail,history,receipt,decide,advance}=await fixture(t);
  const op=await member();
  const pending=await submit({...backup,requestId:'waiting'},op);
  const queued=await submit({kind:'probe',nodes:['b'],requestId:'ready'},op);
  const [a]=pending.ids,[b]=queued.ids;
  advance(wait);
  for(const verb of ['approve','reject','cancel']){
    await decide(a,verb,'pending',admin,409);
    await decide(a,verb,undefined,admin,409);
  }
  await decide(b,'cancel','queued',op,409);
  assert.equal((await beat('b')).command,undefined);
  assert.equal((await beat('a')).command,undefined);
  assert.deepEqual((await history()).counts,{...empty,cancelled:2});
  for(const id of [a,b]){
    const row=await detail(id);
    assert.equal(row.deadlineAt,null);
    assert.deepEqual(row.decisions,[]);
    assert.match(row.message,/期限/);
  }
  assert.deepEqual(await receipt('waiting',op),pending);
  assert.deepEqual(await receipt('ready',op),queued);
  assert.deepEqual(await submit(backup,op,200,'waiting'),{...pending,duplicate:true});
  assert.equal((await beat('a')).command,undefined);
});

test('power requests remain admin-only, single-device, explicitly confirmed and expire after 30 seconds without reissuing',async t=>{
  const {api,admin,member,beat,submit,detail,history,receipt,decide,advance}=await fixture(t);
  const op=await member();
  const input={kind:'power.restart',nodes:['a'],args:{confirm:'a'},requestId:'restart'};
  await submit(input,op,403);
  await submit({...input,nodes:['a','b']},admin,400);
  await submit({...input,args:{confirm:'b'}},admin,400);
  await submit(input,admin,409); // still accepting work
  await api('nodes/a/pause',{});
  await beat('a',undefined,200,{power:{operations:[]}});
  await submit(input,admin,409);
  await receipt('restart',admin,404);
  await beat('a');
  const ordinary=await submit({kind:'backup',nodes:['b']});
  advance(1);
  const batch=await submit(input);
  const [id]=batch.ids;
  const queued=await detail(id);
  assert.deepEqual(queued.args,{});
  assert.equal(queued.deadlineAt,start+30_001);
  assert.deepEqual(ids(await history({status:'queued'})),[id,...ordinary.ids]);
  assert.deepEqual(ids(await history({q:'重启设备'})),[id]);
  advance(30_000);
  await decide(id,'cancel','queued',admin,409);
  assert.equal((await beat('a')).command,undefined);
  assert.equal((await detail(id)).status,'cancelled');
  assert.deepEqual(await receipt('restart'),batch);
  assert.deepEqual(await submit(input,admin,200),{...batch,duplicate:true});
  await submit(input,op,403);
  assert.equal((await beat('a')).command,undefined);
  const change={kind:'power.autorestart',nodes:['a'],args:{confirm:'a',enabled:true},requestId:'power-policy'};
  const {ids:[next]}=await submit(change);
  advance(29_999);
  const sent=await beat('a');
  assert.deepEqual(sent.command,{id:next,kind:'power.autorestart',args:{enabled:true},expiresAt:start+60_001});
  assert.equal((await detail(next)).deadlineAt,start+60_000+run);
  assert.equal((await beat('a',{id:next,ok:true,message:'fixture success'})).ack,next);
  assert.equal((await detail(next)).deadlineAt,null);
  await submit({...change,args:{...change.args,enabled:false}},admin,409);
});

test('literal search intersects actor, kind, node and batch; counts omit only status and never search command arguments',async t=>{
  const {api,admin,member,beat,submit,detail,history,decide,advance}=await fixture(t,['MacA','MacB','MacC']);
  const op=await member('operator','NorthOps');
  const args={model:'vendor/SynthCanary',agent:'writer'};
  const batch=await submit({nodes:['MacA','MacB','MacC'],kind:'model.set',args,requestId:'private-reference'},op);
  const [a,b,c]=batch.ids;
  await decide(a,'approve','pending');
  await decide(b,'approve','pending');
  await decide(c,'reject','pending');
  for(const [id,node,ok] of [[a,'MacA',true],[b,'MacB',false]]){
    assert.deepEqual((await beat(node)).command,{id,kind:'model.set',args});
    const result={id,ok,message:ok?'Report %_ Done':'Fixture Problem'};
    await beat('MacC',result,409);
    await beat(node,result);
    await beat(node,{...result,ok:!ok,message:'private-duplicate'});
    assert.equal((await detail(id)).message,result.message);
  }
  advance(1);
  const {ids:[probe]}=await submit({nodes:['MacA'],kind:'probe'});
  const all={...empty,queued:1,done:1,failed:1,rejected:1};
  const model={...all,queued:0};
  const page=await history();
  assert.deepEqual(page.counts,all);
  assert.deepEqual(ids(page),[probe,c,b,a]);
  for(const q of ['northOPS',' 设置模型 ','MODEL.SET',batch.batchId.slice(4,22).toUpperCase()]){
    assert.deepEqual((await history({q})).counts,model);
    const failed=await history({q,status:'failed'});
    assert.deepEqual(failed.counts,model);
    assert.equal(failed.total,1);
    assert.deepEqual(ids(failed),[b]);
  }
  for(const q of ['report','%','_','%_',a.toUpperCase()])assert.deepEqual(ids(await history({q})),[a]);
  assert.deepEqual(ids(await history({q:'maca'})),[probe,a]);
  assert.deepEqual(ids(await history({q:'PROBLEM'})),[b]);
  for(const q of ['SynthCanary','writer','private-','private-reference','*','x'.repeat(120)])
    assert.deepEqual((await history({q})).counts,empty);
  const match={mine:true,node:'MacA',kind:'model.set',batchId:batch.batchId,q:'report'};
  assert.deepEqual(ids(await history(match,op)),[a]);
  assert.equal((await history(match,admin)).total,0);
  assert.deepEqual((await history({...match,status:'rejected'},op)).counts,{...empty,done:1});
  for(const patch of [{node:'maca'},{node:'MacB'},{kind:'probe'},{batchId:batch.batchId.slice(0,16)}])
    assert.equal((await history({...match,...patch},op)).total,0);
  const state=await api('state');
  assert.deepEqual(state.commandCounts,all);
  assert.deepEqual(state.nodes.find(n=>n.id==='MacA').openCommand,{id:probe,status:'queued'});
  for(const n of state.nodes.filter(n=>n.id!=='MacA'))assert.equal(n.openCommand,null);
  assert.deepEqual(state.commands.find(o=>o.id===b),page.items.find(o=>o.id===b));
  assert.doesNotMatch(JSON.stringify(page),hidden);
});

test('stable same-time pagination separates review, pending, queued and running work from newest terminal operations',async t=>{
  const nodes=Array.from({length:50},(_,i)=>'node-'+i);
  const {api,member,beat,submit,history,decide,advance}=await fixture(t,nodes);
  const op=await member();
  const requestId='full-fifty',batch=await submit({nodes,kind:'backup',requestId},op);
  assert.deepEqual(await api('commands/receipt',{requestId,includeNodes:true},op),{...batch,requestId,nodes});
  for(const id of batch.ids)await decide(id,'reject','pending');
  const {ids:[a,b]}=await submit({nodes:nodes.slice(0,2),kind:'probe'});
  await beat(nodes[0]);
  advance(1);
  await beat(nodes[1]);
  advance(run-1);
  await beat(nodes[0]); // first expiry
  advance(1);
  await beat(nodes[1]);
  const {ids:[c,d,e,f]}=await submit({nodes:nodes.slice(2,6),kind:'probe'});
  await beat(nodes[3]);
  advance(1);
  await beat(nodes[2]);
  const {ids:[g,h]}=await submit({nodes:nodes.slice(6,8),kind:'backup'},op);
  const counts={...empty,review:2,queued:2,running:2,pending:2,rejected:50};
  const ordered=[a,b,h,g,f,e,d,c,...batch.ids.toReversed()];
  for(let page=1;page<=4;page++){
    const result=await history({page});
    assert.equal(result.pageSize,25);
    assert.equal(result.page,page);
    assert.deepEqual(result.counts,counts);
    assert.equal(result.total,58);
    assert.deepEqual(ids(result),ordered.slice((page-1)*25,page*25));
    const terminal=await history({page,status:'rejected'});
    assert.equal(terminal.total,50);
    assert.deepEqual(terminal.counts,counts);
    assert.deepEqual(ids(terminal),batch.ids.toReversed().slice((page-1)*25,page*25));
  }
  assert.equal((await history({page:1_000_000})).items.length,0);
  assert.deepEqual((await api('state')).commandCounts,counts);
});

test('unbatched historical operations remain queryable and never infer a common approval or batch',async t=>{
  const {pool,api,detail,history,decide}=await fixture(t);
  const insert=pool.sql(`INSERT INTO operations(id,node,kind,args,status,message,actor,createdAt,updatedAt,instance)
    VALUES(?,?,'backup','{}',?,'','old-staff',?,?,'private-instance')`);
  insert.run('legacyA','a','rejected',start,start);
  insert.run('legacyB','b','queued',start,start);
  const result=await history({q:'old-staff'});
  assert.deepEqual(ids(result),['legacyB','legacyA']);
  assert.deepEqual((await api('state')).commands,result.items);
  for(const item of result.items){
    assert.equal(item.batchId,null);
    assert.equal(item.deadlineAt,item.status==='queued'?start+wait:null);
    assert.deepEqual(await detail(item.id),{...item,decisions:[],now:start});
  }
  assert.doesNotMatch(JSON.stringify(result),hidden);
  await decide('legacyB','cancel','queued');
  assert.deepEqual((await detail('legacyB')).decisions,[{actor:'admin',verb:'cancel',at:start}]);
  assert.deepEqual((await detail('legacyA')).decisions,[]);
});

test('unknown filters, invalid IDs, extra decisions, credentials and URL parameters fail without triggering operations',async t=>{
  const {api,admin,member,submit,detail,history,receipt,decide}=await fixture(t);
  const op=await member();
  for(const body of [
    {page:0},{page:1.2},{page:'1'},{page:null},{page:1_000_001},{limit:25},{q:null},{q:1},{q:'x'.repeat(121)},
    {q:'broken\nline'},{q:'\ud800'},{q:'\x7f'},{mine:1},{mine:'true'},{mine:null},{status:'complete'},{status:['done']},
    {actor:'admin'},{node:'bad id'},{node:1},{batchId:null},{batchId:'invalid/id'},{kind:'Probe'},{kind:'unsupported'},
    {kind:'constructor'},{kind:'__proto__'},null,[],false
  ])await history(body,admin,400);
  await history({q:'x'.repeat(32768)},admin,413);
  for(const requestId of [null,23,'','bad id','bad/id','x'.repeat(65),['ok'],{},false]){
    await receipt(requestId,admin,400);
    await submit({...backup,requestId},op,400);
  }
  await submit(backup,admin,400,'invalid key');
  await api('commands/receipt',{},admin,400);
  await api('commands/receipt',{requestId:'valid',actor:'admin'},op,400);
  for(const patch of [{nodes:[]},{nodes:['a','a']},{nodes:Array.from({length:51},(_,i)=>'n'+i)},
    {kind:'unknown'},{args:null},{args:{version:'1'}},{args:[]},{actor:'other'},{approve:true}]){
    await submit({...backup,...patch},admin,400);
  }
  for(const [secret,key] of [[admin,admin],[op,op],['cp_'+token(),admin]]){
    const errors=[await history({q:secret},key,400),await receipt(secret,key,400),await submit(backup,key,400,secret),
      await submit({...backup,requestId:secret},key,400)];
    assert.ok(!JSON.stringify(errors).includes(secret));
  }
  await detail('missing',op,404);
  await receipt('missing',op,404);
  assert.deepEqual((await history()).counts,empty);
  const {ids:[id]}=await submit(backup,op);
  for(const [path,body] of [['commands',backup],['commands/history',{}],['commands/receipt',{requestId:'valid'}],
    ['commands/'+id,undefined],['commands/'+id+'/approve',{}]]){
    await api(path+'?page=1',body,admin,400);
    await api(path,body===undefined?{}:undefined,admin,405);
  }
  for(const status of [null,'queued','bad',['pending']])await decide(id,'approve',status,admin,409);
  assert.equal((await detail(id)).status,'pending');
  assert.equal((await history()).total,1);
});

for(const input of [backup,{nodes:['a'],kind:'power.autorestart',args:{confirm:'a',enabled:true}}]){
  test(input.kind+' never starts at or beyond its deadline when the clock advances inside a heartbeat',async t=>{
    const {pool,beat,submit,detail,advance}=await fixture(t,['a']);
    const clock=pool.clock;
    let cancelled=0,started=0;
    // Move the millisecond boundary across the request, without tying it
    // to whether or how often a particular component reads the clock.
    for(let cut=0;cut<=12;cut++){
      const {ids:[id]}=await submit(input);
      const {deadlineAt}=await detail(id);
      let reads=0,reply;
      pool.clock=()=>deadlineAt-(reads++<cut?1:0);
      try{reply=await beat('a');}
      finally{pool.clock=clock;advance(deadlineAt-clock());}
      const row=await detail(id);
      if(reply.command){
        assert.equal(reply.command.id,id);
        assert.equal(row.status,'running');
        assert.ok(row.updatedAt<deadlineAt,'dispatch started at or beyond the deadline');
        assert.equal((await beat('a',{id,ok:true})).ack,id);
        started++;
      }else{
        assert.equal(row.status,'cancelled');
        assert.ok(row.updatedAt>=deadlineAt);
        cancelled++;
      }
    }
    assert.ok(started>0&&cancelled>0);
  });
}

for(const direct of [false,true]){
  test((direct?'direct heartbeat without cleanup':'HTTP heartbeat crossing the deadline after cleanup')+
    ' acknowledges a late receipt but preserves review, pause and agent policy',async t=>{
    const {api,pool,beat,directBeat,submit,detail,advance}=await fixture(t,['a']);
    const policy={roles:['writer-role'],limit:1,paused:false};
    await api('nodes/a/agents/writer',policy);
    const {ids:[id]}=await submit({nodes:['a'],kind:'agent.remove',args:{agent:'writer'}});
    assert.equal((await beat('a')).command.id,id);
    const {deadlineAt}=await detail(id);
    const receipt={id,ok:true,message:'private-late'};
    const clock=pool.clock;
    let reads=0,reply;
    if(direct){
      advance(run);
      reply=directBeat('a',receipt);
    }else{
      pool.clock=()=>deadlineAt-(reads++===0?1:0);
      try{reply=await beat('a',receipt);}
      finally{pool.clock=clock;advance(run);}
    }
    assert.equal(reply.ack,id);
    assert.equal(reply.command,undefined);
    const row=await detail(id);
    assert.equal(row.status,'review');
    assert.equal(row.updatedAt,deadlineAt);
    assert.doesNotMatch(row.message,hidden);
    assert.equal(directBeat('a',receipt).ack,id);
    assert.deepEqual(await detail(id),row);
    const {nodes:[node]}=await api('state');
    assert.equal(node.paused,true);
    assert.deepEqual(node.openCommand,{id,status:'review'});
    assert.deepEqual(node.machine.agents[0].policy,policy);
  });
}

test('opt-in receipt keeps the original actor, request and member order through decisions and migration',async t=>{
  const {api,pool,admin,member,submit,receipt,decide}=await fixture(t);
  const op=await member(),viewer=await member('viewer');
  const requestId='private-ordered',nodes=['b','a'];
  const batch=await submit({nodes,kind:'backup',requestId},op);
  const read=(key=op,status=200,includeNodes=true)=>api('commands/receipt',{requestId,includeNodes},key,status);
  const expected={...batch,nodes,requestId};
  assert.equal(pool.sql('SELECT memberCount FROM operation_batches WHERE batchId=?').get(batch.batchId).memberCount,2);
  assert.deepEqual(await read(),expected);
  assert.deepEqual(await receipt(requestId,op),batch);
  assert.deepEqual(await read(op,200,false),batch);
  await read(viewer,403);await read(admin,404);
  for(const invalid of [1,'true',null,[],{}])await read(op,400,invalid);
  await api('commands/receipt',{requestId,includeNodes:true,actor:'admin'},op,400);
  const other=await submit({nodes:['c'],kind:'probe',requestId},admin);
  assert.deepEqual(await read(admin),{...other,requestId,nodes:['c']});
  await decide(batch.ids[0],'reject','pending');
  assert.deepEqual(await read(),expected);
  pool.sql('UPDATE operation_batches SET memberCount=NULL WHERE batchId=?').run(batch.batchId);
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes();
  assert.deepEqual(await read(),expected);
  assert.equal(changes(),before);
});

test('incomplete or mismatched ordered receipts cannot confirm a submission or trigger a new dispatch',async t=>{
  const {api,pool,member,submit,receipt}=await fixture(t);
  const op=await member(),requestId='private-batch';
  const input={nodes:['c','a','b'],kind:'backup',requestId};
  const batch=await submit(input,op);
  pool.db.exec("UPDATE operations SET node='d' WHERE node='c'");
  await submit(input,op,409);
  pool.db.exec("UPDATE operations SET node='c' WHERE node='d'");
  for(const sql of [
    "UPDATE operations SET actor='admin' WHERE node='a'",
    "UPDATE operations SET node='a' WHERE node='b'",
    "UPDATE operations SET kind='probe' WHERE node='a'",
    "UPDATE operations SET createdAt=createdAt+1 WHERE node='c'",
    "DELETE FROM operations WHERE node='a'",
    'UPDATE operation_members SET ordinal=3 WHERE ordinal=1',
    'DELETE FROM operation_members WHERE ordinal=2'
  ]){
    pool.db.exec('SAVEPOINT damaged');
    try{
      pool.db.exec(sql);
      const errors=[await receipt(requestId,op,409),await api('commands/receipt',{requestId,includeNodes:true},op,409)];
      assert.doesNotMatch(JSON.stringify(errors),hidden);
    }finally{pool.db.exec('ROLLBACK TO damaged; RELEASE damaged');}
    assert.deepEqual(await receipt(requestId,op),batch);
  }
  pool.db.exec('DELETE FROM operation_members WHERE ordinal=2');
  await submit(input,op,409);
  assert.equal(pool.sql('SELECT count(*) n FROM operation_batches').get().n,1);
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,3);
});

const delegatedMachine=(overrides={})=>({
  agents:[{id:'writer'},{id:'qc'}],slotCeiling:2,
  delegation:{create:false,agents:false,slots:false,models:false,skills:false,upgrades:false,
    allowedAgents:['writer'],allowedModels:[],availableModels:['local/m'],allowedSkills:[],removable:[],...overrides}
});

test('dispatch extension requires local delegation on every target and confirms the current heartbeat',async t=>{
  const {api,beat,admin,member,submit,detail,workers}=await fixture(t,['a','b']);
  const open=delegatedMachine({agents:true,slots:true});
  await beat('a',null,200,open);await beat('b',null,200,delegatedMachine());
  const request={nodes:['a','b'],kind:'dispatch.extend',args:{agents:['qc'],slots:4}};
  await submit(request,await member(),403);
  await submit(request,admin,409);
  assert.equal((await api('state')).commands.length,0);
  const viewer=await member('viewer');
  assert((await api('state',undefined,viewer)).nodes.every(n=>!n.machine?.delegation));
  for(const args of [{agents:[],slots:null},{agents:['qc','qc'],slots:3},{agents:['qc'],slots:65},
    {agents:['qc'],slots:3,AGENTS:'untrusted'}])await submit({...request,args},admin,400);
  for(const args of [{agents:['unlisted'],slots:null},{agents:['writer'],slots:null},{agents:[],slots:2}])
    await submit({...request,args},admin,409);
  await beat('b',null,200,open);
  const {ids:[a,b]}=await submit(request);
  assert.equal((await beat('a',null,200,open)).command.id,a);
  // Revoking after a batch was created stops this target before dispatch.
  assert.equal((await beat('b',null,200,delegatedMachine())).command,undefined);
  assert.equal((await detail(b)).status,'cancelled');
  const actual=delegatedMachine({agents:true,slots:true,allowedAgents:['writer','qc']});
  actual.slotCeiling=4;
  await api('worker/heartbeat',{id:'a',instance:'private-instance-a',agents:['writer','qc'],cpu:10,memory:12,
    mock:false,slots:2,running:[],tags:[],receipt:{id:a,ok:true,message:'confirmed'},
    machine:{...actual,managed:true,gateway:true,ready:true,skills:[],checkedAt:start,
      fingerprint:createHash('sha256').update('a').digest('hex')}},workers.a);
  assert.equal((await detail(a)).status,'done');
  const node=(await api('state')).nodes.find(n=>n.id==='a');
  assert.equal(node.slotCeiling,4);
  assert.equal(node.slots,2);
  assert.deepEqual(node.reportedAgents,['writer','qc']);
});

test('delegated agent creation checks ID, models, membership and heartbeat evidence',async t=>{
  const {beat,admin,submit,detail}=await fixture(t,['a']);
  const request={nodes:['a'],kind:'agent.add',args:{agent:'newagent'}};
  await beat('a',null,200,delegatedMachine());
  await submit(request,admin,409);
  const open=delegatedMachine({create:true});
  await beat('a',null,200,open);
  for(const agent of ['main','default','writer','qc','Bad'])await submit({...request,args:{agent}},admin,409);
  const withModel={...request,args:{agent:'newagent',model:'local/m'}};
  await submit(withModel,admin,409);
  const managed=delegatedMachine({create:true,models:true});
  await beat('a',null,200,managed);
  const {ids:[id]}=await submit(withModel);
  assert.equal((await beat('a',null,200,managed)).command.id,id);
  await beat('a',{id,ok:true,message:'not actually present'},200,managed);
  assert.equal((await detail(id)).status,'review');
});
