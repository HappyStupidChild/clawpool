import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const task={agent:'main',prompt:'PRIVATE INPUT'};
const privateWords=/PRIVATE|lease|output|prompt|secret|instance|requestKey|fingerprint/;
async function fixture(t){
  let time=1799999999500;
  const admin=key(),workers={east:key(),west:key()};
  const {pool,server,fleet}=createPoolServer({admin,workers,clock:()=>time,recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const api=async(path,body,token=admin,status=200)=>{
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      redirect:'error',method:body?'POST':'GET',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:body?JSON.stringify(body):undefined});
    const data=await r.json();
    assert.equal(r.status,status,path+' '+(data.error??''));
    if(path.includes('impact')||path.endsWith('/attempts'))assert.doesNotMatch(JSON.stringify(data),privateWords);
    return data;
  };
  const member=async role=>(await api('users',{role,id:role,agents:['main'],department:'office'},admin,201)).token;
  const w=(id,verb,body={},status=200)=>api('worker/'+verb,{id,instance:'private-'+id,...body},workers[id],status);
  const beat=(id,overrides={},running=[])=>w(id,'heartbeat',{mock:false,agents:['main'],tags:[],cpu:34,memory:23,running,slots:4,
    machine:{fingerprint:(id==='east'?'a':'b').repeat(64),ready:true,gateway:true,agents:[{id:'main'}],skills:[],checkedAt:time,...overrides}});
  const claim=async(id='east',exclude)=>(await w(id,'claim',{exclude})).job;
  const finish=(j,body={},node='east',status=200)=>w(node,'finish',{lease:j.lease,jobId:j.id,output:'PRIVATE OUTPUT',...body},status);
  const view=(params='',id='east',token,status)=>api('nodes/'+id+'/impact'+params,undefined,token,status);
  await beat('east');
  return {api,pool,fleet,beat,member,finish,claim,view,w,advance:n=>time+=n};
}

test('a dropped finish reply is acknowledged once even after a new lease, without shifting cost to it',async t=>{
  const {api,pool,claim,finish,w,view}=await fixture(t);
  const {id}=pool.create({...task,maxAttempts:2,pin:'east'});
  const first=await claim();
  const failed={ok:false,usage:{input:3,output:4}};
  await finish(first,failed);
  assert.equal(await claim('east',[id]),null);
  const second=await claim();
  assert.equal(second.id,id);
  assert.deepEqual(await finish(first,{ok:false,usage:{output:4,input:3}}),{ok:true,duplicate:true});
  await finish(first,{...failed,output:'different'},'east',409);
  await finish(first,{ok:true},'east',409);
  assert.equal(pool.get(id).status,'running');
  assert.equal(pool.sql('SELECT count(*) n FROM usage_runs').get().n,1);
  await finish(second,{ok:true,usage:{total:10}});
  assert.equal((await finish(second,{ok:true,usage:{total:10}})).duplicate,true);
  assert.equal((await api('report'))[0].tokens,17);
  const traces=await api('jobs/'+id+'/attempts');
  assert.deepEqual(traces.runs.map(x=>[x.attempt,x.outcome,x.tokens]),[[2,'succeeded',10],[1,'failed',7]]);
  assert.equal((await view()).counts.succeeded,1);
  assert.equal((await view()).counts.failed,0);
  const renew=await w('east','heartbeat',{mock:false,agents:['main'],tags:[],cpu:1,memory:2,slots:4,running:[first].map(({id,lease})=>({id,lease})),
    machine:{fingerprint:'a'.repeat(64),ready:true,gateway:true,agents:[{id:'main'}],skills:[],checkedAt:pool.clock()}});
  assert.deepEqual(renew.invalidated,[{id,lease:first.lease}]);
});

test('inconclusive reports are reviewed unless replay was authorized, and retain distinct metering',async t=>{
  const {api,pool,claim,beat,finish,view}=await fixture(t);
  const {id}=pool.create({...task,maxAttempts:2});
  const a=await claim();
  await finish(a,{uncertain:true,ok:false},'east',400);
  const uncertain={uncertain:true,usage:{total:0}};
  await finish(a,uncertain);
  assert.equal((await finish(a,uncertain)).duplicate,true);
  assert.equal(pool.get(id).status,'review');
  assert.equal(await claim(),null);
  assert.equal((await view()).counts.review,1);
  assert.deepEqual((await api('report')).map(r=>[r.succeeded,r.failed,r.uncertain,r.tokens]),[[0,0,1,0]]);
  pool.resolve(id,{note:'checked test job',expectedAttempt:1},'admin');
  const retry=pool.create({...task,maxAttempts:2,safeToReplay:true});
  await finish(await claim(),{uncertain:true,usage:{total:2}});
  const waiting=await view();
  assert.equal(waiting.counts.queued,0,'an unpinned retry is not owned by the previous node');
  assert.equal(waiting.counts.review,0);
  assert.equal(waiting.counts.replayed,1);
  await beat('west');
  const j=await claim('west');
  assert.equal(j.id,retry.id);
  await finish(j,{ok:true,usage:{total:5}},'west');
  const rows=(await view('?group=replayed')).jobs;
  assert.deepEqual(rows.map(r=>[r.id,r.agent,r.attempt,r.status]),[[j.id,'main',1,'succeeded']]);
  assert.equal((await view('','west')).counts.succeeded,1);
  const state=await api('state');
  assert.equal(state.attention.impact.replayed,1);
  assert.deepEqual(state.evidence.tracedSuccesses,[{node:'west',agent:'main',updatedAt:pool.clock()}]);
  assert.deepEqual((await api('jobs/'+j.id+'/attempts')).runs.map(r=>[r.node,r.outcome,r.requeued]),
    [['west','succeeded',false],['east','uncertain',true]]);
});

test('full database, role routing, pinned queue, overdue leases, strict time windows and stable cursors',async t=>{
  const {api,pool,fleet,claim,finish,view,advance,beat}=await fixture(t);
  fleet.agentSettings('east','main',{roles:['writer'],paused:false,limit:3},'admin');
  const role={...task,agent:'writer',byRole:true,pin:'east'};
  pool.create(role);
  await finish(await claim(),{ok:false});
  const running=pool.create(role);
  await claim();
  const ids=Array.from({length:43},()=>pool.create(role).id).sort();
  for(let i=0;i<223;i++)pool.create(task);
  advance(20001);
  const state=await api('state');
  assert.ok(state.jobs.every(row=>!ids.includes(row.id)));
  assert.deepEqual(state.attention.impact,{nodes:1,review:0,replayed:0,queued:43,running:1});
  assert.deepEqual((await api('nodes/impact')).items[0].reasons,['offline']);
  const current=await view();
  assert.equal(current.jobs[0].id,running.id);
  assert.equal(current.jobs[0].assignedAgent,'main');
  const first=await view('?group=queued');
  assert.equal(first.jobs[0].assignedAgent,null);
  assert.equal(first.jobs[0].byRole,true);
  pool.action(first.jobs.at(-1).id,'cancel');
  const second=await view('?group=queued&after='+first.nextAfter);
  const last=await view('?group=queued&after='+second.nextAfter);
  assert.deepEqual([...first.jobs,...second.jobs,...last.jobs].map(j=>j.id),ids);
  assert.equal(last.nextAfter,null);
  advance(25000);
  await beat('east',{gateway:false});
  const reviewed=await view();
  assert.equal(reviewed.group,'review');
  assert.equal(reviewed.jobs[0].id,running.id);
  assert.deepEqual(reviewed.reasons,['gateway']);
  await beat('east');
  assert.deepEqual((await view()).reasons,[]);
  pool.action('east','pause');
  await beat('east',{checkedAt:pool.clock()-90000});
  assert.deepEqual((await view()).reasons,['stale','paused']);
  advance(86400000-45001);
  assert.equal((await view()).counts.failed,1);
  advance(1);
  assert.equal((await view()).counts.failed,0);
});

test('uncertain replays with equal timestamps have independent pages and a rolling 24h window',async t=>{
  const {pool,view,api,advance}=await fixture(t);
  const ids=[];
  for(let i=0;i<14;i++){
    ids.push(pool.create({...task,maxAttempts:3,safeToReplay:true,pin:'east'}).id);
    for(let n=0;n<3;n++){
      const {job}=pool.claim('east');
      pool.finish({id:'east',jobId:job.id,lease:job.lease,...(n===2?{ok:true}:{uncertain:true}),output:''});
    }
  }
  const first=await view('?group=replayed');
  const last=await view('?group=replayed&after='+first.nextAfter);
  assert.equal(first.jobs.length,20);
  assert.equal(last.jobs.length,8);
  assert.equal(new Set([...first.jobs,...last.jobs].map(j=>j.id+j.attempt)).size,28);
  assert.equal((await api('nodes/impact')).items.length,1);
  advance(86400001);
  assert.deepEqual((await api('nodes/impact')).items,[]);
  assert.equal((await view()).counts.replayed,0);
});

test('staff-only metadata endpoints reject invalid paging and hide the aggregate from non-staff',async t=>{
  const {pool,api,member,view}=await fixture(t);
  const {id}=pool.create({...task,pin:'east'});
  const run='jobs/'+id+'/attempts';
  for(const role of ['viewer','employee']){
    const token=await member(role);
    for(const route of [run,'nodes/impact','nodes/east/impact'])await api(route,undefined,token,403);
    assert.equal((await api('state',undefined,token)).attention,undefined);
  }
  const op=await member('operator');
  assert.equal((await api(run,undefined,op)).id,id);
  assert.equal((await view('','east',op)).counts.queued,1);
  await api('nodes/impact?after=1',undefined,op,400);
  await api('jobs/missing/attempts',undefined,op,404);
  await view('','none',op,404);
  for(const query of ['?group=','?group=failed&group=failed','?group=unknown','?after=0.a','?group=queued&after=0.a.1',
    '?group=replayed&after=1.a','?group=running&after=abc','?after=1.a&group=running&after=2.b','?limit=1']){
    await view(query,'east',op,400);
  }
});


test('loopback Worker recovers a lost commit acknowledgement across a controller restart',async t=>{
  const {startWorker}=await import('../lib/worker.mjs');
  const {mkdtempSync,mkdirSync,rmSync}=await import('node:fs');
  const {join}=await import('node:path');
  const {setTimeout:sleep}=await import('node:timers/promises');
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true});
  const dir=mkdtempSync(join(tmp,'delivery-'));
  const options={demo:true,file:join(dir,'test.db'),admin:key(),workers:{mini:key()},recoveryEnv:{}};
  let controller=createPoolServer(options),worker;
  const logs=[];
  t.after(async()=>{
    await worker?.stop();
    if(controller.server.listening)await new Promise(resolve=>controller.server.close(resolve));
    rmSync(dir,{force:true,recursive:true});
  });
  const first=controller.server;
  const job=controller.pool.create({...task,pin:'mini',maxAttempts:2,safeToReplay:true});
  let lost=false,reply;
  first.prependListener('request',(req,res)=>{
    if(req.url!=='/api/worker/finish')return;
    // Simulate losing the socket after the transaction committed and before
    // the Worker received the successful acknowledgement.
    res.end=()=>{res.destroy();lost=true;return res;};
  });
  first.listen(0,'127.0.0.1');
  await once(first,'listening');
  const port=first.address().port;
  worker=startWorker({id:'mini',url:'http://127.0.0.1:'+port,token:options.workers.mini,agents:['main'],
    mock:true,mockDelayMs:5,intervalMs:50,heartbeatMs:125,log:m=>logs.push(m)});
  for(let n=0;n<200&&!lost;n++)await sleep(20);
  assert.ok(lost);
  assert.equal(controller.pool.get(job.id).status,'succeeded');
  await new Promise(resolve=>first.close(resolve));
  controller=createPoolServer(options);
  const {server,pool}=controller;
  server.prependListener('request',(req,res)=>{
    if(req.url!=='/api/worker/finish')return;
    const end=res.end;
    res.end=function(data,...args){reply=JSON.parse(data);return end.call(this,data,...args);};
  });
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  for(let n=0;n<250&&!reply;n++)await sleep(20);
  assert.deepEqual(reply,{ok:true,duplicate:true});
  await worker.stop();worker=null;
  assert.equal(pool.get(job.id).attempts,1);
  for(const table of ['usage_runs','job_attempts','finish_receipts'])assert.equal(pool.sql('SELECT count(*) n FROM '+table).get().n,1);
  assert.equal(pool.sql("SELECT count(*) n FROM events WHERE kind='任务完成'").get().n,1);
  assert.doesNotMatch(logs.join('\n'),/回传未确认|PRIVATE/);
});
