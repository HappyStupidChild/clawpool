// Exercise the public transports, including retries across REST and MCP.
// Only synthetic Worker heartbeats and leases touch the loopback controller.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';

const token=()=>randomBytes(32).toString('base64url');
const date=Date.UTC(2027,0,4,12);
const direct={id:'draft',description:'Original service',agent:'main',nodes:['alpha'],approval:false};
const removed={...direct,id:'legacy',approval:true};
const unchanged={...removed,id:'unchanged',nodes:['alpha','beta']};
const added={...direct,id:'added',description:'New service'};
const moved={...direct,agent:'copydesk',byRole:true,tag:'office',skill:'office.export',desktop:true,
  approval:true,nodes:['beta'],timeoutSec:120,description:'Revised service'};
const initial={dailyLimit:40,maxActive:12,capabilities:[direct,removed,unchanged]};
const update={revision:0,dailyLimit:32,maxActive:10,capabilities:[moved,added,{...unchanged,nodes:['beta','alpha']}]};
const emptyImpact={pending:0,queued:0,running:0};
const input=(requestId,capability='draft')=>({requestId,capability,prompt:'private-command-'+requestId});
const grants=(id,op)=>'apps/'+id+'/grants/'+op;
const approval=(id,app='desk')=>'apps/'+app+'/jobs/'+id+'/approve';
const confirm=(body,preview)=>({...body,confirm:true,confirmId:preview.id,changeId:randomUUID(),confirmation:preview.confirmation});
const ids=rows=>rows.map(x=>x.id);

async function fixture(t,{persist=false}={}){
  const admin=token(),workers={alpha:token(),beta:token(),waiting:token()};
  let server,base,dir,now=date;
  if(persist){
    mkdirSync('.local/tmp',{recursive:true});
    dir=mkdtempSync('.local/tmp/grants-http-');
  }
  const stop=async()=>{if(server?.listening)await new Promise(resolve=>server.close(resolve));};
  t.after(async()=>{await stop();if(dir)rmSync(dir,{force:true,recursive:true});});
  async function open(){
    await stop();
    ({server}=createPoolServer({admin,workers,file:dir?join(dir,'test.db'):':memory:',
      clock:()=>now,accountingEnv:{},recoveryEnv:{}}));
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    base='http://127.0.0.1:'+server.address().port;
  }
  await open();
  async function api(path,body,key=admin,status=200,extra={}){
    const headers={'Content-Type':'application/json',...extra};
    if(key)headers.authorization='Bearer '+key;
    const r=await fetch(base+(path==='mcp'?'/mcp':'/api/'+path),{
      method:body===undefined?'GET':'POST',headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(5000)});
    const value=await r.json();
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.ok([status].flat().includes(r.status),path+' expected '+status+' got '+r.status+' '+(value.error??''));
    return value;
  }
  async function tool(key,action,args={},options={}){
    const {legacy=false,error=false}=options,name='clawpool_'+action;
    const version=legacy?'2025-11-25':'2026-07-28';
    const params={name,arguments:args};
    const headers={accept:'application/json, text/event-stream','mcp-protocol-version':version};
    if(!legacy){
      params._meta={'io.modelcontextprotocol/protocolVersion':version,'io.modelcontextprotocol/clientCapabilities':{}};
      headers['mcp-method']='tools/call';
      headers['mcp-name']=name;
    }
    const {result}=await api('mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params},key,200,headers);
    assert.equal(result.isError,error,action);
    assert.ok(!JSON.stringify(result).includes(key));
    if(!error){
      assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
      return result.structuredContent;
    }
  }
  const worker=(id,method,data={})=>api('worker/'+method,{id,instance:'fixture-'+id,...data},workers[id]);
  async function beat(id){
    await worker(id,'heartbeat',{agents:['main','writer'],tags:['office'],cpu:1,memory:2,slots:8,running:[],mock:false,
      machine:{gateway:true,ready:true,checkedAt:now,fingerprint:(id==='alpha'?'a':'b').repeat(64),
        hostname:'private-host',agents:[{id:'main',skills:[]},{id:'writer',skills:[{name:'office.export',enabled:true,eligible:true}]}],skills:[]}});
  }
  for(const id of ['alpha','beta']){
    await beat(id);
    for(const agent of ['main','writer'])await api('nodes/'+id+'/agents/'+agent,{limit:null,roles:['copydesk'],paused:false});
  }
  const issue=async(id='desk',config=initial)=>api('apps',{id,name:'Internal',days:3,...config},admin,201);
  const member=async role=>(await api('users',{id:'person-'+role,role,department:'sales',agents:['main']},admin,201)).token;
  const submit=(key,body,status=201)=>api('v1/jobs',body,key,status);
  const read=(key,id,status)=>api('v1/jobs/'+id,undefined,key,status);
  const catalog=key=>api('v1/capabilities',undefined,key);
  const preview=(body,id='desk')=>api(grants(id,'preview'),body);
  const apply=(body,status=200)=>api(grants(body.confirmId,'apply'),body,admin,status);
  const change=async body=>apply(confirm(body,await preview(body)));
  const history=(suffix='',id='desk')=>api(grants(id,'history')+suffix);
  const claim=async(id='alpha')=>(await worker(id,'claim')).job;
  const finish=(id,job)=>worker(id,'finish',{jobId:job.id,lease:job.lease,ok:true,output:'result-'+job.id,usage:{total:11}});
  const audit=async()=>(await api('audit')).filter(r=>r.action==='修改应用授权');
  const app=async(id='desk')=>(await api('state')).apps.find(x=>x.id===id);
  return {admin,workers,api,open,beat,advance:ms=>{now+=ms;},issue,member,tool,submit,read,catalog,preview,
    apply,change,history,claim,finish,audit,app};
}

test('a single grant edit preserves active leases, cancels only affected waiting requests and switches subsequent Worker routes',async t=>{
  const {issue,api,app,preview,apply,catalog,tool,submit,read,claim,finish,history,audit}=await fixture(t);
  const {token:key,expiresAt}=await issue();
  const {token:other}=await issue('other');
  assert.equal((await app()).revision,0);
  const first=await submit(key,input('active'));
  const oldLease=await claim();
  const legacy=await tool(key,'submit',input('retiring','legacy'),{legacy:true});
  await api(approval(legacy.id),{});
  const legacyLease=await claim();
  assert.deepEqual(ids([oldLease,legacyLease]),[first.id,legacy.id]);
  const queued=await submit(key,input('queued'));
  const approved=await submit(key,input('approved','legacy'));
  await api(approval(approved.id),{});
  const pending=await submit(key,input('pending','legacy'));
  const kept=await submit(key,input('keep','unchanged'));
  const approvedKeep=await submit(key,input('keep-approved','unchanged'));
  await api(approval(approvedKeep.id),{});
  const foreign=await submit(other,input('pending','legacy'));

  const before=await preview(update);
  assert.deepEqual(before.limits,{dailyLimit:40,maxActive:12,today:7,active:7});
  assert.deepEqual(before.proposed,{dailyLimit:32,maxActive:10});
  assert.deepEqual(before.impact,{pending:1,queued:2,running:2});
  assert.deepEqual(before.changes.map(c=>[c.id,c.kind]).sort(),[['added','add'],['draft','update'],['legacy','remove']]);
  const changed=before.changes.find(c=>c.id==='draft');
  assert.deepEqual([...changed.fields].sort(),['agent','approval','byRole','description','desktop','nodes','skill','tag','timeoutSec']);
  assert.deepEqual(changed.before.nodes,['alpha']);
  assert.deepEqual(changed.after,moved);
  assert.equal(before.changes.find(c=>c.id==='added').before,null);
  assert.equal(before.changes.find(c=>c.id==='legacy').after,null);
  assert.equal((await read(key,pending.id)).status,'pending');
  assert.equal((await read(key,queued.id)).status,'queued');
  assert.deepEqual(await audit(),[]);
  const body=confirm(update,before);
  const receipt=await apply(body);
  assert.deepEqual(receipt,{id:'desk',revision:1,changeId:body.changeId,impact:before.impact});
  assert.equal((await app()).expiresAt,expiresAt);
  assert.equal((await app()).revision,1);
  assert.equal((await app('other')).revision,0);
  assert.equal((await read(other,foreign.id)).status,'pending');
  for(const j of [queued,approved,pending])assert.equal((await read(key,j.id)).status,'cancelled');
  for(const j of [oldLease,legacyLease])assert.equal((await read(key,j.id)).status,'running');
  await api(approval(pending.id),{},undefined,409);
  assert.equal((await read(key,kept.id)).status,'pending');
  assert.equal((await read(key,approvedKeep.id)).status,'queued');
  assert.deepEqual((await catalog(key)).limits,{dailyLimit:32,maxActive:10,today:7,active:4});

  const list=await tool(key,'capabilities');
  assert.deepEqual(list,await catalog(key));
  assert.deepEqual(ids(list.capabilities).sort(),['added','draft','unchanged']);
  assert.doesNotMatch(JSON.stringify(list),/private-|copydesk|writer|alpha|beta|office\.export/);
  await api('dispatch/preview',{appId:'desk',capability:'legacy'},undefined,404);
  const route=await api('dispatch/preview',{appId:'desk',capability:'draft'});
  assert.deepEqual(ids(route.options),['beta']);
  assert.equal(route.options[0].candidate,'writer');
  assert.equal(route.scope.approval,true);
  await finish('alpha',oldLease);
  await finish('alpha',legacyLease);
  assert.equal((await tool(key,'get',{id:legacy.id})).output,'result-'+legacy.id);
  const keepLease=await claim('beta');
  assert.equal(keepLease.id,approvedKeep.id);
  await finish('beta',keepLease);
  assert.equal((await tool(key,'cancel',{id:kept.id})).status,'cancelled');
  assert.equal((await tool(key,'cancel',{id:pending.id})).status,'cancelled');

  const fresh=await tool(key,'submit',input('fresh'));
  assert.equal(fresh.status,'pending');
  assert.equal(await claim('beta'),null);
  await api(approval(fresh.id),{});
  assert.equal(await claim(),null);
  const job=await claim('beta');
  assert.equal(job.id,fresh.id);
  assert.equal(job.agent,'writer');
  assert.equal(job.skill,'office.export');
  assert.equal(job.timeoutSec,120);
  await finish('beta',job);
  assert.equal((await read(key,job.id)).output,'result-'+job.id);
  const created=await submit(key,input('new','added'));
  assert.equal(created.status,'queued');
  assert.equal((await api('v1/jobs/'+created.id+'/cancel',{},key)).status,'cancelled');
  assert.equal((await app()).stats.tokens,44);

  const record=await history('?changeId='+body.changeId);
  assert.equal(record.total,1);
  assert.equal(record.revision,1);
  const [entry]=record.items;
  assert.equal(entry.actor,'admin');
  assert.equal(entry.at,date);
  assert.equal(entry.changeId,body.changeId);
  assert.deepEqual(entry.impact,before.impact);
  assert.deepEqual(entry.limits,{dailyLimit:40,maxActive:12});
  assert.deepEqual(entry.proposed,before.proposed);
  assert.deepEqual(entry.changes,before.changes.map(({id,kind,fields})=>({id,kind,fields})));
  assert.deepEqual((await audit()).map(x=>[x.actor,x.target]),[['admin','desk']]);
  for(const output of [record,await api('audit')]){
    const text=JSON.stringify(output);
    assert.doesNotMatch(text,/private-|Original service|Revised service|New service|office\.export|copydesk|result-/);
    for(const value of [key,other,before.confirmation])assert.ok(!text.includes(value));
  }
});

test('removed capabilities keep exact receipts across both MCP versions, never replay a task or widen ownership',async t=>{
  const {api,issue,change,tool,submit,read,claim,finish,catalog}=await fixture(t);
  const {token:key}=await issue(),{token:other}=await issue('other');
  const task=input('old','legacy');
  const first=await submit(key,task),peer=await submit(other,task);
  await api(approval(first.id),{});
  await finish('alpha',await claim());
  const second=await tool(key,'submit',input('waiting','legacy'));
  const changed=await submit(key,input('cancelled-draft'));
  await change(update);
  const recovered=await submit(key,task,200);
  assert.equal(recovered.duplicate,true);
  assert.equal(recovered.id,first.id);
  assert.equal(recovered.status,'succeeded');
  assert.equal(recovered.output,'result-'+first.id);
  for(const legacy of [true,false]){
    assert.deepEqual(await tool(key,'submit',task,{legacy}),recovered);
    const cancelled=await tool(key,'submit',input('waiting','legacy'),{legacy});
    assert.equal(cancelled.id,second.id);
    assert.equal(cancelled.status,'cancelled');
    assert.equal(cancelled.duplicate,true);
    await tool(key,'submit',input('fresh-attempt','legacy'),{legacy,error:true});
    for(const action of ['get','cancel'])await tool(other,action,{id:first.id},{legacy,error:true});
  }
  const current=await submit(key,input('cancelled-draft'),200);
  assert.equal(current.id,changed.id);
  assert.equal(current.status,'cancelled');
  await submit(key,input('fresh-attempt','legacy'),403);
  await submit(key,{...task,prompt:'different'},403);
  await submit(key,{...task,capability:'added'},409);
  await submit(key,{...input('cancelled-draft'),prompt:'different'},409);
  await read(key,peer.id,404);
  await api('v1/jobs/'+first.id+'/cancel',{},other,404);
  assert.equal((await submit(other,task,200)).status,'pending');
  assert.equal((await read(other,peer.id)).status,'pending');
  assert.equal((await catalog(key)).limits.today,3);
  assert.equal((await catalog(other)).limits.today,1);
  assert.equal(await claim('beta'),null);
  assert.equal(await claim(),null);
});

test('grant previews, changes and history are isolated to administrators and bound to a specific actor, app and draft',async t=>{
  const {admin,api,member,workers,issue,preview,audit,history,app}=await fixture(t);
  const {token:key}=await issue(),{token:peer}=await issue('other');
  const action=grants('desk','apply'),view=grants('desk','preview'),log=grants('desk','history');
  const out=await preview(update),body=confirm(update,out);
  const noChanges=await preview({...initial,revision:0,capabilities:[{...unchanged,nodes:['beta','alpha']},removed,direct]});
  assert.equal(noChanges.confirmation,null);
  assert.deepEqual(noChanges.changes,[]);
  assert.deepEqual(noChanges.impact,emptyImpact);
  for(const [key,status] of [[null,401],[workers.alpha,401],[peer,401],[await member('operator'),403],
      [await member('employee'),403],[await member('viewer'),403]]){
    await api(view,update,key,status);
    await api(action,body,key,status);
    await api(log,undefined,key,status);
  }
  const another=await member('admin');
  await api(action,body,another,409);
  await api(grants('other','apply'),{...body,confirmId:'other'},admin,409);
  await api(grants('Desk','preview'),update,admin,404);
  await api(grants('Desk','history'),undefined,admin,404);
  await api(view,undefined,admin,405);
  await api(action,undefined,admin,405);
  await api(log,{},admin,405);
  await api(view+'?q=1',update,admin,400);
  await api(action+'?q=1',body,admin,400);
  for(const suffix of ['?page=0','?page=1&page=1','?limit=99','?changeId=x','?page=1&changeId='+body.changeId])
    await api(log+suffix,undefined,admin,400);
  for(const bad of [{revision:null},{revision:'0'},{dailyLimit:0},{maxActive:1001},{name:'renamed'},{days:90},
      {capabilities:[]},{capabilities:[direct,{...direct,id:'DRAFT'}]},{capabilities:[{...direct,availability:'ready'}]},
      {capabilities:[{...direct,nodes:['waiting']}]},{capabilities:[{...moved,approval:false}]},
      {capabilities:[{...direct,description:admin}]},{capabilities:[{...direct,description:key}]}])
    await api(view,{...update,...bad},admin,400);
  for(const bad of [{changeId:'short'},{confirm:false},{confirmId:'Desk'},{confirmation:null},{unexpected:true}])
    await api(action,{...body,...bad},admin,400);
  await api(action,{...body,dailyLimit:1000},admin,409);
  await api(action,{...body,capabilities:[added]},admin,409);
  assert.deepEqual(await audit(),[]);
  assert.equal((await history()).total,0);
  assert.equal((await app()).revision,0);
  const authorized=confirm(update,await api(view,update,another));
  await api(action,authorized,another);
  assert.deepEqual((await audit()).map(row=>row.actor),['person-admin']);
  assert.equal((await history()).items[0].actor,'person-admin');
  assert.deepEqual((await history('?changeId='+authorized.changeId,'other')).items,[]);
  assert.equal((await history('?changeId='+authorized.changeId,'other')).total,0);
});

test('limit reductions do not withdraw existing approvals, refund daily usage, or break exact retries',async t=>{
  const {issue,api,preview,apply,change,submit,tool,claim,finish,catalog,advance}=await fixture(t);
  const {token:key}=await issue();
  const old=await submit(key,input('gate','legacy')),queued=await submit(key,input('work'));
  const draft={...initial,revision:0,maxActive:1,dailyLimit:1};
  const proposed=await preview(draft);
  assert.deepEqual(proposed.impact,emptyImpact);
  assert.deepEqual(proposed.changes,[]);
  await apply(confirm(draft,proposed));
  const reduced=await catalog(key);
  assert.deepEqual(reduced.limits,{maxActive:1,dailyLimit:1,today:2,active:2});
  assert.deepEqual([reduced.quota.dailyRemaining,reduced.quota.activeRemaining,reduced.quota.blockers],[0,0,['daily','active']]);
  assert.equal((await submit(key,input('work'),200)).id,queued.id);
  await api(approval(old.id),{});
  await tool(key,'submit',input('blocked'),{error:true});
  await submit(key,input('blocked'),429);
  await change({...draft,revision:1,dailyLimit:3});
  await api('v1/jobs/'+old.id+'/cancel',{},key);
  const lease=await claim();
  assert.equal(lease.id,queued.id);
  await submit(key,input('blocked'),429);
  await finish('alpha',lease);
  const final=await submit(key,input('final'));
  await tool(key,'cancel',{id:final.id});
  assert.deepEqual((await catalog(key)).limits,{maxActive:1,dailyLimit:3,today:3,active:0});
  await submit(key,input('tomorrow'),429);
  advance(12*60*60*1000);
  assert.deepEqual((await catalog(key)).limits,{maxActive:1,dailyLimit:3,today:0,active:0});
  assert.equal((await submit(key,input('tomorrow'))).status,'queued');
  assert.equal((await submit(key,input('final'),200)).id,final.id);
  assert.equal((await catalog(key)).limits.today,1);
});

test('a changed approval set invalidates the preview even at identical counts, and racing admins can commit only once',async t=>{
  const {api,issue,preview,apply,tool,submit,read,app,history,audit,member}=await fixture(t);
  const {token:key}=await issue();
  const first=await submit(key,input('waiting','legacy'));
  const draft={...initial,revision:0,capabilities:[direct,unchanged]};
  const before=await preview(draft);
  await tool(key,'cancel',{id:first.id});
  const next=await submit(key,input('replacement','legacy'));
  const replaced=await preview(draft);
  assert.deepEqual(replaced.impact,before.impact);
  assert.notEqual(replaced.confirmation,before.confirmation);
  await apply(confirm(draft,before),409);
  assert.equal((await read(key,next.id)).status,'pending');
  await api(approval(next.id),{});
  await apply(confirm(draft,replaced),409);
  assert.equal((await read(key,next.id)).status,'queued');
  const second=await member('admin');
  const competing={...initial,revision:0,dailyLimit:63};
  const a=confirm(draft,await preview(draft));
  const b=confirm(competing,await api(grants('desk','preview'),competing,second));
  const results=await Promise.all([apply(a,[200,409]),api(grants('desk','apply'),b,second,[200,409])]);
  assert.deepEqual(results.map(r=>r.revision??0).sort(),[0,1]);
  const winner=results[0].revision?a:b;
  assert.equal((await app()).revision,1);
  assert.equal((await history()).total,1);
  assert.equal((await history()).items[0].changeId,winner.changeId);
  assert.equal((await audit()).length,1);
  assert.equal((await read(key,next.id)).status,winner===a?'cancelled':'queued');
  assert.equal((await app()).dailyLimit,winner===a?40:63);
  await api(grants('desk','preview'),draft,undefined,409);
});

test('ordered history and exact receipts survive restart, rotation, re-granting a removed service, and revocation',async t=>{
  const {api,open,issue,preview,app,apply,change,history,audit,read,submit,tool}=await fixture(t,{persist:true});
  const {token:key,expiresAt}=await issue();
  const original=input('saved','legacy'),old=await submit(key,original);
  const body=confirm(update,await preview(update));
  const first=await apply(body);
  await apply(body,409);
  assert.equal((await history('?changeId='+first.changeId)).items[0].revision,1);
  const restore={...initial,revision:1};
  const prior=confirm(restore,await preview(restore));
  const {token:rotated,expiresAt:nextExpiry}=await api('apps/desk/rotate',{days:3});
  assert.equal(nextExpiry,expiresAt);
  assert.notEqual(rotated,key);
  await apply(prior,409);
  await read(key,old.id,401);
  assert.equal((await read(rotated,old.id)).status,'cancelled');
  const current=confirm(restore,await preview(restore));
  await apply({...current,changeId:first.changeId},409);
  await apply(current);
  for(let revision=2;revision<22;revision++)await change({...initial,revision,dailyLimit:100+revision});
  const before=await history();
  assert.equal(before.page,1);
  assert.equal(before.total,22);
  assert.deepEqual(before.items.map(item=>item.revision),Array.from({length:20},(_,i)=>22-i));
  await open();
  assert.deepEqual(await history('?page=1'),before);
  const second=await history('?page=2');
  assert.equal(second.revision,22);
  assert.deepEqual(second.items.map(item=>item.changeId),[current.changeId,first.changeId]);
  assert.deepEqual((await history('?changeId='+first.changeId)).items,[second.items[1]]);
  assert.deepEqual((await history('?page=3')).items,[]);
  assert.equal((await app()).dailyLimit,121);
  assert.equal((await app()).stats.today,1);
  const same=await tool(rotated,'submit',original,{legacy:true});
  assert.equal(same.duplicate,true);
  assert.equal(same.status,'cancelled');
  assert.equal(same.id,old.id);
  const newJob=await submit(rotated,input('replacement','legacy'));
  assert.equal(newJob.status,'pending');
  assert.notEqual(newJob.id,old.id);
  const active={...update,revision:22};
  const stale=confirm(active,await preview(active));
  assert.equal((await api('apps/desk/revoke',{})).cancelled,1);
  await apply(stale,409);
  await api(grants('desk','preview'),active,undefined,409);
  await read(rotated,old.id,401);
  assert.deepEqual(await history(),before);
  assert.equal((await audit()).length,22);
});

test('preview and cancellation include approvals outside the dashboard page, and changes to descriptive fields count',async t=>{
  const {api,issue,submit,preview,apply,read,app}=await fixture(t);
  const config={...initial,maxActive:200,dailyLimit:400};
  const {token:key}=await issue('desk',config);
  const waiting=[];
  for(let i=0;i<123;i++)waiting.push(await submit(key,input('approval-'+i,'legacy')));
  const stable=await submit(key,input('waiting','unchanged'));
  const existing=await submit(key,input('automatic'));
  const state=await api('state');
  assert.equal(state.appApprovalCount,124);
  assert.equal(state.appApprovals.length,100);
  for(const j of waiting.slice(-3))await api(approval(j.id),{});
  const draft={...config,revision:0,capabilities:[{...direct,timeoutSec:480},
    {...removed,description:'Updated description only'},unchanged]};
  const before=await preview(draft);
  assert.deepEqual(before.impact,{pending:120,queued:4,running:0});
  assert.deepEqual(before.changes.map(c=>[c.id,c.fields]).sort(),[['draft',['timeoutSec']],['legacy',['description']]]);
  const {impact}=await apply(confirm(draft,before));
  assert.deepEqual(impact,before.impact);
  for(const job of [waiting[0],waiting[115],waiting.at(-1),existing])
    assert.equal((await read(key,job.id)).status,'cancelled');
  assert.equal((await read(key,stable.id)).status,'pending');
  const after=await api('state');
  assert.equal(after.appApprovalCount,1);
  assert.deepEqual(ids(after.appApprovals),[stable.id]);
  const {stats}=await app();
  assert.equal(stats.active,1);
  assert.equal(stats.today,125);
});

test('expiration blocks applying an open preview but preserves history and the original app lifetime',async t=>{
  const {api,issue,change,history,apply,preview,advance,app}=await fixture(t);
  const {token:key,expiresAt}=await issue();
  const first=await change(update);
  const next={...initial,revision:1};
  const body=confirm(next,await preview(next));
  advance(expiresAt-date);
  await api('v1/capabilities',undefined,key,401);
  await apply(body,409);
  await api(grants('desk','preview'),next,undefined,409);
  assert.equal((await app()).expiresAt,expiresAt);
  const data=await history('?changeId='+first.changeId);
  assert.equal(data.total,1);
  assert.equal(data.revision,1);
  assert.equal(data.items[0].changeId,first.changeId);
});

test('the one-hour approval and 24-hour queue cutoffs hold between expiry ticks without sweeping another app',async t=>{
  // Advance the controller clock without the periodic sweep. Inspect raw job
  // state through the existing staff endpoint, which does not trigger expiry.
  t.mock.timers.enable({apis:['setInterval']});
  const {api,issue,advance,submit,preview,apply,history}=await fixture(t);
  const hour=3600000;
  const {token:key}=await issue(),{token:peer}=await issue('other');
  const queued=await submit(key,input('earlier'));
  advance(23*hour);
  const pending=await submit(key,input('later','legacy'));
  const outside=await submit(peer,input('later','legacy'));
  const job=row=>api('jobs/'+row.id);
  advance(hour-1);
  const before=await preview(update);
  assert.deepEqual(before.impact,{pending:1,queued:1,running:0});
  assert.equal(before.limits.active,2);
  advance(1);
  const at=await preview(update);
  assert.deepEqual(at.impact,emptyImpact);
  assert.equal(at.limits.active,0);
  assert.equal(at.limits.today,1);
  await apply(confirm(update,before),409);
  assert.equal((await job(pending)).status,'pending');
  assert.equal((await job(queued)).status,'queued');
  const saved=await apply(confirm(update,at));
  assert.deepEqual(saved.impact,emptyImpact);
  assert.deepEqual((await history()).items[0].impact,emptyImpact);
  for(const request of [pending,queued]){
    const result=await job(request);
    assert.equal(result.status,'cancelled');
    assert.match(result.output,/等待期限/);
  }
  assert.equal((await job(outside)).status,'pending');
});

test('only administrators see the bound catalog timestamp and legacy reads never confirm an app',async t=>{
  const {api,issue,app,tool,catalog,member,advance}=await fixture(t);
  const {token:key,expiresAt}=await issue(),{token:other}=await issue('other');
  const read=()=>api('v1/apps/desk/capabilities',undefined,key);
  const unbound=await catalog(key);
  for(const legacy of [true,false])assert.deepEqual(await tool(key,'capabilities',{},{legacy}),unbound);
  assert.equal(Object.hasOwn(unbound,'appId'),false);
  assert.equal(Object.hasOwn(unbound,'catalogReadAt'),false);
  assert.equal((await app()).lastUsedAt,date);
  assert.equal((await app()).catalogReadAt,null);
  await api('v1/apps/desk/openapi.json',undefined,null);
  await api('v1/apps/desk/capabilities',undefined,other,403);
  assert.equal((await app()).catalogReadAt,null);
  advance(1);
  const bound=await read();
  assert.equal(bound.appId,'desk');
  assert.equal(Object.hasOwn(bound,'catalogReadAt'),false);
  assert.deepEqual(bound,{...await catalog(key),appId:'desk'});
  assert.equal((await app()).catalogReadAt,date+1);
  assert.equal((await app('other')).catalogReadAt,null);
  for(const role of ['employee','viewer','operator']){
    const state=await api('state',undefined,await member(role));
    assert.equal(state.apps,undefined);
    assert.doesNotMatch(JSON.stringify(state),/catalogReadAt/);
  }
  advance(expiresAt-date-2);
  assert.equal((await app()).catalogReadAt,date+1);
  advance(1);
  await api('v1/apps/desk/capabilities',undefined,key,401);
  assert.equal((await app()).catalogReadAt,null);
});

test('bound catalog confirmation persists until grant, quota or token changes, and survives rejected replays',async t=>{
  const {api,issue,app,preview,apply,open,beat,advance,history,audit,catalog}=await fixture(t,{persist:true});
  const {token:key}=await issue(),{token:peer}=await issue('other');
  const read=(token,id='desk')=>api('v1/apps/'+id+'/capabilities',undefined,token);
  const stamp=async(id='desk')=>(await app(id)).catalogReadAt;
  await read(peer,'other');
  const grant={...initial,revision:0,capabilities:update.capabilities};
  const proposed=await preview(grant);
  await read(key);
  assert.equal(await stamp(),date);
  advance(1);
  assert.equal((await preview({...initial,revision:0})).confirmation,null);
  assert.equal((await preview(grant)).confirmation,proposed.confirmation);
  assert.equal(await stamp(),date);
  const body=confirm(grant,proposed);
  await apply({...body,dailyLimit:999},409);
  assert.equal(await stamp(),date);
  await apply(body);
  assert.equal(await stamp(),null);
  assert.equal(await stamp('other'),date);
  await open();
  await beat('alpha');await beat('beta');
  assert.equal(await stamp(),null);
  assert.deepEqual(ids((await catalog(key)).capabilities).sort(),['added','draft','unchanged']);
  assert.equal(await stamp(),null);
  await read(key);
  advance(1);
  await open();
  await beat('alpha');await beat('beta');
  assert.equal(await stamp(),date+1);
  await apply(body,409);
  const quota={...grant,revision:1,maxActive:2};
  const next=confirm(quota,await preview(quota));
  await apply({...next,changeId:body.changeId},409);
  assert.equal(await stamp(),date+1);
  assert.equal((await history()).total,1);
  await apply(next);
  assert.equal(await stamp(),null);
  await read(key);
  assert.equal(await stamp(),date+2);
  const stale=confirm({...initial,revision:2},await preview({...initial,revision:2}));
  const {token:fresh}=await api('apps/desk/rotate',{days:1});
  assert.equal(await stamp(),null);
  await api('v1/apps/desk/capabilities',undefined,key,401);
  await read(fresh);
  await apply(stale,409);
  assert.equal(await stamp(),date+2);
  await api('apps/desk/revoke',{});
  assert.equal(await stamp(),null);
  await open();
  assert.equal(await stamp(),null);
  assert.equal(await stamp('other'),date);
  assert.equal((await audit()).length,2);
});
