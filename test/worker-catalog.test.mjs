import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,generateKeyPairSync,sign} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {verifyWorkerBundle,workerVerifier,workerBundleName,signingInput,newerWorker} from '../lib/worker-release.mjs';
import {WorkerCatalog,downloadWorkerRelease} from '../lib/worker-catalog.mjs';
import {applyBootstrap,installedWorker} from '../ops/worker-bootstrap.mjs';
import {permissionState,setPermission} from '../ops/worker-permission.mjs';

const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const verify=workerVerifier(publicKey);
const version=releaseVersion;
function pack(bytes=Buffer.from('PK\u0003\u0004sample'),version=releaseVersion){
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const signature=sign(null,signingInput(version,sha256),privateKey).toString('base64');
  return {version,sha256,signature,zip:bytes.toString('base64')};
}
function dir(t){
  const p=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(p,{recursive:true});
  const root=mkdtempSync(join(p,'update-test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}
const release=v=>({tag_name:'v'+v,published_at:'2026-01-01T00:00:00Z',assets:[{name:workerBundleName,state:'uploaded'}]});
test('Worker version order handles RC transitions, malformed and equal tags',()=>{
  for(const [a,b] of [['1.0.0-rc.9','1.0.0-rc.10'],['1.0.0-rc.99','1.0.0-rc.100'],['1.0.0-rc.100','1.0.0'],['1.0.0','1.1.0-rc.1']]){
    assert(newerWorker(a,b));assert(!newerWorker(b,a));assert(!newerWorker(a,a));
  }
  for(const v of ['1.1','v1.1.0','01.2.3','1.1.0/dev','latest',null,{}])assert(!newerWorker('0.1.0',v));
});
test('publisher signature covers version, digest and exact archive, no URL or path option',()=>{
  const bundle=pack();
  assert(verify(bundle).equals(Buffer.from(bundle.zip,'base64')));
  assert.throws(()=>verifyWorkerBundle(bundle));
  for(const patch of [{zip:'A'+bundle.zip.slice(1)},{version:'99.0.0'},{sha256:'a'.repeat(64)},{signature:'*'},
    {url:'https://attacker.invalid'},{version:'../../unsafe'},{zip:bundle.zip+'\n'}])
    assert.throws(()=>verify({...bundle,...patch}));
});
test('catalog verifies before caching and keeps verified cache through outage and restart',async t=>{
  const file=join(dir(t),'db'),bundle=pack();
  let calls=0,time=1e8,fail=false;
  const request=async(u,opts)=>{
    calls++;assert.equal(opts.redirect,'manual');
    assert.equal(opts.headers.Authorization,undefined);
    if(fail)throw Error('untrusted error with path');
    if(u.hostname==='api.github.com')return Response.json([release('0.0.1'),{...release('99.0.0'),draft:true},release(version)]);
    assert.equal(u.href,'https://github.com/HappyStupidChild/clawpool/releases/download/v'+version+'/'+workerBundleName);
    return Response.json(bundle);
  };
  const cat=new WorkerCatalog({file,request,verify,clock:()=>time});
  assert.equal(cat.current(),null);
  const prom=cat.check();assert.equal(cat.check(),prom);
  assert(cat.status().checking);await prom;
  assert.equal(calls,2);assert.equal(cat.status().error,null);assert.equal(cat.status().source,'github');
  assert.equal(cat.get(version,'f'.repeat(64)),undefined);assert.deepEqual(cat.get(version,bundle.sha256),bundle);
  assert(!JSON.stringify(cat.status()).includes(bundle.zip));
  time+=20_000;fail=true;await cat.check();
  assert(cat.status().error&&!cat.status().error.includes('untrusted'));assert.equal(cat.current().version,version);
  assert.equal(new WorkerCatalog({file,verify}).status().source,'local');
  assert.equal(new WorkerCatalog({file}).current(),null);
  assert.throws(()=>cat.accept(pack(Buffer.from('PK\u0003\u0004different')),'github'));
  const corrupt=join(dir(t),'db');
  symlinkSync(join(file,'..',workerBundleName),join(corrupt,'..',workerBundleName));
  assert.equal(new WorkerCatalog({file:corrupt,verify}).current(),null);
});
test('release downloads reject untrusted redirects, wrong labels and oversized responses',async()=>{
  for(const reply of [new Response(null,{status:302,headers:{location:'https://other.invalid/a'}}),
    Response.json({version:'9.0.0'}),new Response('1234',{headers:{'content-length':'99999999'}})]){
    let calls=0;
    await assert.rejects(downloadWorkerRelease(version,{request:async()=>{calls++;return reply;}}));
    assert.equal(calls,1);
  }
});
test('release check API is authenticated, read-only by default and rejects customer-supplied URLs',async t=>{
  let checks=0;
  const admin=randomBytes(24).toString('hex');
  const cat=new WorkerCatalog({request:async()=>{checks++;return Response.json([]);}});
  const {server}=createPoolServer({admin,workers:{},workerReleases:cat});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port+'/api/worker-releases';
  const headers={authorization:'Bearer '+admin,'content-type':'application/json'};
  assert.equal((await fetch(base)).status,401);
  assert.equal((await fetch(base,{headers})).status,200);
  assert.equal((await fetch(base+'/check',{headers})).status,405);
  assert.equal((await fetch(base+'/check',{headers,method:'POST',body:'{"url":"bad"}'})).status,400);
  assert.equal(checks,0);
  assert.equal((await fetch(base+'/check',{headers,method:'POST',body:'{}'})).status,200);
  await cat.check();
  assert.equal(checks,2); // public list plus the fixed controller tag
});
test('legacy migration verifies login identity, restores on reload failure and keeps settings, private files and outbox',t=>{
  const home=dir(t),folder=join(home,'old'),ops=join(folder,'ops'),id='mini-test',spec={
    ProgramArguments:['/bin/node','--env-file='+join(ops,id+'.env'),join(folder,'worker.mjs')],
    WorkingDirectory:folder,Label:'local.clawpool.worker',KeepAlive:true};
  assert.deepEqual(installedWorker(spec),{folder,id});
  assert.throws(()=>installedWorker({...spec,KeepAlive:false}));
  assert.throws(()=>installedWorker({...spec,WorkingDirectory:home}));
  const target=join(home,'ClawPool-Worker');
  for(const p of [ops,join(folder,'lib'),join(target,'lib'),join(target,'ops')])mkdirSync(p,{recursive:true,mode:0o700});
  const keep={'ops/mini-test.env':'WORKER_ID='+id+'\nWORKER_TOKEN='+randomBytes(32).toString('hex')+'\n',
    'ops/root.crt':'CA','ops/worker-results.key':'private','outbox':'test'};
  for(const [name,data] of Object.entries(keep)){
    writeFileSync(join(folder,name),data,{mode:0o600});
    writeFileSync(join(target,name),'do not copy');
  }
  const entry=join(folder,'worker.mjs');writeFileSync(entry,'legacy');
  for(const file of ['worker.mjs','lib/worker.mjs','lib/worker-installer.mjs','ops/worker-permission.mjs'])
    writeFileSync(join(target,file),'new');
  writeFileSync(join(target,'lib/protocol.mjs'),"export const releaseVersion = '"+version+"';");
  execFileSync('/usr/bin/zip',['-qr','new.zip','ClawPool-Worker'],{cwd:home});
  const bundle=pack(readFileSync(join(home,'new.zip')));
  assert.throws(()=>applyBootstrap(folder,id,bundle,()=>{}));
  assert.throws(()=>applyBootstrap(folder,id,bundle,()=>{throw Error('reload fail');},verify),/reload fail/);
  assert.equal(readFileSync(entry,'utf8'),'legacy');assert(!permissionState(ops,id).enabled);
  assert(!existsSync(join(folder,'lib/worker-installer.mjs')));
  applyBootstrap(folder,id,bundle,()=>{},verify);
  assert.equal(readFileSync(entry,'utf8'),'new');assert(permissionState(ops,id).enabled);
  for(const [name,data] of Object.entries(keep))assert.equal(readFileSync(join(folder,name),'utf8'),data);
  setPermission(ops,id,false);assert(!permissionState(ops,id).enabled);
  writeFileSync(join(folder,'server.mjs'),'');
  assert.throws(()=>setPermission(ops,id,true));
});

test('a lagging or unavailable public listing can be reconciled with the exact published controller tag',async()=>{
  for(const offline of [false,true]){
    const urls=[],bundle=pack(),old='1.0.0-rc.99';
    const cat=new WorkerCatalog({verify,request:async url=>{
      urls.push(url.pathname);
      if(url.search){
        if(offline)throw Error('unavailable');
        return Response.json([release(old)]);
      }
      if(url.hostname==='api.github.com')return Response.json(release(version));
      return Response.json(bundle);
    }});
    cat.accept(pack(undefined,old),'local');
    await cat.check();
    assert.deepEqual(urls,['/repos/HappyStupidChild/clawpool/releases',
      '/repos/HappyStupidChild/clawpool/releases/tags/v'+version,
      '/HappyStupidChild/clawpool/releases/download/v'+version+'/'+workerBundleName]);
    assert.equal(cat.current().version,version);
    assert.equal(Boolean(cat.status().error),offline);
    assert.deepEqual(cat.get(version,bundle.sha256),bundle);
  }
});
test('stale listings cannot select unpublished, mismatched, unsigned or downgraded controller packages',async()=>{
  const old='1.0.0-rc.99',tag=release(version);
  for(const [candidate,download] of [[{...tag,draft:true},false],[{...tag,published_at:null},false],
      [{...tag,assets:[]},false],[release('99.0.0'),false],[tag,true]]){
    let downloads=0;
    const cat=new WorkerCatalog({verify,request:async url=>{
      if(url.search)return Response.json([release(old)]);
      if(url.hostname==='api.github.com')return Response.json(candidate);
      downloads++;
      return Response.json({...pack(),signature:'not signed'});
    }});
    cat.accept(pack(undefined,old),'local');
    await cat.check();
    assert.equal(cat.current().version,old);
    assert.equal(downloads,Number(download));
    assert.ok(cat.status().error);
  }
  const newer='2.2.0',cat=new WorkerCatalog({verify,request:async()=>Response.json([tag])});
  cat.accept(pack(undefined,newer),'local');
  await cat.check();
  assert.equal(cat.current().version,newer);
  assert.match(cat.status().error,/保留/);
});
