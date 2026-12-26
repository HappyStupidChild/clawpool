// Real HTTP, SQLite and encrypted backups in a disposable directory.
// All credentials and keys are ephemeral; no deployed scheduler is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {chmodSync,existsSync,linkSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,
  readdirSync,renameSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {basename,join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {snapshot,startSnapshots} from '../lib/snapshot.mjs';
import {claimSnapshot,deleteSnapshot,snapshotRevision} from '../lib/snapshot-delete.mjs';

const request=({id,revision},lastCopy=true)=>({id,revision,confirm:true,lastCopy});
const temp=join(import.meta.dirname,'../.local/tmp');
async function fixture(t){
  mkdirSync(temp,{recursive:true,mode:0o700});
  const home=mkdtempSync(join(temp,'snapshot-delete-')),dir=join(home,'vault');
  const admin=randomBytes(32).toString('base64url'),key=randomBytes(32).toString('hex');
  const now=Date.now(),{pool,server}=createPoolServer({admin,workers:{},file:join(home,'controller.db'),
    clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  const env={SNAPSHOT_DIR:dir,SNAPSHOT_KEY:key};
  const stop=startSnapshots(pool,env);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    await stop();
    await new Promise(resolve=>server.close(resolve));
    rmSync(home,{recursive:true,force:true});
  });
  const base='http://127.0.0.1:'+server.address().port+'/api/snapshots';
  async function api(path='',body,expected=200){
    const response=await fetch(base+path,{method:body===undefined?'GET':'POST',
      headers:{authorization:'Bearer '+admin,'content-type':'application/json'},body:JSON.stringify(body)});
    const raw=await response.text();
    for(const secret of [admin,key,home,'dirIdentity','signature','.cps','clawpool-','SNAPSHOT_'])
      assert.ok(!raw.includes(secret),'unexpected private field');
    assert.ok([expected].flat().includes(response.status),path+' status '+response.status);
    return JSON.parse(raw);
  }
  async function idle(){
    for(let i=0;i<300;i++){
      const report=await api();
      if(!report.active)return report;
      await wait(10);
    }
    assert.fail('snapshot operation timed out');
  }
  const original=await idle(),item=original.items[0];
  assert.equal(original.count,1);
  const file=join(dir,readdirSync(dir).find(name=>name.endsWith(item.id+'.cps')));
  const audit=()=>pool.sql("SELECT actor,action,target FROM audits WHERE action LIKE 'snapshots/delete%' ORDER BY seq").all();
  const remove=(body,status)=>api('/delete',body,status);
  return {api,idle,remove,home,dir,pool,now,audit,item,file,env};
}

test('the opaque revision covers all immutable identity fields without exposing paths or changing on verification',()=>{
  const item={id:'f'.repeat(24),createdAt:1700000000000,manual:false,signature:'1/2/3/4/5'};
  const revision=snapshotRevision(item);
  assert.match(revision,/^[0-9a-f]{32}$/);
  assert.equal(snapshotRevision({...item,file:'/unused',verifiedAt:3}),revision);
  for(const change of [{id:'b'.repeat(24)},{createdAt:1},{manual:true},{signature:'1/2/3/4/6'}])
    assert.notEqual(snapshotRevision({...item,...change}),revision);
});

test('delete removes only the selected verified file, preserves manual cooldown, and requires fresh last-copy consent',async t=>{
  const {api,idle,remove,dir,pool,now,audit,item,file}=await fixture(t);
  const bytes=readFileSync(file);
  const live=pool.create({agent:'main',prompt:'live work'});
  await api('/backup',{},202);
  const report=await idle(),manual=report.items.find(row=>row.manual);
  assert.equal(report.count,2);
  await api('/verify',{id:manual.id},202);
  const verified=(await idle()).items.find(row=>row.manual);
  assert.equal(verified.verifiedAt,now);
  assert.equal(verified.revision,manual.revision);
  await remove(request(manual,true),409);
  await remove({...request(manual,false),revision:item.revision},409);
  assert.equal((await api()).count,2);
  assert.deepEqual(await remove(request(manual,false)),{id:manual.id,deleted:true});
  assert.deepEqual(readdirSync(dir),[basename(file)]);
  assert.deepEqual(readFileSync(file),bytes);
  const remaining=await api();
  assert.equal(remaining.count,1);
  assert.equal(pool.sql("SELECT count(*) n FROM events WHERE kind='定时副本已清空'").get().n,0);
  assert.equal(remaining.backupAllowedAt,now+300000);
  assert.deepEqual(pool.sql('SELECT id FROM snapshot_checks').all().map(row=>row.id),['manual']);
  await api('/backup',{},429);
  await remove(request(manual,false),404);
  await remove(request(item,false),409);
  assert.ok(existsSync(file));
  assert.deepEqual(await remove(request(item)),{id:item.id,deleted:true});
  await remove(request(item),404);
  assert.equal((await api()).count,0);
  assert.equal(pool.sql("SELECT count(*) n FROM events WHERE kind='定时副本已清空'").get().n,1);
  assert.deepEqual(readdirSync(dir),[]);
  assert.equal(pool.get(live.id).status,'queued');
  assert.deepEqual(audit().map(row=>[row.actor,row.action,row.target]),[manual,item].flatMap(({id})=>
    [['admin','snapshots/delete',id],['admin','snapshots/delete/succeeded',id]]));
});

test('only removal of the final scheduled or CLI snapshot resets scheduled health even if manual copies remain',async t=>{
  const {api,idle,remove,pool,item,env}=await fixture(t);
  await snapshot(pool.db,env);
  await api('/backup',{},202);
  const {items}=await idle();
  assert.equal(items.length,3);
  const other=items.find(row=>!row.manual&&row.id!==item.id);
  const empty=()=>pool.sql("SELECT count(*) n FROM events WHERE kind='定时副本已清空'").get().n;
  await remove(request(item,false));
  assert.equal(empty(),0);
  await remove(request(other,false));
  assert.equal(empty(),1);
  assert.equal((await api()).items[0].manual,true);
});

test('malformed confirmation, stale replacement, unsafe files and ambiguous identity never delete another file',async t=>{
  const {api,remove,dir,home,item,file}=await fixture(t),body=request(item);
  for(const field of Object.keys(body)){
    const missing={...body};
    delete missing[field];
    await remove(missing,400);
  }
  for(const bad of [{id:'../escape'},{id:['a'.repeat(24)]},{revision:'Z'.repeat(32)},{revision:[item.revision]},
    {lastCopy:1},{lastCopy:'true'},{confirm:false},{confirm:1},{path:'../other'},{file:'name'}])
    await remove({...body,...bad},400);
  const other=join(home,'other');
  renameSync(file,other);
  symlinkSync(other,file);
  await remove(body,404);
  unlinkSync(file);
  linkSync(other,file);
  await remove(body,404);
  unlinkSync(file);
  writeFileSync(file,'replacement',{mode:0o600});
  await remove(body,409);
  const fresh=(await api()).items[0];
  assert.notEqual(fresh.revision,item.revision);
  chmodSync(file,0o644);
  await remove(request(fresh),404);
  chmodSync(file,0o600);
  const latest=(await api()).items[0];
  const alias=file.replace('-'+item.createdAt+'-','-manual-'+item.createdAt+'-');
  writeFileSync(alias,'alias',{mode:0o600,flag:'wx'});
  await remove(request(latest),409);
  assert.equal(readFileSync(alias,'utf8'),'alias');
  unlinkSync(alias);
  chmodSync(dir,0o755);
  await remove(request(latest),409);
  assert.equal(readFileSync(file,'utf8'),'replacement');
  assert.ok(existsSync(other));
});

test('two concurrent ordinary deletions cannot silently remove the last snapshot',async t=>{
  const {api,idle,remove,dir}=await fixture(t);
  await api('/backup',{},202);
  const {items}=await idle();
  assert.equal(items.length,2);
  const results=await Promise.all(items.map(item=>remove(request(item,false),[200,409])));
  assert.equal(results.filter(result=>result.deleted).length,1);
  const [remaining]=(await api()).items;
  assert.equal(readdirSync(dir).length,1);
  const same=await Promise.all([1,2].map(()=>remove(request(remaining),[200,404,409])));
  assert.equal(same.filter(result=>result.deleted).length,1);
  assert.deepEqual(readdirSync(dir),[]);
});

// At this point a scan has already completed. Exercise checks that cannot be
// reproduced deterministically between two asynchronous HTTP requests.
test('final synchronous guard detects rotation, same-name substitution, changed directory and lost last-copy protection',async t=>{
  const {pool,dir,file,home,item,audit}=await fixture(t);
  const prefix=basename(file).slice(0,'clawpool-'.length+16+1);
  const pattern=new RegExp('^'+prefix+'(manual-)?([0-9]{13})-([a-f0-9]{24})[.]cps$');
  const manager={config:{dir,prefix,pattern}};
  const stat=path=>lstatSync(path,{bigint:true});
  const folder=stat(dir),st=stat(file);
  const signature=[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join('/');
  const record={...item,file,signature};
  const files={count:1,items:[record],dirIdentity:[folder.dev,folder.ino].join('/')};
  record.revision=snapshotRevision(record);
  const reject=(catalog=files,lastCopy=true)=>assert.throws(
    ()=>deleteSnapshot(pool,master,manager,catalog,request(record,lastCopy)),{status:409});
  // Record a check to verify rollback on deletion failure.
  pool.sql('INSERT INTO snapshot_checks(id,signature,startedAt) VALUES(?,?,?)').run(item.id,signature,1);
  const old=join(home,'old');
  renameSync(dir,old);
  mkdirSync(dir,{mode:0o700});
  writeFileSync(file,'different folder',{mode:0o600});
  reject();
  assert.equal(readFileSync(file,'utf8'),'different folder');
  rmSync(dir,{recursive:true});
  renameSync(old,dir);
  const original=readFileSync(file);
  reject({...files,count:2},false);
  assert.deepEqual(readFileSync(file),original);
  assert.deepEqual(readdirSync(dir),[basename(file)]);
  renameSync(file,old);
  writeFileSync(file,'same name',{mode:0o600});
  reject();
  assert.equal(readFileSync(file,'utf8'),'same name');
  assert.deepEqual(readFileSync(old),original);
  assert.equal(pool.sql('SELECT signature FROM snapshot_checks WHERE id=?').get(item.id).signature,signature);
  assert.equal(pool.sql("SELECT count(*) n FROM events WHERE kind='定时副本已清空'").get().n,0);
  assert.deepEqual(audit().map(row=>row.action),Array(3).fill(['snapshots/delete','snapshots/delete/failed']).flat());
});

test('manual deletion respects a local verification running outside the dashboard',async t=>{
  const {dir,item,file,remove}=await fixture(t);
  const workspace=claimSnapshot(dir,basename(file));
  assert.ok(workspace);
  const original=readFileSync(file);
  try{
    await remove(request(item),409);
    assert.deepEqual(readFileSync(file),original);
  }finally{rmSync(workspace,{recursive:true});}
  await remove(request(item));
  assert.deepEqual(readdirSync(dir),[]);
});
