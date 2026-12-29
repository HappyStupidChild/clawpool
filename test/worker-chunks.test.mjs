import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {join} from 'node:path';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {mkdirSync,mkdtempSync,readdirSync,writeFileSync,readFileSync,renameSync,symlinkSync,
  linkSync,unlinkSync,truncateSync,appendFileSync,existsSync,rmSync} from 'node:fs';
import {localShare,transferExtensions,transferFile} from '../lib/worker-share.mjs';

const block=4*1024*1024,policy={maxBytes:2**40,extensions:transferExtensions};
const transfer=()=>randomBytes(32).toString('hex');
const sha=b=>createHash('sha256').update(b).digest('hex');
const encoded=(offset,b)=>({offset,data:b.toString('base64'),sha256:sha(b)});
const rejects=(call,code)=>assert.rejects(call,e=>e.transferCode===code&&!e.message.includes('/'));

function fixture(t){
  const tmp=join(import.meta.dirname,'../.local/tmp/rc113/worker');
  mkdirSync(tmp,{mode:0o700,recursive:true});
  const area=mkdtempSync(join(tmp,'chunks-')),dir=join(area,'ops'),root=join(area,'ClawPool-Shared-mini');
  t.after(()=>rmSync(area,{recursive:true,force:true}));
  mkdirSync(dir,{mode:0o700});
  const token=transfer(),load=()=>localShare(dir,'mini','https://controller.test',token);
  let share=load();
  share.save('initial','write');
  const {revision,chunks}=share.report();
  assert.equal(chunks,true);
  const api=(op,fields={})=>share.handle({op,path:[],policy,revision,...fields});
  const hidden=()=>join(root,readdirSync(root).find(s=>s.startsWith('.clawpool-parts-')));
  const part=t=>join(hidden(),t.transfer+'.part');
  const task=(name,size)=>({name,size,transfer:transfer()});
  return {area,root,api,part,task,share,hidden,restart:()=>{share=load();}};
}

test('large file policy never widens legacy access or exposes a file outside the safe types',async t=>{
  const {root,api,task}=fixture(t);
  for(const name of ['code.js','payload.sh','secret.json','.private.txt','a/dir.pdf','keys.pem.zip','setup.app.zip','file.pdf.exe'])
    assert.equal(transferFile(name,1,{...policy,extensions:['exe','js','txt','json','zip','pdf','sh']}),false);
  for(const name of ['表格.csv','电影.MOV','音乐.m4a','档案.7z'])assert(transferFile(name,1,policy));
  assert(!transferFile('x.txt',0,policy));assert(!transferFile('x.txt',2**40+1,policy));
  assert(!transferFile('x.txt',1,{maxBytes:2**40+1,extensions:['txt']}));
  assert(!transferFile('x.txt',1,{maxBytes:4,extensions:['pdf']}));
  const oversized=join(root,'large.txt');
  writeFileSync(oversized,'x');truncateSync(oversized,6*1024*1024);
  writeFileSync(join(root,'movie.mp4'),'movie');
  assert.equal(api('list',{policy:undefined}).items.length,0);
  assert.equal(api('scan',{policy:undefined}).items.length,0);
  assert.equal(api('scan').items.length,2);
  const [txt]=api('list',{policy:{...policy,extensions:['txt']}}).items;
  assert.equal(txt.name,'large.txt');
  assert.throws(()=>api('read',{name:txt.name,version:txt.version}));
  assert.throws(()=>api('put',{name:'test.zip',data:'YQ=='}));
  await rejects(api('chunkOpen',task('empty.txt',0)),'DENIED');
  await rejects(api('chunkOpen',task('script.js',1)),'DENIED');
  await rejects(api('chunkOpen',{...task('a.txt',1),transfer:'../x'}),'DENIED');
  const {freeBytes}=await api('space');
  assert.ok(Number.isSafeInteger(freeBytes)&&freeBytes>=0);
  if(freeBytes<policy.maxBytes-2**30)await rejects(api('chunkOpen',task('large.mov',policy.maxBytes)),'NO_SPACE');
});

test('checkpoint survives a Worker restart and a torn tail, then verifies the final file before publishing',async t=>{
  const {api,root,task,part,restart}=fixture(t);
  const data=randomBytes(block+37),first=data.subarray(0,block),last=data.subarray(block);
  const item=task('影片.MOV',data.length),final=join(root,item.name);
  const put=b=>api('chunkWrite',{...item,...b});
  assert.equal((await api('chunkOpen',item)).offset,0);
  await rejects(api('chunkCommit',{...item,sha256:sha(data)}),'OFFSET');
  await rejects(put(encoded(block,last)),'OFFSET');
  await rejects(put({...encoded(0,first),sha256:'0'.repeat(64)}),'CHECKSUM');
  assert.deepEqual(await put(encoded(0,first)),{offset:block});
  assert.equal(existsSync(final),false);
  assert.equal(api('list').items.length,0);
  appendFileSync(part(item),'torn');
  restart();
  assert.equal((await api('chunkOpen',item)).offset,block);
  await rejects(put(encoded(0,first)),'OFFSET');
  assert.deepEqual(await put(encoded(block,last)),{offset:data.length});
  await rejects(api('chunkCommit',{...item,sha256:sha(first)}),'CHECKSUM');
  assert.equal(existsSync(final),false);
  restart();
  assert.equal((await api('chunkOpen',item)).offset,data.length);
  assert.deepEqual(await api('chunkCommit',{...item,sha256:sha(data)}),{created:true,sha256:sha(data)});
  assert.deepEqual(readFileSync(final),data);
  assert.equal(existsSync(part(item)),false);
  await rejects(api('chunkOpen',item),'CONFLICT');
  const {version}=api('list').items[0];
  const get=offset=>api('chunkRead',{...item,version,offset});
  await rejects(get(1),'OFFSET');
  const [a,b]=await Promise.all([get(0),get(block)]);
  assert.equal(a.sha256,sha(first));assert.equal(b.sha256,sha(last));
  assert.deepEqual(Buffer.concat([Buffer.from(a.data,'base64'),Buffer.from(b.data,'base64')]),data);
  writeFileSync(final,'replaced');
  await rejects(get(0),'CHANGED');
});

test('distinct transfers progress concurrently, no silent overwrite and abort only removes its own pending data',async t=>{
  const {api,root,task,part}=fixture(t),bytes=Buffer.from('abc');
  const a=task('one.zip',3),b=task('two.zip',3),c=task('one.zip',3);
  const stage=async d=>{await api('chunkOpen',d);await api('chunkWrite',{...d,...encoded(0,bytes)});};
  await Promise.all([stage(a),stage(b),stage(c)]);
  const finish=d=>api('chunkCommit',{...d,sha256:sha(bytes)});
  const one=finish(a);
  await rejects(api('chunkAbort',a),'BUSY');
  await Promise.all([one,finish(b)]);
  await rejects(finish(c),'CONFLICT');
  await rejects(api('chunkAbort',{...c,name:'wrong.zip'}),'CHANGED');
  assert.deepEqual(await api('chunkAbort',c),{removed:true});
  for(const item of [a,b,c]){
    assert(!existsSync(part(item)));
    assert.deepEqual(readFileSync(join(root,item.name)),bytes);
  }
});

test('authorization changes, stale directories and replaced staging files cannot redirect a transfer',async t=>{
  const {api,root,task,part,share}=fixture(t),bytes=Buffer.from('job');
  mkdirSync(join(root,'folder'),{mode:0o700});
  const disk={...task('one.zip',3),path:['folder']};
  await api('chunkOpen',disk);
  renameSync(join(root,'folder'),join(root,'old'));
  mkdirSync(join(root,'folder'),{mode:0o700});
  await rejects(api('chunkWrite',{...disk,...encoded(0,bytes)}),'CHANGED');
  await rejects(api('chunkOpen',disk),'CHANGED');
  const victim=join(root,'report.txt');writeFileSync(victim,'keep');
  for(const link of [symlinkSync,linkSync]){
    const item=task('two.zip',3);await api('chunkOpen',item);
    unlinkSync(part(item));link(victim,part(item));
    await rejects(api('chunkWrite',{...item,...encoded(0,bytes)}),'CHANGED');
    await rejects(api('chunkAbort',item),'CHANGED');
    assert.equal(readFileSync(victim,'utf8'),'keep');
  }
  const third=task('three.zip',3);
  await api('chunkOpen',third);
  await api('chunkWrite',{...third,...encoded(0,bytes)});
  const commit=api('chunkCommit',{...third,sha256:sha(bytes)});
  await Promise.resolve();
  share.save(share.state().revision,'read');
  await rejects(commit,'CHANGED');
  assert(!existsSync(join(root,third.name)));
  await rejects(api('chunkOpen',{...third,revision:share.report().revision}),'DENIED');
  share.save(share.state().revision,'write');
  await rejects(api('chunkOpen',{...third,revision:share.report().revision}),'CHANGED');
});

test('expiration sweeps only owned and authenticated partial data',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const {api,task,part,share,hidden}=fixture(t);
  const item=task('过期.mov',5),other=task('继续.mov',5);
  await api('chunkOpen',item);
  const unknown=join(hidden(),transfer()+'.part');
  writeFileSync(unknown,'foreign');
  t.mock.timers.tick(20*3600000);
  await api('chunkOpen',other);
  t.mock.timers.tick(5*3600000);
  share.report();
  assert(!existsSync(part(item)));assert(existsSync(part(other)));
  assert.equal(readFileSync(unknown,'utf8'),'foreign');
});

test('startup repairs an interrupted atomic publish and never reopens the destination for writes',async t=>{
  const {api,task,root,part,restart}=fixture(t);
  const item=task('published.pdf',3),data=Buffer.from('abc');
  await api('chunkOpen',item);
  await api('chunkWrite',{...item,...encoded(0,data)});
  const link=linkSync;
  const crash=t.mock.method(fs,'linkSync',(from,to)=>{
    link(from,to);
    throw Error('simulate shutdown before staging link removal');
  });
  syncBuiltinESMExports();
  try{await rejects(api('chunkCommit',{...item,sha256:sha(data)}),'DENIED');}
  finally{crash.mock.restore();syncBuiltinESMExports();}
  assert(existsSync(part(item)));
  restart();
  assert.equal(api('list').items[0].name,item.name);
  assert(!existsSync(part(item)));
  await rejects(api('chunkOpen',item),'CONFLICT');
  assert.deepEqual(readFileSync(join(root,item.name)),data);
});

test('read-only source digest includes the tail, returns no content, and requires the exact file and grant',async t=>{
  const {api,root,task,share}=fixture(t);
  share.save(share.state().revision,'read');
  const revision=share.report().revision,name='视频.mp4',file=join(root,name),bytes=randomBytes(block+39);
  writeFileSync(file,bytes);
  const {version}=api('list',{revision}).items[0];
  const item={...task(name,bytes.length),version,revision};
  assert.deepEqual(await api('chunkHash',item),{sha256:sha(bytes)});
  await rejects(api('chunkHash',{...item,offset:0}),'OFFSET');
  await rejects(api('chunkHash',{...item,version:transfer()}),'CHANGED');
  await rejects(api('chunkHash',{...item,size:bytes.length-1}),'CHANGED');
  await rejects(api('chunkHash',{...item,policy:{...policy,extensions:['txt']}}),'DENIED');
  await rejects(api('chunkHash',{...item,folder:'unknown'}),'DENIED');
  await rejects(api('chunkHash',{...item,agent:'unbound'}),'DENIED');
  await rejects(api('chunkHash',{...item,name:'credentials.mp4'}),'DENIED');
  const pending=api('chunkHash',item);
  await Promise.resolve();
  share.save(share.state().revision,'off');
  await rejects(pending,'CHANGED');
  await rejects(api('chunkHash',item),'CHANGED');
});

test('in-flight hashing rejects replaced ancestors even with an unchanged file, and catches source changes',async t=>{
  const {api,root,task}=fixture(t),path=['folder','child'],name='资料.xlsx';
  const base=join(root,path[0]),old=join(root,'old'),file=join(root,...path,name);
  mkdirSync(join(root,...path),{mode:0o700,recursive:true});
  writeFileSync(file,'txt');
  const {version}=api('list',{path}).items[0];
  const item={...task(name,3),path,version};
  const moved=api('chunkHash',item);
  await Promise.resolve();
  renameSync(base,old);
  mkdirSync(base,{mode:0o700});
  renameSync(join(old,path[1]),join(base,path[1]));
  assert.equal(api('list',{path}).items[0].version,version);
  await rejects(moved,'CHANGED');
  const changed=api('chunkHash',item);
  await Promise.resolve();
  appendFileSync(file,'x');
  await rejects(changed,'CHANGED');
});

test('digest operations cap concurrent buffers and release capacity after completion',async t=>{
  const {api,root,task}=fixture(t),name='data.txt';
  writeFileSync(join(root,name),'test');
  const {version}=api('list').items[0];
  const run=()=>api('chunkHash',{...task(name,4),version});
  const jobs=Array.from({length:6},run);
  await rejects(run(),'BUSY');
  for(const result of await Promise.all(jobs))assert.deepEqual(result,{sha256:sha('test')});
  assert.deepEqual(await run(),{sha256:sha('test')});
});

test('10 GiB policy reads the last complete block beyond 32-bit offsets without loading the file',async t=>{
  const {root,api,task}=fixture(t);
  const size=10*2**30,name='large.pdf',file=join(root,name);
  const fd=fs.openSync(file,'wx',0o600);
  try{
    fs.ftruncateSync(fd,size);
    fs.writeSync(fd,Buffer.from('tail'),0,4,size-4);
  }finally{fs.closeSync(fd);}
  const bound={maxBytes:size,extensions:['pdf']};
  const {items}=api('list',{policy:bound});
  assert.equal(items[0].size,size);
  const part=await api('chunkRead',{...task(name,size),version:items[0].version,offset:size-block,policy:bound});
  const end=Buffer.from(part.data,'base64');
  assert.equal(end.length,block);
  assert.equal(end.subarray(-4).toString(),'tail');
  assert.equal(sha(end),part.sha256);
  truncateSync(file,size+1);
  assert.equal(api('list',{policy:bound}).items.length,0);
});
