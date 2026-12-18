import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

function fixture(t) {
  const tmp = join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true,mode:0o700});
  const cwd = mkdtempSync(join(tmp,'lan-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const script = join(cwd,'lan.mjs');
  copyFileSync(join(import.meta.dirname,'../ops/lan.mjs'),script);
  const run = (...args) => spawnSync(process.execPath,[script,...args],{
    cwd, encoding:'utf8', env:{PATH:process.env.PATH,TMPDIR:tmp}
  });
  return {run,dir:join(cwd,'lan')};
}
test('LAN rejects invalid, public, loopback and command-like addresses without writes',t=>{
  const {run,dir} = fixture(t);
  for(const arg of ['127.0.0.1','0.0.0.0','172.15.1.1','172.32.0.1','192.169.0.1','10.1.2.300','10.0.0.1;whoami']) {
    assert.equal(run(arg).status,1);
    assert.ok(!existsSync(dir));
  }
});
test('LAN creates a private 90-day IP certificate, discards CA key and refuses overwrite',t=>{
  const {run,dir} = fixture(t);
  const ip = '192.168.1.50';
  const result = run(ip);
  assert.equal(result.status,0,result.stderr);
  const read = name => readFileSync(join(dir,name));
  const files = readdirSync(dir).sort();
  assert.deepEqual(files,['listener.env','root.crt','server.crt','server.key']);
  assert.equal(statSync(dir).mode&0o777,0o700);
  for(const f of files) assert.equal(statSync(join(dir,f)).mode&0o777,0o600);
  const ca = new X509Certificate(read('root.crt'));
  const leaf = new X509Certificate(read('server.crt'));
  assert.ok(ca.ca && ca.verify(ca.publicKey) && leaf.verify(ca.publicKey));
  assert.equal(leaf.ca,false);
  assert.ok(leaf.checkPrivateKey(createPrivateKey(read('server.key'))));
  assert.equal(leaf.checkIP(ip),ip);
  assert.equal(leaf.checkIP('192.168.1.51'),undefined);
  assert.ok(leaf.keyUsage.includes('1.3.6.1.5.5.7.3.1'));
  assert.equal(Date.parse(leaf.validTo)-Date.parse(leaf.validFrom),90*86_400_000);
  assert.ok(result.stdout.includes(ca.fingerprint256));
  assert.deepEqual({...parseEnv(read('listener.env').toString())},{
    WORKER_BIND:ip,WORKER_PORT:'9443',WORKER_CERT:'ops/lan/server.crt',
    WORKER_KEY:'ops/lan/server.key',WORKER_URL:'https://'+ip+':9443'
  });
  assert.equal(run('10.0.0.2').status,1);
  assert.equal(new X509Certificate(read('root.crt')).fingerprint256,ca.fingerprint256);
});

import { createPoolServer,createWorkerListener } from '../lib/http.mjs';
import { request } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { once } from 'node:events';

test('TLS worker listener accepts enrollment but never serves management APIs',async t=>{
  const {run,dir} = fixture(t);
  const ip = '192.168.1.50';
  assert.equal(run(ip).status,0);
  const read = name => readFileSync(join(dir,name));
  const admin = 'a'.repeat(42);
  const {server} = createPoolServer({admin,workers:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const tls = createWorkerListener(server,{cert:read('server.crt'),key:read('server.key')});
  tls.listen(0,'127.0.0.1');
  await once(tls,'listening');
  t.after(()=>{tls.close();server.close()});
  const headers = {'content-type':'application/json',authorization:'Bearer '+admin};
  const post = (path,body) => new Promise((resolve,reject)=>{
    // Only the socket is loopback. Validate the chain and the generated private-IP SAN.
    const q = request({host:'127.0.0.1',port:tls.address().port,path,method:'POST',headers,
      ca:read('root.crt'),agent:false,checkServerIdentity:(_,cert)=>checkServerIdentity(ip,cert)},res=>{
      let raw='';
      res.setEncoding('utf8');
      res.on('data',s=>raw+=s);
      res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(raw)}));
    });
    q.on('error',reject);
    q.end(JSON.stringify(body));
  });
  const id='mini-lan';
  assert.equal((await post('/api/invitations',{ids:[id]})).status,404);
  assert.equal((await post('/api/state',{})).status,404);
  assert.equal((await post('/api/jobs',{agent:'main',prompt:'no'})).status,404);
  const invites = await fetch('http://127.0.0.1:'+server.address().port+'/api/invitations',
    {method:'POST',headers,body:JSON.stringify({ids:[id]})});
  const {invitations} = await invites.json();
  const redeemed = await post('/api/enroll',invitations[0]);
  assert.equal(redeemed.status,200);
  headers.authorization='Bearer '+redeemed.body.token;
  const heartbeat = await post('/api/worker/heartbeat',{id,agents:['main'],tags:[],slots:2,mock:false,cpu:15,memory:42,running:[]});
  assert.equal(heartbeat.status,200);
});
