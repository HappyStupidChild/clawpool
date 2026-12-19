// Build actual rc.3 fixtures from a reviewed Git object. Never open operator data or environment files.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createPoolServer} from '../lib/http.mjs';

const previous='c7f87df9dfe29dc9ab33a92286312277f5aeb8ec';
const root=join(import.meta.dirname,'..');
const temp=join(root,'.local/tmp');
mkdirSync(temp,{recursive:true,mode:0o700});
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
  const fail=async token=>{
    const job=await api('jobs',{agent:'writer',prompt:'public text for test'},token,201);
    const {job:lease}=await api('worker/claim',{id:'mini',instance:'sample'},worker);
    assert.equal(lease.id,job.id);
    await api('worker/finish',{id:'mini',instance:'sample',jobId:job.id,lease:lease.lease,ok:false,output:'fixture'},worker);
    return job.id;
  };
  return {api,stop,beat,fail,pool};
}

try{
  const archive=join(tmp,'rc3.zip');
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
  const before=(await pilot.api('audit')).length;
  const backup=await snapshot(pilot.pool.db,credentials);
  await pilot.stop();

  const current=await connect(createPoolServer);
  await current.beat();
  const state=await current.api('state');
  assert.ok(state.nodes[0].freeSlots===1);
  assert.equal(state.appApprovalCount,1);
  assert.equal((await current.api('v1/jobs/'+pending.id,null,app.token)).status,'pending');
  assert.equal((await current.api('audit/history')).rows.length,before);
  assert.equal((await current.api('state',null,alice)).user.id,'alice');
  await current.api('state',null,bob,401);
  await current.api('jobs/'+revoked+'/retry',{expectedAttempt:1},admin,409);
  await current.api('jobs/'+retained+'/retry',{expectedAttempt:1},alice);
  await current.stop();
  const restart=await connect(createPoolServer);
  assert.equal((await restart.api('jobs/'+retained)).status,'queued');
  assert.ok((await restart.api('jobs/'+revoked)).retryBlocked);
  await restart.stop();
  console.log('PASS rc.3 database upgrade and restart preserve audit, active access, policies, approvals and retry guards');

  const restored=await recover(backup,join(tmp,'rc3-restored'),credentials);
  const incident=await connect(createPoolServer,restored.output);
  await incident.api('state',null,alice,401);
  await incident.api('v1/capabilities',null,app.token,401);
  assert.equal((await incident.api('jobs/'+pending.id)).status,'cancelled');
  assert.match((await incident.api('jobs/'+retained)).retryBlocked,/灾备/);
  await incident.api('jobs/'+retained+'/retry',{expectedAttempt:1},admin,409);
  assert.ok((await incident.api('state')).nodes.every(n=>n.paused));
  assert.equal(incident.pool.sql('PRAGMA integrity_check').get().integrity_check,'ok');
  await incident.stop();
  console.log('PASS rc.3 encrypted recovery revokes credentials, quarantines legacy work and passes SQLite integrity check');
}finally{
  for(const server of active)await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
