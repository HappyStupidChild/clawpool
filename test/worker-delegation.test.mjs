import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFileSync,chmodSync,existsSync,linkSync,mkdirSync,mkdtempSync,
  readFileSync,rmSync,statSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {workerFixture} from '../qa/worker-fixture.mjs';
import {loadDelegation,readDelegation,saveDelegation} from '../lib/worker-delegation.mjs';

const grants={create:false,agents:false,slots:false,models:false,skills:false,upgrades:false};
const all=Object.fromEntries(Object.keys(grants).map(k=>[k,true]));
const key=()=>randomBytes(32).toString('base64url');
function profile(t){
  const base=join(import.meta.dirname,'..','.local/tmp');
  mkdirSync(base,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(base,'delegation-')),id='mini-test';
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const env=join(dir,id+'.env'),home=join(dir,'.worker-delegation'),file=join(home,id+'.json');
  const token=key();
  function set({origin='https://worker.example.test',identity=token,managed=true,agents='main'}={}){
    writeFileSync(env,['WORKER_ID='+id,'WORKER_TOKEN='+identity,'POOL_URL='+origin,'AGENTS='+agents,
      'WORKER_MANAGED='+Number(managed),'WORKER_FOLLOW_AGENTS=1','SLOTS=2',''].join('\n'),{mode:0o600});
  }
  set();
  return {dir,id,env,home,file,token,set};
}

test('Worker delegation is opt-in, registration-bound, management-only and independent of roster changes',t=>{
  const {dir,id,env,home,file,set,token}=profile(t);
  assert.deepEqual(loadDelegation(dir,id),grants);
  assert.equal(existsSync(home),false);
  set({managed:false});
  assert.throws(()=>saveDelegation(dir,id,readDelegation(dir,id).revision,all),/受限管理/);
  set();
  const original=readFileSync(env),first=readDelegation(dir,id);
  assert.deepEqual(first.grants,grants);
  for(const bad of [null,[],{},{...all,admin:true},{...all,agents:1},{...all,models:'false'}])
    assert.throws(()=>saveDelegation(dir,id,first.revision,bad));
  assert.equal(existsSync(home),false);
  const next={...grants,agents:true,slots:true,create:true};
  const saved=saveDelegation(dir,id,first.revision,next);
  assert.deepEqual(saved.grants,next);
  assert.deepEqual(readDelegation(dir,id),saved);
  assert.notEqual(first.revision,saved.revision);
  assert.equal(statSync(home).mode&0o777,0o700);
  assert.equal(statSync(file).mode&0o777,0o600);
  assert.ok(!readFileSync(file,'utf8').includes(token));
  assert.ok(readFileSync(env).equals(original));
  assert.throws(()=>saveDelegation(dir,id,first.revision,all),/已变化/);
  assert.throws(()=>saveDelegation(dir,id,saved.revision,next),/未变化/);
  set({agents:'main,qc'});
  assert.deepEqual(loadDelegation(dir,id),next);
  set({managed:false});
  assert.deepEqual(loadDelegation(dir,id),grants);
  set({identity:key()});
  assert.deepEqual(loadDelegation(dir,id),grants);
  assert.throws(()=>saveDelegation(dir,id,saved.revision,all),/已变化/);
  set({origin:'https://new.example.test'});
  assert.deepEqual(loadDelegation(dir,id),grants);
  const second=saveDelegation(dir,id,readDelegation(dir,id).revision,all);
  assert.deepEqual(loadDelegation(dir,id),all);
  const cleared=saveDelegation(dir,id,second.revision,grants);
  assert.notEqual(cleared.revision,first.revision);
  assert.deepEqual(loadDelegation(dir,id),grants);
});

test('Worker delegation rejects ambiguous files, unsafe permissions and conflicting writers',t=>{
  const {dir,id,home,file}=profile(t);
  for(const invalid of ['../escape','server','constructor',null])assert.throws(()=>loadDelegation(dir,invalid));
  const {revision}=readDelegation(dir,id);
  mkdirSync(home,{mode:0o700});
  writeFileSync(file+'.pending','busy',{mode:0o600});
  assert.throws(()=>saveDelegation(dir,id,revision,all),/正在保存/);
  assert.equal(readFileSync(file+'.pending','utf8'),'busy');
  assert.deepEqual(loadDelegation(dir,id),grants);
  unlinkSync(file+'.pending');
  saveDelegation(dir,id,revision,all);
  const previous=JSON.parse(readFileSync(file,'utf8'));
  for(const invalid of [{...previous,id:'peer'},{...previous,grants:{...all,agents:false,other:true}},
    {...previous,grants:{...all,create:1}},{...previous,nonce:null},{...previous,protocol:2}]){
    writeFileSync(file,JSON.stringify(invalid));
    assert.throws(()=>loadDelegation(dir,id));
  }
  writeFileSync(file,'not json');
  assert.throws(()=>loadDelegation(dir,id));
  writeFileSync(file,JSON.stringify(previous));
  chmodSync(file,0o644);
  assert.throws(()=>loadDelegation(dir,id));
  chmodSync(file,0o600);
  const other=join(dir,'other.json');
  linkSync(file,other);
  assert.throws(()=>loadDelegation(dir,id));
  unlinkSync(file);
  symlinkSync(other,file);
  assert.throws(()=>loadDelegation(dir,id));
  unlinkSync(file);
  chmodSync(home,0o755);
  assert.throws(()=>loadDelegation(dir,id));
  rmSync(home,{recursive:true});
  symlinkSync(dir,home);
  assert.throws(()=>loadDelegation(dir,id));
});

test('only the authenticated local panel can confirm the exact profile and delegation revision',async t=>{
  const {panel,file,home,config,code,read,close}=await workerFixture();
  t.after(close);
  const {origin}=panel,{id}=config;
  const headers={origin,authorization:'Bearer '+new URL(panel.url).hash.slice(1),'content-type':'application/json'};
  const api=async(path,body,status=200,override={})=>{
    const response=await fetch(origin+'/api/'+path,{method:'POST',headers:{...headers,...override},body:JSON.stringify(body)});
    const raw=await response.text();
    assert.equal(response.status,status,path);
    for(const marker of [code,'WORKER_TOKEN','"binding"','"nonce"',existsSync(file)&&read().WORKER_TOKEN])
      if(marker)assert(!raw.includes(marker));
    return JSON.parse(raw);
  };
  const {ticket}=await api('check',{config});
  await api('enroll',{ticket,code});
  const unmanaged=await api('status',{id});
  assert.equal(unmanaged.delegation,null);
  await api('delegation',{id,revision:unmanaged.config.revision,confirm:id,grants:all},400);
  appendFileSync(file,'WORKER_MANAGED=1\n');
  const current=await api('status',{id});
  const original=readFileSync(file);
  assert.deepEqual(current.delegation.grants,grants);
  const request={id,revision:current.config.revision,confirm:id,delegationRevision:current.delegation.revision,grants:all};
  await api('delegation',request,403,{origin:'https://other.example.test'});
  await api('delegation',request,403,{authorization:''});
  for(const bad of [{confirm:'peer'},{other:true},{grants:{...all,slots:65}},{revision:'old'},{delegationRevision:'old'}])
    await api('delegation',{...request,...bad},400);
  assert.deepEqual(loadDelegation(join(home,'ops'),id),grants);
  await api('delegation',request);
  const enabled=await api('status',{id});
  assert.deepEqual(enabled.delegation.grants,all);
  assert.deepEqual(Object.keys(enabled.delegation).sort(),['grants','revision']);
  assert.ok(readFileSync(file).equals(original));
  await api('delegation',{...request,grants},400);
  await api('delegation',{...request,delegationRevision:enabled.delegation.revision,grants});
  assert.deepEqual(loadDelegation(join(home,'ops'),id),grants);
  assert.ok(readFileSync(file).equals(original));
});
