import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {request as http} from 'node:http';
import {request as https} from 'node:https';
import {checkServerIdentity} from 'node:tls';
import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {createAppListener,handleApps} from '../lib/app-http.mjs';

const local='127.0.0.1',ip='192.168.1.50';
const key=()=>randomBytes(32).toString('base64url');
const base='/api/v1/apps/',first='Desk_1-A',second='Field_2-B';
const a=base+first,b=base+second;
const task={requestId:'Order-8412',capability:'brief',prompt:'private-example'};
const lookup={requestIds:[task.requestId],includeOutputWarnings:true};
const accept='application/json, text/event-stream';
const legacy={accept,'mcp-protocol-version':'2025-11-25'};
const rpc=(name,args={})=>({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'clawpool_'+name,arguments:args}});

async function serve(t,server,tls){
  server.listen(0,local);
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port;
  return async(path,token,body,status=200,extra={})=>{
    const headers={'content-type':'application/json',...extra};
    if(token)headers.authorization='Bearer '+token;
    const result=await new Promise((resolve,reject)=>{
      const request=tls?https:http;
      const q=request({host:local,port,path,...tls,headers,agent:false,
        method:body===undefined?'GET':'POST',signal:AbortSignal.timeout(5000)},res=>{
        let text='';
        res.setEncoding('utf8');
        res.on('data',s=>text+=s);
        res.on('end',()=>resolve({text,status:res.statusCode,allow:res.headers.allow}));
      });
      q.on('error',reject);
      q.end(body===undefined?undefined:JSON.stringify(body));
    });
    assert.equal(result.status,status,path+' returned '+result.status);
    assert.doesNotMatch(result.text,/private-|cp_[a-zA-Z0-9_-]{43}/);
    if(status===405)assert.equal(result.allow,'POST');
    return result.text?JSON.parse(result.text):null;
  };
}

async function fixture(t,appUrl){
  t.mock.timers.enable({apis:['setInterval']});
  let now=Date.UTC(2027,0,1);
  const workers={north:key(),south:key()};
  const {server,pool,apps,fleet}=createPoolServer({admin:key(),workers,file:':memory:',clock:()=>now,
    appUrl,accountingEnv:{},recoveryEnv:{}});
  const api=await serve(t,server);
  for(const id of Object.keys(workers)){
    fleet.heartbeat({id,instance:id,agents:['writer'],tags:[],slots:2,cpu:7,memory:20,running:[],mock:false,
      machine:{agents:[{id:'writer',skills:[]}],skills:[],gateway:true,ready:true,checkedAt:now,
        fingerprint:(id==='north'?'a':'b').repeat(64)}});
  }
  const issue=(id,node)=>apps.issue({id,name:'private-name',dailyLimit:3,maxActive:1,capabilities:[
    {id:'brief',description:'简报',agent:'writer',approval:true,nodes:[node]}]}).token;
  const one=issue(first,'north'),two=issue(second,'south');
  const state=id=>pool.sql('SELECT catalogReadAt,lastUsedAt FROM apps WHERE id=?').get(id);
  return {server,pool,apps,api,one,two,state,now,tick:()=>++now};
}

test('bound OpenAPI describes only literal app paths and never looks up the application',async t=>{
  const {api,pool}=await fixture(t);
  const plainPath='/api/v1/openapi.json';
  const original=await api(plainPath);
  assert.deepEqual(original.servers,[{url:'/'}]);
  assert.equal(original.components.schemas.Catalog.properties.appId,undefined);
  const sql=t.mock.method(pool,'sql');
  for(const id of [first,'not-issued','X','Y'.repeat(64)]){
    const spec=await api(base+id+'/openapi.json');
    assert.deepEqual(spec.servers,original.servers);
    assert.deepEqual(spec.paths,Object.fromEntries(Object.entries(original.paths).map(([path,v])=>
      [path.replace('/api/v1',base+id),v])));
    const catalog=spec.components.schemas.Catalog;
    assert.deepEqual(catalog.required,[...original.components.schemas.Catalog.required,'appId']);
    assert.deepEqual(catalog.properties.appId.enum,[id]);
    assert.equal(catalog.properties.appId.type,'string');
  }
  assert.deepEqual(await api(plainPath),original);
  assert.equal(sql.mock.callCount(),0);
});

test('bound paths require an exact app ID before reading input or recording usage',async t=>{
  const {api,one,two,pool,apps,state}=await fixture(t);
  for(const id of ['','_a','-a','!','a'.repeat(65),'Constructor','prototype','sales%2Dtest',
    'cp_'+'x'.repeat(43),'tk_'+'x'.repeat(29),'sk-'+'x'.repeat(16)]){
    for(const route of ['/openapi.json','/capabilities','/mcp']){
      const reply=await api(base+id+route,one,undefined,404);
      assert.deepEqual(reply,{error:'接口不存在'});
    }
  }
  await api(a+'/mcp',one,undefined,405);
  await api(a+'/capabilities',null,undefined,401);
  await api(a+'/mcp',one,rpc('capabilities'),406);
  await api(a+'/capabilities?more=true',one,undefined,400);
  await api(a+'/openapi.json',undefined,undefined,403,{origin:'https://other.invalid'});
  await api(a+'/api/v1/capabilities',one,undefined,404);
  const before=pool.sql('SELECT total_changes() n').get().n;
  for(const root of [a,base+second.toLowerCase(),base+'not-issued']){
    for(const [path,body] of [['/capabilities'],['/jobs',task],['/receipts',lookup],['/jobs/an-id'],
      ['/jobs/an-id/cancel',{}],['/mcp',rpc('submit',task)],['/mcp',rpc('capabilities')]]){
      const reply=await api(root+path,two,body,403,legacy);
      assert.doesNotMatch(reply.error,/Desk|Field|not-issued|Order-8412|private-/i);
    }
    // A client that selected the wrong integration sees the binding error
    // even if it has not configured the request format yet.
    await api(root+'/jobs',two,task,403,{'content-type':'text/plain'});
  }
  assert.equal(pool.sql('SELECT total_changes() n').get().n,before);
  assert.equal(apps.rates.has(second),false);
  assert.equal(state(second).lastUsedAt,null);
  assert.equal(state(first).catalogReadAt,null);
  assert.equal(state(second).catalogReadAt,null);
});

test('only a successful bound catalog read records a check for the current app and token',async t=>{
  const {api,one,two,apps,state,now,tick}=await fixture(t);
  const original=await api('/api/v1/capabilities',one);
  assert.equal(original.appId,undefined);
  assert.deepEqual(original,await api('/api/v1/capabilities',two));
  assert.equal(original.capabilities[0].availability,'ready');
  await api(a+'/receipts',one,lookup);
  await api(a+'/mcp',one,{jsonrpc:'2.0',id:1,method:'tools/list'},200,legacy);
  assert.ok((await api(a+'/mcp',one,rpc('capabilities',{extra:1}),200,legacy)).result.isError);
  assert.equal(state(first).catalogReadAt,null);
  const firstCatalog=await api(a+'/capabilities',one);
  assert.deepEqual(firstCatalog,{...original,appId:first});
  assert.equal(state(first).catalogReadAt,now);
  assert.equal(state(second).catalogReadAt,null);
  const version='2026-07-28',call=rpc('capabilities');
  call.params._meta={'io.modelcontextprotocol/protocolVersion':version,'io.modelcontextprotocol/clientCapabilities':{}};
  const headers={accept,'mcp-protocol-version':version,'mcp-method':call.method,'mcp-name':call.params.name};
  const reply=await api(b+'/mcp',two,call,200,headers);
  assert.deepEqual(reply.result.structuredContent,{...original,appId:second});
  assert.deepEqual(JSON.parse(reply.result.content[0].text),reply.result.structuredContent);
  assert.equal(state(second).catalogReadAt,now);
  const next=tick();
  assert.equal((await api(a+'/mcp',one,rpc('capabilities'),200,legacy)).result.structuredContent.appId,first);
  assert.equal(state(first).catalogReadAt,now);
  const fresh=apps.rotate(first,{days:1}).token;
  assert.equal(state(first).catalogReadAt,null);
  await api(a+'/capabilities',one,undefined,401);
  await api(b+'/capabilities',fresh,undefined,403);
  assert.equal(state(first).catalogReadAt,null);
  await api(a+'/capabilities',fresh);
  assert.equal(state(first).catalogReadAt,next);
  apps.revoke(first);
  assert.equal(state(first).catalogReadAt,null);
});

test('same business request via bound HTTP, legacy API and MCP stays with the approved app and Mac',async t=>{
  const {api,one,two,apps,pool}=await fixture(t);
  const firstJob=await api(a+'/jobs',one,task,201);
  const secondJob=(await api(b+'/mcp',two,rpc('submit',task),200,legacy)).result.structuredContent;
  assert.notEqual(firstJob.id,secondJob.id);
  assert.equal(firstJob.status,'pending');
  assert.equal(secondJob.status,'pending');
  assert.deepEqual(await api('/api/v1/jobs',one,task),{...firstJob,duplicate:true});
  assert.deepEqual((await api('/mcp',two,rpc('submit',task),200,legacy)).result.structuredContent,
    {...secondJob,duplicate:true});
  const jobPath='/jobs/'+secondJob.id;
  await api(a+jobPath,one,undefined,404);
  await api(a+jobPath+'/cancel',two,{},403);
  await api(a+jobPath+'/cancel',one,{},404);
  assert.equal((await api(b+jobPath,two)).status,'pending');
  assert.equal((await api(b+jobPath+'/cancel',two,{})).status,'cancelled');
  assert.equal((await api(a+'/receipts',one,lookup)).items[0].id,firstJob.id);
  const receipt=(await api(b+'/mcp',two,rpc('receipts',lookup),200,legacy)).result.structuredContent.items[0];
  assert.equal(receipt.id,secondJob.id);
  assert.equal(receipt.status,'cancelled');
  apps.decide(first,firstJob.id,'approve');
  assert.equal(pool.claim('south').job,null);
  assert.equal(pool.claim('north').job.id,firstJob.id);
});

test('binding and current authorization are checked again after receiving a request body',async t=>{
  const {one,apps,pool}=await fixture(t);
  const path=a+'/jobs';
  const auth=t.mock.method(apps,'authenticate');
  const req={method:'POST',url:path,headers:{authorization:'Bearer '+one}};
  await assert.rejects(handleApps({req,path,apps,payload:async()=>{
    apps.rotate(first,{days:1});
    return task;
  }}),{status:401});
  assert.deepEqual(auth.mock.calls.map(c=>c.arguments.slice(1)),[[true,first],[false,first]]);
  assert.equal(pool.sql('SELECT count(*) n FROM app_jobs').get().n,0);
});

test('dedicated HTTPS listener supports bound endpoints and keeps unrelated paths out',async t=>{
  const {server,one,two}=await fixture(t,'https://'+ip+':9444');
  const qa=join(import.meta.dirname,'../.local/tmp');
  const parent=process.env.TMPDIR?.startsWith(qa+'/')?process.env.TMPDIR:qa;
  mkdirSync(parent,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(parent,'app-bound-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  copyFileSync(join(import.meta.dirname,'../ops/lan.mjs'),join(dir,'lan.mjs'));
  execFileSync(process.execPath,['lan.mjs',ip],{cwd:dir,env:{HOME:dir,TMPDIR:dir,PATH:process.env.PATH}});
  const file=name=>readFileSync(join(dir,'lan',name));
  const listener=createAppListener(server,{cert:file('server.crt'),key:file('server.key')});
  const api=await serve(t,listener,{ca:file('root.crt'),checkServerIdentity:(_,cert)=>checkServerIdentity(ip,cert)});
  const schema=await api(a+'/openapi.json');
  assert.deepEqual(schema.servers,[{url:'https://'+ip+':9444'}]);
  assert.equal((await api(a+'/capabilities',one)).appId,first);
  await api(a+'/jobs',two,task,403);
  const job=await api(a+'/jobs',one,task,201);
  const path=a+'/jobs/'+job.id;
  assert.equal((await api(path,one)).status,'pending');
  assert.equal((await api(a+'/receipts',one,lookup)).items[0].id,job.id);
  const rpcReply=await api(a+'/mcp',one,rpc('get',{id:job.id}),200,legacy);
  assert.equal(rpcReply.result.structuredContent.id,job.id);
  assert.equal((await api(path+'/cancel',one,{})).status,'cancelled');
  for(const path of ['/api/state','/api/apps/orders',a+'/worker/claim',a+'/capabilities?x=1',a+'/jobs/',a+'/mcp/']){
    await api(path,one,undefined,404);
  }
});
