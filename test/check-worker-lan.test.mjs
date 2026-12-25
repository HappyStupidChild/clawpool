// TLS identities are real and temporary. The sole listener binds loopback for the peer certificate check.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {X509Certificate} from 'node:crypto';
import {EventEmitter,once} from 'node:events';
import {createServer,request} from 'node:https';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {checkWorkerLan,inspectWorkerLan,leafCertificateStatus} from '../ops/check-worker-lan.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

const ip='192.168.33.42';
const hello={service:'ClawPool',purpose:'worker',version:releaseVersion};
function identity(t){
  const root=join(import.meta.dirname,'..'),temp=join(root,'.local/tmp/worker-lan');
  mkdirSync(temp,{recursive:true,mode:0o700});
  const cwd=mkdtempSync(join(temp,'cert-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  copyFileSync(join(root,'ops/lan.mjs'),join(cwd,'lan.mjs'));
  execFileSync(process.execPath,['lan.mjs',ip],{cwd,env:{HOME:cwd,TMPDIR:cwd,PATH:process.env.PATH},stdio:'pipe'});
  return file=>join(cwd,'lan',file);
}

function respond(steps,seen=[]){
  return (options,receive)=>{
    const req=new EventEmitter();
    req.end=body=>{
      seen.push({...options,body});
      const [statusCode,text='']=steps.shift();
      receive(Object.assign(Readable.from([Buffer.from(text)]),{statusCode}));
    };
    return req;
  };
}

test('Worker LAN preflight uses a single trusted root, verifies the IP and sends exactly three credential-free requests',async t=>{
  const path=identity(t),root=path('root.crt');
  const cert=new X509Certificate(readFileSync(root));
  const leaf=new X509Certificate(readFileSync(path('server.crt'))).toLegacyObject();
  const calls=[];
  const timeout=t.mock.method(AbortSignal,'timeout');
  const send=respond([[200,JSON.stringify(hello)],[404],[404]],calls);
  const result=await checkWorkerLan(ip,root,{send});
  assert.deepEqual(timeout.mock.calls.map(call=>call.arguments),[[25_000]]);
  assert.deepEqual(result,{url:'https://'+ip+':9443',version:releaseVersion,fingerprint:cert.fingerprint256});
  assert.deepEqual(calls.map(c=>[c.method,c.path,c.body]),[
    ['POST','/api/worker/hello','{}'],['GET','/',undefined],['GET','/api/state',undefined]
  ]);
  for(const c of calls){
    assert.equal(c.hostname,ip);
    assert.equal(c.port,9443);
    assert.equal(c.ca,cert.toString());
    assert.equal(c.rejectUnauthorized,true);
    assert.equal(c.agent,false);
    assert.equal(c.servername,'');
    assert.equal(c.checkServerIdentity('',leaf),undefined);
    assert.equal(c.checkServerIdentity('',{subjectaltname:'IP Address:10.1.2.3'}).code,'ERR_TLS_CERT_ALTNAME_INVALID');
    assert.equal(c.signal,calls[0].signal);
    assert.deepEqual(c.headers,c.method==='GET'?{}:{'content-type':'application/json','content-length':2});
    for(const key of ['auth','key','cert','pfx'])assert.equal(c[key],undefined);
  }
});

test('read the actual HTTPS leaf expiry independently of the CA, without printing either identity',async t=>{
  const path=identity(t),root=path('root.crt'),cert=readFileSync(path('server.crt'));
  const server=createServer({cert,key:readFileSync(path('server.key'))},(req,res)=>{
    req.resume();
    if(req.url==='/api/worker/hello')res.end(JSON.stringify(hello));
    else res.writeHead(404).end();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  // Only reroute the TCP endpoint. Keep the checker's original SAN and trust policy.
  const send=(options,callback)=>request({...options,hostname:'127.0.0.1',port:server.address().port},callback);
  const result=await checkWorkerLan(ip,root,{send});
  const leaf=new X509Certificate(cert),ca=new X509Certificate(readFileSync(root));
  assert.equal(result.leafExpiresAt,leaf.validToDate.getTime());
  assert.notEqual(result.leafExpiresAt,ca.validToDate.getTime());
  const message=leafCertificateStatus(result.leafExpiresAt);
  assert.ok(message.includes(leaf.validToDate.toISOString()));
  for(const text of [ip,leaf.subject,leaf.fingerprint256,ca.subject,ca.fingerprint256])assert.ok(!message.includes(text));
  await assert.rejects(checkWorkerLan('192.168.33.41',root,{send}),error=>{
    assert.match(error.message,/证书|TLS/);
    assert.ok(!error.message.includes(ip));
    return true;
  });
});

test('leaf lifetime shows UTC and warns only during the last hour, including a subminute and expiry',()=>{
  const end=Date.UTC(2026,10,15,12);
  const status=remaining=>leafCertificateStatus(end,end-remaining);
  assert.match(status(11*3_600_000+30*60_000),/叶证书.*UTC.*2026-11-15T12:00:00.000Z.*剩余 11 小时 30 分钟/);
  assert.equal(leafCertificateStatus(new Date(end).toISOString(),end-60_000),status(60_000));
  assert.doesNotMatch(status(3_600_001),/临近|过期/);
  assert.match(status(3_600_000),/临近到期.*续签/);
  assert.match(status(30_000),/不足 1 分钟.*临近到期/);
  assert.match(status(0),/已过期/);
  assert.match(leafCertificateStatus(undefined),/未获取/);
});

test('LAN probe retains the network error code and redacts the raw message',async t=>{
  const root=identity(t)('root.crt');
  const send=()=>{
    const req=new EventEmitter();
    req.end=()=>req.emit('error',Error('private-host',{cause:Object.assign(Error('sensitive'),{code:'EHOSTUNREACH'})}));
    return req;
  };
  await assert.rejects(checkWorkerLan(ip,root,{send}),error=>{
    assert.match(error.message,/POST \/api\/worker\/hello.*EHOSTUNREACH/);
    if(process.platform==='darwin')assert.match(error.message,/本地网络/);
    assert.doesNotMatch(error.message,/private-host|sensitive/);
    return true;
  });
});

test('LAN probe differentiates TLS handshake and controller response timeouts',async t=>{
  const root=identity(t)('root.crt');
  for(const secure of [false,true]){
    const send=()=>{
      const req=new EventEmitter();
      req.end=()=>{
        const socket=Object.assign(new EventEmitter(),{encrypted:true,secureConnecting:true});
        req.emit('socket',socket);
        if(secure)socket.emit('secureConnect');
        req.emit('error',Object.assign(Error('private'),{code:'ABORT_ERR'}));
      };
      return req;
    };
    await assert.rejects(checkWorkerLan(ip,root,{send}),secure?/应答超时/:/TLS 握手超时/);
  }
});

test('reject invalid addresses, leaf certificates, symbolic links and combined PEM files before making any request',async t=>{
  const path=identity(t),root=path('root.crt');
  const send=()=>assert.fail('unexpected request');
  for(const host of ['127.0.0.1','0.0.0.0','8.8.8.8','100.64.1.1','172.15.0.1','172.32.0.1','192.169.0.1',
    '::1','https://192.168.1.1','10.0.0.2:9443','192.168.1.1/user','localhost','010.0.0.1']){
    await assert.rejects(checkWorkerLan(host,root,{send}),/IPv4/);
  }
  symlinkSync(root,path('link'));
  const pem=readFileSync(root,'utf8');
  writeFileSync(path('bundle'),pem+pem);
  for(const file of ['server.crt','server.key','link','bundle','missing']){
    await assert.rejects(checkWorkerLan(ip,path(file),{send}),/根证书/);
  }
  for(const host of ['10.1.2.3','172.16.1.1','172.31.1.1']){
    const steps=[[200,JSON.stringify(hello)],[404],[404]];
    await checkWorkerLan(host,root,{send:respond(steps)});
    assert.equal(steps.length,0);
  }
});

test('refuse redirects, exposed management routes, mismatched versions and oversized or untrusted responses',async t=>{
  const root=identity(t)('root.crt'),ok=[200,JSON.stringify(hello)];
  for(const [steps,error] of [
    [[[302]],/302/],[[ok,[200,'private']],/GET \/ 返回 HTTP 200/],
    [[ok,[404],[401,'private']],/api\/state 返回 HTTP 401/],
    [[[200,'private']],/握手响应/],[[[200,'x'.repeat(4097)]],/过大/],
    [[[200,JSON.stringify({...hello,version:'0.0.0'})],[404],[404]],/不一致/],
    [[[200,JSON.stringify({...hello,purpose:'admin'})]],/握手响应/],
    [[[200,JSON.stringify({...hello,service:'Other'})]],/握手响应/]
  ]){
    await assert.rejects(checkWorkerLan(ip,root,{send:respond(steps)}),e=>{
      assert.match(e.message,error);
      assert.doesNotMatch(e.message,/private/);
      return true;
    });
    assert.equal(steps.length,0);
  }
});

test('a stalled exchange times out without disclosing transport diagnostics',async t=>{
  const root=identity(t)('root.crt');
  const send=({signal})=>{
    const req=new EventEmitter();
    req.end=()=>{
      const timer=setTimeout(()=>req.emit('error',Error('missing abort')),1000);
      signal.addEventListener('abort',()=>{
        clearTimeout(timer);
        req.emit('error',Error('private'));
      },{once:true});
    };
    return req;
  };
  await assert.rejects(checkWorkerLan(ip,root,{send,timeout:30}),/POST \/api\/worker\/hello 超时$/);
});

test('monitoring verifies both blocked paths even while the source version is ahead',async t=>{
  const root=identity(t)('root.crt'),older={...hello,version:'1.0.0-rc.87'};
  const ok=[200,JSON.stringify(older)],calls=[];
  const observed=await inspectWorkerLan(ip,root,{send:respond([ok,[404],[404]],calls)});
  assert.equal(observed.version,older.version);
  assert.equal(calls.length,3);
  await assert.rejects(inspectWorkerLan(ip,root,{send:respond([ok,[404],[200,'private']])}),
    e=>e.ingressStage==='isolation'&&!e.message.includes('private'));
  await assert.rejects(checkWorkerLan(ip,root,{send:respond([ok,[404],[404]])}),/不一致/);
});
