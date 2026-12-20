import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const legacy='2025-11-25',modern='2026-07-28';
const meta={'io.modelcontextprotocol/protocolVersion':modern,'io.modelcontextprotocol/clientCapabilities':{}};
const rpc=(method,params={})=>({jsonrpc:'2.0',id:1,method,params});
const headers=method=>({'mcp-protocol-version':modern,'mcp-method':method});
const task={capability:'brief',requestId:'work-1',prompt:'起草简报'};
const agent={id:'mini',instance:'fixture'};
const init=rpc('initialize',{protocolVersion:legacy,capabilities:{},clientInfo:{name:'loopback',version:'1.0'}});

async function setup(t){
  const admin=key(),worker=key();
  const {server}=createPoolServer({admin,workers:{mini:worker},appUrl:'https://apps.example.invalid'});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port;
  async function post(path,body,token=admin,expected=200){
    const r=await fetch(origin+'/api/'+path,{method:'POST',body:JSON.stringify(body),
      headers:{'content-type':'application/json',authorization:'Bearer '+token}});
    assert.equal(r.status,expected,path);
    return r.json();
  }
  await post('worker/heartbeat',{...agent,agents:['main'],tags:[],cpu:10,memory:30,mock:false,slots:1,running:[],
    machine:{fingerprint:'a'.repeat(64),agents:[{id:'main',skills:[]}],skills:[],gateway:true,ready:true,checkedAt:Date.now()}},worker);
  const issue=async id=>(await post('apps',{id,name:id,capabilities:[{
    id:'brief',description:'简报',agent:'main',nodes:['mini'],approval:true
  }]},admin,201)).token;
  const token=await issue('first');
  const other=await issue('second');
  async function mcp(msg,{auth=token,expected=200,verb='POST',extra={}}={}){
    const r=await fetch(origin+'/mcp',{method:verb,body:verb==='POST'?JSON.stringify(msg):undefined,
      headers:{'content-type':'application/json',authorization:'Bearer '+auth,accept:'application/json, text/event-stream',...extra}});
    assert.equal(r.status,expected,msg?.method||verb);
    const raw=await r.text();
    for(const secret of [admin,worker,token,other]) assert.ok(!raw.includes(secret));
    if([202,405].includes(expected)){ assert.equal(raw,''); return; }
    return JSON.parse(raw);
  }
  async function tool(name,args={},auth=token,old=false){
    const tool='clawpool_'+name;
    const params={name:tool,arguments:args,...(old?{}:{_meta:meta})};
    const extra=old?{'mcp-protocol-version':legacy}:{...headers('tools/call'),'mcp-name':tool};
    return (await mcp(rpc('tools/call',params),{auth,extra})).result;
  }
  return {admin,worker,token,other,post,mcp,tool};
}

test('MCP endpoint rejects non-app credentials, unrelated origins, missing Accept and inconsistent modern metadata',async t=>{
  const {admin,worker,mcp}=await setup(t);
  await mcp(null,{verb:'GET',expected:405});
  await mcp(null,{verb:'DELETE',expected:405});
  for(const auth of [admin,worker,key()]) await mcp(init,{auth,expected:401});
  await mcp(init,{expected:403,extra:{origin:'https://unrelated.example.invalid'}});
  await mcp(init,{expected:406,extra:{accept:'application/json'}});
  const catalogue=rpc('server/discover',{_meta:meta});
  assert.equal((await mcp(catalogue,{expected:400})).error.code,-32020);
  assert.equal((await mcp(catalogue,{expected:400,extra:headers('tools/list')})).error.code,-32020);
  const version='2099-01-01';
  const unknown=rpc('server/discover',{_meta:{...meta,'io.modelcontextprotocol/protocolVersion':version}});
  const bad=await mcp(unknown,{expected:400,extra:{...headers('server/discover'),'mcp-protocol-version':version}});
  assert.equal(bad.error.code,-32022);
  assert.ok(bad.error.data.supported.includes(modern));
  assert.equal((await mcp(rpc('tools/call',{name:'clawpool_submit',arguments:task,_meta:meta}),
    {expected:400,extra:{...headers('tools/call'),'mcp-name':'clawpool_get'}})).error.code,-32020);
  assert.equal((await mcp(rpc('unknown',{_meta:meta}),{expected:404,extra:headers('unknown')})).error.code,-32601);
});

test('legacy initialize and stateless discovery expose the same five app tools and no device administration',async t=>{
  const {mcp,tool}=await setup(t);
  const greeting=await mcp(init,{extra:{origin:'https://apps.example.invalid'}});
  assert.equal(greeting.result.protocolVersion,legacy);
  assert.deepEqual(greeting.result.capabilities,{tools:{listChanged:false}});
  const opts={extra:{'mcp-protocol-version':legacy}};
  await mcp({jsonrpc:'2.0',method:'notifications/initialized'},{...opts,expected:202});
  const list=await mcp(rpc('tools/list'),opts);
  assert.deepEqual(list.result.tools.map(x=>x.name),['clawpool_capabilities','clawpool_submit','clawpool_get','clawpool_cancel','clawpool_receipts']);
  const {inputSchema,annotations}=list.result.tools.at(-1);
  assert.equal(annotations.readOnlyHint,true);
  assert.equal(inputSchema.additionalProperties,false);
  assert.deepEqual(inputSchema.required,['requestIds']);
  const ids=inputSchema.properties.requestIds;
  assert.deepEqual([ids.minItems,ids.maxItems,ids.uniqueItems],[1,50,true]);
  const first=await mcp(rpc('server/discover',{_meta:meta}),{extra:headers('server/discover')});
  assert.equal(first.result.resultType,'complete');
  assert.ok(first.result.supportedVersions.includes(legacy));
  const second=await mcp(rpc('tools/list',{_meta:meta}),{extra:headers('tools/list')});
  assert.deepEqual(second.result.tools,list.result.tools);
  const view=(await tool('capabilities',{},undefined,true)).structuredContent;
  assert.equal(view.capabilities[0].approval,true);
  assert.deepEqual(view.quota.blockers,[]);
  assert.equal(view.quota.dailyRemaining,view.limits.dailyLimit);
  assert.equal(view.quota.activeRemaining,view.limits.maxActive);
  assert.ok(view.quota.dailyResetAt>view.quota.checkedAt);
  assert.equal(view.capabilities[0].availability,'ready');
  assert.ok(!view.capabilities[0].nodes&&!view.capabilities[0].agent);
  assert.ok((await tool('submit',{...task,pin:'mini'})).isError);
  assert.equal((await mcp(rpc('tools/call',{name:'power.restart',arguments:{}}),{...opts,expected:400})).error.code,-32602);
});

test('MCP and REST receipts retain exact app boundaries, uncertainty and ordered metadata only',async t=>{
  const {admin,worker,token,other,post,tool}=await setup(t);
  const job=(await tool('submit',task)).structuredContent;
  const another=(await tool('submit',{...task,prompt:'private other text'},other)).structuredContent;
  const query={requestIds:['Work-1',task.requestId]};
  const missing={requestId:'Work-1',found:false};
  const lookup=async(expected,auth=token)=>{
    const data={items:[missing,expected]};
    assert.deepEqual(await post('v1/receipts',query,auth),data);
    for(const old of [true,false]){
      const result=await tool('receipts',query,auth,old);
      assert.equal(result.isError,false);
      assert.deepEqual(result.structuredContent,data);
      assert.deepEqual(JSON.parse(result.content[0].text),data);
    }
  };
  const row=({id,capability,requestId,status,createdAt,updatedAt},needsReview=false)=>
    ({id,capability,requestId,status,createdAt,updatedAt,found:true,needsReview});
  assert.notEqual(another.id,job.id);
  await lookup(row(job));
  await lookup(row(another),other);
  for(const body of [{requestIds:[]},{requestIds:['x','x']},{...query,appId:'second'},{requestIds:['pre-cp_'+'x'.repeat(43)]}]){
    assert.equal((await tool('receipts',body)).isError,true);
    await post('v1/receipts',body,token,400);
  }
  const invalid={...task,requestId:'pre-cp_'+'a'.repeat(43)};
  assert.equal((await tool('submit',invalid)).isError,true);
  await post('v1/jobs',invalid,token,400);
  assert.equal((await tool('capabilities')).structuredContent.limits.today,1);
  const {id}=job;
  await post('apps/first/jobs/'+id+'/approve',{},admin);
  const active=(await post('worker/claim',agent,worker)).job;
  const get=async()=>(await tool('get',{id})).structuredContent;
  assert.equal(active.id,id);
  await lookup(row(await get()));
  await post('worker/finish',{...agent,jobId:id,lease:active.lease,uncertain:true,output:'private result'},worker);
  const pending=await get();
  assert.equal(pending.status,'review');
  await lookup(row(pending,true));
  await post('jobs/'+id+'/resolve',{expectedAttempt:1,note:'private operator note'});
  const closed=await get();
  assert.equal(closed.status,'cancelled');
  await lookup(row(closed,true));
  await lookup(row(another),other);
  await post('apps/first/revoke',{});
  await post('v1/receipts',query,token,401);
});

test('MCP obeys approval, idempotency, ownership, lease, cancellation and revocation across transports',async t=>{
  const {admin,worker,token,other,post,tool}=await setup(t);
  const request=await tool('submit',task,token,true);
  const {id,status}=request.structuredContent;
  assert.equal(status,'pending');
  assert.equal((await tool('submit',task)).structuredContent.duplicate,true);
  assert.equal((await tool('submit',{...task,prompt:'changed'})).isError,true);
  for(const action of ['get','cancel']) assert.equal((await tool(action,{id},other)).isError,true);
  assert.equal((await post('worker/claim',agent,worker)).job,null);
  await post('apps/first/jobs/'+id+'/approve',{},admin);
  const {job}=await post('worker/claim',agent,worker);
  assert.equal(job.id,id);
  assert.equal((await tool('cancel',{id})).isError,true);
  await post('worker/finish',{...agent,jobId:id,lease:job.lease,ok:true,output:'sample report'},worker);
  const result=(await tool('get',{id})).structuredContent;
  assert.equal(result.status,'succeeded');
  assert.equal(result.output,'sample report');
  assert.ok(!result.prompt&&!result.lease&&!result.node);
  const next=(await tool('submit',{...task,requestId:'work-2'})).structuredContent;
  assert.equal((await tool('cancel',{id:next.id})).structuredContent.status,'cancelled');
  await post('apps/first/revoke',{});
  await post('v1/jobs',task,token,401);
});
