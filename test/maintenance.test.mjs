import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

const token=()=>randomBytes(32).toString('hex');
const healthy={pending:0,oldestAt:null,blocked:false,expired:0,fault:false};
const read='nodes/maintenance/preview',write='nodes/maintenance/confirm-pause';
async function fixture(t,ids=['mini','other']){
  let now=1767225600000;
  const admin=token(),workers=Object.fromEntries(ids.map(id=>[id,token()]));
  const {pool,server,fleet}=createPoolServer({admin,workers,clock:()=>now,recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const post=async(path,body,status=200,key=admin)=>{
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      method:'POST',body:JSON.stringify(body),headers:{authorization:'Bearer '+key,'content-type':'application/json'}
    });
    const data=await res.json();
    if(status===null)return res.status;
    assert.equal(res.status,status,data.error);
    assert.equal(res.headers.get('cache-control'),'no-store');
    return data;
  };
  const report=id=>({id,instance:'sample-instance',agents:['main','office'],tags:[],mock:false,cpu:20,
    slots:2,memory:12,running:[],delivery:healthy,machine:{ready:true,gateway:true,managed:true,checkedAt:now,
      fingerprint:ids.indexOf(id).toString(16).padStart(64,'a'),hostname:'hidden-host',error:'hidden-error',
      agents:[{id:'main'},{id:'office'}],skills:[]}});
  for(const id of ids)fleet.heartbeat(report(id));
  const beat=(id,extra={},status=200)=>post('worker/heartbeat',{...report(id),...extra},status,workers[id]);
  const inspect=(selected=ids,key)=>post(read,{ids:selected},200,key);
  const confirm=({ids,confirmation},status,key)=>post(write,{ids,confirmation,confirm:true},status,key);
  const member=role=>pool.access.issue({id:'test-'+role,role,agents:['main'],department:'office'},master).token;
  const paused=()=>pool.nodes().filter(n=>n.paused).map(n=>n.id);
  const audits=()=>pool.sql('SELECT actor,action,target FROM audits ORDER BY seq').all().map(r=>({...r}));
  return {pool,fleet,post,member,beat,inspect,confirm,paused,audits,advance:ms=>{now+=ms;}};
}

test('maintenance endpoints accept only explicit staff input and never shadow a device named maintenance',async t=>{
  const ids=['maintenance','mini'];
  const {member,post,paused,inspect,confirm,audits,pool}=await fixture(t,ids);
  const op=member('operator'),denied=[member('employee'),member('viewer')];
  for(const path of [read,write]){
    for(const key of denied)await post(path,{ids},403,key);
    await post(path,{ids},401,token());
    await post(path+'?x=1',{ids},400);
  }
  for(const body of [{},{ids:null},{ids:[]},{ids:['mini','mini']},{ids:['mini',false]},
    {ids:Array.from({length:51},(_,i)=>'n'+i)},{ids,prompt:'hidden'},{ids,confirm:true}]){
    await post(read,body,400);
  }
  await post(read,{ids:['missing']},404);
  const count=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=count();
  const checked=await inspect(ids,op);
  assert.equal(count(),before);
  assert.equal(checked.summary.paused,0);
  assert.match(checked.confirmation,/^[a-f0-9]{64}$/);
  const request={ids,confirmation:checked.confirmation};
  for(const invalid of [{ids,confirm:true},request,{...request,confirm:'true'},{...request,confirm:true,action:'resume'}])
    await post(write,invalid,400,op);
  await confirm(checked,409);
  await confirm({...checked,ids:['mini']},409,op);
  assert.deepEqual(paused(),[]);
  assert.deepEqual(audits(),[]);
  await post('nodes/maintenance/pause',{});
  assert.deepEqual(paused(),['maintenance']);
  await confirm(checked,409,op);
  await post('nodes/maintenance/resume',{});
  await confirm(checked,409,op);
  const next=await inspect(ids,op);
  assert.deepEqual(await confirm({...next,ids:ids.toReversed()},200,op),{changed:2,unchanged:0});
  await confirm(next,409,op);
  assert.deepEqual(audits().slice(-2),ids.map(target=>({actor:'test-operator',action:'nodes/'+target+'/pause',target})));
});

test('a batch needs a fresh proof per device, retains earlier pauses and never interrupts or launches a command',async t=>{
  const {pool,post,paused,inspect,confirm,beat,audits}=await fixture(t);
  const first=pool.create({agent:'office',pin:'mini',prompt:'private-prompt'}).id;
  const {job}=pool.claim('mini');
  const held=pool.create({agent:'main',pin:'mini',prompt:'private-prompt'}).id;
  await post('nodes/intake',{ids:['other'],paused:true});
  await beat('other');
  const plan=await inspect();
  assert.deepEqual(plan.summary,{total:2,paused:1,drained:1,running:1,review:0,pending:0});
  assert.equal(plan.impact.items[0].id,held);
  for(const hidden of ['private-prompt',job.lease,'sample-instance','hidden-host','hidden-error','a'.repeat(63),first])
    assert.equal(JSON.stringify(plan).includes(hidden),false);
  assert.deepEqual(await confirm(plan),{changed:1,unchanged:1});
  assert.equal(pool.get(first).status,'running');
  assert.equal(pool.claim('mini').job,null);
  assert.equal((await inspect()).nodes[0].phase,'running');
  assert.equal((await inspect()).nodes[0].workerRunning,null);
  await beat('mini',{running:[{id:first,lease:job.lease}]});
  pool.finish({jobId:first,lease:job.lease,id:'mini',ok:true,output:'ok'});
  let status=await inspect();
  assert.equal(status.summary.running,0);
  assert.equal(status.nodes[0].workerRunning,1);
  assert.equal(status.nodes[0].phase,'running');
  await beat('mini',{delivery:{...healthy,pending:1,oldestAt:pool.clock()}});
  status=await inspect();
  assert.equal(status.summary.pending,1);
  assert.equal(status.nodes[0].phase,'delivery');
  assert.equal(status.confirmation,null);
  await beat('mini');
  assert.equal((await inspect()).summary.drained,2);
  assert.deepEqual(paused(),['mini','other']);
  assert.equal(audits().length,2);
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,0);
  assert.equal(pool.get(held).status,'queued');
  await post('nodes/mini/resume',{});
  assert.equal(pool.claim('mini').job.id,held);
});

test('receipt validity tracks transactions, same-clock intake, unknown deliveries, Worker-only work and clock rollback',async t=>{
  const {pool,inspect,confirm,beat,advance,post}=await fixture(t,['mini']);
  const status=async()=> (await inspect()).nodes[0];
  await confirm(await inspect());
  assert.equal((await status()).phase,'waiting');
  await beat('mini',{receipt:{id:'not-real',ok:true}},409);
  assert.equal((await status()).phase,'waiting');
  await beat('mini',{delivery:undefined});
  assert.equal((await status()).phase,'unknown');
  for(const signal of ['blocked','fault']){
    await beat('mini',{delivery:{...healthy,[signal]:true}});
    assert.equal((await status()).phase,'delivery');
  }
  await beat('mini',{running:[{id:'former',lease:'former-lease'}]});
  assert.equal((await status()).phase,'running');
  await beat('mini');
  assert.equal((await status()).phase,'drained');
  assert.throws(()=>pool.transaction(()=>{pool.action('mini','resume');throw Error('test rollback');}),/test rollback/);
  assert.equal((await status()).phase,'drained');
  await post('nodes/mini/resume',{});
  await post('nodes/intake',{ids:['mini'],paused:true});
  assert.equal((await status()).phase,'waiting');
  await beat('mini');
  advance(-1);
  assert.equal((await status()).phase,'offline');
  assert.equal(pool.nodes()[0].online,false);
  advance(20002);
  const n=await status();
  assert.equal(n.phase,'offline');
  assert.equal(n.workerRunning,null);
  assert.equal(n.pending,null);
  await beat('mini',{instance:'fresh-worker'});
  assert.equal((await status()).phase,'drained');
  assert.equal(pool.sql("SELECT count(*) n FROM main.sqlite_schema WHERE name LIKE 'maintenance_%'").get().n,0);
});

test('equally sized substitutions, stale alternatives and competing confirmations cannot pause an unchecked selection',async t=>{
  const {pool,inspect,confirm,paused,audits,beat}=await fixture(t,['mini','other','third']);
  const job=()=>pool.create({agent:'main',prompt:'private'}).id;
  const first=job();
  const plan=()=>inspect(['mini']);
  const initial=await plan();
  assert.equal(initial.impact.summary.covered,1);
  pool.action(first,'cancel');
  job();
  const replaced=await plan();
  assert.deepEqual(initial.impact.summary,replaced.impact.summary);
  await confirm(initial,409);
  pool.action('other','pause');
  const onlyThird=await plan();
  await confirm(replaced,409);
  pool.action('other','resume');
  pool.action('third','pause');
  assert.deepEqual((await plan()).impact.summary,onlyThird.impact.summary);
  await confirm(onlyThird,409);
  assert.deepEqual(audits(),[]);
  assert.deepEqual(paused(),['third']);
  const ready=await plan();
  await beat('mini',{cpu:52});
  const results=await Promise.all([confirm(ready,null),confirm(ready,null)]);
  assert.deepEqual(results.sort(),[200,409]);
  assert.deepEqual(paused(),['mini','third']);
  assert.equal(audits().length,1);
});

test('review work, competing operations and the post-restart guard block a clean drain',async t=>{
  const {pool,fleet,inspect,confirm,beat,advance,paused}=await fixture(t,['mini']);
  const plan=await inspect();
  const {ids:[id]}=fleet.submit({nodes:['mini'],kind:'probe'},master);
  assert.equal((await inspect()).confirmation,null);
  await confirm(plan,409);
  assert.deepEqual(paused(),[]);
  fleet.decide(id,'cancel',master);
  pool.create({agent:'main',prompt:'sample'});
  const {job}=pool.claim('mini');
  pool.finish({jobId:job.id,lease:job.lease,id:'mini',uncertain:true,output:'unknown'});
  await confirm(await inspect());
  await beat('mini');
  assert.equal((await inspect()).summary.review,1);
  assert.equal((await inspect()).nodes[0].phase,'review');
  pool.resolve(job.id,{expectedAttempt:1,note:'已人工核查'},'admin');
  const record=pool.sql(`INSERT INTO operations(id,node,kind,args,status,actor,createdAt,updatedAt)
    VALUES('power','mini','power.restart','{}','done','admin',?,?)`);
  record.run(pool.clock(),pool.clock());
  assert.equal((await inspect()).nodes[0].phase,'review');
  advance(180001);
  await beat('mini');
  assert.equal((await inspect()).summary.drained,1);
});

test('late failures roll back all selected devices, audit and prior Worker reports',async t=>{
  const {pool,inspect,confirm,paused,audits}=await fixture(t);
  const checked=await inspect();
  const audit=pool.access.audit.bind(pool.access);
  pool.access.audit=(user,action,target)=>{
    if(target==='other')throw Object.assign(Error('rejected'),{status:409});
    return audit(user,action,target);
  };
  await confirm(checked,409);
  assert.deepEqual(paused(),[]);
  assert.deepEqual(audits(),[]);
  assert.deepEqual(await inspect(),checked);
});

test('a full selection of 50 devices is rechecked without losing prior pauses or confusing idle and paused',async t=>{
  const ids=Array.from({length:50},(_,i)=>'mini-'+String(i).padStart(2,'0'));
  const {inspect,confirm,post,beat,paused,audits}=await fixture(t,ids);
  await post('nodes/intake',{ids:ids.slice(0,20),paused:true});
  await Promise.all(ids.slice(0,20).map(id=>beat(id)));
  const before=await inspect();
  assert.equal(before.summary.drained,20);
  assert.equal(before.summary.paused,20);
  assert.deepEqual(await confirm(before),{changed:30,unchanged:20});
  assert.equal((await inspect()).summary.drained,20);
  assert.deepEqual(paused(),ids);
  await Promise.all(ids.slice(20).map(id=>beat(id)));
  assert.equal((await inspect()).summary.drained,50);
  assert.equal(audits().length,50);
});

test('an idle report crossing the last claim cannot prove a later result was delivered',async t=>{
  const {pool,inspect,confirm,beat}=await fixture(t,['mini']);
  pool.create({agent:'main',prompt:'sample'});
  const {job}=pool.claim('mini');
  await confirm(await inspect());
  await beat('mini'); // The Worker had not seen the claim response when it sent this report.
  assert.equal((await inspect()).nodes[0].phase,'running');
  pool.finish({jobId:job.id,lease:job.lease,id:'mini',ok:true,output:'completed'});
  assert.equal((await inspect()).nodes[0].phase,'waiting');
  await beat('mini',{delivery:{...healthy,pending:1,oldestAt:pool.clock()}});
  assert.equal((await inspect()).nodes[0].phase,'delivery');
  await beat('mini');
  assert.equal((await inspect()).nodes[0].phase,'drained');
});
