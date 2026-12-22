// Exercise the HTTP queue in isolation. No deployment files, Caddy, Docker or launchd.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {components} from '../lib/local-status.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {directCertificateAgent} from '../lib/certificate-actions.mjs';

const minute=60000,hour=60*minute,start=Date.UTC(2026,11,22,2),base=start+4*hour;
const scopeKey='a'.repeat(64);
const certificate={mode:'auto',pausedUntil:null,trusted:true,logsAvailable:true,scopeKey,
  leaf:{from:start,until:start+12*hour},root:{from:start,until:start+365*24*hour},
  intermediate:{from:start,until:start+7*24*hour},reason:'healthy',state:'ok',events:[{at:start,kind:'renewed'}]};
const adminToken=()=>randomBytes(32).toString('base64url');

async function fixture(t,opts={}){
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true});
  const dir=mkdtempSync(join(tmp,'certificate-actions-'));
  const localStatusFile=join(dir,'status.json'),file=join(dir,'controller.db');
  const admin=adminToken(),ctx={now:base,admin};
  const report=(patch={},checkedAt=ctx.now)=>writeFileSync(localStatusFile,JSON.stringify({
    version:releaseVersion,checks:components.map(id=>({id,state:'ok',detail:'正常'})),checkedAt,
    certificateMonitor:{...certificate,...patch}
  }),{mode:0o600});
  report();
  const startServer=async()=>{
    const {server,pool}=createPoolServer({file,localStatusFile,workers:{},workerUrl:'https://192.168.7.46:9443',
      clock:()=>ctx.now,admin,accountingEnv:{},recoveryEnv:{},...opts});
    server.listen(0,'127.0.0.1');await once(server,'listening');
    ctx.pool=pool;ctx.base='http://127.0.0.1:'+server.address().port;
    ctx.close=()=>new Promise(resolve=>server.close(resolve));
  };
  t.after(async()=>{await ctx.close?.();rmSync(dir,{recursive:true,force:true})});
  await startServer();
  const send=async (subpath,body,expected=200,token=admin,headers={})=>{
    const path=subpath.startsWith('/api/')?subpath:'/api/certificate-actions'+subpath;
    const result=await fetch(ctx.base+path,{method:body===null?'GET':'POST',headers:{
      ...(token?{authorization:'Bearer '+token}:{}),'content-type':'application/json',...headers},
      ...(body===null?{}:{body:JSON.stringify(body)})});
    const data=await result.json();
    assert.equal(result.status,expected,path+' '+(data?.error??result.status));
    return data;
  };
  return Object.assign(ctx,{report,send,restart:async()=>{await ctx.close();await startServer()},
    state:token=>send('/api/state',null,200,token),
    issue:(id,role)=>ctx.pool.access.issue({id,role},master).token,
    submit:(action,expected=202,token)=>send('',{action,checkedAt:ctx.now},expected,token),
    claim:async()=> (await send('/claim',{})).task,
    finish:(id,result='ok',status=200)=>send('/finish',{id,result},status),
    audit:()=>ctx.pool.sql("SELECT * FROM audits WHERE action LIKE 'certificate-actions/%' ORDER BY seq").all()
  });
}

test('controller binds each command to one report, persists across restart and confirms only one local claim',async t=>{
  const c=await fixture(t);
  const second=c.issue('other-admin','admin'),operator=c.issue('shift','operator');
  const state=await c.state(second);
  assert.equal(state.certificateAction,null);
  assert.deepEqual(state.certificateCooldowns,{renew:null,pause:null});
  assert.equal(state.certificateControlAvailable,true);
  assert.ok(!JSON.stringify(state).includes(scopeKey));
  assert.equal(await c.claim(),null);
  assert.equal(c.audit().length,0);
  const record=await c.submit('pause',202,second);
  assert.equal(record.status,'queued');assert.equal(record.action,'pause');
  assert.equal(record.expiresAt,c.now+2*minute);
  assert.deepEqual((await c.state()).certificateAction,record);
  assert.equal((await c.state()).certificateCooldowns.pause,c.now+minute);
  await c.submit('renew',409);
  await c.finish(record.id,'ok',409);
  await c.restart();
  c.now+=minute;c.report();
  const tasks=await Promise.all([c.claim(),c.claim()]);
  const task=tasks.find(Boolean);
  assert.equal(tasks.filter(Boolean).length,1);
  assert.deepEqual(task,{id:record.id,action:'pause',checkedAt:base,scopeKey,leafFrom:start,
    leafUntil:start+12*hour,expiresAt:c.now+2*minute,pausedUntil:c.now+hour});
  assert.equal((await c.state()).certificateAction.status,'running');
  await c.finish(randomUUID(),'ok',409);
  c.now+=1000;c.report({mode:'paused',pausedUntil:task.pausedUntil});
  await c.finish(task.id);
  await c.finish(task.id,'ok',409);
  assert.equal((await c.state()).certificateAction.status,'succeeded');
  const audit=c.audit();
  assert.deepEqual(audit.map(x=>x.action),['pause/queued','pause/running','pause/ok'].map(x=>'certificate-actions/'+x));
  assert.equal(audit[0].actor,'other-admin');
  assert.ok(audit.every(row=>row.target===record.id));
  const privateState=await c.state(operator);
  for(const key of ['certificateAction','certificateMonitor','certificateControlAvailable'])
    assert.equal(Object.hasOwn(privateState,key),false);
  assert.ok(!JSON.stringify(privateState).includes(record.id));
  const enabled=await c.submit('enable');
  assert.equal((await c.claim()).pausedUntil,null);
  await c.finish(enabled.id,'unavailable');
  const latest=(await c.state()).certificateAction;
  assert.equal(latest.status,'failed');assert.equal(latest.result,'unavailable');
  await c.submit('enable',409);
});

test('only a direct master-authenticated agent may claim or finish, with exact fields and methods',async t=>{
  const c=await fixture(t);
  const second=c.issue('other-admin','admin'),operator=c.issue('shift','operator');
  const submit={action:'renew',checkedAt:c.now};
  await c.send('',submit,401,'');
  await c.send('',submit,403,operator);
  for(const path of ['','/claim','/finish']){
    await c.send(path,null,405);
    await c.send(path+'?x=1',{},400);
    await c.send(path,{ignored:true},400);
    await c.send(path,{ignored:'x'.repeat(300)},413);
    await c.send(path,{},415,c.admin,{'content-type':'text/plain'});
  }
  for(const path of ['/claim','/finish']){
    await c.send(path,{},403,second);
    await c.send(path,{},403,operator);
    for(const header of ['Forwarded','X-Forwarded-For','X-Real-Ip','Origin'])
      await c.send(path,{},403,c.admin,{[header]:'127.0.0.1'});
  }
  for(const body of [{...submit,seconds:5},{...submit,action:'restart'},{...submit,action:['renew']},
    {...submit,checkedAt:String(c.now)},{...submit,checkedAt:1.5}])await c.send('',body,400);
  const {id}=await c.submit('renew');
  await c.send('/claim',{id},400);
  await c.claim();
  await c.send('/finish',{id,result:'ok',details:'not allowed'},400);
  await c.finish(id,'other',400);
  await c.finish(id,'failed');
  assert.equal(c.audit().length,3);
  const request={socket:{localAddress:'127.0.0.1',remoteAddress:'::ffff:127.0.0.1'},headers:{host:'127.0.0.1:4310'}};
  assert.ok(directCertificateAgent(request));
  for(const patch of [{localAddress:'192.168.7.46'},{remoteAddress:'192.168.7.46'},{encrypted:true}])
    assert.ok(!directCertificateAgent({...request,socket:{...request.socket,...patch}}));
});

test('unsupported environments and legacy or unverified reports cannot schedule certificate actions',async t=>{
  for(const opts of [{demo:true},{workerUrl:'https://example.org:9443'},{workerUrl:'http://127.0.0.1:4310'},
    {workerUrl:'https://192.168.7.46'},{localStatusFile:undefined}]){
    const unsupported=await fixture(t,opts);
    assert.equal((await unsupported.state()).certificateControlAvailable,false);
    await unsupported.submit('renew',403);
    await unsupported.send('/claim',{},403);
  }
  const c=await fixture(t);
  await c.submit('enable',409);
  for(const patch of [{mode:undefined},{mode:'unknown'},{mode:'renewing'},{mode:'paused',pausedUntil:null},
    {scopeKey:undefined},{scopeKey:'bad'},{trusted:false,leaf:null,intermediate:null,state:'error',reason:'untrusted'}]){
    c.report(patch);
    await c.submit('pause',409);await c.submit('renew',409);
    if(!patch.scopeKey&&Object.hasOwn(patch,'scopeKey'))assert.equal((await c.state()).certificateControlAvailable,false);
  }
  c.report({},base-3*minute);
  await c.send('',{action:'renew',checkedAt:base-3*minute},409);
  c.report({},base-1);
  await c.submit('renew',409);
  c.report({leaf:{from:start,until:c.now+2*hour-1}});
  await c.submit('pause',409);
  c.report({root:{from:start,until:c.now+2*hour-1}});
  await c.submit('pause',409);
  assert.equal(c.audit().length,0);
});

test('claim revalidates scope, leaf, time, mode, active administrator and the restore boundary',async t=>{
  const c=await fixture(t);
  const secondary=c.issue('secondary','admin');
  for(const change of [{scopeKey:'d'.repeat(64)},{leaf:{from:start+1,until:start+12*hour}},
    {mode:'paused',pausedUntil:c.now+hour},'restore','revoke']){
    c.report();
    await c.submit('pause',202,secondary);
    if(change==='restore')c.pool.event('灾备恢复','fixture');
    else if(change==='revoke')c.pool.access.revoke('secondary',master);
    else c.report(change);
    assert.equal(await c.claim(),null);
    assert.equal((await c.state()).certificateAction.result,change==='restore'?'expired':'changed');
    c.now+=minute;
  }
  c.report({leaf:{from:start,until:c.now+2*hour}});
  await c.submit('pause');c.now+=1;
  assert.equal(await c.claim(),null);
  assert.equal((await c.state()).certificateAction.status,'failed');
});

test('expired or unanswered requests never replay and manual renewals are rate-limited, including recovery',async t=>{
  const c=await fixture(t);
  await c.submit('pause');
  c.now+=2*minute;
  assert.equal(await c.claim(),null);
  assert.equal((await c.state()).certificateAction.status,'expired');
  c.report();
  const {id}=await c.submit('renew');
  await c.claim();
  c.now+=2*minute;
  await c.finish(id,'ok',409);
  assert.equal((await c.state()).certificateAction.result,'expired');
  c.report();
  await c.submit('renew',429);
  c.now+=3*minute;
  const expired={state:'error',reason:'expired',trusted:false,leaf:null,intermediate:null};
  c.report({...expired,root:{from:start,until:c.now}});
  await c.submit('renew',409);
  c.report(expired);
  const retry=await c.submit('renew');
  const task=await c.claim();
  assert.equal(task.leafFrom,null);assert.equal(task.leafUntil,null);
  await c.finish(retry.id);
  assert.equal((await c.state()).certificateAction.status,'succeeded');
  await c.submit('renew',409);
});
