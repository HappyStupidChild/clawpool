import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {request} from 'node:http';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {snapshot,recover} from '../lib/snapshot.mjs';

const key=()=>randomBytes(32).toString('hex');
const app='reports',requestId='Req-0394';
const prompt='首'.repeat(321)+'private-tail'+'文'.repeat(15667);
async function fixture(t,file=':memory:',seed=true){
  const admin=key(),workers={desk:key()};
  const {server,pool,apps,fleet}=createPoolServer({file,workers,admin,recoveryEnv:{},accountingEnv:{}});
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const root='http://127.0.0.1:'+server.address().port+'/api/';
  const call=async(path,body,token=admin,expected=200)=>{
    const reply=await fetch(root+path,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
    const result=await reply.json();
    assert.equal(reply.status,expected,path+' '+(result.error||''));
    return result;
  };
  if(!seed)return {pool,call};
  fleet.heartbeat({id:'desk',instance:'worker',agents:['main'],mock:false,running:[],slots:1,cpu:1,memory:5,tags:[],
    machine:{fingerprint:'b'.repeat(64),ready:true,gateway:true,checkedAt:Date.now(),agents:[{id:'main'}],skills:[]}});
  const {token}=apps.issue({id:app,name:'Reports',capabilities:[
    {id:'brief',agent:'main',description:'fixture',nodes:['desk'],approval:true}
  ]});
  const member=(id,role)=>pool.access.issue({id,role,agents:['main'],department:'Office'},master).token;
  const person=member('reviewer','admin');
  const job=apps.submit(apps.authenticate('Bearer '+token),{capability:'brief',requestId,prompt});
  const path='apps/'+app+'/jobs/'+job.id+'/';
  return {pool,server,call,job,path,person,root,member,token};
}

test('approval, receipt, event and audit either all commit or all roll back',async t=>{
  const {pool,call,path,job,person}=await fixture(t);
  const count=table=>pool.sql('SELECT count(*) n FROM '+table).get().n;
  const before=['audits','events','app_decisions'].map(count);
  pool.db.exec(`CREATE TEMP TRIGGER fail_decision_audit BEFORE INSERT ON audits
    WHEN NEW.action LIKE '%/approve' BEGIN SELECT RAISE(ABORT,'fixture'); END;`);
  const body={decisionId:randomUUID()};
  await call(path+'approve',body,person,500);
  assert.deepEqual(['audits','events','app_decisions'].map(count),before);
  assert.equal(pool.get(job.id).status,'pending');
  assert.equal((await call(path+'review')).decision,null);
  pool.db.exec('DROP TRIGGER fail_decision_audit');
  const result=await call(path+'approve',body,person);
  assert.equal(result.decision.actor,'reviewer');
  assert.equal(result.decision.decisionId,body.decisionId);
  assert.equal(pool.get(job.id).status,'queued');
  await call(path+'approve',body,person,409);
  assert.deepEqual(['audits','events','app_decisions'].map(count),[before[0]+1,before[1]+2,1]);
  assert.equal(pool.sql('SELECT actor FROM audits ORDER BY seq DESC LIMIT 1').get().actor,'reviewer');
});

test('only administrators see original request IDs in job metadata and job history search',async t=>{
  const {member,job,call,path,person}=await fixture(t);
  assert.equal((await call('state')).approvalDemo,undefined);
  await call('apps/approvals/demo',{},person,404);
  await call(path+'reject',{decisionId:randomUUID()},person);
  const search='jobs?appRequestId='+requestId;
  for(const query of ['&q=Req','&appRequestId=Req-0394'])await call(search+query,undefined,person,400);
  await call('jobs?appRequestId=',undefined,person,400);
  assert.deepEqual((await call('jobs?appRequestId='+requestId.toLowerCase(),undefined,person)).jobs,[]);
  for(const [auth,canSearch] of [[person,true],[member('shift','operator'),false]]){
    const jobs=(await call('state',undefined,auth)).jobs;
    const recent=(await call('jobs',undefined,auth)).jobs;
    const current=await call('jobs/'+job.id,undefined,auth);
    assert.equal(current.appRequestId,canSearch?requestId:undefined);
    for(const entry of [jobs[0],recent[0]]){
      assert.equal(entry.appId,app);
      assert.equal(entry.appRequestId,undefined);
      assert.equal(entry.decision,undefined);
    }
    assert.deepEqual((await call('jobs?q='+requestId,undefined,auth)).jobs,[]);
    const result=await call(search,undefined,auth,canSearch?200:403);
    if(canSearch){
      assert.deepEqual(result.jobs.map(j=>j.id),[job.id]);
      assert.equal(result.jobs[0].appRequestId,requestId);
    }else assert.ok(!JSON.stringify(result).includes(requestId));
  }
  for(const role of ['viewer','employee']){
    const token=member(role,role);
    assert.ok(!JSON.stringify(await call('state',undefined,token)).includes(requestId));
    const reply=await call(search,undefined,token,403);
    assert.ok(!JSON.stringify(reply).includes(requestId));
  }
});

test('slow phone uploads must still have a current personal token when a decision arrives',{timeout:7000},async t=>{
  const {pool,person,server,call,root,path}=await fixture(t);
  const text=JSON.stringify({decisionId:randomUUID()});
  const reading=once(server,'request');
  const req=request(root+path+'approve',{method:'POST',headers:{authorization:'Bearer '+person,
    'content-type':'application/json','content-length':Buffer.byteLength(text)}});
  const received=once(req,'response');
  req.write(text.slice(0,6));
  await reading;
  pool.access.rotate('reviewer',master,{version:1,confirmId:'reviewer'});
  req.end(text.slice(6));
  const [reply]=await received;
  reply.resume();
  assert.equal(reply.statusCode,401);
  const review=await call(path+'review');
  assert.equal(review.status,'pending');
  assert.equal(review.decision,null);
  assert.equal((await call('apps/approvals')).total,1);
});

test('recovery preserves approval evidence but does not authorize queued work or expose the old prompt',async t=>{
  const base=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(base,{recursive:true,mode:0o700});
  const root=mkdtempSync(join(base,'decision-snapshot-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const {call,pool,person,token,path}=await fixture(t,join(root,'before.db'));
  const state=await call('state');
  assert.equal([...state.appApprovals[0].prompt].length,81);
  assert.ok(!JSON.stringify(state).includes('private-tail'));
  assert.equal((await call(path+'review')).prompt,prompt);
  const {decision}=await call(path+'approve',{decisionId:randomUUID()},person);
  const env={SNAPSHOT_DIR:join(root,'backup'),SNAPSHOT_KEY:key()};
  const archive=await snapshot(pool.db,env);
  const {output}=await recover(archive,join(root,'isolated'),env);
  const recovered=await fixture(t,output,false);
  const review=await recovered.call(path+'review');
  assert.equal(review.status,'cancelled');
  assert.equal(review.rule,null);
  assert.equal(review.prompt,'');
  assert.deepEqual(review.decision,decision);
  assert.doesNotMatch(JSON.stringify(recovered.pool.sql('SELECT * FROM app_decisions').all()),/private-tail|Req-0394|cp_/);
  assert.equal((await recovered.call('apps/approvals')).total,0);
  await recovered.call('v1/capabilities',undefined,token,401);
  await recovered.call(path+'review',undefined,person,401);
  await recovered.call(path+'approve',{decisionId:randomUUID()},undefined,409);
});
