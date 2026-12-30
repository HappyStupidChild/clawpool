import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {chmodSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {releaseVersion} from '../lib/protocol.mjs';
import {workerVerifier,signingInput} from '../lib/worker-release.mjs';
import {applyBootstrap,syncActivePanel} from '../ops/worker-bootstrap.mjs';
import {permissionState,setPermission} from '../ops/worker-permission.mjs';

const {privateKey,publicKey}=generateKeyPairSync('ed25519'),verify=workerVerifier(publicKey);
const id='mini-upgrade',old='1.0.0-rc.64',future='99999.0.0',project=join(import.meta.dirname,'..');
const put=(path,data)=>{
  mkdirSync(dirname(path),{recursive:true,mode:0o700});
  writeFileSync(path,data,{mode:0o600});
};
function signRelease(bytes,version=releaseVersion){
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const signature=sign(null,signingInput(version,sha256),privateKey).toString('base64');
  return {version,sha256,signature,zip:bytes.toString('base64')};
}
function fixture(t,{enabled=true,legacy=false,incomplete=false,hasPolicy=false}={}){
  const base=join(project,'.local/tmp');
  mkdirSync(base,{recursive:true});
  const home=mkdtempSync(join(base,'panel-migrate-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const folder=join(home,'installed'),dir=join(folder,'ops'),target=join(home,'ClawPool-Worker');
  const path=name=>join(folder,name);
  const version=legacy?'1.0.0-rc.63':old;
  put(path('lib/protocol.mjs'),"export const releaseVersion = '"+version+"';\n");
  if(!legacy)put(path('lib/worker-installer.mjs'),'old loader');
  put(path('worker.mjs'),'old entry');
  put(path('ops/worker-panel.mjs'),'old panel');
  put(path('ops/worker-ui/app.js'),'old ui');
  const keep={
    ['ops/'+id+'.env']:'WORKER_ID='+id+'\nWORKER_TOKEN='+randomBytes(32).toString('hex')+'\n',
    'ops/root.crt':'test ca','ops/.outbox/local':'unsent','ops/local.txt':'private notes',
    'ops/worker-results.key':randomBytes(32),'执行机控制台.command':'old launcher'
  };
  if(hasPolicy)keep['ops/.device-policy/'+id+'.json']=JSON.stringify({protocol:1,id,permissions:{mac:true,runtime:false,providers:[]}});
  for(const [name,data] of Object.entries(keep)){
    put(path(name),data);
    put(join(target,name),'must not be copied');
  }
  if(enabled&&!legacy)setPermission(dir,id,true);
  const marker=path('ops/.worker-updates/'+id+'.json');
  const runtime=path('ops/.worker-updates/'+id+'.runtime/state.json');
  // Use the worker package's actual modules and assets. Never copy installation data.
  const recipe=readFileSync(join(project,'ops/pack-worker.mjs'),'utf8');
  const names=recipe.matchAll(/'(worker\.mjs|(?:lib|ops)\/[a-z0-9-]+\.mjs|ops\/worker-ui\/[a-z.]+)'/g);
  for(const [,name] of names){
    if(incomplete&&name==='lib/mac-settings.mjs')continue;
    mkdirSync(dirname(join(target,name)),{recursive:true});
    copyFileSync(join(project,name),join(target,name));
  }
  execFileSync('/usr/bin/zip',['-qr','new.zip','ClawPool-Worker'],{cwd:home});
  const bytes=readFileSync(join(home,'new.zip')),bundle=signRelease(bytes);
  const save=state=>put(runtime,JSON.stringify({id,protocol:1,...state}));
  const apply=reload=>applyBootstrap(folder,id,bundle,reload,verify);
  const preserved=()=>{
    for(const [name,data] of Object.entries(keep))assert.deepEqual(readFileSync(path(name)),Buffer.from(data));
    assert.equal(existsSync(path('ops/.device-policy')),hasPolicy);
  };
  return {folder,path,dir,marker,runtime,bundle,bytes,save,apply,preserved};
}

test('signed panel refresh keeps the existing grant, active slot, credentials and real panel modules',async t=>{
  const {dir,path,marker,runtime,bundle,save,apply,preserved}=fixture(t,{hasPolicy:true});
  save({active:bundle});
  const originals=[marker,runtime,path('ops/.device-policy/'+id+'.json')].map(file=>[file,statSync(file).ino,readFileSync(file)]);
  let reloads=0;
  apply(()=>{reloads++;});
  assert.equal(reloads,1);
  assert(permissionState(dir,id).enabled);
  for(const [file,inode,bytes] of originals){
    assert.equal(statSync(file).ino,inode);
    assert.deepEqual(readFileSync(file),bytes);
  }
  preserved();
  assert.equal((await import(path('lib/protocol.mjs'))).releaseVersion,releaseVersion);
  assert.equal(typeof (await import(path('ops/worker-panel.mjs'))).startPanel,'function');
  assert.equal(typeof (await import(path('lib/device-policy.mjs'))).savePanelPolicy,'function');
  for(const file of ['index.html','app.js','style.css']){
    const name='ops/worker-ui/'+file;
    assert.deepEqual(readFileSync(path(name)),readFileSync(join(project,name)));
  }
  assert.throws(()=>apply(()=>reloads++),/已经是该版本/);
  assert.equal(reloads,1);
});

test('a disabled rc64 grant stays disabled, while the legacy migration still enables updates only',t=>{
  for(const legacy of [false,true]){
    const {dir,path,apply,preserved}=fixture(t,{enabled:false,legacy});
    apply(()=>{});
    assert.equal(permissionState(dir,id).enabled,legacy);
    for(const name of ['device-settings','device-apply','device-policy','claw-config','mac-settings'])
      assert(existsSync(path('lib/'+name+'.mjs')));
    preserved();
  }
});

test('migration refuses a newer base or active release, same-version mismatch, pending or untrusted slot',t=>{
  const {path,runtime,bytes,bundle,save,apply,preserved}=fixture(t);
  let reloads=0;
  const blocked=pattern=>{
    assert.throws(()=>apply(()=>reloads++),pattern);
    assert.equal(reloads,0);
    assert.equal(readFileSync(path('ops/worker-panel.mjs'),'utf8'),'old panel');
    preserved();
  };
  save({active:signRelease(bytes,future)});blocked(/运行版本更高/);
  save({active:signRelease(Buffer.concat([bytes,Buffer.from('other')]))});blocked(/摘要不符/);
  save({pending:{bundle}});blocked(/尚未完成/);
  save({active:{...bundle,signature:''}});blocked(/运行版本记录/);
  save({id:'other'});blocked(/运行版本记录/);
  save({active:bundle});chmodSync(runtime,0o644);blocked(/运行版本记录/);
  chmodSync(runtime,0o600);
  put(path('lib/protocol.mjs'),"export const releaseVersion = '"+future+"';\n");
  blocked(/不允许降级/);
});

test('incomplete UI, links and reload failure cannot drop the original grant or leave a mixed version',t=>{
  const damaged=fixture(t,{enabled:false});
  rmSync(damaged.path('lib/worker-installer.mjs'));
  assert.throws(()=>damaged.apply(()=>{}),/缺少升级组件/);
  assert(!permissionState(damaged.dir,id).enabled);
  const bad=fixture(t,{incomplete:true});
  assert.throws(()=>bad.apply(()=>{}),/缺少控制台/);
  const {path,dir,marker,runtime,bundle,save,apply,preserved}=fixture(t);
  save({active:bundle});
  const original=statSync(marker).ino,live=readFileSync(runtime);
  assert.throws(()=>apply(()=>{throw Error('reload failure');}),/reload failure/);
  assert.equal(readFileSync(path('worker.mjs'),'utf8'),'old entry');
  assert.equal(readFileSync(path('ops/worker-panel.mjs'),'utf8'),'old panel');
  assert.equal(readFileSync(path('ops/worker-ui/app.js'),'utf8'),'old ui');
  assert(!existsSync(path('lib/mac-settings.mjs')));
  symlinkSync(path('ops/'+id+'.env'),path('lib/device-policy.mjs'));
  assert.throws(()=>apply(()=>{}),/链接/);
  assert.equal(statSync(marker).ino,original);
  assert(permissionState(dir,id).enabled);
  assert.deepEqual(readFileSync(runtime),live);
  preserved();
});

test('confirmed remote slot updates panel assets without changing the root loader, runtime or grant',t=>{
  const {folder,path,bundle,save,preserved}=fixture(t);
  const version="export const releaseVersion = '1.0.0-rc.67';\n";
  put(path('lib/protocol.mjs'),version);
  save({active:bundle,pending:{id:'trial'}});
  assert.throws(()=>syncActivePanel(folder,id,verify));
  save({active:bundle});
  syncActivePanel(folder,id,verify);
  assert.match(readFileSync(path('ops/worker-ui/index.html'),'utf8'),/ClawPool Location/);
  assert.ok(readFileSync(path('ops/worker-panel.mjs'),'utf8').includes(releaseVersion));
  assert.ok(readFileSync(path('lib/dispatch-settings.mjs'),'utf8').includes('readAccessRequest'));
  assert.equal(readFileSync(path('lib/protocol.mjs'),'utf8'),version);
  assert.equal(readFileSync(path('lib/worker-installer.mjs'),'utf8'),'old loader');
  assert.equal(readFileSync(path('worker.mjs'),'utf8'),'old entry');
  preserved();
  setPermission(path('ops'),id,false);
  assert.throws(()=>syncActivePanel(folder,id,verify));
});
