import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createPoolServer} from '../lib/http.mjs';
import {appClient} from '../integrations/agent-client.mjs';

const file=name=>fileURLToPath(new URL('../integrations/'+name,import.meta.url));
const read=name=>JSON.parse(readFileSync(file(name),'utf8'));
const schema=read('openapi.json');
const workflow=read('examples/n8n.json');
const token=()=>randomBytes(32).toString('base64url');
const exampleToken='cp_'+token();
const rootTmp=file('../.local/tmp');
const tmp=process.env.TMPDIR?.startsWith(rootTmp+'/')?process.env.TMPDIR:rootTmp;
const pythonEnv={PATH:process.env.PATH, HOME:tmp, TMPDIR:tmp,PYTHONDONTWRITEBYTECODE:'1'};
const python=spawnSync('python3',['-I','-B','-c','import sys; assert sys.version_info >= (3,9)'],{env:pythonEnv});
const pyOpts={skip:python.status===0?false:'Optional platform sample needs Python 3.9+'};

async function listen(t,server) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return 'http://127.0.0.1:'+server.address().port;
}
async function cli(origin,key,args=[],input='',expected=0) {
  const child=spawn('python3',['-I','-B','-X','utf8',file('examples/clawpool.py'),...args],{
    env:{...pythonEnv,CLAWPOOL_URL:origin,CLAWPOOL_APP_TOKEN:key},timeout:14000
  });
  let out='',err='';
  child.stdout.setEncoding('utf8').on('data',part=>out+=part);
  child.stderr.setEncoding('utf8').on('data',part=>err+=part);
  child.stdin.end(input);
  const [code]=await once(child,'close');
  assert.ok(!out.includes(key)&&!err.includes(key));
  assert.equal(code,expected,err);
  if(args[0]==='result'){
    if(code===0)assert.equal(err,'');
    else {
      assert.equal(out,'');
      assert.doesNotMatch(err,/Traceback|sensitive/i);
      assert.match(err,/核查|完成|核对/);
    }
    return out;
  }
  if(expected===1){
    assert.equal(out,'');
    assert.doesNotMatch(err,/Traceback|sensitive/i);
    return err;
  }
  assert.equal(err,'');
  return JSON.parse(out);
}

test('OpenAPI exposes only Bearer-scoped capability, create, read, receipt and cancel operations',()=>{
  assert.equal(schema.openapi,'3.0.3');
  assert.deepEqual(schema.components.schemas.Job.properties.outputWarning.enum,['truncated','omitted','invalid','empty']);
  assert.ok(!schema.components.schemas.Job.required.includes('outputWarning'));
  assert.match(schema.paths['/api/v1/jobs/{id}'].get.description,/outputWarning/);
  assert.equal(schema.servers[0].url,'https://apps.example.com');
  assert.deepEqual(schema.security,[{applicationBearer:[]}]);
  assert.equal(schema.components.securitySchemes.applicationBearer.scheme,'bearer');
  const entries=Object.entries(schema.paths).flatMap(([path,v])=>Object.entries(v).map(([method,op])=>{
    assert.ok(!Object.hasOwn(op,'security'));
    assert.ok(op.responses['200'] && op.responses.default);
    if(path.includes('{id}'))assert.ok(op.parameters.some(p=>p.name==='id'&&p.in==='path'&&p.required));
    return method+' '+path+' '+op.operationId;
  }));
  assert.deepEqual(entries.sort(),[
    'get /api/v1/capabilities listCapabilities','get /api/v1/jobs/{id} getJob',
    'post /api/v1/jobs submitJob','post /api/v1/jobs/{id}/cancel cancelJob','post /api/v1/receipts lookupReceipts'
  ]);
  const catalog=schema.components.schemas.Catalog;
  assert.ok(catalog.required.includes('quota'));
  const quota=catalog.properties.quota;
  assert.deepEqual(quota.required,['checkedAt','dailyResetAt','dailyRemaining','activeRemaining','blockers']);
  assert.deepEqual(quota.properties.blockers.items.enum,['daily','active']);
  for(const field of ['checkedAt','dailyResetAt'])assert.equal(quota.properties[field].format,'int64');
  const submit=schema.paths['/api/v1/jobs'].post;
  assert.ok(submit.responses['201']);
  const body=submit.requestBody.content['application/json'].schema;
  assert.equal(body.additionalProperties,false);
  assert.deepEqual(body.required,['capability','prompt','requestId']);
  assert.equal(body.properties.prompt.maxLength,16000);
  const lookup=schema.paths['/api/v1/receipts'].post;
  const query=lookup.requestBody.content['application/json'].schema;
  assert.deepEqual(query.required,['requestIds']);
  assert.equal(query.additionalProperties,false);
  assert.equal(query.properties.includeOutputWarnings.type,'boolean');
  const ids=query.properties.requestIds;
  assert.deepEqual([ids.type,ids.minItems,ids.maxItems,ids.uniqueItems],['array',1,50,true]);
  assert.ok(new RegExp(ids.items.not.pattern).test('prefix'+exampleToken));
  assert.deepEqual(body.properties.requestId.not,ids.items.not);
  const {MissingReceipt,FoundReceipt,Receipts}=schema.components.schemas;
  assert.equal(lookup.responses['200'].content['application/json'].schema.$ref,'#/components/schemas/Receipts');
  assert.deepEqual(Receipts.properties.items.items.oneOf.map(r=>r.$ref),['#/components/schemas/MissingReceipt','#/components/schemas/FoundReceipt']);
  for(const row of [MissingReceipt,FoundReceipt]){
    assert.equal(row.additionalProperties,false);
    assert.deepEqual(row.required,Object.keys(row.properties).filter(k=>k!=='outputWarning'));
    assert.deepEqual(row.properties.found.enum,[row===FoundReceipt]);
  }
  assert.deepEqual(FoundReceipt.properties.outputWarning.enum,['','empty','truncated','invalid','omitted']);
  assert.ok(!Object.hasOwn(MissingReceipt.properties,'outputWarning'));
  assert.deepEqual(MissingReceipt.required,['requestId','found']);
  assert.deepEqual(FoundReceipt.required,['requestId','found','id','capability','status','createdAt','updatedAt','needsReview']);
  for(const [,name] of JSON.stringify(schema).matchAll(/"#\/components\/schemas\/(\w+)"/g))
    assert.ok(Object.hasOwn(schema.components.schemas,name));
});

const exampleApi='https://apps.example.invalid/api/v1/apps/your-app';
function n8nBinding(api=exampleApi){
  const node=workflow.nodes.find(n=>n.name==='应用绑定');
  assert.equal(node.type,'n8n-nodes-base.code');
  assert.equal(node.parameters.mode,'runOnceForEachItem');
  const script=node.parameters.jsCode;
  assert.ok(script.startsWith("const api = '"+exampleApi+"';"));
  // Resolve only a static substitution, like editing the template before import.
  const run=new Function(script.replace("'"+exampleApi+"'",()=>JSON.stringify(api)));
  return run().json;
}

function n8nExpression(expression,binding,job,data={}){
  const match=expression.match(/^=\{\{ (.+) \}\}$/);
  assert.ok(match);
  const resolve=name=>{
    assert.ok(['应用绑定','提交一次'].includes(name));
    return {first:()=>({json:name==='应用绑定'?binding:job})};
  };
  return new Function('$','$json','$runIndex','return ('+match[1]+')')(resolve,data,0);
}

test('n8n manual template isolates credentials, gates submissions and bounds the poll loop',()=>{
  assert.equal(workflow.active,false);
  const nodes=new Map(workflow.nodes.map(n=>[n.name,n]));
  const next=name=>workflow.connections[name]?.main.flat().map(x=>x.node)??[];
  const requests=workflow.nodes.filter(n=>n.type==='n8n-nodes-base.httpRequest');
  assert.equal(requests.length,3);
  assert.deepEqual(next('手动联调'),['应用绑定']);
  assert.deepEqual(next('应用绑定'),['业务输入']);
  assert.deepEqual(next('业务输入'),['发现授权能力']);
  const binding=n8nBinding();
  assert.deepEqual(binding,{api:exampleApi,appId:'your-app'});
  const paths=new Map([['发现授权能力','/capabilities'],['提交一次','/jobs'],['查询原任务','/jobs/original']]);
  for(const n of requests){
    assert.equal(n.parameters.authentication,'genericCredentialType');
    assert.equal(n.parameters.genericAuthType,'httpHeaderAuth');
    assert.equal(n.parameters.options.redirect.redirect.followRedirects,false);
    assert.equal(n8nExpression(n.parameters.url,binding,{id:'original'},{id:'different',appId:'other',api:'unused'}),
      exampleApi+paths.get(n.name));
    assert.ok(!n.retryOnFail&&!n.credentials&&!n.parameters.sendHeaders);
  }
  const posts=requests.filter(n=>n.parameters.method==='POST');
  assert.equal(posts.length,1);
  assert.deepEqual(next('发现授权能力'),['检查额度和目标']);
  assert.deepEqual(next('检查额度和目标'),['目标可接单']);
  assert.equal(posts[0].parameters.jsonBody,"={{ $('业务输入').first().json }}");
  assert.deepEqual(next('目标可接单'),[posts[0].name,'未提交，检查能力清单']);
  assert.match(nodes.get('目标可接单').parameters.conditions.conditions[0].leftValue,/availability === 'ready'/);
  const poll=next('提交一次')[0];
  assert.match(nodes.get(poll).parameters.conditions.conditions[0].leftValue,/\$runIndex < 20/);
  const pollIf=nodes.get(poll).parameters.conditions.conditions[0].leftValue;
  const mayPoll=(id,first='original')=>n8nExpression(pollIf,binding,{id:first},{id,status:'running'});
  assert.equal(mayPoll('original'),true);
  assert.equal(mayPoll('other'),false);
  assert.equal(mayPoll('..','..'),false);
  assert.deepEqual(next(poll),['等待 3 秒','返回状态和任务 ID']);
  assert.deepEqual(next('等待 3 秒'),['查询原任务']);
  assert.deepEqual(next('查询原任务'),[poll]);
  assert.equal(nodes.get('等待 3 秒').parameters.amount,3);
  // The sole permitted token prefix is part of the ID validator's regex.
  assert.doesNotMatch(JSON.stringify(workflow),/cp_(?!\[a-z0-9_-\]\{43\})/i);
});

const trialInput={capability:'brief',requestId:'transaction-01',prompt:'原文🍏\n末尾不加换行'};
function n8nCheck(catalog,input=trialInput,binding=n8nBinding()){
  const step=name=>workflow.nodes.find(n=>n.name===name);
  const guard=step('检查额度和目标');
  assert.equal(guard.type,'n8n-nodes-base.code');
  assert.equal(guard.parameters.mode,'runOnceForEachItem');
  // Execute the actual template's local code and IF condition with a synthetic upstream item.
  const execute=new Function('$json','$',guard.parameters.jsCode);
  const {json}=execute(catalog,name=>{
    assert.ok(['业务输入','应用绑定'].includes(name));
    return {first:()=>({json:name==='应用绑定'?binding:input})};
  });
  const condition=step('目标可接单').parameters.conditions.conditions[0];
  assert.equal(condition.operator.operation,'true');
  const match=condition.leftValue.match(/^=\{\{ (.+) \}\}$/);
  assert.ok(match);
  const allowed=new Function('$json','return ('+match[1]+')')(json);
  assert.equal(allowed,json.route==='submit');
  assert.ok(!Object.hasOwn(json,'prompt')&&!Object.hasOwn(json,'body'));
  return json;
}

const dailyResetAt=Date.parse('2027-04-01T00:00:00Z'),checkedAt=dailyResetAt-1;
const capability={id:'brief',description:'门店简报',availability:'ready',approval:true,desktop:false,timeoutSec:300};
const oldCatalog={capabilities:[capability],demo:false,expiresAt:dailyResetAt+60000,
  limits:{maxActive:1,dailyLimit:2,today:1,active:0}};
const quota={checkedAt,dailyResetAt,dailyRemaining:1,activeRemaining:1,blockers:[]};
const catalog={...oldCatalog,quota};
const priorActive={...oldCatalog,limits:{...oldCatalog.limits,active:1}};
const priorDaily={...oldCatalog,limits:{...oldCatalog.limits,today:2}};
const blocked={...catalog,limits:{...oldCatalog.limits,today:4,active:3},
  quota:{...quota,dailyRemaining:0,activeRemaining:0,blockers:['daily','active']}};
const gateCases=[
  [oldCatalog,'submit','等待管理员审批'],[catalog,'submit','等待管理员审批'],
  [{...catalog,capabilities:[{...capability,approval:false}]},'submit','查询任务进度'],
  [priorActive,'stop','未完成任务已达上限'],[priorDaily,'stop','UTC 零点重置'],
  [blocked,'stop','UTC 零点重置。未完成任务已达上限'],
  [{...priorActive,quota:{...quota,activeRemaining:0,blockers:['active']}},'stop','待审批'],
  [{...priorDaily,quota:{...quota,dailyRemaining:0,blockers:['daily']}},'stop','UTC 零点重置'],
  [{...catalog,capabilities:[]},'stop','未授权'],
  ...['busy','unavailable'].map(availability=>[
    {...catalog,capabilities:[{...capability,availability}]},'stop','繁忙或暂不可用']),
  ...[null,[],{}, {...oldCatalog,limits:null}, {...catalog,capabilities:[capability,capability]},
    {...catalog,capabilities:[{...capability,approval:'false'}]},
    {...catalog,capabilities:[{...capability,desktop:true,approval:false}]},
    {...catalog,capabilities:[{...capability,availability:'other'}]},
    {...catalog,demo:1},{...catalog,expiresAt:checkedAt},{...catalog,quota:null},
    ...[{dailyLimit:0},{maxActive:0},{dailyLimit:100001},{maxActive:1001},{today:'1'},{today:1.5},{active:true},{active:-1},
      {today:2**53}].map(patch=>({...oldCatalog,limits:{...oldCatalog.limits,...patch}})),
    ...[{checkedAt:true},{dailyResetAt:dailyResetAt+1},{dailyRemaining:0},{activeRemaining:true},
      {blockers:['daily']},{blockers:null}].map(patch=>({...catalog,quota:{...quota,...patch}})),
    {...blocked,quota:{...blocked.quota,blockers:['active','daily']}}
  ].map(data=>[data,'stop','异常'])
];

test('n8n gate checks real decision code, both quota snapshots and legacy limits before creating work',()=>{
  const withId=data=>data&&typeof data==='object'&&!Array.isArray(data)?{...data,appId:'your-app'}:data;
  for(const [data,route,hint] of gateCases){
    const result=n8nCheck(withId(data));
    assert.equal(result.route,route,JSON.stringify(data));
    assert.ok(result.reason.includes(hint),result.reason);
  }
  for(const prompt of [' ',null,'a\0','🍏'.repeat(8001)])
    assert.equal(n8nCheck(withId(catalog),{...trialInput,prompt}).route,'stop');
});

test('n8n uses the configured app for every URL and stops on missing or mismatched catalog identity',()=>{
  const prefix='https://apps.example.invalid:9444/api/v1/apps/';
  const binding=n8nBinding(prefix+'Retail_3');
  for(const api of [prefix,prefix+'app/',prefix+'app/jobs',prefix+'a b',prefix+'constructor',
    prefix+exampleToken,'https://apps.example.invalid/api/v1','http://apps.example.invalid/api/v1/apps/x']){
    assert.throws(()=>n8nBinding(api),/HTTPS/);
  }
  const wrong={...trialInput,appId:'different',api:prefix+'different'};
  for(const data of [catalog,{...catalog,appId:'different'},{...catalog,appId:'retail_3'},{...catalog,appId:null}]){
    const result=n8nCheck(data,wrong,binding);
    assert.equal(result.route,'stop');
    assert.match(result.reason,/应用 ID/);
  }
  assert.equal(n8nCheck({...catalog,appId:'Retail_3'},trialInput,binding).route,'submit');
  const urls=workflow.nodes.filter(n=>n.type==='n8n-nodes-base.httpRequest').map(n=>
    n8nExpression(n.parameters.url,binding,{id:'job-1'},wrong));
  assert.deepEqual(urls,['capabilities','jobs','jobs/job-1'].map(p=>prefix+'Retail_3/'+p));
});

test('Dify and Python agree with n8n on legacy limits, new quotas and malformed snapshots',pyOpts,()=>{
  const driver=String.raw`
import sys, json
sys.path.insert(0, sys.argv[1])
import dify_submit, clawpool
inp, cases = json.load(sys.stdin)
client = object.__new__(clawpool.Client)
for data, route, hint in cases:
    out = dify_submit.main(json.dumps(data), inp["capability"], inp["requestId"], inp["prompt"])
    assert out["route"] == route and hint in out["reason"], (out, hint)
    if route == "submit":
        assert json.loads(out["body"]) == inp
    else:
        assert out["body"] == ""
    if not isinstance(data, dict):
        continue
    client._request = lambda path: data
    try:
        result = client.capabilities()
        assert result == data, result
        capacity = clawpool.capacity(result, "brief")
        assert hint != "异常" and hint != "未授权", result
        assert capacity["ready"] == (route == "submit")
        if route == "stop":
            assert hint in capacity["reason"]
        assert ("checkedAt" in capacity) == ("quota" in data)
    except clawpool.ClawPoolError:
        assert hint in ("异常", "未授权"), data
assert dify_submit.main("bad-json", "brief", "one", "text")["route"] == "stop"
`;
  const run=spawnSync('python3',['-I','-B','-X','utf8','-c',driver,file('examples')],{
    input:JSON.stringify([trialInput,gateCases]),env:pythonEnv,encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
});

test('n8n only returns intact output from the original submission and keeps pending IDs',()=>{
  const terminal=workflow.nodes.find(n=>n.name==='返回状态和任务 ID');
  assert.equal(terminal.type,'n8n-nodes-base.code');
  assert.equal(terminal.parameters.mode,'runOnceForEachItem');
  const task={id:'original',capability:'brief',requestId:'one',status:'succeeded',output:'🍏\nText'};
  // Execute the local template with only synthetic n8n node inputs.
  const execute=new Function('$json','$',terminal.parameters.jsCode);
  const run=patch=>execute({...task,...patch},name=>({first:()=>({json:name==='业务输入'?task:{id:'original'}})})).json;
  assert.deepEqual(run({}),task);
  assert.equal(run({status:'queued'}).output,'');
  for(const patch of [{output:'\n[仅返回文本，附件未传输]'},{output:'\n[结果过长，已截断]'},
    {output:'\n[文本含无效字符，已替换]'},{output:' \t'},{output:'\ud800'},{output:'\0'},
    {outputWarning:'truncated'},{outputWarning:'unknown'}]){
    const result=run(patch);
    assert.deepEqual([result.id,result.status,result.output],['original','result_review','']);
  }
  for(const field of ['id','requestId','capability'])assert.throws(()=>run({[field]:'other'}),/不匹配/);
});

test('Python result preserves UTF-8 bytes and withholds flagged, failed, invalid or unfinished output',pyOpts,async t=>{
  const id='b01eb559-a57c-416b-994e-a2f8c64f53fd';
  const job={id,requestId:'one',capability:'brief',status:'succeeded',output:'  结果🍏\r\n原文  \n',createdAt:1,updatedAt:3,reason:''};
  let data=job;
  const hits=[];
  const url=await listen(t,createServer((req,res)=>{
    hits.push([req.method,req.url]);
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(data));
  }));
  const run=(code,cmd='result')=>cli(url,exampleToken,[cmd,'--id',id],'',code);
  assert.equal(await run(0),job.output);
  assert.deepEqual(await run(0,'get'),job);
  for(const [patch,code] of [[{status:'running'},3],[{status:'review'},2],[{outputWarning:'omitted'},4],
    [{output:'sensitive\n[结果过长，已截断]'},4],[{output:'sensitive\0'},4],[{output:'\t'},4],[{outputWarning:null},1]]){
    data={...job,...patch};
    assert.equal(await run(code),'');
  }
  data={...job,output:'sensitive\n[仅返回文本，附件未传输]'};
  assert.equal((await run(4,'wait')).outputWarning,'omitted');
  assert.ok(hits.every(([method,path])=>method==='GET'&&path==='/api/v1/jobs/'+id));
});

test('successful job warnings survive the real app HTTP, duplicate submission and remote MCP surfaces',async t=>{
  const {server,pool,fleet}=createPoolServer({admin:token(),workers:{mini:token()},file:':memory:',recoveryEnv:{},accountingEnv:{}});
  const origin=await listen(t,server);
  fleet.heartbeat({id:'mini',instance:'stub',mock:false,agents:['writer'],tags:[],slots:2,
    cpu:5,memory:20,running:[],machine:{fingerprint:'c'.repeat(64),ready:true,gateway:true,agents:[{id:'writer'}],
      checkedAt:Date.now(),skills:[]}});
  const {token:key}=pool.apps.issue({id:'external',name:'Workflow',capabilities:[
    {id:'brief',description:'Only reply',nodes:['mini'],agent:'writer',approval:false}
  ]});
  async function request(path,body){
    const response=await fetch(origin+path,{method:body?'POST':'GET',redirect:'error',headers:{
      authorization:'Bearer '+key,accept:'application/json, text/event-stream','content-type':'application/json',
      ...(path==='/mcp'?{'mcp-protocol-version':'2025-11-25'}:{})
    },body:JSON.stringify(body)});
    assert.ok(response.ok);
    return response.json();
  }
  const jobs='/api/v1/jobs';
  for(const [requestId,output] of [['intact','OK'],['truncated','part\n[结果过长，已截断]'],
    ['omitted','part\n[仅返回文本，附件未传输]'],['invalid','part\n[文本含无效字符，已替换]'],['empty',' \t']]){
    const input={requestId,capability:'brief',prompt:'reply'};
    const created=await request(jobs,input);
    assert.equal(Object.hasOwn(created,'outputWarning'),false);
    const {id}=created;
    const {job}=pool.claim('mini');
    assert.equal(job.id,id);
    pool.finish({id:'mini',jobId:id,lease:job.lease,ok:true,output});
    const result=await request(jobs+'/'+id);
    assert.equal(result.status,'succeeded');
    assert.equal(result.output,output);
    if(requestId==='intact')assert.equal(Object.hasOwn(result,'outputWarning'),false);
    else assert.equal(result.outputWarning,requestId);
    assert.deepEqual(await request(jobs,input),{...result,duplicate:true});
    const rpc=await request('/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'clawpool_get',arguments:{id}}});
    assert.deepEqual(rpc.result.structuredContent,result);
    assert.deepEqual(JSON.parse(rpc.result.content[0].text),result);
  }
  const requestIds=['intact','empty','absent','omitted','invalid','truncated'];
  const plain=await request('/api/v1/receipts',{requestIds});
  assert.ok(plain.items.every(r=>!Object.hasOwn(r,'outputWarning')));
  const batch={requestIds,includeOutputWarnings:true};
  const flagged=await request('/api/v1/receipts',batch);
  assert.deepEqual(flagged.items,plain.items.map(r=>!r.found?r:{...r,outputWarning:r.requestId==='intact'?'':r.requestId}));
  const rpc=await request('/mcp',{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'clawpool_receipts',arguments:batch}});
  assert.deepEqual(rpc.result.structuredContent,flagged);
  assert.deepEqual(JSON.parse(rpc.result.content[0].text),flagged);
  assert.equal(pool.state().jobs.length,5);
});

test('Python client on a loopback controller discovers, submits once, reads and cancels scoped jobs',pyOpts,async t=>{
  const {server,pool,fleet}=createPoolServer({admin:token(),workers:{mini:token()},demo:true});
  const url=await listen(t,server);
  fleet.heartbeat({id:'mini',instance:'stub',mock:true,agents:['writer'],tags:[],slots:2,
    cpu:5,memory:20,running:[],machine:{fingerprint:'c'.repeat(64),ready:true,gateway:true,agents:[{id:'writer'}],
      checkedAt:Date.now(),skills:[]}});
  const {token:key}=pool.apps.issue({id:'workflow',name:'Demo',capabilities:[
    {id:'brief',description:'Only reply',nodes:['mini'],agent:'writer',approval:false},
    {id:'guarded',description:'Approval',nodes:['mini'],agent:'writer',approval:true}
  ]});
  const run=(args,prompt,code)=>cli(url,key,args,prompt,code);
  const caps=await run(['capabilities']);
  assert.deepEqual(caps.capabilities.map(x=>[x.id,x.availability]),[['brief','ready'],['guarded','ready']]);
  assert.equal(caps.demo,true);
  assert.ok(!JSON.stringify(caps).includes('writer'));
  const args=['submit','--capability','brief','--request-id','python-001'];
  const first=await run(args,'仅回复测试成功');
  assert.equal(first.status,'queued');
  assert.equal((await run(args,'仅回复测试成功')).duplicate,true);
  assert.match(await run(args,'other',1),/409/);
  assert.equal((await run(['wait','--id',first.id,'--seconds','1'],'',3)).status,'queued');
  const {job}=pool.claim('mini');
  assert.equal(job.id,first.id);
  pool.finish({id:'mini',jobId:job.id,lease:job.lease,ok:true,output:'OK'});
  assert.equal((await run(['get','--id',job.id])).output,'OK');
  assert.equal((await run(['wait','--id',job.id])).status,'succeeded');
  const pending=await run(['submit','--capability','guarded','--request-id','python-002'],'needs review');
  assert.equal(pending.status,'pending');
  const cancelled=await run(['cancel','--id',pending.id]);
  assert.equal(cancelled.status,'cancelled');
  const batch=await run(['receipts','--request-id','python-002','--request-id','PYTHON-002','--request-id','python-001']);
  const item=({requestId,id,capability,status,createdAt,updatedAt})=>
    ({requestId,id,capability,status,createdAt,updatedAt,found:true,needsReview:false});
  assert.deepEqual(batch.items,[item(cancelled),{requestId:'PYTHON-002',found:false},item(await run(['get','--id',job.id]))]);
  const warnings=['receipts','--include-output-warnings','--request-id','python-001','--request-id','python-002'];
  assert.deepEqual((await run(warnings)).items,[{...batch.items[2],outputWarning:''},item(cancelled)]);
  pool.sql('UPDATE jobs SET output=? WHERE id=?').run('secret body\n[仅返回文本，附件未传输]',job.id);
  assert.deepEqual((await run(warnings,'',4)).items,[{...batch.items[2],outputWarning:'omitted'},item(cancelled)]);
  assert.equal(pool.state().jobs.length,2);
});

test('Python capacity reads old and new catalogs without writes, rejects uncertain quota data',pyOpts,async t=>{
  let data=oldCatalog;
  const hits=[];
  const origin=await listen(t,createServer((req,res)=>{
    hits.push(req.method+' '+req.url);
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(data));
  }));
  const args=['capacity','--capability','brief'];
  for(const fields of [['capacity'],[...args,'--capability','other'],['capacity','--capability','bad.']])
    await cli(origin,exampleToken,fields,'',1);
  assert.deepEqual(hits,[]);
  const read=(code=0)=>cli(origin,exampleToken,args,'',code);
  const legacy=await read();
  assert.deepEqual(Object.keys(legacy).sort(),[
    'activeRemaining','approval','availability','blockers','capability','dailyRemaining','demo','expiresAt','ready','reason']);
  assert.deepEqual([legacy.ready,legacy.availability,legacy.approval,legacy.activeRemaining,legacy.dailyRemaining,
    legacy.demo,legacy.expiresAt,legacy.capability],[true,'ready',true,1,1,false,oldCatalog.expiresAt,'brief']);
  assert.ok(!JSON.stringify(legacy).includes('门店简报'));
  data=priorActive;
  const active=await read();
  assert.deepEqual([active.ready,active.blockers,active.activeRemaining],[false,['active'],0]);
  data=catalog;
  assert.deepEqual(await read(),{...legacy,...quota});
  data=blocked;
  const full=await read();
  assert.deepEqual([full.ready,full.blockers,full.dailyRemaining,full.activeRemaining],[false,['daily','active'],0,0]);
  assert.match(full.reason,/UTC.*未完成任务/);
  for(const patch of [{capabilities:[]},{capabilities:[capability,capability]},{limits:null},
    {quota:{...quota,activeRemaining:2}},{quota:null}]){
    data={...catalog,...patch};
    await read(1);
  }
  assert.deepEqual(hits,Array(9).fill('GET /api/v1/capabilities'));
});

test('a pending approval consumes app capacity on a ready Mac, with original receipts available at UTC rollover',pyOpts,async t=>{
  let now=checkedAt;
  const {server,pool,fleet}=createPoolServer({admin:token(),workers:{mini:token()},file:':memory:',clock:()=>now,
    recoveryEnv:{},accountingEnv:{}});
  const origin=await listen(t,server);
  fleet.heartbeat({id:'mini',instance:'fixture',mock:false,agents:['writer'],tags:[],slots:2,cpu:5,memory:20,running:[],
    machine:{fingerprint:'2'.repeat(64),ready:true,gateway:true,agents:[{id:'writer'}],checkedAt:now,skills:[]}});
  const {token:key}=pool.apps.issue({id:'external',name:'Workflow',dailyLimit:1,maxActive:1,capabilities:[
    {id:'brief',description:'Only reply',nodes:['mini'],agent:'writer',approval:true}
  ]});
  const client=appClient({CLAWPOOL_URL:origin,CLAWPOOL_APP_TOKEN:key});
  const check=async()=>{
    const result=await cli(origin,key,['capacity','--capability','brief']);
    assert.deepEqual(result,await client.capacity('brief'));
    return result;
  };
  const snapshot=()=>cli(origin,key,['capabilities','--app-id','external']);
  const binding=n8nBinding(exampleApi.replace('your-app','external'));
  const submit=['submit','--capability','brief','--request-id',trialInput.requestId];
  assert.equal((await check()).ready,true);
  assert.equal(n8nCheck(await snapshot(),trialInput,binding).route,'submit');
  assert.equal(pool.state().jobs.length,0);
  const first=await cli(origin,key,submit,trialInput.prompt);
  assert.equal(first.status,'pending');
  assert.equal(pool.get(first.id).prompt,trialInput.prompt);
  const catalog=await snapshot();
  assert.equal(catalog.capabilities[0].availability,'ready');
  assert.deepEqual(catalog.quota,{checkedAt,dailyResetAt,dailyRemaining:0,activeRemaining:0,blockers:['daily','active']});
  assert.equal(n8nCheck(catalog,trialInput,binding).route,'stop');
  assert.equal((await check()).ready,false);
  const duplicate=await cli(origin,key,submit,trialInput.prompt);
  assert.deepEqual(duplicate,{...first,duplicate:true});
  assert.deepEqual(await client.submit(trialInput),duplicate);
  assert.match(await cli(origin,key,submit,trialInput.prompt+'\n',1),/409/);
  const receipt=await cli(origin,key,['receipts','--request-id',trialInput.requestId]);
  assert.equal(receipt.items[0].id,first.id);
  now=dailyResetAt;
  const next=await check();
  assert.deepEqual([next.ready,next.dailyRemaining,next.activeRemaining,next.blockers],[false,1,0,['active']]);
  assert.equal((await cli(origin,key,['get','--id',first.id])).status,'pending');
  assert.equal((await cli(origin,key,['cancel','--id',first.id])).status,'cancelled');
  assert.equal((await check()).ready,true);
  assert.equal(n8nCheck(await snapshot(),trialInput,binding).route,'submit');
  assert.equal(pool.state().jobs.length,1);
});

test('Python validates receipt scope, size, state, order and redaction without automatic writes',pyOpts,async t=>{
  let reply;
  const hits=[];
  const url=await listen(t,createServer((req,res)=>{
    hits.push(req.method+' '+req.url);
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(reply));
  }));
  const lookup=ids=>cli(url,exampleToken,['receipts',...ids.flatMap(v=>['--request-id',v])],'',1);
  const embedded='pre-cp_'+'a'.repeat(43);
  for(const ids of [[],['a','a'],[embedded],['bad_name.'],['x'.repeat(65)],Array.from({length:51},(_,i)=>String(i))])
    await lookup(ids);
  await cli(url,exampleToken,['submit','--request-id',embedded,'--capability','brief'],'only text',1);
  assert.deepEqual(hits,[]);
  const found={requestId:'one',id:'ef07c60b-7546-4a21-bdb8-e5efdc5a2c06',found:true,
    capability:'brief',createdAt:1,updatedAt:2,status:'review',needsReview:true};
  const missing={requestId:'two',found:false};
  for(const rows of [[missing,found],[found],[{...found,needsReview:false},missing],
    [{...found,createdAt:true},missing],[found,{...missing,output:'sensitive'}],
    [{...found,prompt:'sensitive'},missing],[{...found,capability:embedded},missing]]){
    reply={items:rows};
    await lookup(['one','two']);
  }
  assert.deepEqual(hits,Array(7).fill('POST /api/v1/receipts'));
});

test('optional LangChain receipt tool stays bound to one business request and capability',pyOpts,()=>{
  // Stand in for the decorator only. Never load a model, tools or provider credentials.
  const driver=String.raw`
import sys, types
sys.path.insert(0, sys.argv[1])
sys.modules["langchain.tools"] = types.SimpleNamespace(tool=lambda fn: fn)
from langchain_tools import bind_tools, ClawPoolError
class API:
    def __init__(self):
        self.calls = []
    def receipts(self, ids):
        self.calls.append(ids)
        return {"items": [self.row]}
client = API()
assert len(bind_tools("brief", "one", client)) == 2
tools = bind_tools("brief", "one", client, include_receipt=True)
assert [tool.__name__ for tool in tools] == ["submit_mac_task", "get_mac_task", "check_mac_receipt"]
for value in [dict(requestId="one",found=False),dict(requestId="one",found=True,capability="brief")]:
    client.row = value
    assert tools[-1]() == value
for value in [dict(requestId="other",found=False),dict(requestId="one",found=True,capability="other")]:
    client.row = value
    try:
        tools[-1]()
    except ClawPoolError:
        pass
    else:
        raise AssertionError("wrong receipt")
assert client.calls == [["one"]] * 4
tools = bind_tools("brief", "one", client, include_receipt=True, include_capacity=True)
assert [tool.__name__ for tool in tools][-2:] == ["check_mac_receipt", "check_mac_capacity"]
limits = dict(maxActive=1, dailyLimit=5, today=2, active=1)
caps = [dict(id=name, description="PRIVATE", availability="ready", approval=True, desktop=False, timeoutSec=300)
        for name in ("brief", "other")]
catalog = dict(capabilities=caps, limits=limits, demo=True, expiresAt=12345)
client.capabilities = lambda: catalog
preflight = tools[-1]()
assert not preflight["ready"] and preflight["blockers"] == ["active"] and preflight["demo"]
assert "other" not in str(preflight) and "PRIVATE" not in str(preflight) and "checkedAt" not in preflight
limits.update(active=0)
catalog["quota"] = dict(dailyRemaining=3, activeRemaining=1, blockers=[], checkedAt=1, dailyResetAt=86400000)
assert tools[-1]()["ready"] and tools[-1]()["checkedAt"] == 1
client.row = dict(requestId="one",found=False)
assert tools[-2]()["found"] is False
assert client.calls == [["one"]] * 5
client.get = lambda job_id: client.row
client.submit = lambda *args: client.row
job = dict(id="task", requestId="one", capability="brief", status="succeeded", reason="", output="🍏")
client.row = job
assert tools[1]("task") == dict(status="succeeded", reason="", output="🍏")
for data in [dict(output=" "),dict(output="partial\n[结果过长，已截断]"),dict(outputWarning="omitted")]:
    client.row = {**job, **data}
    for view in [tools[0]("request"), tools[1]("task")]:
        assert view["status"] == "result_review" and view["outputWarning"]
        assert not view.get("output") and "人工核查" in view["reason"]
`;
  const run=spawnSync('python3',['-I','-B','-X','utf8','-c',driver,file('examples')],{env:pythonEnv,encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
});

test('Python refuses unsafe addresses, path injection, token echoes and redirects without automatic repeats',pyOpts,async t=>{
  const hits=[];
  const url=await listen(t,createServer((req,res)=>{
    hits.push(req.url);
    if(hits.length===1)return res.writeHead(307,{location:'/redirect-target'}).end('sensitive');
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({capabilities:[],sensitive:exampleToken}));
  }));
  const bad=(address,args=['capabilities'],input='')=>cli(address,exampleToken,args,input,1);
  for(const address of ['http://office.example.invalid',url+'/other',url+'?key=sensitive',url.replace('://','://sensitive@')])
    await bad(address);
  await bad(url,['get','--id','../state']);
  const submit=['submit','--capability','brief','--request-id','retry-1'];
  await bad(url,submit,exampleToken);
  await bad(url,submit,'🍏'.repeat(8001));
  assert.equal(hits.length,0);
  assert.match(await bad(url,submit,'sample'),/307/);
  await bad(url);
  assert.deepEqual(hits,['/api/v1/jobs','/api/v1/capabilities']);
});

test('Dify Code transforms serialize user text, require ready grants and withhold unfinished output',pyOpts,()=>{
  const driver=String.raw`
import sys, json
sys.path.insert(0, sys.argv[1])
import dify_submit, dify_result
record = dict(id='brief', description='简报', availability='ready', approval=True, desktop=False, timeoutSec=300)
limits = dict(dailyLimit=5, today=1, maxActive=2, active=0)
catalog = lambda: json.dumps(dict(capabilities=[record], limits=limits, demo=True, expiresAt=1893456000000))
prompt = '保留换行\n"capability": "other"'
result = dify_submit.main(catalog(), 'brief', 'one', prompt)
assert result['route']=='submit'
assert json.loads(result['body']) == dict(prompt=prompt, capability='brief', requestId='one')
assert dify_submit.main(catalog(), 'other', 'one', prompt)['route']=='stop'
try:
    dify_submit.main(catalog(), 'brief', 'prefix-cp_' + 'x' * 43, prompt)
except ValueError:
    pass
else:
    raise AssertionError("token-shaped request ID")
record['availability']='busy'
assert dify_submit.main(catalog(), 'brief', 'one', prompt)['body']==''
job = dict(id='b01eb559-a57c-416b-994e-a2f8c64f53fd',requestId='one',capability='brief',reason='',output='answer')
for status in ('pending','queued','running','review','failed','cancelled','succeeded'):
    job['status']=status
    value=dify_result.main(json.dumps(job),'brief','one')
    assert value['output']==('answer' if status=='succeeded' else '')
for value in [dict(output=" \n"),dict(output="part\n[结果过长，已截断]"),dict(output="part\n[仅返回文本，附件未传输]"),
              dict(output="part\n[文本含无效字符，已替换]"),dict(output="part\0"),dict(outputWarning="omitted")]:
    item=dify_result.main(json.dumps({**job, **value}),'brief','one')
    assert item['output']=='' and item['status']=='result_review' and '人工核查' in item['reason']
try:
    dify_result.main(json.dumps(job),'brief','crossed')
except ValueError:
    pass
else:
    raise AssertionError("must reject unrelated job")
`;
  const test=spawnSync('python3',['-I','-B','-X','utf8','-c',driver,file('examples')],{env:pythonEnv,encoding:'utf8'});
  assert.equal(test.status,0,test.stderr);
});

test('OpenClaw sample uses manual workspace skill and a read-first MCP connection without embedding a credential',async t=>{
  const cfg=read('examples/openclaw/mcp.example.json').mcp.servers.clawpool;
  const skill=readFileSync(file('examples/openclaw/clawpool/SKILL.md'),'utf8');
  assert.match(skill,/^---\nname: clawpool\n/);
  assert.match(skill,/^user-invocable: true$/m);
  for(const word of ['limits','quota','dailyRemaining','activeRemaining','blockers','UTC 零点','dailyResetAt','checkedAt'])
    assert.ok(skill.includes(word));
  assert.match(skill,/^disable-model-invocation: true$/m);
  assert.doesNotMatch(skill,/command-dispatch|command-tool|cp_[A-Za-z0-9_-]{43}|CLAWPOOL_APP_TOKEN/);
  assert.equal(cfg.transport,'streamable-http');
  assert.equal(cfg.url,exampleApi+'/mcp');
  assert.equal(cfg.command,undefined);
  const header='Bearer '+'$'+'{CLAWPOOL_APP_TOKEN}';
  assert.equal(cfg.headers.Authorization,header);
  assert.deepEqual(cfg.toolFilter.include,['clawpool_capabilities','clawpool_get','clawpool_receipts']);
  const {server,pool,fleet}=createPoolServer({admin:token(),workers:{remote:token()},demo:true});
  const origin=await listen(t,server);
  fleet.heartbeat({id:'remote',instance:'stub',mock:true,agents:['writer'],tags:[],slots:1,
    cpu:5,memory:20,running:[],machine:{fingerprint:'f'.repeat(64),ready:true,gateway:true,agents:[{id:'writer'}],
      checkedAt:Date.now(),skills:[]}});
  const app=pool.apps.issue({id:'caller',name:'OpenClaw client',capabilities:[
    {id:'brief',description:'Summarize',nodes:['remote'],agent:'writer',approval:true}
  ]});
  const endpoint=new URL(cfg.url.replace('your-app',app.id)).pathname;
  const protocolVersion='2025-11-25';
  const authorization=cfg.headers.Authorization.replace(header.slice('Bearer '.length),app.token);
  let sequence=0;
  async function rpc(method,params={}){
    const response=await fetch(origin+endpoint,{method:'POST',redirect:'error',headers:{
      authorization,accept:'application/json, text/event-stream','content-type':'application/json',
      ...(method==='initialize'?{}:{'mcp-protocol-version':protocolVersion})
    },body:JSON.stringify({jsonrpc:'2.0',id:++sequence,method,params})});
    assert.equal(response.status,200);
    const text=await response.text();
    assert.ok(!text.includes(app.token)&&!text.includes('writer'));
    const data=JSON.parse(text);
    assert.equal(data.id,sequence);
    assert.ok(data.result && !data.result.isError);
    return data.result;
  }
  await rpc('initialize',{protocolVersion,capabilities:{},clientInfo:{name:'loopback-client',version:'1'}});
  const catalogue=(await rpc('tools/list')).tools.map(x=>x.name);
  for(const name of [...cfg.toolFilter.include,'clawpool_submit']){
    assert.ok(catalogue.includes(name)&&skill.includes(name));
  }
  const tools=new Set(cfg.toolFilter.include);
  async function call(name,args={}){
    assert.ok(tools.has(name),'tool not included by sample configuration');
    return (await rpc('tools/call',{name,arguments:args})).structuredContent;
  }
  const allowed=await call('clawpool_capabilities');
  assert.equal(allowed.appId,app.id);
  assert.equal(allowed.capabilities[0].approval,true);
  assert.equal(pool.state().jobs.length,0);
  // Simulate the administrator's optional include change in memory only.
  tools.add('clawpool_submit');
  const job=await call('clawpool_submit',{capability:'brief',requestId:'pilot-001',prompt:'sample'});
  const receipts=await call('clawpool_receipts',{requestIds:['pilot-001','pilot-002']});
  assert.equal(receipts.items[0].id,job.id);
  assert.equal(receipts.items[0].found,true);
  assert.deepEqual(receipts.items[1],{requestId:'pilot-002',found:false});
  assert.equal((await call('clawpool_get',{id:job.id})).status,'pending');
  assert.equal(pool.claim('remote').job,null);
});
