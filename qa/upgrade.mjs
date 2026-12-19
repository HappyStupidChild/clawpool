// Build prior release fixtures from reviewed Git objects. Never open operator data or environment files.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createPoolServer} from '../lib/http.mjs';

const versions={'rc.3':'c7f87df9dfe29dc9ab33a92286312277f5aeb8ec','rc.4':'acfdfb94d069d3ae9f0aa39776b0932555eafefa',
  'rc.5':'5f7f128b06a6e6407c291ca491d6c694392405fb','rc.6':'401a577a3ddf4435ce995b7a6bb0a24690e5afb8',
  'rc.7':'b383b26698215676f57d8ff9bc80e541e37f9824','rc.8':'24aac82b0d5743f626f8bedccc16e0e7d2af2ab9',
  'rc.9':'269613cf4811c47025ad870ea6f6b7386a644888'};
const healthy={pending:0,oldestAt:null,expired:0,blocked:false,fault:false};
const root=join(import.meta.dirname,'..');
const temp=join(root,'.local/tmp');
mkdirSync(temp,{recursive:true,mode:0o700});
for(const [label,previous] of Object.entries(versions))await upgrade(label,previous);

async function upgrade(label,previous){
  const tmp=mkdtempSync(join(temp,'upgrade-'));
  const key=()=>randomBytes(32).toString('base64url');
  const admin=key(),worker=key(),workers={mini:worker};
  const file=join(tmp,'pilot.db');
  const env={HOME:tmp,TMPDIR:tmp,PATH:process.env.PATH};
  const options={admin,workers,file,recoveryEnv:{}};
  const credentials={SNAPSHOT_DIR:join(tmp,'backups'),SNAPSHOT_KEEP:'2',SNAPSHOT_KEY:randomBytes(32).toString('hex')};
  const oldModule=f=>import(pathToFileURL(join(tmp,'lib',f)));
  const active=new Set();
  const outbox=label==='rc.8'||label==='rc.9',traced=label==='rc.7'||outbox;
  let offset=traced?-45000:0;
  const clock=()=>Date.now()+offset;
  async function connect(controller,db=file,instance='sample'){
    const {server,pool}=controller({...options,file:db,clock});
    active.add(server);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const origin='http://127.0.0.1:'+server.address().port+'/api/';
    async function api(path,body,token=admin,status=200){
      const r=await fetch(origin+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,
        'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(5000)});
      const data=await r.json();
      assert.equal(r.status,status,path+' '+r.status+' '+(data.error||''));
      return data;
    }
    const stop=()=>new Promise(resolve=>server.close(()=>{active.delete(server);resolve();}));
    const beat=delivery=>api('worker/heartbeat',{id:'mini',instance,delivery,mock:false,slots:4,agents:['writer'],tags:[],
      memory:14,cpu:19,running:[],machine:{ready:true,managed:true,gateway:true,fingerprint:'c'.repeat(64),
        checkedAt:clock(),agents:[{id:'writer'}],skills:[]}},worker);
    const claim=async id=>{
      const {job}=await api('worker/claim',{id:'mini',instance},worker);
      assert.equal(job?.id,id);
      assert.equal(job.agent,'writer');
      return job;
    };
    const finish=(job,result,status)=>api('worker/finish',{id:'mini',instance,jobId:job.id,
      lease:job.lease,output:'fixture',...result},worker,status);
    const fail=async token=>{
      const job=await api('jobs',{agent:'writer',prompt:'public text for test'},token,201);
      const claimed=await claim(job.id);
      await finish(claimed,{ok:false});
      return claimed;
    };
    const trace=id=>api('jobs/'+id+'/attempts');
    return {api,stop,beat,fail,pool,claim,finish,trace};
  }

  try{
    const archive=join(tmp,'controller.zip');
    execFileSync('git',['archive','--format=zip','--output='+archive,previous,'--','lib','web','package.json','integrations/openapi.json'],{cwd:root,env});
    execFileSync('unzip',['-q',archive,'-d',tmp],{env});
    const old=await oldModule('http.mjs');
    const {snapshot,recover}=await oldModule('snapshot.mjs');
    const pilot=await connect(old.createPoolServer);
    await pilot.beat(outbox?healthy:undefined);
    const issue=async id=>(await pilot.api('users',{id,role:'operator'},admin,201)).token;
    const alice=await issue('alice'),bob=await issue('bob');
    if(outbox){
      const ticket=(await pilot.api('invitations',{ids:['pending-mac']},admin,201)).invitations[0];
      await pilot.api('enroll',ticket,admin);
    }
    const prior=await pilot.fail(alice),retained=prior.id;
    const revoked=(await pilot.fail(bob)).id;
    await pilot.api('users/bob/revoke',{});
    await pilot.api('nodes/mini/agents/writer',{roles:['office'],limit:1,paused:false});
    const app=await pilot.api('apps',{id:'briefs',name:'Reports',capabilities:[{
      id:'news',description:'write a brief',agent:'office',byRole:true,nodes:['mini'],approval:true
    }]},admin,201);
    const pending=await pilot.api('v1/jobs',{prompt:'sample',requestId:'one',capability:'news'},app.token,201);
    const original=['rc.5','rc.6','rc.7','rc.8','rc.9'].includes(label)?await pilot.api('templates',{name:'上期',prompt:'上期纪要'},alice,201):null;
    // RC7 kept traces and normal receipts, but no lease proofs for late reports.
    let lost;
    if(traced){
      const oldJob=await pilot.api('jobs',{agent:'writer',prompt:'legacy expired'},alice,201);
      lost=await pilot.claim(oldJob.id);
      offset+=45000;
      pilot.pool.expire();
      assert.equal((await pilot.trace(lost.id)).runs[0].outcome,'uncertain');
      await pilot.api('jobs/'+lost.id+'/resolve',{expectedAttempt:1,note:'fixture verified separately'});
      await pilot.beat(outbox?healthy:undefined);
    }
    const legacy=await pilot.api('jobs',{agent:'office',byRole:true,prompt:'before upgrade'},alice,201);
    const inFlight=await pilot.claim(legacy.id);
    const previousRuns=new Map();
    if(traced)for(const id of [legacy.id,retained,revoked,lost.id])previousRuns.set(id,(await pilot.trace(id)).runs);
    if(outbox)assert.deepEqual((await pilot.api('state')).nodes[0].delivery,healthy);
    const before=(await pilot.api('audit')).length;
    const backup=await snapshot(pilot.pool.db,credentials);
    await pilot.stop();

    const current=await connect(createPoolServer);
    if(outbox)assert.deepEqual((await current.api('state')).nodes[0].delivery,healthy);
    await current.beat(outbox?healthy:undefined);
    const state=await current.api('state');
    assert.equal(state.nodes[0].freeSlots,0);
    assert.deepEqual(state.nodes[0].delivery,outbox?healthy:undefined);
    assert.deepEqual(state.registeredNodes,outbox?['mini','pending-mac']:['mini']);
    if(outbox){
      const pendingNode=state.enrollments.find(n=>n.id==='pending-mac');
      assert.ok(pendingNode.claimed && pendingNode.registrationId);
    }
    const preflight=await current.api('readiness?requireTrials=1');
    assert.equal(preflight.automaticPass,false);
    assert.equal(preflight.nodes[0].workerVersion,null);
    assert.ok(preflight.nodes[0].issues.some(s=>s.includes('Worker')));
    assert.deepEqual((await current.api('trials')).items,[]);
    assert.deepEqual((await current.api('schedules?scope=all')).items,[]);
    assert.deepEqual((await current.api('schedules',null,alice)).items,[]);
    assert.deepEqual(state.attention.late,{total:0,latestAt:null});
    // Preserve actual trace rows where available. Counters alone cannot reconstruct them.
    for(const [id,status] of [[legacy.id,'running'],[retained,'failed'],[revoked,'failed']]){
      const history=await current.trace(id);
      assert.deepEqual(history,{now:history.now,id,status,attempts:1,missing:traced?0:1,nextBefore:null,runs:previousRuns.get(id)??[]});
    }
    if(traced){
      assert.deepEqual(await current.finish(prior,{ok:false}),{ok:true,duplicate:true});
      await current.finish(prior,{ok:true},409);
      assert.equal((await current.beat(healthy)).deliveryProtocol,1);
      if(!outbox)await current.finish(lost,{ok:true,durable:true},409);
      assert.deepEqual((await current.trace(lost.id)).runs,previousRuns.get(lost.id));
      assert.deepEqual((await current.api('jobs/late')).items,[]);
    }
    await current.finish(inFlight,{ok:true,usage:{total:17}});
    const finished=await current.trace(legacy.id);
    assert.equal(finished.status,'succeeded');
    assert.equal(finished.missing,traced?0:1);
    if(traced){
      const originalRun=previousRuns.get(legacy.id)[0];
      assert.equal(originalRun.outcome,'running');
      assert.deepEqual(finished.runs,[{...originalRun,endedAt:finished.runs[0].endedAt,outcome:'succeeded',tokens:17}]);
      assert.ok(finished.runs[0].endedAt>=originalRun.startedAt);
    }else assert.deepEqual(finished.runs,[]);
    assert.equal((await current.api('state')).nodes[0].freeSlots,1);
    assert.equal(state.appApprovalCount,1);
    assert.equal((await current.api('v1/jobs/'+pending.id,null,app.token)).status,'pending');
    assert.equal((await current.api('audit/history')).rows.length,before);
    if(outbox){
      const pendingNode=state.enrollments.find(n=>n.id==='pending-mac');
      assert.equal(preflight.nodes.find(n=>n.id==='pending-mac').trialReady,false);
      await current.api('nodes/pending-mac/withdraw',{confirm:pendingNode.id,registrationId:pendingNode.registrationId});
      assert.deepEqual((await current.api('state')).registeredNodes,['mini']);
    }
    assert.equal((await current.api('state',null,alice)).user.id,'alice');
    await current.api('state',null,bob,401);
    await current.api('jobs/'+revoked+'/retry',{expectedAttempt:1},admin,409);
    await current.api('jobs/'+retained+'/retry',{expectedAttempt:1},alice);
    assert.equal((await current.api('jobs?q=public',null,alice)).jobs.length,2);
    assert.deepEqual(await current.api('templates',null,alice),original?[original]:[]);
    assert.deepEqual(await current.api('blueprints'),{plans:[],changes:[]});
    const plan=await current.api('blueprints',{name:'通用岗',roles:['office'],limit:1,skills:[]},admin,201);
    const path='blueprints/'+plan.id;
    const {node,agent,version}= (await current.api(path)).targets[0];
    const batch=await current.api(path+'/apply',{targets:[{node,agent,version}]});
    assert.equal(batch.changed,1);
    const template=await current.api('templates',{name:'简报',prompt:'请汇总公开信息'},alice,201);
    await current.stop();
    const restart=await connect(createPoolServer);
    assert.equal((await restart.api('jobs/'+retained)).status,'queued');
    assert.ok((await restart.api('jobs/'+revoked)).retryBlocked);
    assert.equal((await restart.api('templates/'+template.id,null,alice)).prompt,'请汇总公开信息');
    await restart.api('templates/'+template.id,null,admin,404);
    assert.equal((await restart.beat(healthy)).deliveryProtocol,1);
    assert.deepEqual((await restart.api('state')).nodes[0].delivery,healthy);
    assert.deepEqual((await restart.api('state')).blueprintSummary,{assigned:1,drift:0,unavailable:0});
    await restart.api(path+'/undo',{changeId:batch.changeId});
    assert.equal((await restart.api('state')).blueprintSummary.assigned,0);
    await restart.finish(await restart.claim(retained),{ok:true,usage:{total:13}});
    const resumed=await restart.trace(retained);
    assert.equal(resumed.attempts,2);
    assert.equal(resumed.missing,traced?0:1);
    assert.deepEqual(resumed.runs.slice(1),previousRuns.get(retained)??[]);
    assert.deepEqual(resumed.runs.slice(0,1).map(r=>[r.attempt,r.outcome,r.node,r.agent,r.tokens]),[[2,'succeeded','mini','writer',13]]);
    const fresh=await restart.api('jobs',{agent:'office',byRole:true,prompt:'after upgrade',
      maxAttempts:2,safeToReplay:true},alice,201);
    await restart.finish(await restart.claim(fresh.id),{uncertain:true});
    const recent=await restart.claim(fresh.id);
    await restart.finish(recent,{ok:true,durable:true});
    const history=await restart.trace(fresh.id);
    assert.equal(history.missing,0);
    assert.deepEqual(history.runs.map(r=>[r.attempt,r.outcome,r.agent,r.requeued]),[
      [2,'succeeded','writer',false],[1,'uncertain','writer',true]
    ]);
    await restart.stop();
    offset+=21000;
    const verified=await connect(createPoolServer,file,'replacement');
    assert.equal((await verified.beat(healthy)).deliveryProtocol,1);
    assert.deepEqual(await verified.finish(recent,{ok:true,durable:true}),{ok:true,duplicate:true});
    await verified.finish(recent,{ok:false,durable:true},409);
    assert.deepEqual((await verified.trace(retained)).runs,resumed.runs);
    assert.deepEqual((await verified.trace(fresh.id)).runs,history.runs);
    const affected=await verified.api('nodes/impact',null,alice);
    assert.deepEqual(affected.items.map(n=>[n.id,n.counts.replayed]),[['mini',1]]);
    const succeeded=await verified.api('nodes/mini/impact?group=succeeded',null,alice);
    assert.deepEqual(succeeded.jobs.map(j=>j.id).sort(),[legacy.id,retained,fresh.id].sort());
    const replayed=await verified.api('nodes/mini/impact?group=replayed');
    assert.deepEqual(replayed.jobs.map(j=>[j.id,j.attempt,j.agent]),[[fresh.id,1,'writer']]);
    const held=await verified.api('jobs',{agent:'writer',prompt:'new expiry'},alice,201);
    const delayed=await verified.claim(held.id);
    offset+=45000;
    verified.pool.expire();
    await verified.beat(healthy);
    const reply={ok:true,durable:true,usage:{total:5},output:'late fixture only'};
    assert.deepEqual(await verified.finish(delayed,reply),{ok:true,late:true});
    assert.deepEqual(await verified.finish(delayed,reply),{ok:true,duplicate:true});
    const recentHistory=await verified.trace(held.id),entry=recentHistory.runs[0];
    assert.equal(recentHistory.status,'review');
    assert.equal(entry.outcome,'uncertain');
    assert.deepEqual(entry.late,{receivedAt:entry.late.receivedAt,outcome:'succeeded',tokens:5});
    const late=await verified.api('jobs/late',null,alice);
    assert.deepEqual(late.items,[{id:held.id,attempt:1,node:'mini',agent:'writer',receivedAt:entry.late.receivedAt,
      outcome:'succeeded',status:'review'}]);
    assert.deepEqual((await verified.api('state')).attention.late,{total:1,latestAt:entry.late.receivedAt});
    assert.equal((await verified.api('jobs/'+held.id+'/attempts/1/late')).output,reply.output);
    if(outbox){
      // The original RC8 lease proof survives both the upgrade and restart.
      assert.deepEqual(await verified.finish(lost,{ok:true,durable:true}),{ok:true,late:true});
      assert.deepEqual(await verified.finish(lost,{ok:true,durable:true}),{ok:true,duplicate:true});
      assert.equal((await verified.trace(lost.id)).status,'cancelled');
      assert.equal((await verified.api('jobs/late')).items.length,2);
    }
    await verified.stop();
    console.log('PASS '+label+' upgrade and restart preserve audit, access, policies, approvals, templates, blueprints, retry guards, trace history, device impact, old and durable receipts and late evidence');

    const restored=await recover(backup,join(tmp,'restored'),credentials);
    const incident=await connect(createPoolServer,restored.output);
    await incident.api('state',null,alice,401);
    assert.deepEqual((await incident.api('schedules?scope=all')).items,[]);
    await incident.api('v1/capabilities',null,app.token,401);
    assert.equal((await incident.api('jobs/'+pending.id)).status,'cancelled');
    const interrupted=await incident.trace(legacy.id);
    assert.equal(interrupted.status,'review');
    assert.equal(interrupted.missing,traced?0:1);
    if(traced){
      assert.deepEqual(interrupted.runs,[{...previousRuns.get(legacy.id)[0],endedAt:interrupted.runs[0].endedAt,outcome:'uncertain'}]);
      assert.ok(Number.isSafeInteger(interrupted.runs[0].endedAt)&&interrupted.runs[0].endedAt>=interrupted.runs[0].startedAt);
    }else assert.deepEqual(interrupted.runs,[]);
    await incident.beat(healthy);
    await incident.finish(inFlight,{ok:true,durable:true},409);
    if(outbox)await incident.finish(lost,{ok:true,durable:true},409);
    assert.deepEqual((await incident.api('jobs/late')).items,[]);
    const review=await incident.api('nodes/mini/impact?group=review');
    assert.deepEqual(review.jobs.map(j=>j.id),[legacy.id]);
    assert.match((await incident.api('jobs/'+retained)).retryBlocked,/灾备/);
    await incident.api('jobs/'+retained+'/retry',{expectedAttempt:1},admin,409);
    assert.ok((await incident.api('state')).nodes.every(n=>n.paused));
    assert.equal(incident.pool.sql('PRAGMA integrity_check').get().integrity_check,'ok');
    await incident.stop();
    console.log('PASS '+label+' encrypted recovery revokes credentials, quarantines legacy work and passes SQLite integrity check');
  }finally{
    for(const server of active)await new Promise(resolve=>server.close(resolve));
    rmSync(tmp,{recursive:true,force:true,maxRetries:3});
  }
}
