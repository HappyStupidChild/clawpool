// Optional isolated loopback check: node qa/worker-ingress.mjs /path/to/caddy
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
import {releaseVersion} from '../lib/protocol.mjs';

const root=join(import.meta.dirname,'..'),tmp=join(root,'.local/tmp');
const binary=resolve(process.argv[2]||join(tmp,'caddy/caddy'));
if(!existsSync(binary))throw Error('用法 node qa/worker-ingress.mjs /path/to/caddy');
mkdirSync(tmp,{recursive:true,mode:0o700});
const loopback='127.0.0.1',domain='workers.example.invalid',ip='192.0.2.50';
async function bind(server){
  server.listen(0,loopback);
  await once(server,'listening');
  return server.address().port;
}
const close=server=>new Promise(resolve=>server.close(resolve));
const credential=randomBytes(32).toString('hex');
const {server}=createPoolServer({admin:randomBytes(32).toString('hex'),workers:{mini:credential},accountingEnv:{},recoveryEnv:{}});
const forwarded=[];
server.prependListener('request',req=>forwarded.push(req.method+' '+req.url));
const upstream=await bind(server);
try{
  for(const template of ['wan','mixed'])await verify(template);
}finally{await close(server);}

async function verify(template){
  const source=readFileSync(join(root,'ops/Caddyfile.'+template),'utf8');
  const sites=template==='mixed'?[domain,ip]:[domain];
  const dir=mkdtempSync(join(tmp,'worker-ingress-'));
  let child,exited;
  try{
    const sockets=sites.map(()=>createServer());
    const ports=await Promise.all(sockets.map(bind));
    await Promise.all(sockets.map(close));
    // Use an isolated local CA throughout, including for the simulated WAN.
    // No certificate installation, ACME, external name lookups or public listeners.
    const globals='admin off\n auto_https disable_redirects\n skip_install_trust\n local_certs\n default_bind '+loopback+'\n servers {\n  protocols h1\n }';
    const config=(source.startsWith('{\n')?source.replace('{\n','{\n '+globals+'\n'):'{\n '+globals+'\n}\n'+source)
      .replace(/https:\/\/\{\$(CLAWPOOL_DOMAIN|PUBLIC_NAME)\}/,s=>s+':'+ports[0])
      .replaceAll(':9443',':'+ports[1]).replaceAll('pool:4310',loopback+':'+upstream);
    writeFileSync(join(dir,'Caddyfile'),config);
    const cert=join(dir,'caddy/pki/authorities/local/root.crt');
    child=spawn(binary,['run','--config','Caddyfile'],{cwd:dir,env:{
      HOME:dir,TMPDIR:dir,XDG_CONFIG_HOME:dir,XDG_DATA_HOME:dir,XDG_CACHE_HOME:dir,
      CLAWPOOL_DOMAIN:domain,PUBLIC_NAME:domain,PRIVATE_NAME:ip
    },stdio:['ignore','ignore','pipe']});
    let log='';
    child.stderr.on('data',line=>{log=(log+line).slice(-4096);});
    exited=once(child,'exit');
    for(const [index,host] of sites.entries()){
      const port=ports[index];
      function send(method,path,body={},key){
        return new Promise((resolve,reject)=>{
          // IP-literal clients omit SNI. Verify the IP SAN even though the socket uses loopback.
          const req=request({hostname:loopback,port,agent:false,servername:host===ip?'':host,
            checkServerIdentity:(_,leaf)=>checkServerIdentity(host,leaf),ca:readFileSync(cert),method,path,
            headers:{host:host+':'+port,'content-type':'application/json',...(key?{authorization:'Bearer '+key}:{})},signal:AbortSignal.timeout(3000)},res=>{
            let data='';
            res.setEncoding('utf8');
            res.on('data',chunk=>data+=chunk);
            res.on('end',()=>resolve({status:res.statusCode,data,headers:res.headers}));
          });
          req.on('error',reject);
          req.end(method==='POST'?JSON.stringify(body):undefined);
        });
      }
      let ready=false,last='';
      for(let i=0;i<80 && !ready && child.exitCode===null;i++){
        await delay(50);
        if(!existsSync(cert))continue;
        try{ready=(await send('GET','/')).status===404;}
        catch (e){last=e.message;}
      }
      assert.ok(ready,template+' '+host+' '+last+'\n'+log);
      const hello='/api/worker/hello';
      const authPaths=['/api/enroll','/api/worker/heartbeat','/api/worker/claim','/api/worker/finish','/api/worker/drive'];
      const response=await send('POST',hello);
      assert.equal(response.status,200);
      assert.deepEqual(JSON.parse(response.data),{service:'ClawPool',purpose:'worker',version:releaseVersion});
      assert.equal((await send('POST',hello,{extra:true})).status,400);
      for(const path of authPaths)assert.equal((await send('POST',path)).status,401,path);
      for(const path of [hello,...authPaths])assert.equal((await send('GET',path)).status,404,path);
      for(const path of ['/','/api/state','/metrics','/healthz','/api/invitations','/api/invitations/preview',
        '/api/worker/other','/mcp','/api/v1/jobs','/api/integration/jobs']){
        for(const method of ['GET','POST'])assert.equal((await send(method,path)).status,404,method+' '+path);
      }
      const heartbeat='/api/worker/heartbeat';
      const report={id:'mini',instance:'origin',mock:false,slots:1,tags:[],agents:['main'],cpu:5,memory:10,running:[],
        machine:{fingerprint:'a'.repeat(64),agents:[{id:'main'}],skills:[],ready:true,gateway:true,checkedAt:Date.now()}};
      assert.equal((await send('POST',heartbeat,report,credential)).status,200);
      const busy=await send('POST',heartbeat,{...report,instance:'other'},credential);
      assert.equal(busy.status,409);
      assert.equal(busy.headers['x-clawpool-heartbeat'],'instance_busy');
      assert.ok(Number(busy.headers['retry-after'])>=1 && Number(busy.headers['retry-after'])<=21);
      assert.deepEqual(forwarded.splice(0),[hello,hello,...authPaths,heartbeat,heartbeat].map(p=>'POST '+p));
      console.log('PASS Caddy '+template+' '+host+' worker preflight, authentication, method and route isolation');
    }
  }finally{
    if(child?.pid && child.exitCode===null){child.kill();await exited;}
    rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
}
