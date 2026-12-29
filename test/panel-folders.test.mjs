// Only loopback services and temporary sample documents. Never open Finder.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {appendFileSync,mkdirSync,mkdtempSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {workerFixture} from '../qa/worker-fixture.mjs';
import {localShare} from '../lib/worker-share.mjs';

const nonce=()=>randomBytes(16).toString('hex');
const data=Buffer.from('隔离传输测试').toString('base64');
async function lab(t,picker){
  const fixture=await workerFixture({picker});
  const {config,panel,file,code,read}=fixture,{id}=config;
  t.after(fixture.close);
  const base=panel.origin,auth=new URL(panel.url).hash.slice(1);
  const call=async(path,body,status=200)=>{
    const r=await fetch(base+'/api/'+path,{method:'POST',headers:{
      'content-type':'application/json',origin:base,authorization:'Bearer '+auth},
      body:JSON.stringify(body),redirect:'error'});
    const v=await r.json();
    assert.equal(r.status,status,path+' '+(v.error||''));
    assert.equal(JSON.stringify(v).includes(auth),false);
    return v;
  };
  const {ticket}=await call('check',{config});
  await call('enroll',{ticket,code});
  const status=()=>call('status',{id});
  const initial=(await status()).config;
  await call('pickFolder',{id,revision:initial.revision,shareRevision:'initial'},400);
  appendFileSync(file,'WORKER_MANAGED=1\n');
  const {config:managed}=await status();
  assert.equal(managed.managed,true);
  const profile={id,revision:managed.revision},token=read().WORKER_TOKEN;
  return {id,call,profile,status,file,token,config};
}

test('folder selection stays local and scoped to the exact grant with a fresh handle on replacement',async t=>{
  const base=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(base,{recursive:true,mode:0o700});
  const tmp=tmpdir().startsWith(base+'/')?tmpdir():base;
  const area=mkdtempSync(join(tmp,'folders-'));
  t.after(()=>rmSync(area,{recursive:true,force:true}));
  const left=join(area,'group-one'),right=join(area,'group-two');
  for(const path of [left,right])mkdirSync(path,{mode:0o700});
  let selected;
  const {id,call,profile,status,file,token,config}=await lab(t,()=>{
    if(!selected)throw Error('cancelled');
    return selected;
  });
  const share=localShare(dirname(file),id,config.url,token);
  const start={...profile,shareRevision:'initial'};
  const save=(source,folders,expected=200)=>call('share',{...source,folders,confirm:id,mode:'off',spaces:[],access:'off'},expected);
  const choose=(source,expected=200)=>call('pickFolder',source,expected);
  await choose(start,400);
  selected=left;
  await choose({...start,path:right},400);
  await choose({...start,revision:'stale'},400);
  const stale=await choose(start);
  renameSync(left,join(area,'original'));
  mkdirSync(left,{mode:0o700});
  await save(start,[{pick:stale.pick,label:'同名替换',mode:'read'}],400);
  assert.equal(share.report(),undefined);
  const {pick,leaf}=await choose(start);
  assert.equal(leaf,basename(left));
  assert.match(pick,/^[a-f0-9]{64}$/);
  const label='业务资料',item={pick,label,mode:'read'};
  await save(start,[{label,mode:'read',path:right}],400);
  await save(start,[{...item,pick:nonce()}],400);
  await save(start,[item]);
  writeFileSync(join(left,'业务记录.md'),'待收');
  const grant=share.report(),folder=grant.folders[0].id;
  assert.deepEqual(grant.folders,[{id:folder,label,mode:'read'}]);
  assert.equal(JSON.stringify(grant).includes(leaf),false);
  const request={revision:grant.revision,folder,path:[]};
  assert.equal(share.handle({...request,op:'scan',query:'记录'}).items[0].name,'业务记录.md');
  assert.throws(()=>share.handle({...request,op:'put',name:'新增.txt',data}));
  const first=(await status()).share;
  assert.equal(first.folders[0].leaf,leaf);
  assert.equal(JSON.stringify(first).includes(area),false);
  const edit={...profile,shareRevision:first.revision};
  await save(edit,[item],400);
  await save(start,[],400);
  selected=right;
  const replacement=await choose(edit);
  await save(edit,[{pick:replacement.pick,label,mode:'write'}]);
  const current=share.report();
  assert.notEqual(current.folders[0].id,folder);
  assert.throws(()=>share.handle({...request,op:'list'}));
  assert.throws(()=>share.handle({...request,revision:current.revision,op:'list'}));
  const target={folder:current.folders[0].id,revision:current.revision,path:[]};
  assert.equal(share.handle({...target,op:'put',name:'新增.txt',data}).created,true);
  await save({...profile,shareRevision:(await status()).share.revision},[]);
  assert.equal(share.report(),undefined);
  assert.throws(()=>share.handle({...target,op:'list'}));
});
