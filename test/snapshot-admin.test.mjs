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
  await api('/delete',{},400);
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

const standard={revision:0,enabled:true,mode:'interval',minutes:60,at:'02:00',timeZone:'Asia/Shanghai'};
const removal=(item,lastCopy=false)=>({id:item.id,revision:item.revision,confirm:true,lastCopy});
test('schedule, deletion and paging require real administrators and exact request shapes',async t=>{
  const c=await fixture(t,{enabled:false});
  const {api,pool}=c;
  const op=pool.access.issue({id:'maint',role:'operator'},master).token;
  const demo=await fixture(t,{enabled:false,demo:true});
  assert.equal((await api()).configured,false);
  assert.equal((await api()).schedule,null);
  for(const [path,body] of [['/schedule',standard],['/delete',removal({id:'1'.repeat(24),revision:'2'.repeat(32)})]]){
    await api(path,body,401,'');
    await api(path,body,403,op);
    await demo.api(path,body,403);
    await api(path+'?page=1',body,400);
    await api(path,null,405);
    await api(path,body,409);
  }
  for(const query of ['?page=0','?page=1&page=2','?page=-2','?page=1&path=x','?page=2.5','?page=1a'])
    await api(query,null,400);
  c.start();
  const initial=await c.idle();
  assert.deepEqual(initial.schedule,standard);
  for(const patch of [{minutes:0},{minutes:'15'},{minutes:10081},{at:'24:00'},{enabled:1},{timeZone:'Bad/Zone'},
    {mode:'once'},{revision:-1},{dir:'/tmp'},{keep:2},{key:'x'},{timeZone:null}]){
    await api('/schedule',{...standard,...patch},400);
  }
  assert.deepEqual((await api()).schedule,standard);
  assert.equal((await api()).nextAt,initial.nextAt);
  const daily={...standard,mode:'daily',at:'01:27'};
  const second=pool.access.issue({id:'admin-2',role:'admin'},master).token;
  const results=await Promise.all([api('/schedule',daily,[200,409]),api('/schedule',{...daily,at:'02:27'},[200,409],second)]);
  assert.equal(results.filter(r=>r.revision===1).length,1);
  const stored=await api();
  assert.equal(stored.intervalSeconds,86400);
  assert.deepEqual(stored.schedule,results.find(r=>r.revision===1));
  assert.equal(pool.sql("SELECT count(*) n FROM audits WHERE action='snapshots/schedule'").get().n,1);
  await api('/schedule',standard,409);
});

test('disabled automation persists without losing manual backup, verify or deletion',async t=>{
  const c=await fixture(t);
  const {api,idle,files,pool}=c;
  const before=await idle(),original=files();
  const saved=await api('/schedule',{...standard,enabled:false,minutes:15});
  assert.equal(saved.revision,1);
  await c.stop();
  c.now+=86400000;
  c.start();
  const paused=await idle();
  assert.equal(paused.enabled,false);
  assert.equal(paused.configured,true);
  assert.equal(paused.intervalSeconds,null);
  assert.equal(paused.nextAt,null);
  assert.equal(paused.overdue,false);
  assert.deepEqual(paused.schedule,saved);
  assert.deepEqual(files(),original);
  assert.equal(paused.lastSuccess,before.lastSuccess);
  await api('/backup',{},202);
  await api('/delete',removal(before.items[0],true),409);
  const manual=await idle();
  assert.equal(manual.count,2);
  assert.equal(manual.autoCount,1);
  assert.equal(manual.manualId,manual.items.find(i=>i.manual).id);
  await api('/verify',{id:manual.manualId},202);
  const checked=await idle();
  assert.equal(checked.last.ok,true);
  await api('/delete',removal(before.items[0]));
  const remaining=await api();
  assert.equal(remaining.autoCount,0);
  assert.equal(remaining.lastSuccess,null);
  assert.equal(pool.evidence().lastBackup.kind,'定时副本已清空');
  assert.equal(remaining.overdue,false);
  const resumed=await api('/schedule',{...saved,enabled:true});
  assert.equal(resumed.revision,2);
  assert.equal((await api()).nextAt,c.now+900000);
  assert.equal((await api()).overdue,true);
  assert.deepEqual(files().length,1);
  await c.stop();
  c.now+=900000*5;
  c.start();
  const caughtUp=await idle();
  assert.equal(caughtUp.count,2);
  assert.equal(caughtUp.nextAt,c.now+900000);
  assert.equal(caughtUp.overdue,false);
  assert.equal(caughtUp.lastSuccess,c.now);
  await c.stop();c.start();
  assert.equal((await idle()).count,2);
});

test('changing a daily schedule preserves its time zone across restart and suppresses obsolete runs',async t=>{
  const c=await fixture(t);
  await c.idle();
  c.now=Date.parse('2026-12-21T17:59:45Z');
  const daily=await c.api('/schedule',{...standard,mode:'daily'});
  const due=Date.parse('2026-12-21T18:00:00Z');
  assert.equal((await c.api()).nextAt,due);
  await c.stop();
  c.now=due-1;c.start();
  assert.equal((await c.idle()).count,1);
  await c.stop();c.now=due;c.start();
  const dailyRun=await c.idle();
  assert.equal(dailyRun.count,2);
  assert.equal(dailyRun.nextAt,due+86400000);
  assert.equal(dailyRun.last.automatic,true);
  const switched=await c.api('/schedule',{...daily,mode:'interval',minutes:10080});
  assert.equal((await c.api()).nextAt,due+7*86400000);
  await c.stop();c.now+=86400000;c.start();
  const current=await c.idle();
  assert.equal(current.last,null);
  assert.deepEqual(current.schedule,switched);
  assert.equal(current.nextAt,due+7*86400000);
});

test('page through older snapshots without leaking paths, delete the chosen row and clamp the last page',async t=>{
  const c=await fixture(t);
  const start=await c.idle();
  const name=c.files()[0],file=readFileSync(join(c.dir,name));
  for(let i=1;i<=50;i++){
    const stamp=start.items[0].createdAt-i;
    const copy=name.replace(/\d{13}-[a-f0-9]{24}[.]cps$/,stamp+'-'+i.toString(16).padStart(24,'0')+'.cps');
    writeFileSync(join(c.dir,copy),file,{mode:0o600});
  }
  const catalog=await c.api();
  assert.equal(catalog.count,51);
  assert.equal(catalog.pages,2);
  assert.equal(catalog.items.length,50);
  assert.equal(catalog.autoCount,51);
  const end=await c.api('?page=2');
  assert.equal(end.page,2);
  assert.equal(end.items.length,1);
  assert.equal(end.items[0].createdAt,start.items[0].createdAt-50);
  // A copy whose timestamp no longer matches the sealed file is invalid.
  await c.api('/verify',{id:end.items[0].id},202);
  const pageOne=await c.idle();
  assert.equal(pageOne.items.length,50);
  assert.deepEqual(pageOne.verification,{passed:0,failed:1,pending:50,newest:null,firstFailedPage:2});
  assert.equal((await c.api('?page=2')).items[0].failedAt,c.now);
  await c.api('/delete',removal(end.items[0]));
  const after=await c.api('?page=2');
  assert.equal(after.page,1);
  assert.deepEqual(after.items,catalog.items);
  assert.deepEqual(after.verification,{passed:0,failed:0,pending:50,newest:null,firstFailedPage:null});
  assert.equal(after.lastSuccess,catalog.lastSuccess);
});

test('a verified manual copy remains visible to the backup warning across catalog pages',async t=>{
  const c=await fixture(t);
  await c.idle();
  await c.api('/backup',{},202);
  const row=(await c.idle()).items.find(item=>item.manual);
  await c.api('/verify',{id:row.id},202);
  await c.idle();
  const name=c.files().find(x=>x.includes('manual-'));
  for(let i=1;i<=50;i++){
    const suffix=(row.createdAt+i)+'-'+i.toString(16).padStart(24,'0')+'.cps';
    writeFileSync(join(c.dir,name.split('manual-')[0]+suffix),'sample',{mode:0o600});
  }
  const first=await c.api();
  assert.ok(first.items.every(item=>!item.manual));
  assert.equal(first.verification.passed,1);
  assert.equal(first.verification.newest,row.createdAt);
  assert.deepEqual(first.manual,(await c.api('?page=2')).items.find(x=>x.manual));
  assert.equal(first.manual.verifiedAt,c.now);
  writeFileSync(join(c.dir,name),'changed',{mode:0o600});
  const fresh=await c.api();
  assert.equal(fresh.verification.passed,0);
  assert.equal(fresh.manual.verifiedAt,null);
  assert.equal(fresh.verification.newest,null);
});

test('an in-process timer fires only the saved plan and never resurrects a disabled schedule',async t=>{
  const {snapshotDashboard,snapshotCommand}=await import('../lib/snapshot-admin.mjs');
  const {setImmediate:yieldTurn}=await import('node:timers/promises');
  const c=await fixture(t,{enabled:false,keep:5});
  c.now=Date.parse('2026-12-21T17:57:00Z');
  t.mock.timers.enable({apis:['setTimeout']});
  c.start();
  const apply=body=>snapshotCommand(c.pool,master,'schedule',body,()=>{});
  const tick=ms=>{c.now+=ms;t.mock.timers.tick(ms)};
  const idle=async()=>{
    for(let i=0;i<5000;i++){
      const data=await snapshotDashboard(c.pool);
      if(!data.active)return data;
      await yieldTurn();
    }
    assert.fail('expected snapshot completion');
  };
  const initial=await idle();
  assert.equal(initial.count,1);
  let plan=await apply({...standard,minutes:1});
  tick(30000);
  plan=await apply({...plan,mode:'daily',at:'01:59'});
  tick(89999);
  assert.equal((await idle()).count,1);
  tick(1);
  const daily=await idle();
  assert.equal(daily.count,2);
  assert.equal(daily.lastSuccess,c.now);
  plan=await apply({...plan,mode:'interval'});
  tick(60000);
  const interval=await idle();
  assert.equal(interval.count,3);
  assert.equal(interval.lastSuccess,c.now);
  await apply({...plan,enabled:false});
  tick(86400000);
  assert.equal((await idle()).count,3);
  assert.equal((await idle()).nextAt,null);
  await c.stop();
  t.mock.timers.reset();
});

test('drill validates a quarantined restore without writing to live jobs and without exposing paths',async t=>{
  const c=await fixture(t),{pool,api}=c;
  const initial=await c.idle(),id=initial.items[0].id;
  assert.equal(initial.drill.enabled,false);
  const operator=pool.access.issue({id:'shift',role:'operator'},master).token;
  for(const path of ['/drill','/drill-policy']){
    await api(path,{},403,operator);
    await api(path,{id,file:'/tmp/restore'},400);
  }
  await api('/drill',{id:'a'.repeat(24)},404);
  await api('/drill',{id},202);
  const after=await c.idle();
  assert.equal(after.drill.items[0].stage,'ok');
  assert.equal(after.drill.last.createdAt,initial.items[0].createdAt);
  assert.equal(after.drill.items[0].replica,0);
  assert.match(pool.metrics(),/clawpool_rehearsal_last_failed 0/);
  assert.deepEqual(readdirSync(c.dir),c.files());
  await api('/drill',{id},429);
  const body={revision:0,enabled:true};
  await api('/drill-policy',body);
  await api('/drill-policy',body,409);
  await api('/backup',{},202);
  const both=await c.idle();
  assert.equal(both.drill.items.length,2);
  assert.equal(both.drill.items[0].stage,'ok');
  assert.equal(both.drill.items[0].source,both.manualId);
  assert.equal(both.last.ok,true);
  await c.stop(); c.start();assert.equal((await c.idle()).drill.enabled,true);
  assert.equal(pool.sql("SELECT count(*) n FROM events WHERE kind='灾备恢复'").get().n,0);
});
test('damaged snapshot is rejected and no plaintext remains',async t=>{
  const c=await fixture(t),id=(await c.idle()).items[0].id;
  const file=join(c.dir,c.files()[0]),bytes=readFileSync(file);
  bytes[bytes.length-1]^=1;
  writeFileSync(file,bytes);
  await c.api('/drill',{id},202);
  const report=await c.idle();
  assert.equal(report.drill.items[0].stage,'local');
  assert.equal(report.drill.last,null);
  assert.deepEqual(readdirSync(c.dir),c.files());
});
test('missing replica never silently downgrades to a successful local recovery',async t=>{
  const c=await fixture(t,{enabled:false});
  c.env.SNAPSHOT_REPLICA_DIR=join(c.home,'missing');
  c.start();
  const report=await c.idle();
  assert.equal(report.drill.enabled,true);
  assert.equal(report.drill.items[0].stage,'replica');
  assert.match(c.pool.metrics(),/clawpool_rehearsal_last_failed 1/);
  assert.equal(report.drill.last,null);
  assert.equal(report.last.ok,true);
  assert.equal(existsSync(c.env.SNAPSHOT_REPLICA_DIR),false);
});
