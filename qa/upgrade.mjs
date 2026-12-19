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
  'rc.5':'5f7f128b06a6e6407c291ca491d6c694392405fb','rc.6':'401a577a3ddf4435ce995b7a6bb0a24690e5afb8'};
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
  async function connect(controller,db=file){
    const {server,pool}=controller({...options,file:db});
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
    const beat=()=>api('worker/heartbeat',{id:'mini',instance:'sample',mock:false,slots:4,agents:['writer'],tags:[],
      memory:14,cpu:19,running:[],machine:{ready:true,managed:true,gateway:true,fingerprint:'c'.repeat(64),
        checkedAt:Date.now(),agents:[{id:'writer'}],skills:[]}},worker);
    const claim=async id=>{
      const {job}=await api('worker/claim',{id:'mini',instance:'sample'},worker);
      assert.equal(job?.id,id);
      assert.equal(job.agent,'writer');
      return job;
    };
    const finish=(job,result)=>api('worker/finish',{id:'mini',instance:'sample',jobId:job.id,
      lease:job.lease,output:'fixture',...result},worker);
    const fail=async token=>{
      const job=await api('jobs',{agent:'writer',prompt:'public text for test'},token,201);
      await finish(await claim(job.id),{ok:false});
      return job.id;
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
    await pilot.beat();
    const issue=async id=>(await pilot.api('users',{id,role:'operator'},admin,201)).token;
    const alice=await issue('alice'),bob=await issue('bob');
    const retained=await pilot.fail(alice);
    const revoked=await pilot.fail(bob);
    await pilot.api('users/bob/revoke',{});
    await pilot.api('nodes/mini/agents/writer',{roles:['office'],limit:1,paused:false});
    const app=await pilot.api('apps',{id:'briefs',name:'Reports',capabilities:[{
      id:'news',description:'write a brief',agent:'office',byRole:true,nodes:['mini'],approval:true
    }]},admin,201);
    const pending=await pilot.api('v1/jobs',{prompt:'sample',requestId:'one',capability:'news'},app.token,201);
    const original=['rc.5','rc.6'].includes(label)?await pilot.api('templates',{name:'上期',prompt:'上期纪要'},alice,201):null;
    const legacy=await pilot.api('jobs',{agent:'office',byRole:true,prompt:'before upgrade'},alice,201);
    const inFlight=await pilot.claim(legacy.id);
    const before=(await pilot.api('audit')).length;
    const backup=await snapshot(pilot.pool.db,credentials);
    await pilot.stop();

    const current=await connect(createPoolServer);
    await current.beat();
    const state=await current.api('state');
    assert.equal(state.nodes[0].freeSlots,0);
    // Existing counters and billing data cannot establish a complete claim record.
    for(const [id,status] of [[legacy.id,'running'],[retained,'failed'],[revoked,'failed']]){
      const history=await current.trace(id);
      assert.deepEqual(history,{now:history.now,id,status,attempts:1,missing:1,nextBefore:null,runs:[]});
    }
    await current.finish(inFlight,{ok:true,usage:{total:17}});
    const finished=await current.trace(legacy.id);
    assert.equal(finished.status,'succeeded');
    assert.equal(finished.missing,1);
    assert.deepEqual(finished.runs,[]);
    assert.equal((await current.api('state')).nodes[0].freeSlots,1);
    assert.equal(state.appApprovalCount,1);
    assert.equal((await current.api('v1/jobs/'+pending.id,null,app.token)).status,'pending');
    assert.equal((await current.api('audit/history')).rows.length,before);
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
    await restart.beat();
    assert.deepEqual((await restart.api('state')).blueprintSummary,{assigned:1,drift:0,unavailable:0});
    await restart.api(path+'/undo',{changeId:batch.changeId});
    assert.equal((await restart.api('state')).blueprintSummary.assigned,0);
    await restart.finish(await restart.claim(retained),{ok:true,usage:{total:13}});
    const resumed=await restart.trace(retained);
    assert.equal(resumed.attempts,2);
    assert.equal(resumed.missing,1);
    assert.deepEqual(resumed.runs.map(r=>[r.attempt,r.outcome,r.node,r.agent,r.tokens]),[[2,'succeeded','mini','writer',13]]);
    const fresh=await restart.api('jobs',{agent:'office',byRole:true,prompt:'after upgrade',
      maxAttempts:2,safeToReplay:true},alice,201);
    await restart.finish(await restart.claim(fresh.id),{uncertain:true});
    await restart.finish(await restart.claim(fresh.id),{ok:true});
    const history=await restart.trace(fresh.id);
    assert.equal(history.missing,0);
    assert.deepEqual(history.runs.map(r=>[r.attempt,r.outcome,r.agent,r.requeued]),[
      [2,'succeeded','writer',false],[1,'uncertain','writer',true]
    ]);
    await restart.stop();
    const verified=await connect(createPoolServer);
    assert.deepEqual((await verified.trace(retained)).runs,resumed.runs);
    assert.deepEqual((await verified.trace(fresh.id)).runs,history.runs);
    const affected=await verified.api('nodes/impact',null,alice);
    assert.deepEqual(affected.items.map(n=>[n.id,n.counts.replayed]),[['mini',1]]);
    const succeeded=await verified.api('nodes/mini/impact?group=succeeded',null,alice);
    assert.deepEqual(succeeded.jobs.map(j=>j.id).sort(),[legacy.id,retained,fresh.id].sort());
    const replayed=await verified.api('nodes/mini/impact?group=replayed');
    assert.deepEqual(replayed.jobs.map(j=>[j.id,j.attempt,j.agent]),[[fresh.id,1,'writer']]);
    await verified.stop();
    console.log('PASS '+label+' upgrade and restart preserve audit, access, policies, approvals, templates, blueprints, retry guards, trace gaps, new attempts and device impact');

    const restored=await recover(backup,join(tmp,'restored'),credentials);
    const incident=await connect(createPoolServer,restored.output);
    await incident.api('state',null,alice,401);
    await incident.api('v1/capabilities',null,app.token,401);
    assert.equal((await incident.api('jobs/'+pending.id)).status,'cancelled');
    const interrupted=await incident.trace(legacy.id);
    assert.equal(interrupted.status,'review');
    assert.equal(interrupted.missing,1);
    assert.deepEqual(interrupted.runs,[]);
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
