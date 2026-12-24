// Exercise the real controller, isolated accounts and synthetic heartbeat values.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {quotaRanges,quotaText,storageDisk,diskCapacity,storageUsage} from '../lib/resource-policy.mjs';

const key=()=>randomBytes(32).toString('base64url');
const preference={slotWeight:60,cpuWeight:20,memoryWeight:20,preferenceMs:4500};
const dispatch={cpu:75,memory:81,retain:25,diskGB:25,...preference};
const storage={documentsMiB:1,artifactsMiB:1};
const policy='resource-policy';
const preview=policy+'/preview';
const form=(section,values,revision=0)=>({section,revision,values});
async function fixture(t,file=':memory:',admin=key()){
  let now=Date.now();
  const workers={a:key(),b:key()};
  const {pool,fleet,server}=createPoolServer({file,clock:()=>now,admin,workers,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const close=()=>server.listening?new Promise(resolve=>server.close(resolve)):undefined;
  t.after(close);
  const api=async(path,body,status=200,token=admin)=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      method:body?'POST':'GET',headers:{authorization:'Bearer '+token,'content-type':'application/json','idempotency-key':randomUUID()},
      body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(6000)});
    const result=await response.json();
    assert.equal(response.status,status,path+' '+(result.error||''));
    return result;
  };
  const mac=(id,cpu,memory)=>fleet.heartbeat({id,instance:'test',mock:false,acceptsAttachments:true,agents:['main'],slots:8,
    tags:[],cpu,memory,running:[],machine:{fingerprint:id.repeat(64),ready:true,gateway:true,diskFreeGB:20,
      agents:[{id:'main'}],skills:[],checkedAt:now}});
  return {api,pool,mac,fleet,admin,close,advance:ms=>{now+=ms;}};
}

test('policy edits are admin-only, separate, revision checked and durable. Preview is read-only',async t=>{
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true});
  const tmp=mkdtempSync(join(root,'policy-test-'));
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  const path=join(tmp,'pool.db');
  const {api,pool,admin,close}=await fixture(t,path);
  const edit=form('dispatch',dispatch);
  for(const role of ['viewer','operator','employee']){
    const token=pool.access.issue({id:'member-'+role,role,department:'support',agents:['main']},master).token;
    await api(policy,undefined,403,token);
    await api(preview,edit,403,token);
    await api(policy,edit,403,token);
  }
  await api(preview,undefined,405);
  await api(policy+'?section=dispatch',undefined,400);
  for(const bad of [{}, {...edit,actor:'other'},form('storage',{...storage,artifactsMiB:0}),form('dispatch',{...dispatch,cpu:0}),
    form('dispatch',{...dispatch,memory:101}),form('dispatch',{...dispatch,retain:100}),form('dispatch',{...dispatch,diskGB:1.1}),
    form('dispatch',{...dispatch,preferenceMs:20001}),form('dispatch',{...dispatch,slotWeight:61}),
    form('storage',{...storage,documentsMiB:'2'}),form('storage',{...storage,documentsMiB:Number.MAX_SAFE_INTEGER}),form('storage',{...storage,name:'extra'}),
    form('constructor',{}),{...edit,revision:null}]){
    await api(preview,bad,400);
    await api(policy,bad,400);
  }
  pool.db.exec('PRAGMA query_only=ON');
  try{
    await api(preview,edit);
    assert.equal((await api(policy)).dispatch.revision,0);
  }finally{pool.db.exec('PRAGMA query_only=OFF');}
  assert.equal((await api(policy,edit)).revision,1);
  await api(policy,edit,409);
  await api(preview,edit,409);
  await api(policy,form('storage',storage));
  assert.equal(pool.sql("SELECT count(*) n FROM audits WHERE action IN ('调整调度策略','调整存储配额')").get().n,2);
  await close();
  const again=await fixture(t,path,admin);
  const actual=await again.api(policy);
  assert.deepEqual(actual.dispatch.values,dispatch);
  assert.deepEqual(actual.storage.values,storage);
  assert.equal(actual.storage.actor,'admin');
  assert.deepEqual((await again.api(policy,form('dispatch',actual.dispatch.defaults,1))).values,
    {cpu:92,memory:88,retain:50,diskGB:10,...preference});
});

test('policy preview and real claims share layered capacity, alert thresholds and live slot math',async t=>{
  const {pool,api,mac,fleet}=await fixture(t);
  mac('a',75,20);mac('b',15,81);
  fleet.settings('a',{autoThrottle:true});
  const node=id=>pool.nodes().find(n=>n.id===id);
  for(let n=0;n<5;n++)await api('jobs',{pin:'a',agent:'main',prompt:'test'},201);
  assert.ok(pool.claim('a').job);
  assert.ok(pool.claim('a').job);
  const proposed=form('dispatch',dispatch);
  const {impact}=await api(preview,proposed);
  assert.deepEqual([impact.online,impact.auto,impact.changed,impact.pressure,impact.disk],[2,1,1,2,2]);
  assert.equal(impact.rows[0].next,2);
  assert.equal(node('a').slots,8);
  await api(policy,proposed);
  assert.ok(!pool.claim('a').job);
  assert.equal(node('a').active,2);
  const state=await api('state');
  assert.equal(state.nodes.find(n=>n.id==='b').slots,8);
  assert.ok(state.nodes.every(n=>n.pressure&&n.lowDisk));
  assert.ok(state.alerts.some(a=>a.message.includes('25 GiB')));
  assert.ok(state.alerts.some(a=>a.message==='设备资源紧张'));
  mac('a',74,20);
  assert.ok(pool.claim('a').job);
  fleet.policy({name:'*',autoThrottle:true,maxSlots:3},'admin');
  assert.equal(node('b').slots,1);
  assert.equal(node('a').slots,3);
  const updated=await api(preview,form('dispatch',{...dispatch,retain:80},1));
  assert.equal(updated.impact.rows.find(n=>n.id==='b').next,2);
});

test('document quotas are per owner, show remaining headroom and preserve existing files when lowered',async t=>{
  const {pool,api}=await fixture(t);
  const r=pool.access.upload(master,{kind:'file',name:'private.xlsx',data:Buffer.alloc(1048577).toString('base64')});
  const proposal=form('storage',storage);
  const report=await api(preview,proposal);
  assert.equal(report.impact.documentFull,1);
  assert.doesNotMatch(JSON.stringify(report),/private/);
  await api(policy,proposal);
  const tiny={kind:'file',name:'input.txt',data:'YQ=='};
  await api('files',tiny,413);
  const em=pool.access.issue({id:'em',role:'employee',department:'dev',agents:['main']},master).token;
  await api('files',tiny,201,em);
  assert.deepEqual((await api('files/search',{})).usage,{used:1048577,limit:1048576,count:1},'staff search should count own usage only');
  assert.deepEqual((await api('files/search',{},200,em)).usage,{used:1,limit:1048576,count:1});
  assert.equal(pool.access.read(master,r.id).size,1048577);
  pool.access.remove(master,r.id);
  await api('files',tiny,201);
});

test('output quotas count reservations and successful uploads, including retries, until owner removes files',async t=>{
  const {api,mac,pool}=await fixture(t);
  mac('a',0,0);
  const task={agent:'main',pin:'a',prompt:'test',handoff:{publish:'report.md'}};
  await api(policy,form('storage',storage));
  const first=await api('jobs',task,201);
  const report=await api(policy);
  assert.equal(report.storage.impact.reserved,1048576);
  assert.equal(report.storage.impact.artifactFull,1);
  await api('jobs',task,422);
  const finish=(ok,artifact)=>{
    const {job}=pool.claim('a',[],true);
    pool.finish({id:'a',jobId:job.id,lease:job.lease,output:'done',ok,artifact});
  };
  finish(false);
  const second=await api('jobs',task,201);
  const retry='jobs/'+first.id+'/retry';
  await api(retry,{},422);
  finish(true,{name:'report.md',data:'YQ=='});
  assert.deepEqual(storageUsage(pool,'admin').artifacts,{count:1,used:1,limit:1048576,reserved:0});
  await api(retry,{},422);
  await api('jobs/'+second.id+'/artifact/delete',{confirmId:second.id});
  await api(retry,{});
  assert.equal(storageUsage(pool,'admin').artifacts.reserved,1048576);
});

test('load scores and the configured preference window agree across dispatch, queue and real acquisition',async t=>{
  const {api,pool,mac,advance}=await fixture(t);
  mac('a',80,20);mac('b',20,60);
  const input={agent:'main',prompt:'work'};
  const weighted={...dispatch,slotWeight:0,cpuWeight:0,memoryWeight:100,preferenceMs:11000};
  const prefer=result=>result.options.filter(row=>row.preferred).map(row=>row.id);
  const route=async()=>prefer(await api('dispatch/preview',{agent:'main'}));
  const queue=async id=>prefer(await api('queue/'+id+'/inspection'));
  const legacy=async id=>prefer(await api('jobs/'+id+'/diagnostics'));
  const {id}=await api('jobs',input,201);
  assert.deepEqual(await route(),['b']);
  await api(policy,form('dispatch',weighted));
  assert.deepEqual(await route(),['a']);
  assert.deepEqual(await queue(id),['a']);
  assert.deepEqual(await legacy(id),['a']);
  advance(10999);
  assert.equal(pool.claim('b').job,null);
  assert.deepEqual(await queue(id),['a']);
  advance(1);
  assert.deepEqual(await queue(id),[]);
  assert.deepEqual(await legacy(id),[]);
  assert.equal(pool.claim('b').job.id,id);
  await api(policy,form('dispatch',{...weighted,preferenceMs:0},1));
  const next=await api('jobs',input,201);
  assert.deepEqual(await route(),[]);
  assert.deepEqual(await queue(next.id),[]);
  assert.equal(pool.claim('b').job.id,next.id);
});

test('quota disk follows the database volume and never double-counts reserved bytes',async t=>{
  const {pool}=await fixture(t);
  assert.equal(diskCapacity(pool.db,0),null);
  const dir=mkdtempSync(join(import.meta.dirname,'../.local/tmp/storage-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {pool:live,api}=await fixture(t,join(dir,'data.db'));
  let space=32n;
  const read=(path)=>{assert.ok(path.endsWith('/data.db'));return {bsize:4096n,blocks:100n,bavail:space};};
  assert.deepEqual(diskCapacity(live.db,4096,read),{total:409600,free:131072,allocatable:126976});
  space=0n;
  assert.equal(diskCapacity(live.db,4096,read).allocatable,0);
  assert.equal(diskCapacity(live.db,0,()=>{throw Error('unavailable')}),null);
  const status={checkedAt:Date.now(),stale:false,hostDisk:{free:2048,total:4096}};
  assert.equal(storageDisk(live.db,512,status).allocatable,1536);
  assert.equal(storageDisk(live.db,4096,status).allocatable,0);
  assert.equal(storageDisk(live.db,0,{...status,stale:true}).allocatable,null);
  assert.equal(storageDisk(live.db,0,{}).allocatable,null);
  const current=(await api(policy)).storage.disk;
  assert.ok(current.total>0&&current.free<=current.total&&current.allocatable===current.free);
});

test('live quota ranges replace the 10 GiB cap without forcing reductions or trusting a stale host',async t=>{
  const old={documentsMiB:1024,artifactsMiB:25000};
  assert.deepEqual(quotaRanges(old,{allocatable:18*1024**3+512}),{documentsMiB:[1,18432],artifactsMiB:[1,25000]});
  for(const disk of [null,{allocatable:null},{allocatable:0}])
    assert.deepEqual(quotaRanges(old,disk),{documentsMiB:[1,1024],artifactsMiB:[1,25000]});
  assert.equal(quotaText(1024),'1 GiB');
  assert.equal(quotaText(1536),'1.5 GiB');
  assert.equal(quotaText(1048576),'1 TiB');
  const dir=mkdtempSync(join(import.meta.dirname,'../.local/tmp/limit-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {pool,api}=await fixture(t,join(dir,'data.db'));
  const max=(await api(policy)).storage.ranges.documentsMiB[1];
  if(max>10240){
    const request=form('storage',{documentsMiB:10241,artifactsMiB:512});
    await api(preview,request);
    assert.equal((await api(policy,request)).values.documentsMiB,10241);
  }
  pool.ha=true;
  try{
    const report=pool.resourcePolicy.overview().storage;
    assert.ok(report.disk.haRemaining<2**31);
    assert.ok(report.ranges.artifactsMiB[1]<=2048);
  }finally{pool.ha=null;}
  pool.resourcePolicy.statusFile=join(dir,'absent');
  const current=(await api(policy)).storage;
  const edit=form('storage',{...current.values,documentsMiB:current.values.documentsMiB+1},current.revision);
  await api(preview,edit,409);
  await api(policy,edit,409);
  await api(policy,form('storage',storage,current.revision));
});
