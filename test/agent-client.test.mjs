import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {appClient} from '../integrations/agent-client.mjs';
import {dispatchMcp,validReceiptQuery,validSubmission,versions} from '../lib/mcp.mjs';

const key='cp_'+randomBytes(32).toString('base64url');
const baseEnv={CLAWPOOL_URL:'http://127.0.0.1',CLAWPOOL_APP_TOKEN:key};
const args={capability:'brief',requestId:'test_1',prompt:'生成简报\n核对来源'};
const now=Date.now();
const job={id:'job-1',capability:'brief',requestId:'test_1',status:'pending',
  createdAt:now,updatedAt:now,output:'',reason:'需审批'};
const receipt={id:job.id,capability:job.capability,requestId:job.requestId,status:job.status,
  found:true,createdAt:now,updatedAt:now,needsReview:false};
const query={requestIds:['Test_1',job.requestId]};
const receipts={items:[{requestId:'Test_1',found:false},receipt]};
const receiptCall=body=>rpc(12,'tools/call',{name:'clawpool_receipts',arguments:body});
const catalog={demo:true,expiresAt:now+3600000,limits:{dailyLimit:10,maxActive:2,today:0,active:0},
  capabilities:[{id:'brief',description:'简报',approval:true,desktop:false,timeoutSec:60,availability:'ready'}]};
const rpc=(id,method,params)=>({id,jsonrpc:'2.0',method,params});
const init=version=>rpc('i','initialize',{protocolVersion:version,clientInfo:{name:'fixture',version:'1'},capabilities:{}});
const meta={'io.modelcontextprotocol/protocolVersion':versions[0],'io.modelcontextprotocol/clientCapabilities':{}};

async function fixture(t,lookup=()=>receipts,done=()=>({output:'brief'}),listing=()=>catalog) {
  const calls=[];
  const server=createServer(async(req,res)=>{
    if(req.headers.authorization!=='Bearer '+key) { res.writeHead(401).end(); return; }
    let raw='';
    req.setEncoding('utf8');
    for await(const chunk of req) raw+=chunk;
    const body=raw?JSON.parse(raw):undefined;
    calls.push({path:req.url,method:req.method,body});
    const send=(data,status=200)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(data));
    switch(req.url){
      case '/api/v1/capabilities': {
        const data=listing();
        return send({...data,private:'redact',capabilities:data.capabilities.map(c=>({...c,node:'private'}))});
      }
      case '/api/v1/jobs': return send({...job,prompt:args.prompt,worker:'redact'},201);
      case '/api/v1/receipts': return send(lookup(body));
      case '/api/v1/jobs/job-1': return send(job);
      case '/api/v1/jobs/job-1/cancel': return send({...job,status:'cancelled'});
      case '/api/v1/jobs/done': return send({...job,id:'done',status:'succeeded',...done()});
      case '/api/v1/jobs/lost': return send({...job,id:'lost',status:'review'});
      case '/api/v1/jobs/wrong': return send(job);
      case '/api/v1/jobs/redirect': return res.writeHead(302,{location:'/untrusted'}).end();
      case '/api/v1/jobs/oversized': return send({extra:'s'.repeat(1024*1024)});
      case '/api/v1/jobs/echo': return send({...job,id:'echo',output:key});
      case '/api/v1/jobs/slow': return setTimeout(()=>send({...job,id:'slow'}),300);
      default: return send({error:key},404);
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  });
  const env={...baseEnv,CLAWPOOL_URL:'http://127.0.0.1:'+server.address().port};
  return {calls,env,client:appClient(env)};
}
async function processRun(env,file,argv=[],input=''){
  // Argument-only commands may exit before the parent can write an empty string.
  const child=spawn(process.execPath,[join(import.meta.dirname,'../integrations',file),...argv],
    {stdio:[input?'pipe':'ignore','pipe','pipe'],env:{...env,TMPDIR:join(import.meta.dirname,'../.local/tmp')},timeout:8000});
  let stdout='',stderr='';
  child.stdout.setEncoding('utf8').on('data',s=>stdout+=s);
  child.stderr.setEncoding('utf8').on('data',s=>stderr+=s);
  const done=once(child,'close');
  if(input)child.stdin.end(input);
  const [code]=await done;
  assert.ok(!stdout.includes(key)&&!stderr.includes(key));
  return {stdout,stderr,code};
}

test('app client rejects insecure endpoints, unsafe credentials, invalid scopes and paths before I/O',async t=>{
  for(const url of ['http://example.org','http://localhost:8080/api','https://u:p@host',
    'https://example.org?name','https://example.org/#frag','https://localhost:0','/bad'])
    assert.throws(()=>appClient({...baseEnv,CLAWPOOL_URL:url}));
  assert.throws(()=>appClient({...baseEnv,CLAWPOOL_APP_TOKEN:'a'.repeat(43)}));
  assert.throws(()=>appClient({...baseEnv,NODE_TLS_REJECT_UNAUTHORIZED:'0'}));
  const {client,calls}=await fixture(t);
  for(const payload of [{...args,agent:'admin'},{...args,requestId:'../users'},{...args,prompt:'\u0000'},
    {...args,prompt:'\ud800'},{...args,prompt:key},{...args,prompt:'😀'.repeat(8001)}])
    await assert.rejects(client.submit(payload));
  await assert.rejects(client.cancel('job/../../'));
  await assert.rejects(client.get('job?query'));
  await assert.rejects(client.wait('job-1',121));
  assert.equal(calls.length,0);
});

test('app client enforces response ownership and projections, never follows redirects, resubmits or leaks errors',async t=>{
  const {calls,client}=await fixture(t);
  assert.deepEqual(await client.capabilities(),catalog);
  assert.deepEqual(await client.submit(args),job);
  assert.deepEqual(await client.get('job-1'),job);
  assert.equal((await client.wait('done')).output,'brief');
  assert.equal((await client.cancel('job-1')).status,'cancelled');
  assert.deepEqual(calls.filter(c=>c.method==='POST'),[
    {path:'/api/v1/jobs',method:'POST',body:args},
    {path:'/api/v1/jobs/job-1/cancel',method:'POST',body:{}}
  ]);
  for(const id of ['wrong','redirect','oversized','echo','denied']){
    await assert.rejects(client.get(id),e=>!String(e).includes(key));
  }
  assert.ok(!calls.some(c=>c.path==='/untrusted'));
  assert.equal(calls.length,10);
});

test('capacity is a single read, supports old catalogs and reports blocked requests without submitting or revealing metadata',async t=>{
  const checkedAt=Date.UTC(2026,4,4,23,59),expiresAt=checkedAt+10000;
  const quota={checkedAt,dailyResetAt:Date.UTC(2026,4,5),activeRemaining:0,dailyRemaining:0,blockers:['daily','active']};
  const limits={today:10,active:3,dailyLimit:10,maxActive:2};
  const full={...catalog,expiresAt,limits,quota:{...quota,private:'redact'}};
  let data=catalog;
  const {calls,client,env}=await fixture(t,undefined,undefined,()=>data);
  const legacy=await client.capacity('brief');
  assert.equal(legacy.ready,true);
  assert.equal(legacy.activeRemaining,2);
  assert.ok(!Object.hasOwn(legacy,'checkedAt')&&!Object.hasOwn(legacy,'dailyResetAt'));
  data=full;
  const current=await client.capacity('brief');
  assert.deepEqual(current,{...quota,expiresAt,demo:true,capability:'brief',approval:true,availability:'ready',
    ready:false,reason:'今日额度已用完，UTC 零点重置。未完成任务已达上限，请先核对待审批、排队和执行中的任务'});
  const result=await processRun(env,'agent-cli.mjs',['capacity','--capability','brief']);
  assert.equal(result.code,0);
  assert.deepEqual(JSON.parse(result.stdout),current);
  assert.equal(calls.length,3);
  const cap=catalog.capabilities[0];
  for(const status of ['busy','unavailable']){
    data={...catalog,capabilities:[{...cap,availability:status}]};
    const check=await client.capacity('brief');
    assert.deepEqual(check.blockers,[]);
    assert.equal(check.ready,false);
  }
  await assert.rejects(client.capacity('unlisted'));
  for(const patch of [{quota:null},{quota:{...quota,blockers:['active']}},{quota:{...quota,checkedAt:expiresAt}},
    {quota:{...quota,dailyResetAt:checkedAt}},{quota:{...quota,dailyRemaining:1}},
    {limits:{...limits,maxActive:0}},{capabilities:[cap,{...cap,id:'BRIEF'}]},
    {capabilities:[{...cap,approval:false,desktop:true}]},{capabilities:[{...cap,timeoutSec:0}]}]){
    data={...full,...patch};
    await assert.rejects(client.capacity('brief'));
  }
  assert.ok(calls.every(c=>c.method==='GET'&&c.path==='/api/v1/capabilities'));
});

test('receipt queries validate exact fields, size, IDs and uniqueness before client or MCP I/O',async t=>{
  const {calls,client,env}=await fixture(t);
  const max=Array.from({length:50},(_,i)=>String(i).padStart(64,'X'));
  assert.equal(validReceiptQuery({requestIds:max}),true);
  assert.equal(validReceiptQuery(query),true);
  const embedded='pre-cp_'+'Y'.repeat(43)+'tail';
  for(const body of [{},{...query,appId:'foreign'},{...query,prompt:'private'},...[
    [],[...max,'one-more'],[''],['x','x'],['a'.repeat(65)],['/jobs'],['a.b'],['a b'],['-abc'],
    [key],[embedded],[42],[{}],[false],[null],Array(1),'one',{},null
  ].map(requestIds=>({requestIds}))]){
    assert.equal(validReceiptQuery(body),false);
    await assert.rejects(client.receipts(body),e=>!String(e).includes('cp_'));
    const result=await dispatchMcp(receiptCall(body),client);
    assert.ok(result.result.isError);
    assert.doesNotMatch(JSON.stringify(result),/private|cp_|foreign/);
  }
  for(const value of [null,[],true,undefined])assert.equal(validReceiptQuery(value),false);
  assert.equal(validSubmission({...args,requestId:embedded}),false);
  await assert.rejects(client.submit({...args,requestId:embedded}));
  for(const argv of [[],['--request-id',key],['--request-id','a','--request-id','a'],['--id','extra']])
    assert.equal((await processRun(env,'agent-cli.mjs',['receipts',...argv])).code,1);
  assert.deepEqual(calls,[]);
});

test('receipt responses require exact request order, safe metadata and unambiguous review state',async t=>{
  let value=receipts;
  const {calls,client,env}=await fixture(t,()=>value);
  const original=structuredClone(query);
  const pending=client.receipts(original);
  original.requestIds.reverse(); // Caller changes must not alter the in-flight lookup.
  assert.deepEqual(await pending,receipts);
  const argv=query.requestIds.flatMap(v=>['--request-id',v]);
  const answer=await processRun(env,'agent-cli.mjs',['receipts',...argv]);
  assert.equal(answer.code,0);
  assert.deepEqual(JSON.parse(answer.stdout),receipts);
  assert.equal(calls.length,2);
  for(const {path,method,body} of calls)assert.deepEqual({path,method,body},{method:'POST',path:'/api/v1/receipts',body:query});
  const first=receipts.items[0];
  const bad=[
    null,{}, {items:[first]}, {items:[receipt,first]}, {...receipts,output:'private'},
    {items:[{...first,prompt:'private'},receipt]}, {items:[{...receipt,requestId:first.requestId},receipt]},
    ...[{status:'other'},{found:1},{found:false},{status:'review'},{status:'queued',needsReview:true},
      {needsReview:0},{createdAt:-1},{updatedAt:1.2},{updatedAt:2**54},{id:'unknown/path'},
      {capability:'cp_'+'Y'.repeat(43)},{output:'private'},{reason:'private'},{requestId:'wrong'}]
      .map(change=>({items:[first,{...receipt,...change}]}))
  ];
  for(value of bad){
    await assert.rejects(client.receipts(query),e=>!/(private|cp_)/.test(String(e)));
    const reply=await dispatchMcp(receiptCall(query),{receipts:()=>value});
    assert.equal(reply.result.isError,true);
    assert.doesNotMatch(JSON.stringify(reply),/private|cp_/);
  }
  for(const status of ['review','cancelled']){
    value={items:[first,{...receipt,status,needsReview:true}]};
    assert.deepEqual(await client.receipts(query),value);
  }
  assert.equal(calls.length,4+bad.length);
  assert.ok(calls.every(c=>c.path==='/api/v1/receipts'));
});

test('one full receipt batch travels in one POST, and a dropped reply never triggers a submission or retry',async t=>{
  const paths=[];
  const body={requestIds:Array.from({length:50},(_,i)=>String(i).padStart(64,'Q'))};
  const server=createServer(async(req,res)=>{
    let input='';
    for await(const part of req)input+=part;
    paths.push({method:req.method,path:req.url,input:JSON.parse(input)});
    if(paths.length!==1)return req.socket.destroy();
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
      items:body.requestIds.map(requestId=>({requestId,found:false}))
    }));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const client=appClient({...baseEnv,CLAWPOOL_URL:'http://127.0.0.1:'+server.address().port});
  const {items}=await client.receipts(body);
  assert.deepEqual(items,body.requestIds.map(requestId=>({requestId,found:false})));
  await assert.rejects(client.receipts(body),e=>!String(e).includes(key));
  assert.deepEqual(paths,Array(2).fill({method:'POST',path:'/api/v1/receipts',input:body}));
});

test('CLI reads confidential prompts only from stdin and reports pending, terminal or invalid outcomes distinctly',async t=>{
  const {env,calls}=await fixture(t);
  const run=(argv,input)=>processRun(env,'agent-cli.mjs',argv,input);
  const submit=['submit','--capability','brief','--request-id','test_1'];
  const sent=await run(submit,args.prompt);
  assert.equal(sent.code,0);
  assert.deepEqual(JSON.parse(sent.stdout),job);
  assert.equal(calls[0].body.prompt,args.prompt);
  const wrong=await run([...submit,'--prompt',args.prompt]);
  assert.equal(wrong.code,1);
  assert.ok(!wrong.stderr.includes(args.prompt));
  assert.equal((await run([...submit,'--capability','another'],args.prompt)).code,1);
  assert.equal((await run(['wait','--id','job-1','--seconds','1'])).code,2);
  assert.equal((await run(['wait','--id','done'])).code,0);
  assert.equal((await run(['wait','--id','lost'])).code,3);
  assert.equal((await run(['get','--id','denied'])).code,1);
  assert.equal(calls.filter(c=>c.method==='POST').length,1);
});

test('result writes only verified text without extra bytes, withholding partial and nonterminal jobs',async t=>{
  let data={output:'  报告 🍏\r\n第二行\n\n'};
  const {env,client,calls}=await fixture(t,undefined,()=>data);
  const run=(action,id='done')=>processRun(env,'agent-cli.mjs',[action,'--id',id]);
  assert.deepEqual(await run('result'),{code:0,stdout:data.output,stderr:''});
  assert.deepEqual(Object.keys(await client.get('done')).sort(),Object.keys(job).sort());
  for(const [id,expected] of [['job-1',2],['lost',3],['wrong',1],['echo',1]]){
    const {code,stdout}=await run('result',id);
    assert.deepEqual([code,stdout],[expected,'']);
  }
  for(const [output,warning] of [['private\n[结果过长，已截断]','truncated'],['private\n[仅返回文本，附件未传输]','omitted'],
    ['private\n[文本含无效字符，已替换]','invalid'],['private\u0000','invalid'],['private\ud800','invalid'],[' \t\n','empty']]){
    data={output};
    assert.equal((await client.get('done')).outputWarning,warning);
    const raw=await run('result');
    assert.deepEqual([raw.code,raw.stdout],[4,'']);
    assert.match(raw.stderr,/人工核查/);
    assert.doesNotMatch(raw.stderr,/private/);
  }
  data={output:'private',outputWarning:'omitted'};
  const read=await run('wait');
  assert.equal(read.code,4);
  assert.equal(JSON.parse(read.stdout).outputWarning,'omitted');
  const {result}=await dispatchMcp(rpc(7,'tools/call',{name:'clawpool_get',arguments:{id:'done'}}),client);
  assert.equal(result.structuredContent.outputWarning,'omitted');
  const {tools}=(await dispatchMcp(rpc(8,'tools/list',{}),client)).result;
  assert.equal(tools.length,5);
  assert.match(tools.find(x=>x.name==='clawpool_get').description,/outputWarning/);
  for(const outputWarning of ['other',null,false,'']){
    data={output:'private',outputWarning};
    await assert.rejects(client.get('done'),/人工核查/);
  }
  assert.ok(calls.every(c=>c.method==='GET'));
});

test('MCP negotiates legacy and modern discovery, validates metadata and mirrored headers',async()=>{
  for(const version of versions.slice(1)){
    const reply=await dispatchMcp(init(version),{});
    assert.equal(reply.result.protocolVersion,version);
    assert.ok(reply.result.capabilities.tools);
  }
  assert.equal((await dispatchMcp(init('unknown'),{})).result.protocolVersion,'2025-11-25');
  const discover=rpc(1,'server/discover',{_meta:meta});
  const h={'mcp-protocol-version':versions[0],'mcp-method':'server/discover'};
  const found=await dispatchMcp(discover,{},h);
  assert.deepEqual(found.result.supportedVersions,versions);
  assert.equal(found.result.resultType,'complete');
  assert.ok(found.result._meta['io.modelcontextprotocol/serverInfo'].version);
  assert.equal((await dispatchMcp(discover,{},{})).error.code,-32020);
  assert.equal((await dispatchMcp(discover,{}, {...h,'mcp-method':'tools/list'})).error.code,-32020);
  const version='2099-01-01';
  const newer=rpc(2,'server/discover',{_meta:{...meta,'io.modelcontextprotocol/protocolVersion':version}});
  const invalid=await dispatchMcp(newer,{}, {...h,'mcp-protocol-version':version});
  assert.equal(invalid.error.code,-32022);
  assert.deepEqual(invalid.error.data.supported,versions);
  assert.equal((await dispatchMcp(rpc(1,'ping',{_meta:{'io.modelcontextprotocol/protocolVersion':versions[0]}}),{})).error.code,-32602);
  assert.equal((await dispatchMcp(rpc(2,'unknown',{}),{})).error.code,-32601);
  assert.equal((await dispatchMcp(rpc(null,'ping',{}),{})).error.code,-32600);
  assert.equal(await dispatchMcp(rpc(undefined,'notifications/initialized',{}),{}),null);
});

test('MCP hides backend failures, validates before execution and distinguishes protocol and tool errors',async t=>{
  const {client,calls}=await fixture(t);
  const call=rpc(5,'tools/call',{name:'clawpool_submit',arguments:args,_meta:meta});
  const h={'mcp-protocol-version':versions[0],'mcp-method':'tools/call','mcp-name':'clawpool_submit'};
  assert.equal(await dispatchMcp({...call,id:undefined},client,h),null);
  assert.equal((await dispatchMcp(call,client,{...h,'mcp-name':'clawpool_get'})).error.code,-32020);
  const bad=rpc(6,'tools/call',{name:'clawpool_submit',arguments:{...args,pin:'office'}});
  assert.ok((await dispatchMcp(bad,client)).result.isError);
  assert.equal((await dispatchMcp(rpc(7,'tools/call',{name:'undefined'}),client)).error.code,-32602);
  assert.equal(calls.length,0);
  const b64='=?base64?'+Buffer.from('clawpool_submit').toString('base64')+'?=';
  const ok=(await dispatchMcp(call,client,{...h,'mcp-name':b64})).result;
  assert.deepEqual(ok.structuredContent,job);
  assert.deepEqual(JSON.parse(ok.content[0].text),job);
  assert.equal(calls.length,1);
  const denied=await dispatchMcp(rpc(8,'tools/call',{name:'clawpool_get',arguments:{id:'denied'}}),client);
  assert.ok(denied.result.isError);
  assert.ok(!JSON.stringify(denied).includes(key));
});

test('stdio uses only JSON-RPC frames, survives invalid/oversized input, supports cancellation and modern stateless requests',async t=>{
  const {env,calls}=await fixture(t);
  const lines=[
    '{bad',' '.repeat(256*1024+1),
    rpc(1,'tools/list',{}),
    init('2025-11-25'),
    rpc(undefined,'notifications/initialized',{}),
    rpc(2,'tools/list',{}),
    rpc(3,'tools/call',{name:'clawpool_capabilities',arguments:{}}),
    rpc(4,'tools/call',{name:'clawpool_get',arguments:{id:'slow'}}),
    rpc(undefined,'notifications/cancelled',{requestId:4}),
    rpc(5,'tools/call',{name:'clawpool_submit',arguments:args}),
    rpc(6,'tools/call',{name:'clawpool_cancel',arguments:{id:'job-1'}}),
    receiptCall(query)
  ];
  const run=msg=>processRun(env,'mcp.mjs',[],msg.map(m=>typeof m==='string'?m:JSON.stringify(m)).join('\n')+'\n');
  const out=await run(lines);
  assert.equal(out.code,0);
  assert.equal(out.stderr,'');
  const messages=out.stdout.trim().split('\n').map(JSON.parse);
  const find=id=>messages.find(m=>m.id===id);
  assert.equal(messages[0].error.code,-32700);
  assert.equal(messages[1].error.code,-32600);
  assert.equal(find(1).error.code,-32000);
  assert.deepEqual(find(2).result.tools.map(tool=>tool.name),['clawpool_capabilities','clawpool_submit','clawpool_get','clawpool_cancel','clawpool_receipts']);
  assert.deepEqual(find(12).result.structuredContent,receipts);
  assert.deepEqual(JSON.parse(find(12).result.content[0].text),receipts);
  assert.deepEqual(find(3).result.structuredContent,catalog);
  assert.ok(!find(4));
  assert.deepEqual(find(5).result.structuredContent,job);
  assert.equal(find(6).result.structuredContent.status,'cancelled');
  assert.equal(calls.filter(c=>c.path==='/api/v1/jobs').length,1);
  const modern=await run([rpc(1,'server/discover',{_meta:meta}),rpc(2,'tools/list',{_meta:meta}),
    rpc(3,'tools/call',{...receiptCall(query).params,_meta:meta})]);
  const data=modern.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(data.length,3);
  assert.deepEqual(data.find(x=>x.id===3).result.structuredContent,receipts);
  assert.ok(data.every(item=>item.result.resultType==='complete'));
});

test('warning-aware receipts fail closed on incompatible or malformed responses without exposing output',async t=>{
  const body={...query,includeOutputWarnings:true};
  const ok={...receipt,status:'succeeded'},missing=receipts.items[0];
  let value;
  const {client,calls,env}=await fixture(t,()=>value);
  for(const bad of ['true',null,1,{},[]]){
    await assert.rejects(client.receipts({...query,includeOutputWarnings:bad}));
  }
  assert.equal(calls.length,0);
  for(const outputWarning of ['','empty','omitted','invalid','truncated']){
    value={items:[missing,{...ok,outputWarning}]};
    assert.deepEqual(await client.receipts(body),value);
    assert.deepEqual((await dispatchMcp(receiptCall(body),client)).result.structuredContent,value);
    assert.deepEqual(calls.at(-1).body,body);
    await assert.rejects(client.receipts(query));
  }
  const args=['receipts','--include-output-warnings',...query.requestIds.flatMap(id=>['--request-id',id])];
  const reply=await processRun(env,'agent-cli.mjs',args);
  assert.equal(reply.code,4);
  assert.deepEqual(JSON.parse(reply.stdout),value);
  for(const second of [ok,{...ok,outputWarning:'secret'}, {...ok,outputWarning:null},
    {...ok,outputWarning:'',output:'secret'},{...receipt,outputWarning:'empty'}]){
    value={items:[missing,second]};
    await assert.rejects(client.receipts(body),e=>!String(e).includes('secret'));
    const res=await dispatchMcp(receiptCall(body),{receipts:()=>value});
    assert.equal(res.result.isError,true);
    assert.ok(!JSON.stringify(res).includes('secret'));
  }
  assert.ok(calls.every(c=>c.path==='/api/v1/receipts'));
});
