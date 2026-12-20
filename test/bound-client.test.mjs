// Loopback-only client checks. Every fixture uses two synthetic app grants,
// including a capability and business request ID shared by both.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {spawn,spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {validBoundAppId,versions} from '../lib/mcp.mjs';
import {appClient,ClientFault} from '../integrations/agent-client.mjs';

const key=()=>randomBytes(32).toString('base64url');
const appId='Retail_01',other='Support-2',prefix='/api/v1/apps/'+appId+'/';
const input={capability:'brief',requestId:'Order-1',prompt:'test only'};
const invalid=['',' ',' Retail_01','Retail_01 ','Retail_01\n','retail/one','a'.repeat(65),
  'CONstructor','Prototype','abc-tk_'+'a'.repeat(29),'CP_'+'x'.repeat(43),'sk-'+'x'.repeat(16),
  'gho_'+'1'.repeat(21),'GITHUB_PAT_'+'x'.repeat(24),'xoxb-'+'a'.repeat(16)];
const examples=join(import.meta.dirname,'../integrations/examples');
const tempRoot=join(import.meta.dirname,'../.local/tmp');
const temp=process.env.TMPDIR?.startsWith(tempRoot+'/')?process.env.TMPDIR:tempRoot;
const runtime={HOME:temp,TMPDIR:temp,PATH:process.env.PATH,PYTHONDONTWRITEBYTECODE:'1'};
const python=spawnSync('python3',['-I','-B','-c','import sys;assert sys.version_info>=(3,9)'],{env:runtime});
const py={skip:python.status===0?false:'Python client requires Python 3.9+'};

async function serve(t,server){
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  return 'http://127.0.0.1:'+server.address().port;
}
async function setup(t){
  const {server,pool,fleet}=createPoolServer({admin:key(),workers:{east:key(),west:key()},
    file:':memory:',recoveryEnv:{},accountingEnv:{}});
  const url=await serve(t,server),paths=[];
  server.on('request',req=>paths.push(req.url));
  function issue(id,node,fp){
    fleet.heartbeat({id:node,instance:'worker',mock:false,agents:['writer'],tags:[],slots:2,cpu:0,memory:5,running:[],
      machine:{fingerprint:fp.repeat(64),gateway:true,ready:true,agents:[{id:'writer'}],skills:[],checkedAt:Date.now()}});
    const {token}=pool.apps.issue({id,name:id,maxActive:1,capabilities:[
      {id:'brief',description:'Test only',agent:'writer',approval:true,nodes:[node]}
    ]});
    return {CLAWPOOL_URL:url,CLAWPOOL_APP_TOKEN:token};
  }
  const first=issue(appId,'east','a'),second=issue(other,'west','b');
  return {paths,first,second,bound:{...first,CLAWPOOL_EXPECT_APP_ID:appId}};
}

async function run(env,tool,args=[],stdin='',expected=0){
  const isPy=tool==='python'||tool==='script';
  const command=isPy?'python3':process.execPath;
  const head=isPy?['-I','-B','-X','utf8',tool==='script'?'-c':join(examples,'clawpool.py')]:
    [join(examples,'..',tool==='stdio'?'mcp.mjs':'agent-cli.mjs')];
  const child=spawn(command,[...head,...args],{env:{...runtime,...env},timeout:14000,
    stdio:[stdin?'pipe':'ignore','pipe','pipe']});
  let stdout='',stderr='';
  child.stdout.setEncoding('utf8').on('data',chunk=>stdout+=chunk);
  child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
  const closed=once(child,'close');
  if(stdin)child.stdin.end(stdin);
  const [status]=await closed;
  assert.ok(!stdout.includes(env.CLAWPOOL_APP_TOKEN)&&!stderr.includes(env.CLAWPOOL_APP_TOKEN));
  assert.doesNotMatch(stderr,/Traceback|private-response/);
  assert.equal(status,expected,stderr);
  if(expected===1 || (expected!==0 && args[0]==='result')){
    assert.equal(stdout,'');
    return stderr;
  }
  assert.equal(stderr,'');
  return stdout;
}

test('bound client keeps every operation on one exact app, even with shared IDs and no remaining slots',async t=>{
  const {paths,bound,second}=await setup(t);
  const otherJob=await appClient({...second,CLAWPOOL_EXPECT_APP_ID:other}).submit(input);
  paths.length=0;
  const client=appClient(bound);
  bound.CLAWPOOL_EXPECT_APP_ID=other;
  assert.equal((await client.capabilities()).appId,appId);
  const job=await client.submit(input);
  assert.notEqual(job.id,otherJob.id);
  const capacity=await client.capacity('brief');
  assert.equal(capacity.appId,appId);
  assert.equal(capacity.ready,false);
  assert.equal((await client.submit(input)).id,job.id);
  assert.equal((await client.receipts({requestIds:[input.requestId]})).items[0].id,job.id);
  assert.equal((await client.get(job.id)).status,'pending');
  assert.equal((await client.cancel(job.id)).status,'cancelled');
  assert.equal((await client.wait(job.id)).status,'cancelled');
  assert.deepEqual(paths,['capabilities','jobs','capabilities','jobs','receipts','jobs/'+job.id,
    'jobs/'+job.id+'/cancel','jobs/'+job.id].map(path=>prefix+path));
  const wrong=appClient({...second,CLAWPOOL_EXPECT_APP_ID:appId});
  await assert.rejects(wrong.submit(input),e=>e.status===403);
  await assert.rejects(wrong.receipts({requestIds:[input.requestId]}),e=>e.status===403);
  await assert.rejects(wrong.cancel(otherJob.id),e=>e.status===403);
  assert.deepEqual(paths.slice(8),[prefix+'jobs',prefix+'receipts',prefix+'jobs/'+otherJob.id+'/cancel']);
  assert.equal((await appClient(second).get(otherJob.id)).status,'pending');
});

test('explicit client ID cannot be blank, ambiguous or silently dropped by a legacy catalog',async t=>{
  const urls=[];
  let returned;
  const url=await serve(t,createServer((req,res)=>{
    urls.push(req.url);
    if(req.method==='POST')return res.writeHead(404).end('private-response');
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
      appId:returned,demo:false,expiresAt:Date.now()+60000,
      limits:{dailyLimit:10,today:0,maxActive:2,active:0},capabilities:[{id:'brief',description:'ok',
        approval:true,desktop:false,timeoutSec:30,availability:'ready'}]}));
  }));
  const env={CLAWPOOL_URL:url,CLAWPOOL_APP_TOKEN:'cp_'+key()};
  for(const id of [...invalid,undefined,null,3,['retail']]){
    assert.equal(validBoundAppId(id),false);
    assert.throws(()=>appClient({...env,CLAWPOOL_EXPECT_APP_ID:id}),ClientFault);
  }
  const client=appClient({...env,CLAWPOOL_EXPECT_APP_ID:appId});
  for(returned of [undefined,appId.toLowerCase(),other,null]){
    await assert.rejects(client.capabilities(),/应用 ID/);
    await assert.rejects(client.capacity('brief'),/应用 ID/);
  }
  assert.deepEqual(urls,Array(8).fill(prefix+'capabilities'));
  await assert.rejects(client.submit(input),e=>e.status===404&&e.message.includes('绑定入口'));
  assert.deepEqual(urls.slice(8),[prefix+'jobs']);
  assert.ok(!Object.hasOwn(await appClient(env).capabilities(),'appId'));
});

async function cli(t,tool){
  const {first,second,bound,paths}=await setup(t);
  const flag=['--app-id',appId],submit=['submit',...flag,'--capability','brief','--request-id',input.requestId];
  for(const [env,args] of [[first,['--app-id','']],[first,[...flag,...flag]],
    [bound,['--app-id',appId.toLowerCase()]],[{...first,CLAWPOOL_EXPECT_APP_ID:''},flag],
    [{...first,CLAWPOOL_EXPECT_APP_ID:''},[]]]){
    await run(env,tool,['capabilities',...args],'',1);
  }
  assert.equal(paths.length,0);
  assert.match(await run(second,tool,submit,input.prompt,1),/403.*应用 ID/);
  assert.deepEqual(paths,[prefix+'jobs']);
  const get=async(args,stdin='',expected=0)=>JSON.parse(await run(first,tool,args,stdin,expected));
  assert.equal(JSON.parse(await run(bound,tool,['capabilities',...flag])).appId,appId);
  assert.equal(JSON.parse(await run(bound,tool,['capacity','--capability','brief'])).appId,appId);
  const {id}=await get(submit,input.prompt);
  assert.equal((await get(['receipts',...flag,'--request-id',input.requestId])).items[0].id,id);
  assert.equal((await get(['get',...flag,'--id',id])).id,id);
  assert.equal((await get(['cancel',...flag,'--id',id])).status,'cancelled');
  const terminal=tool==='python'?2:3;
  assert.equal((await get(['wait',...flag,'--id',id],undefined,terminal)).status,'cancelled');
  assert.match(await run(first,tool,['result',...flag,'--id',id],'',terminal),/人工核查/);
  assert.deepEqual(paths,['jobs','capabilities','capabilities','jobs','receipts','jobs/'+id,
    'jobs/'+id+'/cancel','jobs/'+id,'jobs/'+id].map(path=>prefix+path));
}
test('Node CLI enforces --app-id and environment agreement for every command',t=>cli(t,'node'));
test('Python CLI enforces --app-id and environment agreement for every command',py,t=>cli(t,'python'));

test('stdio MCP honors application binding and exposes the checked appId in its capability result',async t=>{
  const {bound,second,paths}=await setup(t);
  const line=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'clawpool_capabilities',arguments:{},
    _meta:{'io.modelcontextprotocol/protocolVersion':versions[0],'io.modelcontextprotocol/clientCapabilities':{}}}})+'\n';
  await run({...bound,CLAWPOOL_EXPECT_APP_ID:''},'stdio',[],line,1);
  assert.equal(paths.length,0);
  const result=JSON.parse(await run(bound,'stdio',[],line)).result;
  assert.equal(result.structuredContent.appId,appId);
  const failed=JSON.parse(await run({...second,CLAWPOOL_EXPECT_APP_ID:appId},'stdio',[],line)).result;
  assert.equal(failed.isError,true);
  assert.deepEqual(paths,[prefix+'capabilities',prefix+'capabilities']);
});

test('Python constructor and Dify gate require exact application identity before using a bound catalog',py,async t=>{
  const {first,paths}=await setup(t);
  const script=`
import sys, os, json
sys.path.insert(0, sys.argv[1])
import clawpool, dify_submit
app_id, invalid = json.load(sys.stdin)
args = os.environ["CLAWPOOL_URL"], os.environ["CLAWPOOL_APP_TOKEN"]
client = clawpool.Client(*args, expected_app_id=app_id)
catalog = client.capabilities()
assert catalog["appId"] == app_id and client.capacity("brief")["appId"] == app_id
def gate(data, name):
    return dify_submit.main(json.dumps(data), "brief", "one", "test only", expected_app_id=name)
assert gate(catalog, app_id)["route"] == "submit"
for name in [*invalid, None, False, 17, ["retail"]]:
    try:
        clawpool.Client(*args, expected_app_id=name)
        raise AssertionError("unexpected application ID")
    except clawpool.ClawPoolError:
        pass
    assert gate({**catalog, "appId":name}, name)["route"] == "stop"
legacy = dict(catalog)
del legacy["appId"]
for data in [legacy, {**catalog,"appId":app_id.lower()}, {**catalog,"appId":"other"}]:
    client._request = lambda path: data
    try:
        client.capacity("brief")
        raise AssertionError("accepted mismatched catalog")
    except clawpool.ClawPoolError:
        pass
    blocked = gate(data, app_id)
    assert blocked["route"] == "stop" and blocked["body"] == ""
`;
  await run(first,'script',[script,examples],JSON.stringify([appId,invalid]));
  assert.deepEqual(paths,[prefix+'capabilities',prefix+'capabilities']);
});
