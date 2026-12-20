// Optional loopback check. Usage: node qa/apps-ingress.mjs /path/to/caddy
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {request} from 'node:https';
import {createServer} from 'node:net';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {checkServerIdentity} from 'node:tls';
import {createPoolServer} from '../lib/http.mjs';

const binary=resolve(process.argv[2]||'.local/tmp/caddy/caddy');
if (!existsSync(binary)) throw Error('用法 node qa/apps-ingress.mjs /path/to/caddy');
const root=join(import.meta.dirname,'..');
const source=readFileSync(join(root,'ops/Caddyfile.apps'),'utf8');
for(const directive of ['admin off','auto_https disable_redirects','skip_install_trust']) assert.ok(source.includes(directive));
const ip='192.0.2.50',loopback='127.0.0.1';
async function listen(server) {
  server.listen(0,loopback);
  await once(server,'listening');
  return server.address().port;
}
const free=createServer(),port=await listen(free);
await new Promise(resolve=>free.close(resolve));
const appUrl='https://'+ip+':'+port;
const {server,apps,fleet}=createPoolServer({admin:randomBytes(32).toString('hex'),
  workers:{fixture:randomBytes(32).toString('hex')},appUrl,accountingEnv:{},recoveryEnv:{}});
fleet.heartbeat({id:'fixture',instance:'loopback',agents:['writer'],tags:[],slots:1,cpu:2,memory:4,running:[],mock:false,
  machine:{agents:[{id:'writer'}],skills:[],gateway:true,ready:true,checkedAt:Date.now(),fingerprint:'c'.repeat(64)}});
const {token}=apps.issue({id:'proxy',name:'loopback',capabilities:[
  {id:'summary',description:'test',agent:'writer',approval:true,nodes:['fixture']}]});
const forwarded=[];
server.prependListener('request',req=>forwarded.push(req.method+' '+req.url));
const upstream=await listen(server);
const qaRoot=join(root,'.local/tmp');
const parent=process.env.TMPDIR?.startsWith(qaRoot+'/')?process.env.TMPDIR:qaRoot;
mkdirSync(parent,{recursive:true,mode:0o700});
const dir=mkdtempSync(join(parent,'apps-ingress-'));
let caddy,exited;
try {
  // The certificate represents the published address. Only bind on loopback, as in a Docker NAT simulation.
  const config=source.replace('admin off','admin off\n\tdefault_bind '+loopback)
    .replaceAll(':9444',':'+port).replaceAll('pool:4310',loopback+':'+upstream);
  writeFileSync(join(dir,'Caddyfile'),config);
  const cert=join(dir,'caddy/pki/authorities/local/root.crt');
  caddy=spawn(binary,['run','--config','Caddyfile'],{cwd:dir,env:{
    HOME:dir,TMPDIR:dir,XDG_CONFIG_HOME:dir,XDG_DATA_HOME:dir,XDG_CACHE_HOME:dir,CLAWPOOL_APP_IP:ip
  },stdio:['ignore','ignore','pipe']});
  let log='';
  caddy.stderr.on('data',line=>{log+=line;});
  exited=once(caddy,'exit');
  function send(method,path,headers={},body) {
    return new Promise((resolve,reject)=>{
      // Connect without TLS SNI, as a client accessing an IP literal would. Verify the external IP SAN.
      const req=request({hostname:loopback,port,agent:false,servername:'',method,path,
        checkServerIdentity:(_,cert)=>checkServerIdentity(ip,cert),ca:readFileSync(cert),
        headers:{host:ip+':'+port,...headers},signal:AbortSignal.timeout(3000)},res=>{
        let data='';
        res.setEncoding('utf8');
        res.on('data',chunk=>data+=chunk);
        res.on('end',()=>resolve({status:res.statusCode,data,allow:res.headers.allow}));
      });
      req.on('error',reject);
      req.end(body&&JSON.stringify(body));
    });
  }
  let ready=false;
  for(let i=0;i<100 && !ready && caddy.exitCode===null;i++){
    await delay(50);
    if(existsSync(cert)) {
      try { ready=(await send('GET','/')).status===404; }
      catch (e){ if(e.code!=='ECONNREFUSED') log+=e.message+'\n'; }
    }
  }
  assert.ok(ready,log);
  const schema=await send('GET','/api/v1/openapi.json',{origin:appUrl});
  assert.equal(schema.status,200);
  assert.equal(JSON.parse(schema.data).servers[0].url,appUrl);
  assert.equal((await send('GET','/api/v1/openapi.json',{origin:'https://other.invalid'})).status,403);
  for(const [method,path] of [
    ['GET','/api/v1/capabilities'],['GET','/api/v1/jobs/a_1-F'],['POST','/api/v1/jobs'],
    ['POST','/api/v1/receipts'],['POST','/api/v1/jobs/a_1-F/cancel'],['POST','/mcp']
  ]){
    assert.equal((await send(method,path)).status,401,path);
    assert.equal(forwarded.at(-1),method+' '+path);
  }
  assert.equal(forwarded.length,8);
  for(const method of ['GET','DELETE']) {
    const res=await send(method,'/mcp');
    assert.equal(res.status,405);
    assert.equal(res.allow,'POST');
  }
  for(const path of ['/','/api/state','/api/apps','/api/worker/claim','/api/integration','/metrics',
    '/healthz','/api/enroll','/api/v1/jobs/../../state','/api/v1/%2e%2e/state','/api/v1/%63apabilities',
    '/api%2fv1/jobs','//api/v1/jobs','/api/v1/jobs?extra','/api/v1/jobs/'+'a'.repeat(65),
    '/api/v1/receipts?requestIds=a','/api/v1/receipts/','/api/apps/demo/receipts',
    '/api/v1/jobs/id%2Fcancel','/%6dcp','/mcp?token=x','/mcp/','/api/v1/unknown']) {
    for(const method of ['GET','POST']) assert.equal((await send(method,path)).status,404,method+' '+path);
  }
  assert.equal((await send('GET','/api/v1/openapi.json',{host:'other.invalid'})).status,404);
  assert.equal((await send('GET','/api/v1/jobs')).status,404);
  assert.equal((await send('POST','/api/v1/openapi.json')).status,404);
  assert.equal((await send('GET','/api/v1/receipts')).status,404);
  assert.equal(forwarded.length,8,'unexpected upstream request');
  const headers={origin:appUrl,authorization:'Bearer '+token,'content-type':'application/json'};
  const order={requestId:'caddy-1',capability:'summary',prompt:'private-caddy-fixture'};
  const created=await send('POST','/api/v1/jobs',headers,order);
  assert.equal(created.status,201);
  const receipts=await send('POST','/api/v1/receipts',headers,{requestIds:['absent',order.requestId]});
  assert.equal(receipts.status,200);
  const {items}=JSON.parse(receipts.data);
  assert.deepEqual(items[0],{requestId:'absent',found:false});
  assert.equal(items[1].id,JSON.parse(created.data).id);
  assert.equal(items[1].status,'pending');
  assert.doesNotMatch(receipts.data,/private-caddy-fixture|output|prompt/);
  assert.equal((await send('POST','/api/apps/proxy/receipts',headers,{requestIds:['absent']})).status,404);
  assert.equal(forwarded.length,10);
  const bound='/api/v1/apps/proxy';
  const spec=await send('GET',bound+'/openapi.json');
  assert.equal(spec.status,200);
  const {servers,paths}=JSON.parse(spec.data);
  assert.deepEqual(servers,[{url:appUrl}]);
  assert.deepEqual(Object.keys(paths),Object.keys(JSON.parse(schema.data).paths)
    .map(path=>path.replace('/api/v1',bound)));
  const catalog=await send('GET',bound+'/capabilities',headers);
  assert.equal(catalog.status,200);
  assert.equal(JSON.parse(catalog.data).appId,'proxy');
  const duplicate=await send('POST',bound+'/jobs',headers,order);
  assert.equal(duplicate.status,200);
  assert.equal(JSON.parse(duplicate.data).duplicate,true);
  const id=JSON.parse(duplicate.data).id;
  const job=bound+'/jobs/'+id;
  assert.equal(JSON.parse((await send('GET',job,headers)).data).id,id);
  assert.equal(JSON.parse((await send('POST',bound+'/receipts',headers,{requestIds:[order.requestId]})).data).items[0].id,id);
  assert.equal(JSON.parse((await send('POST',job+'/cancel',headers,{})).data).status,'cancelled');
  const mcp={...headers,accept:'application/json, text/event-stream','mcp-protocol-version':'2025-11-25'};
  const message={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'clawpool_capabilities',arguments:{}}};
  const result=await send('POST',bound+'/mcp',mcp,message);
  assert.equal(result.status,200);
  assert.equal(JSON.parse(result.data).result.structuredContent.appId,'proxy');
  assert.equal((await send('POST','/api/v1/apps/Proxy/mcp',mcp,message)).status,403);
  assert.equal((await send('POST','/api/v1/apps/other/jobs',headers,order)).status,403);
  const count=forwarded.length;
  for(const method of ['GET','DELETE']){
    const reply=await send(method,bound+'/mcp');
    assert.equal(reply.status,405);
    assert.equal(reply.allow,'POST');
  }
  for(const path of ['/api/v1/mcp','/api/v1/apps//jobs','/api/v1/apps/_bad/openapi.json',
    '/api/v1/apps/'+'A'.repeat(65)+'/receipts',bound+'/mcp?query=x',bound+'/mcp/',
    bound+'/capabilities/',bound+'/api/state',bound+'/apps/orders',bound+'/jobs?field=x']){
    for(const method of ['GET','POST'])assert.equal((await send(method,path)).status,404,path);
  }
  assert.equal(forwarded.length,count,'unexpected app-specific upstream request');
  console.log('Caddy 应用入口回环验证通过，证书、OpenAPI、来源校验、应用回执与管理路由隔离正常');
  console.log('PASS Caddy bound application paths, MCP, OpenAPI, exact app ID and shared receipts');
} finally {
  if(caddy?.pid && caddy.exitCode===null){ caddy.kill(); await exited; }
  await new Promise(resolve=>server.close(resolve));
  rmSync(dir,{recursive:true,force:true});
}
