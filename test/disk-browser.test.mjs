import test from 'node:test';
import assert from 'node:assert/strict';
import fs,{mkdirSync,mkdtempSync,writeFileSync,readFileSync,existsSync,symlinkSync,linkSync,rmSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {randomBytes,createHash} from 'node:crypto';
import {join} from 'node:path';
import {localShare} from '../lib/worker-share.mjs';
import {shareReport} from '../lib/device-shares.mjs';

const key=()=>randomBytes(32).toString('hex');
const sha=b=>createHash('sha256').update(b).digest('hex');
const policy={maxBytes:10*2**30,extensions:['txt','pdf']};
const bytes=Buffer.from('测试资料'),data=bytes.toString('base64');
const mkdir=path=>{mkdirSync(path,{mode:0o700});return path;};
const names=result=>result.items.map(item=>item.name).sort();
const homePath=['Users','owner'],sharedPath=['Users','Shared'],mountPath=['Volumes','项目资料盘'];

// Everything, including the fake startup volume and other users, stays in a disposable tree.
function fixture(t){
  const tmp=join(import.meta.dirname,'../.local/tmp/rc115');
  mkdirSync(tmp,{mode:0o700,recursive:true});
  const area=mkdtempSync(join(tmp,'disk-browser-'));
  t.after(()=>rmSync(area,{recursive:true,force:true}));
  const ops=mkdir(join(mkdir(join(area,'worker')),'ops'));
  const root=mkdir(join(area,'disk')),users=mkdir(join(root,'Users')),volumes=mkdir(join(root,'Volumes'));
  const home=mkdir(join(users,'owner')),shared=mkdir(join(users,'Shared')),extra=mkdir(join(volumes,mountPath[1]));
  mkdir(join(users,'peer'));
  mkdir(join(volumes,'Detached'));
  const mounts=[
    {path:home,home:true,label:'启动磁盘 · 当前用户'},
    {path:root,systemRoot:true,readOnly:true,label:'启动磁盘 · 根目录'},
    {path:extra,label:'项目资料盘'}
  ];
  const share=localShare(ops,'mini','https://example.test',key(),()=>[],()=>mounts);
  const save=mode=>share.save(share.state().revision,'off',[],'off',[],mode);
  save('write');
  const report=share.report(),{revision,folders}=report;
  const rootId=folders.find(f=>f.systemRoot).id,homeId=folders.find(f=>f.home).id;
  const extraId=folders.find(f=>!f.home&&!f.systemRoot).id;
  const call=(op,path=[],fields={})=>share.handle({op,path,revision,policy,folder:rootId,...fields});
  return {root,home,shared,extra,mounts,share,save,report,call,rootId,homeId,extraId};
}

test('startup disk advertises a read-only opaque handle and lists only the enrolled home and active volumes',async t=>{
  const {root,call,report,share,save}=fixture(t);
  for(const name of ['Applications','Library','System','private','etc','dev','var','tmp'])mkdir(join(root,name));
  assert.equal(report.hidden,true);
  assert.deepEqual(shareReport(report),report);
  assert.ok(!JSON.stringify(report).includes(root));
  assert.deepEqual(report.folders.map(f=>f.mode),['write','read','write']);
  const bad=structuredClone(report);
  bad.folders.find(f=>f.systemRoot).mode='write';
  assert.equal(shareReport(bad),undefined);
  const listing=call('list');
  assert.deepEqual(names(listing),['Applications','Library','System','Users','Volumes']);
  assert.ok(listing.items.every(item=>item.folder&&item.browseOnly));
  assert.deepEqual(names(call('list',['Users'])),['Shared','owner']);
  assert.deepEqual(names(call('list',['Volumes'])),[mountPath[1]]);
  assert.ok((await call('space')).freeBytes>=0);
  assert.equal(call('scan').truncated,true);
  save('off');
  assert.throws(()=>call('list'));
  assert.ok(share.report().folders.every(f=>f.mode==='off'));
  assert.throws(()=>call('list',[],{revision:share.report().revision,folder:share.report().folders.find(f=>f.systemRoot).id}));
});

test('startup disk never permits writes, including delegated home and external volumes with writable shortcuts',async t=>{
  const {root,home,extra,call,homeId,extraId}=fixture(t);
  for(const path of [[],sharedPath,homePath,mountPath]){
    const task={name:'incoming.txt',data,size:bytes.length,transfer:key()};
    assert.throws(()=>call('put',path,task));
    assert.throws(()=>call('mkdir',path,{name:'created'}));
    await assert.rejects(call('chunkOpen',path,task));
    assert.equal(existsSync(join(root,...path,'incoming.txt')),false);
    assert.equal(existsSync(join(root,...path,'created')),false);
  }
  for(const [folder,disk,path] of [[homeId,home,homePath],[extraId,extra,mountPath]]){
    const name='direct.txt';
    assert.equal(call('put',[],{folder,name,data}).created,true);
    assert.deepEqual(readFileSync(join(disk,name)),bytes);
    const [item]=call('list',path).items;
    assert.equal(call('read',path,{name,version:item.version}).data,data);
    assert.deepEqual(call('scan',path,{query:'direct'}).items.map(row=>row.path),[path]);
  }
});

test('Users/Shared reads and hashes versioned blocks and rejects changed content',async t=>{
  const {shared,call}=fixture(t);
  const block=4*1024*1024,body=Buffer.concat([Buffer.alloc(block,73),Buffer.alloc(37,19)]);
  const name='sample.pdf',file=join(shared,name);
  writeFileSync(file,body);
  const [item]=call('list',sharedPath).items;
  assert.equal(item.name,name);
  const task={name,version:item.version,size:item.size,transfer:key()};
  assert.equal(call('read',sharedPath,task).data,body.toString('base64'));
  for(const offset of [0,block]){
    const part=await call('chunkRead',sharedPath,{...task,offset});
    const expected=body.subarray(offset,offset+block);
    assert.equal(part.sha256,sha(expected));
    assert.deepEqual(Buffer.from(part.data,'base64'),expected);
  }
  assert.deepEqual(await call('chunkHash',sharedPath,task),{sha256:sha(body)});
  writeFileSync(file,bytes);
  await assert.rejects(call('chunkRead',sharedPath,{...task,offset:0}));
  await assert.rejects(call('chunkHash',sharedPath,task));
  assert.throws(()=>call('read',sharedPath,task));
});

test('show hidden is opt-in on every request and cannot expose protected files, profiles or credential stores',async t=>{
  const {call,home,homeId}=fixture(t);
  const blocked=['.ssh','.git','.config','.aws','.clawpool-parts-temp','.openclaw','Library'];
  for(const name of [...blocked,'.team'])writeFileSync(join(mkdir(join(home,name)),'notes.txt'),bytes);
  for(const name of ['.draft.txt','.env.txt','.DS_Store','.zshrc.txt','credentials.txt','token.txt'])writeFileSync(join(home,name),bytes);
  for(const [path,scope] of [[homePath,{}],[[],{folder:homeId}]]){
    const on={...scope,hidden:true};
    assert.deepEqual(names(call('list',path,scope)),[]);
    assert.deepEqual(names(call('scan',path,{...scope,hidden:'true'})),[]);
    assert.deepEqual(names(call('list',path,on)),['.draft.txt','.team']);
    const hits=call('scan',path,{...on,query:'.txt'});
    assert.deepEqual(names(hits),['.draft.txt','notes.txt']);
    assert.deepEqual(hits.items.find(f=>f.name==='notes.txt').path,[...path,'.team']);
    assert.throws(()=>call('list',[...path,'.team'],scope));
    assert.deepEqual(names(call('list',[...path,'.team'],on)),['notes.txt']);
    for(const name of blocked)assert.throws(()=>call('list',[...path,name],on));
    const {name,version,size}=hits.items.find(f=>f.name==='.draft.txt');
    const task={...scope,name,version,size,transfer:key()};
    assert.throws(()=>call('read',path,task));
    assert.equal(call('read',path,{...task,hidden:true}).data,data);
    await assert.rejects(call('chunkHash',path,task));
    assert.equal((await call('chunkHash',path,{...task,hidden:true})).sha256,sha(bytes));
  }
  assert.throws(()=>call('put',[],{folder:homeId,name:'.draft2.txt',data}));
  assert.equal(call('put',[],{folder:homeId,hidden:true,name:'.draft2.txt',data}).created,true);
  assert.throws(()=>call('put',[],{folder:homeId,hidden:true,name:'.env.testing.txt',data}));
});

test('startup disk rejects traversal, links, peer users, detached volumes and stale mount handles',async t=>{
  const {root,home,shared,extra,call,mounts,share}=fixture(t);
  const peer=join(root,'Users','peer'),source=join(peer,'sample.txt');
  writeFileSync(source,bytes);
  symlinkSync(peer,join(root,'shortcut'));
  symlinkSync(source,join(shared,'link.txt'));
  linkSync(source,join(shared,'hard.txt'));
  symlinkSync(peer,join(home,'shortcut'));
  assert.deepEqual(names(call('list',sharedPath)),[]);
  for(const path of [['..'],['.'],['Users/peer'],['Users','peer'],['users','peer'],['Users','..','Volumes'],['Volumes','Detached'],['volumes','Detached'],
    ['shortcut'],[...homePath,'shortcut'],[...sharedPath,'..','peer']]){
    const fields={hidden:true};
    for(const op of ['list','scan'])assert.throws(()=>call(op,path,fields),op+' '+path.join('/'));
    await assert.rejects(call('space',path,fields));
  }
  writeFileSync(join(extra,'readme.txt'),bytes);
  assert.deepEqual(names(call('list',mountPath)),['readme.txt']);
  mounts.pop();
  assert.throws(()=>call('list',mountPath));
  const fresh=share.report();
  assert.throws(()=>call('list',mountPath,{revision:fresh.revision,folder:fresh.folders.find(f=>f.systemRoot).id}));
});

test('another user’s files and directories stay inaccessible even under Users/Shared',async t=>{
  const {call,shared}=fixture(t);
  const folder=mkdir(join(shared,'foreign')),name='foreign.txt',file=join(shared,name);
  writeFileSync(file,bytes);
  const item=call('list',sharedPath).items.find(f=>f.name===name);
  const task={name,version:item.version,size:item.size,transfer:key()};
  const original=fs.lstatSync;
  const mocked=t.mock.method(fs,'lstatSync',(path,...args)=>{
    const st=original(path,...args);
    if(path===file||path===folder)st.uid=process.getuid()+1;
    return st;
  });
  syncBuiltinESMExports();
  try{
    assert.deepEqual(names(call('list',sharedPath)),[]);
    assert.throws(()=>call('list',[...sharedPath,'foreign']));
    assert.throws(()=>call('read',sharedPath,task));
    await assert.rejects(call('chunkHash',sharedPath,task));
  }finally{mocked.mock.restore();syncBuiltinESMExports();}
});

test('delegated scans count the Users and home prefix against the 16 segment limit',t=>{
  const {call,home}=fixture(t);
  const path=[...homePath];
  let where=home;
  while(path.length<16){where=mkdir(join(where,'a'));path.push('a');}
  writeFileSync(join(where,'visible.txt'),bytes);
  writeFileSync(join(mkdir(join(where,'deeper')),'unreachable.txt'),bytes);
  const result=call('scan',homePath,{query:'txt'});
  assert.deepEqual(result.items.map(row=>row.path),[path]);
  assert.equal(result.truncated,true);
  assert.deepEqual(names(call('list',path)),['visible.txt']);
});
