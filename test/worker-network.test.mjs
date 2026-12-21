import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:net';
import {createServer as secureServer,request} from 'node:https';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {connectionIssue,heartbeatTimeout,secureHeartbeat} from '../lib/worker-network.mjs';
import {heartbeatDiagnostics} from '../lib/worker.mjs';

test('network messages include low-level codes but not private input, and macOS guidance stays local',()=>{
  const cause={code:'EHOSTUNREACH',errno:-65,address:'private-host',message:'private cause'};
  const lines=[],origin='https://192.168.50.252:9443';
  const log=heartbeatDiagnostics(s=>lines.push(s),{origin,platform:'darwin'});
  log.failed(Object.assign(Error('private message'),{cause}));
  assert.match(lines[0],/EHOSTUNREACH.*-65.*本地网络.*node/);
  assert.doesNotMatch(lines[0],/private|192\.168/);
  assert.equal(connectionIssue({code:'private-token'},origin),'');
  for(const dest of ['https://machine.local','https://10.1.9.8','https://172.31.1.2','https://[fd00::1]'])
    assert.match(connectionIssue(cause,dest,'darwin'),/本地网络/);
  assert.doesNotMatch(connectionIssue(cause,origin,'linux'),/macOS/);
  assert.doesNotMatch(connectionIssue(cause,'https://example.org','darwin'),/macOS/);
  assert.match(connectionIssue({cause:{errors:[{code:'ECONNREFUSED'}]}},origin),/端口拒绝/);
  assert.match(connectionIssue({code:'ETIMEDOUT',phase:'connect'},origin),/建立连接超时/);
  assert.match(connectionIssue({code:'CERT_HAS_EXPIRED'},origin),/证书/);
  assert.equal(heartbeatTimeout(0,false),15000);
  assert.equal(heartbeatTimeout(0,true),4000);
  assert.equal(heartbeatTimeout(Date.now(),false),4000);
});
const body='{"sample":true}';
const init=ms=>({headers:{'content-type':'application/json'},body,signal:AbortSignal.timeout(ms)});
async function listen(t,server){
  const clients=new Set();
  server.on('connection',client=>{clients.add(client);client.on('close',()=>clients.delete(client))});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{for(const s of clients)s.destroy();server.close()});
  return 'https://127.0.0.1:'+server.address().port+'/api/worker/heartbeat';
}
test('a TCP connection with no TLS response reports a handshake timeout',async t=>{
  const url=await listen(t,createServer(()=>{}));
  await assert.rejects(secureHeartbeat(url,init(500)),e=>/TLS 握手超时/.test(connectionIssue(e,url)));
});
test('native HTTPS heartbeat validates trust, extracts only known hints, never follows redirects and detects slow replies',
  {skip:!existsSync('/usr/bin/openssl')},async t=>{
    const tmp=join(import.meta.dirname,'../.local/tmp');
    mkdirSync(tmp,{recursive:true});
    const cwd=mkdtempSync(join(tmp,'worker-tls-'));
    t.after(()=>rmSync(cwd,{recursive:true,force:true}));
    writeFileSync(join(cwd,'local.cnf'),'[req]\ndistinguished_name=test\nprompt=no\nx509_extensions=ext\n[test]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n');
    execFileSync('/usr/bin/openssl',['req','-newkey','rsa:2048','-nodes','-x509','-days','1','-config','local.cnf','-keyout','key','-out','cert'],{cwd,stdio:'ignore'});
    const cert=readFileSync(join(cwd,'cert'));
    const send=(url,opts,cb)=>request(url,{...opts,ca:cert},cb);
    let n=0;
    const server=secureServer({cert,key:readFileSync(join(cwd,'key'))},async(req,res)=>{
      let raw='';
      for await(const piece of req)raw+=piece;
      assert.equal(req.method,'POST');assert.equal(raw,body);
      ++n;
      if(n===1)res.end('{"ok":true}');
      if(n===2)res.writeHead(409,{'x-clawpool-heartbeat':'instance_busy','retry-after':'4','x-private':'private'}).end();
      if(n===3)res.writeHead(302,{Location:'/unwanted'}).end();
    });
    const url=await listen(t,server);
    await assert.rejects(secureHeartbeat(url,init(3000)),e=>/证书/.test(connectionIssue(e,url)));
    assert.deepEqual(await (await secureHeartbeat(url,init(3000),send)).json(),{ok:true});
    const conflict=await secureHeartbeat(url,init(3000),send);
    assert.equal(conflict.status,409);
    assert.equal(conflict.headers.get('retry-after'),'4');
    assert.equal(conflict.headers.get('x-private'),null);
    assert.equal((await secureHeartbeat(url,init(3000),send)).status,302);
    await assert.rejects(secureHeartbeat(url,init(600),send),e=>/应答超时/.test(connectionIssue(e,url)));
    assert.equal(n,4);
  });
