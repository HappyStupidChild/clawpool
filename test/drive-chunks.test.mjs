// Synthetic files and private test pools only. No workers, real shares or outbound calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,createReadStream} from 'node:fs';
import {Pages} from '../enterprise/pages.mjs';
import {snapshot,recover} from '../lib/snapshot.mjs';
import {transferPolicy,changeTransferPolicy,policyReport} from '../lib/transfer-policy.mjs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

const MiB=1048576,block=4*MiB;
const policy={storageBytes:16*MiB,maxBytes:12*MiB,extensions:['txt','zip']};
const sha=b=>createHash('sha256').update(b).digest('hex');
const key=()=>randomBytes(32).toString('base64url');
const transfer=()=>randomBytes(32).toString('hex');
const part=(bytes,offset=0)=>({offset,data:bytes.toString('base64'),sha256:sha(bytes)});
const small=Buffer.from('abc'),data=small.toString('base64');
const ref=({id,revision})=>({id,revision});
const source=({id,revision,name,parent,space})=>({id,revision,name,parent,space});
function lab(t,file=':memory:'){
  let now=Date.now();
  const {server,pool}=createPoolServer({admin:key(),workers:{mini:key()},file,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  let closing;
  const close=()=>closing??=new Promise(resolve=>server.close(()=>resolve()));
  t.after(close);
  const drive=(op,d={})=>pool.drive.handle(master,op,d,randomUUID());
  const chunk=(op,d={},u=master,guard)=>pool.drive.chunk(u,{...d,op},policy,guard);
  const spec=(size,name='样例.zip',scope=drive('list'))=>{
    const {space:{id,type,name:label,revision},path,parent}=scope;
    return {name,size,transfer:transfer(),space:id,parent,expected:{type,name:label,revision,path}};
  };
  const count=table=>pool.sql('SELECT count(*) n FROM '+table).get().n;
  return {pool,drive,chunk,spec,close,count,advance:ms=>now+=ms};
}
async function put(chunk,d,bytes){
  const {offset}=await chunk('chunkOpen',d);
  for(let at=offset;at<bytes.length;at+=block){
    const slice=bytes.subarray(at,at+block);
    assert.equal((await chunk('chunkWrite',{...d,...part(slice,at)})).offset,at+slice.length);
  }
  return chunk('chunkCommit',{...d,sha256:sha(bytes)});
}

test('chunk upload resumes after reopening SQLite, checksums and duplicate writes are exact',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'clawpool-parts-')),file=join(dir,'test.db');
  const first=lab(t,file);
  const head=Buffer.alloc(block,21),tail=Buffer.alloc(MiB+1,81),size=head.length+tail.length;
  const d=first.spec(size),start={...d,...part(head)},end={...d,...part(tail,block)};
  const sha256=createHash('sha256').update(head).update(tail).digest('hex');
  try{
    assert.equal((await first.chunk('chunkOpen',d)).offset,0);
    await assert.rejects(first.chunk('chunkWrite',end),{status:409});
    await assert.rejects(first.chunk('chunkWrite',{...start,sha256:sha('wrong')}),{status:409});
    await assert.rejects(first.chunk('chunkWrite',{...start,offset:1}),{status:400});
    assert.equal((await first.chunk('chunkWrite',start)).offset,block);
    await assert.rejects(first.chunk('chunkCommit',{...d,sha256}),{status:409});
    assert.equal(first.drive('list').total,0);
    await first.close();
    const {chunk,drive,pool,close,count}=lab(t,file);
    try{
      assert.equal((await chunk('chunkOpen',d)).offset,block);
      assert.equal((await chunk('chunkWrite',start)).offset,block);
      await assert.rejects(chunk('chunkWrite',{...d,...part(Buffer.alloc(block,22))}),{status:409});
      assert.equal((await chunk('chunkWrite',end)).offset,size);
      await assert.rejects(chunk('chunkCommit',{...d,sha256:sha('wrong')}),{status:409});
      assert.equal(count('drive_versions'),0);
      const committed=await chunk('chunkCommit',{...d,sha256});
      assert.equal(committed.created,true);
      assert.deepEqual(await chunk('chunkCommit',{...d,sha256}),committed);
      assert.equal((await chunk('chunkOpen',d)).version,committed.version);
      await assert.rejects(chunk('chunkCommit',{...d,sha256:sha('changed')}),{status:409});
      assert.equal(count('drive_versions'),1);
      assert.equal(count('drive_chunks'),2);
      assert.equal(count('drive_uploads'),0);
      const {version}=committed,r=drive('list').items[0];
      assert.equal(r.chunked,true);
      assert.equal(pool.sql('SELECT content FROM drive_versions WHERE id=?').get(version).content,null);
      assert.throws(()=>drive('read',{version}),{status:413});
      assert.throws(()=>pool.drive.version(master,version),{status:413});
      const meta=drive('read',{version,metadata:true});
      assert.equal(meta.sha256,sha256);
      assert.ok(!('data' in meta));
      const read={...d,version,expected:source(r)};
      assert.deepEqual(await chunk('chunkHash',read),{sha256});
      await assert.rejects(chunk('chunkHash',{...read,name:'其他.zip'}),{status:409});
      await assert.rejects(chunk('chunkHash',{...read,expected:{...read.expected,revision:r.revision+1}}),{status:409});
      for(const piece of [start,end]){
        const v=await chunk('chunkRead',{...read,offset:piece.offset});
        assert.equal(v.sha256,piece.sha256);
        assert.ok(v.data===piece.data);
      }
      await assert.rejects(chunk('chunkRead',{...read,offset:1}),{status:400});
      await assert.rejects(chunk('chunkRead',{...read,offset:0,expected:{...read.expected,revision:r.revision+1}}),{status:409});
      pool.sql('UPDATE drive_chunks SET content=zeroblob(length(content)) WHERE offset=?').run(block);
      await assert.rejects(chunk('chunkRead',{...read,offset:block}),{status:409});
    }finally{await close();}
  }finally{await first.close();rmSync(dir,{force:true,recursive:true});}
});

test('small chunked uploads stay inline and support old reads, replacement and revision guards',async t=>{
  const {chunk,drive,spec,count}=lab(t);
  const bytes=Buffer.alloc(5*MiB,37),d=spec(bytes.length,'文件.txt');
  const {version,id}=await put(chunk,d,bytes);
  assert.equal(count('drive_chunks'),0);
  assert.ok(drive('read',{version}).data===bytes.toString('base64'));
  const old=drive('list').items[0];
  assert.deepEqual(await chunk('chunkHash',{...d,version,expected:source(old)}),{sha256:sha(bytes)});
  assert.equal((await chunk('chunkRead',{...d,version,offset:block,expected:source(old)})).sha256,sha(bytes.subarray(block)));
  const next={...spec(small.length,old.name),replace:ref(old)};
  const current=await put(chunk,next,small);
  assert.equal(current.id,id);
  assert.equal(drive('read',{version:current.version}).data,data);
  await assert.rejects(chunk('chunkOpen',{...next,transfer:transfer()}),{status:409});
  await assert.rejects(chunk('chunkRead',{...d,version,offset:0,expected:source(old)}),{status:409});
  await assert.rejects(chunk('chunkHash',{...d,version,expected:source(old)}),{status:409});
  assert.equal((await chunk('chunkRead',{...d,version,offset:block,expected:undefined})).sha256,sha(bytes.subarray(block)));
  assert.equal(drive('history',{id}).versions.length,2);
});

test('copy/revert retain immutable blocks until the last live version is purged',async t=>{
  const {drive,chunk,spec,count,pool}=lab(t);
  const d=spec(5*MiB+1),bytes=Buffer.alloc(d.size,28);
  const {id,version}=await put(chunk,d,bytes);
  const item=id=>drive('history',{id}).item;
  const copy=drive('copy',{...ref(item(id)),name:'副本.zip',space:d.space});
  drive('replace',{...ref(item(id)),data});
  const revert=drive('revert',{...ref(item(id)),version});
  assert.equal(drive('read',{version:revert.version,metadata:true}).sha256,sha(bytes));
  assert.equal(count('drive_chunk_refs'),3);
  assert.equal(count('drive_chunks'),2);
  drive('prune',{...ref(item(id)),version,confirm:true});
  function purge(id){
    drive('trash',ref(item(id)));
    const row=drive('list',{trash:true}).items.find(r=>r.id===id);
    drive('purge',{...ref(row),confirm:true});
  }
  purge(id);
  assert.equal(count('drive_chunk_refs'),1);
  const read={...d,name:'副本.zip',version:copy.version,expected:undefined,offset:block};
  assert.equal((await chunk('chunkRead',read)).sha256,sha(bytes.subarray(block)));
  purge(copy.id);
  assert.equal(count('drive_chunk_refs'),0);
  assert.equal(count('drive_chunks'),0);
  assert.deepEqual(pool.sql('PRAGMA foreign_key_check').all(),[]);
});

test('upload isolation, conflicts, expiry, policy and capacity reservations',async t=>{
  const {chunk,spec,drive,count,advance,pool}=lab(t);
  const d=spec(3,'文档.txt'),free=(await chunk('space')).freeBytes;
  await assert.rejects(chunk('chunkOpen',{...d,size:policy.storageBytes+1}),{status:413});
  for(const name of ['私钥.txt','演示.js','a.png','../notes.txt'])await assert.rejects(chunk('chunkOpen',{...d,name}),{status:403});
  await chunk('chunkOpen',d);
  assert.equal((await chunk('space')).freeBytes,free-3);
  await assert.rejects(chunk('chunkOpen',{...d,size:4}),{status:409});
  pool.access.issue({id:'reader',role:'operator',department:'ops',agents:['main']},master);
  const other=pool.access.identity('reader');
  await assert.rejects(chunk('chunkWrite',{...d,...part(small)},other),{status:409});
  assert.equal((await chunk('chunkAbort',d,other)).removed,false);
  await chunk('chunkWrite',{...d,...part(small)});
  drive('upload',{space:d.space,name:d.name,data});
  await assert.rejects(chunk('chunkCommit',{...d,sha256:sha(small)}),{status:409});
  assert.equal(count('drive_versions'),1);
  assert.equal((await chunk('chunkAbort',d)).removed,true);
  assert.equal(count('drive_chunks'),0);
  const expiring=spec(3);
  await chunk('chunkOpen',expiring);
  await chunk('chunkWrite',{...expiring,...part(small)});
  advance(86400000);
  await assert.rejects(chunk('chunkCommit',{...expiring,sha256:sha(small)}),{status:409});
  pool.drive.sweep();
  assert.equal(count('drive_uploads'),0);
  assert.equal(count('drive_chunks'),0);
  assert.equal((await chunk('space')).freeBytes,free-3);
  const big=spec(free-3),huge={...policy,storageBytes:2**40};
  await pool.drive.chunk(master,{...big,op:'chunkOpen'},huge);
  assert.equal((await chunk('space')).freeBytes,0);
  await assert.rejects(chunk('chunkOpen',spec(1,'x.txt')),{status:413});
  assert.throws(()=>drive('upload',{space:d.space,name:'x.txt',data}),{status:413});
  await chunk('chunkAbort',big);
});

test('permission and destination are rechecked at publication, including an interrupted commit',async t=>{
  const {chunk,spec,drive,count}=lab(t);
  const {space}=drive('project',{name:'共享文件',grants:[]});
  const d=spec(3,'文档.txt',drive('list',{space})),finish={...d,sha256:sha(small)};
  await chunk('chunkOpen',d);
  await chunk('chunkWrite',{...d,...part(small)});
  let checks=0;
  await assert.rejects(chunk('chunkCommit',finish,master,()=>{
    if(++checks===2)throw Object.assign(Error('权限已撤销'),{status:403});
  }),{status:403});
  assert.equal(count('drive_versions'),0);
  checks=0;
  await assert.rejects(chunk('chunkCommit',finish,master,()=>{
    if(++checks===2)drive('project',{id:space,name:'其他范围',revision:1,grants:[]});
  }),{status:409});
  assert.equal(count('drive_versions'),0);
  assert.equal((await chunk('chunkAbort',d)).removed,true);
  const restart=spec(3);
  await chunk('chunkOpen',restart);
  await chunk('chunkWrite',{...restart,...part(small)});
  checks=0;
  await assert.rejects(chunk('chunkCommit',{...restart,sha256:sha(small)},master,async()=>{
    if(++checks===2){await chunk('chunkAbort',restart);await chunk('chunkOpen',restart);}
  }),{status:409});
  assert.equal(count('drive_versions'),0);
});

test('tighter storage policy limits both upload paths while old downloads and renames remain usable',async t=>{
  const {drive,chunk,pool,spec}=lab(t);
  const d=spec(5*MiB+1),bytes=Buffer.alloc(d.size,9),{id,version}=await put(chunk,d,bytes);
  const values={...policyReport(pool).defaults,storageBytes:MiB,extensions:['txt']};
  changeTransferPolicy(pool,master,{revision:0,values});
  const active=transferPolicy(pool);
  const old=drive('history',{id}).item;
  const large=Buffer.alloc(MiB+1).toString('base64');
  assert.throws(()=>drive('upload',{space:d.space,name:'文档.txt',data:large}),{status:413});
  assert.throws(()=>drive('replace',{...ref(old),data:large}),{status:413});
  await assert.rejects(pool.drive.chunk(master,{op:'chunkOpen',...spec(MiB+1,'文档.txt')},active),{status:413});
  await assert.rejects(pool.drive.chunk(master,{op:'chunkOpen',...spec(1)},active),{status:403});
  drive('move',{...ref(old),name:'改名.zip'});
  const read={op:'chunkRead',...d,version,offset:block,expected:undefined};
  for(const name of ['改名.zip',d.name]){
    const result=await pool.drive.chunk(master,{...read,name},active);
    assert.equal(result.sha256,sha(bytes.subarray(block)));
  }
  await assert.rejects(pool.drive.chunk(master,{...read,name:'未知.zip'},active),{status:409});
  const next=spec(3,'文档.txt');
  await chunk('chunkOpen',next);
  const {name,type,path}=next.expected;
  await chunk('chunkWrite',{...next,expected:{path,name,type},...part(small)});
  await chunk('chunkCommit',{...next,sha256:sha(small)});
});

test('HA capacity is clamped to the page publisher limit, including unfilled reservations',async t=>{
  const {pool,chunk,spec}=lab(t);
  pool.sql('INSERT INTO resource_policy VALUES(?,?,?,?,?)').run('storage',1,'admin',pool.clock(),
    JSON.stringify({documentsMiB:4096,artifactsMiB:512}));
  assert.equal((await chunk('space')).freeBytes,4*2**30);
  pool.ha={};
  try{
    const {freeBytes}=await chunk('space');
    assert.ok(freeBytes>2**30&&freeBytes<2**31-16*MiB);
    const huge={...policy,storageBytes:2**40};
    await assert.rejects(pool.drive.chunk(master,{...spec(2**31),op:'chunkOpen'},huge),{status:413});
    await pool.drive.chunk(master,{...spec(2**30),op:'chunkOpen'},huge);
    assert.ok((await chunk('space')).freeBytes<=freeBytes-2**30);
    await assert.rejects(pool.drive.chunk(master,{...spec(2**30,'第二份.zip'),op:'chunkOpen'},huge),{status:413});
  }finally{delete pool.ha;}
});

test('HA page capture replays chunk changes, encrypted backup recovers the last copy after deleting the original',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'clawpool-pages-')),file=join(dir,'db');
  const {drive,pool,spec,chunk,close,count}=lab(t,file);
  try{
    const pages=new Pages(file,pool.db),replica=[];
    const sync=async()=>{
      const current=pages.capture();
      for(const {id,data,hash} of current.rows){
        assert.equal(sha(data),hash);
        replica[id-1]=data;
      }
      replica.length=current.count;
      const actual=createHash('sha256'),replayed=createHash('sha256');
      for await(const bytes of createReadStream(file))actual.update(bytes);
      for(const row of replica)replayed.update(row);
      assert.equal(replayed.digest('hex'),actual.digest('hex'));
      return current.rows.length;
    };
    await sync();
    const d=spec(5*MiB+1),bytes=Buffer.alloc(d.size,62);
    const {id}=await put(chunk,d,bytes);
    const changed=await sync();
    assert.ok(changed>0);
    const copy=drive('copy',{...ref(drive('history',{id}).item),name:'副本.zip',space:d.space});
    assert.ok(await sync()<changed);
    const purge=id=>{
      drive('trash',ref(drive('history',{id}).item));
      drive('purge',{...ref(drive('list',{trash:true}).items.find(r=>r.id===id)),confirm:true});
    };
    purge(id);
    await sync();
    assert.equal(count('drive_chunks'),2);
    const env={SNAPSHOT_DIR:join(dir,'snapshots'),SNAPSHOT_KEY:transfer()};
    const path=await snapshot(pool.db,env);
    purge(copy.id);
    await sync();
    assert.equal(count('drive_chunks'),0);
    const {output}=await recover(path,join(dir,'restore'),env);
    const restored=lab(t,output);
    try{
      assert.equal(restored.count('drive_chunks'),2);
      assert.equal(restored.drive('list').total,1);
      const read={...d,expected:undefined,name:'副本.zip',version:copy.version};
      for(const offset of [0,block]){
        const result=await restored.chunk('chunkRead',{...read,offset});
        assert.equal(result.sha256,sha(bytes.subarray(offset,offset+block)));
      }
    }finally{await restored.close();}
  }finally{await close();rmSync(dir,{force:true,recursive:true});}
});

test('lowering the file limit blocks copies, new versions and imports but retains existing reads',async t=>{
  const {pool,drive,spec,chunk,count}=lab(t);
  const d=spec(MiB+1,'example.txt'),bytes=Buffer.alloc(d.size,65);
  const {id,version}=await put(chunk,d,bytes);
  const current=ref(drive('history',{id}).item);
  const {revision,defaults}=policyReport(pool);
  changeTransferPolicy(pool,master,{revision,values:{...defaults,storageBytes:MiB}});
  const read={...d,version,expected:undefined,offset:0,op:'chunkRead'};
  pool.drive.chunks.preflight(master,read);
  assert.throws(()=>pool.drive.chunks.preflight(master,{...read,op:'chunkWrite',...part(bytes)}),{status:409});
  assert.equal((await chunk('chunkRead',read)).sha256,sha(bytes));
  assert.throws(()=>drive('copy',{...current,name:'copy.txt',space:d.space}),{status:413});
  assert.throws(()=>drive('revert',{...current,version}),{status:413});
  const data=bytes.toString('base64');
  assert.throws(()=>drive('replace',{...current,data}),{status:413});
  t.mock.method(pool.access,'read',()=>({name:'import.txt',data}));
  assert.throws(()=>drive('import',{space:d.space,document:'fixture'}),{status:413});
  assert.equal(count('drive_items'),1);
  assert.equal(count('drive_versions'),1);
});
