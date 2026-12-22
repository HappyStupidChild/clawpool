// Disposable SQLite and encrypted snapshots only. No live backup directory,
// credentials, restore command or external systems are involved.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {chmodSync,existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,
  symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {snapshot,startSnapshots} from '../lib/snapshot.mjs';

const token=()=>randomBytes(32).toString('base64url');
const folder=join(import.meta.dirname,'../.local/tmp');
async function fixture(t,{enabled=true,demo=false,keep=2}={}){
  mkdirSync(folder,{recursive:true,mode:0o700});
  const home=mkdtempSync(join(folder,'snapshots-api-')),dir=join(home,'private');
  const admin=token(),env={SNAPSHOT_DIR:dir,SNAPSHOT_KEY:randomBytes(32).toString('hex'),SNAPSHOT_KEEP:String(keep)};
  const ctx={dir,home,admin,env,now:Date.now()};
  const {pool,server}=createPoolServer({file:join(home,'controller.db'),workers:{},admin,
    clock:()=>ctx.now,accountingEnv:{},recoveryEnv:{},demo});
  ctx.start=()=>{ctx.stop=startSnapshots(pool,env)};
  if(enabled)ctx.start();
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{
    await ctx.stop?.();
    await new Promise(resolve=>server.close(resolve));
    rmSync(home,{recursive:true,force:true});
  });
  const base='http://127.0.0.1:'+server.address().port+'/api/snapshots';
  const api=async(path='',body=null,expected=200,auth=admin,extra={})=>{
    const r=await fetch(base+path,{method:body===null?'GET':'POST',
      headers:{'content-type':'application/json',...(auth?{authorization:'Bearer '+auth}:{}),...extra},
      ...(body===null?{}:{body:JSON.stringify(body)})});
    const raw=await r.text();
    for(const sensitive of [home,admin,env.SNAPSHOT_KEY,'private data','.cps','clawpool-','signature','SNAPSHOT_'])
      assert.ok(!raw.includes(sensitive),'unexpected private field');
    const data=JSON.parse(raw);
    assert.ok([expected].flat().includes(r.status),path+' '+r.status+' '+(data.error??''));
    return data;
  };
  const idle=async()=>{
    for(let n=0;n<300;n++){
      const status=await api();
      if(!status.active)return status;
      await wait(10);
    }
    assert.fail('Snapshot job did not finish');
  };
  const files=()=>readdirSync(dir).filter(name=>name.endsWith('.cps')).sort();
  return Object.assign(ctx,{pool,api,idle,files});
}

test('snapshot management is restricted to real administrators and a fixed target',async t=>{
  const c=await fixture(t,{enabled:false});
  const {api,pool}=c;
  const secondary=pool.access.issue({id:'admin-2',role:'admin'},master).token;
  const operator=pool.access.issue({id:'operator',role:'operator'},master).token;
  const disabled=await api('',null,200,secondary);
  assert.equal(disabled.enabled,false);
  assert.equal(disabled.available,false);
  assert.deepEqual(disabled.items,[]);
  await api('/backup',{},[409,429]);
  await api('/verify',{id:'a'.repeat(24)},409);
  assert.equal(existsSync(c.dir),false);
  for(const path of ['','/backup','/verify']){
    const body=path?{}:null;
    await api(path,body,401,'');
    await api(path,body,403,operator);
    await api(path+'?target=x',body,400);
    await api(path,path?null:{},405);
  }
  c.start();
  await c.idle();
  for(const body of [{path:'x'},{keep:1},{target:'x'},{manual:false},{id:'a'.repeat(24)}])
    await api('/backup',body,400);
  for(const body of [{},{id:'../danger'},{id:'a'.repeat(24),destination:'x'},{id:['f'.repeat(24)]}])
    await api('/verify',body,400);
  await api('/verify',{id:'0'.repeat(24)},404);
  await api('/backup',{},415,c.admin,{'content-type':'text/plain'});
  await api('/verify',{id:'a'.repeat(300)},413);
  await api('/restore',{},404);
  await api('/delete',{},404);
  const demo=await fixture(t,{enabled:false,demo:true});
  await demo.api('',null,403);
  await demo.api('/backup',{},403);
});

test('scheduled history survives manual backups, active jobs are serialized and cooldown survives restart',async t=>{
  const c=await fixture(t,{keep:1});
  const {api,pool,idle,files}=c;
  const secondary=pool.access.issue({id:'admin-2',role:'admin'},master).token;
  const original=await idle();
  assert.equal(original.enabled,true);assert.equal(original.keep,1);
  assert.equal(original.available,true);assert.equal(original.count,1);
  assert.equal(original.nextAt,c.now+3600000);assert.equal(original.intervalSeconds,3600);
  assert.equal(original.lastSuccess,c.now);assert.equal(original.lastFailed,false);
  assert.equal(original.last.automatic,true);assert.equal(original.last.ok,true);
  assert.equal(original.items[0].manual,false);
  assert.ok(original.freeBytes>0&&original.bytes>0);
  const auto=files()[0];
  c.now+=8000000;
  const running=await api('/backup',{},202,secondary);
  assert.deepEqual(running,{action:'backup',id:null,automatic:false,startedAt:c.now});
  await api('/backup',{},409);
  const status=await idle();
  assert.equal(status.last.automatic,false);assert.equal(status.last.ok,true);
  assert.equal(status.count,2);
  assert.ok(files().includes(auto));
  assert.equal(status.overdue,true);
  assert.equal(status.lastSuccess,original.lastSuccess);
  assert.equal(status.backupAllowedAt,c.now+300000);
  const first=status.items.find(i=>i.manual);
  assert.equal(first.id,status.last.id);
  assert.equal(status.bytes,status.items.reduce((sum,o)=>sum+o.bytes,0));
  await api('/backup',{},429);
  await c.stop();c.start();
  const restart=await idle();
  assert.equal(restart.count,2);
  assert.ok(restart.items.some(i=>i.id===first.id));
  await api('/backup',{},429);
  c.now+=300000;
  await api('/backup',{},202);
  const next=await idle();
  assert.equal(next.count,2);
  assert.ok(!next.items.some(i=>i.id===first.id));
  assert.ok(next.items.some(i=>!i.manual&&i.id===restart.last.id));
  const rows=pool.sql("SELECT actor,action FROM audits WHERE action LIKE 'snapshots/%' ORDER BY seq").all();
  assert.equal(rows.length,4);
  assert.equal(rows[0].actor,'admin-2');
  assert.equal(rows[1].action,'snapshots/backup/succeeded');
});

test('verify authenticates and checks a disposable copy, invalidates evidence after modification and keeps the live queue',async t=>{
  const c=await fixture(t);
  const {api,pool,idle,files}=c;
  const first=await idle(),id=first.items[0].id;
  const live=pool.create({agent:'main',prompt:'private data'});
  const started=await api('/verify',{id},202);
  assert.deepEqual(started,{action:'verify',id,startedAt:c.now,automatic:false});
  const ok=await idle();
  assert.equal(ok.last.ok,true);assert.equal(ok.last.id,id);
  assert.equal(ok.items[0].verifiedAt,c.now);assert.equal(ok.items[0].failedAt,null);
  assert.equal(ok.items[0].verifyAllowedAt,c.now+30000);
  await api('/verify',{id},429);
  assert.equal(pool.get(live.id).status,'queued');
  const file=join(c.dir,files()[0]);
  const bytes=readFileSync(file);
  bytes[100]^=1;
  writeFileSync(file,bytes);
  const changed=await api();
  assert.equal(changed.items[0].verifiedAt,null);
  c.now+=30000;
  await api('/verify',{id},202);
  const bad=await idle();
  assert.equal(bad.last.ok,false);
  assert.equal(bad.items[0].failedAt,c.now);
  assert.equal(bad.items[0].verifiedAt,null);
  assert.deepEqual(readdirSync(c.dir),files());
  assert.equal(pool.get(live.id).status,'queued');
  assert.deepEqual(pool.sql("SELECT action FROM audits WHERE action LIKE 'snapshots/%' ORDER BY seq").all().map(x=>x.action),
    ['snapshots/verify','snapshots/verify/succeeded','snapshots/verify','snapshots/verify/failed']);
});

test('catalog uses only current-key regular private files, and refuses untrusted storage',async t=>{
  const c=await fixture(t);
  const {api,pool,dir,idle,files}=c;
  const expected=(await idle()).items;
  const name=files()[0];
  const unrelated=await snapshot(pool.db,{...c.env,SNAPSHOT_KEY:'1'.repeat(64)});
  const replace=id=>join(dir,name.replace(/[a-f0-9]{24}[.]cps$/,id+'.cps'));
  symlinkSync(unrelated,replace('1'.repeat(24)));
  linkSync(unrelated,replace('2'.repeat(24)));
  writeFileSync(replace('3'.repeat(24)),'private data',{mode:0o600});
  chmodSync(replace('3'.repeat(24)),0o644);
  writeFileSync(join(dir,'unrelated.cps'),'private data');
  assert.deepEqual((await api()).items,expected);
  for(const i of ['1','2','3'])await api('/verify',{id:i.repeat(24)},404);
  chmodSync(dir,0o755);
  const denied=await api();
  assert.equal(denied.enabled,true);
  assert.equal(denied.available,false);
  assert.deepEqual(denied.items,[]);
  await api('/verify',{id:expected[0].id},409);
  await api('/backup',{},409);
});
