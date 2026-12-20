// Loopback API, synthetic Worker leases, and an in-memory database only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request} from 'node:http';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const start=Date.UTC(2027,0,4,12),hour=3600000,day=24*hour;
const secret=()=>randomBytes(32).toString('base64url');
const direct={id:'draft',description:'private-description',nodes:['private-machine'],agent:'private-editor',approval:false};
const secure={...direct,id:'proof',approval:true};
const input=(requestId,capability='draft',prompt='private-instruction')=>({requestId,capability,prompt});
const missing=requestId=>({requestId,found:false});
const row=({id,requestId,capability,status,createdAt,updatedAt},changes={})=>({
  requestId,found:true,id,capability,status,createdAt,updatedAt,needsReview:false,...changes
});
const hidden=/private-|prompt|output|appId|worker|lease|description|actor|decisionId|resolution|agent|device|node|model|token|usage|priority|fingerprint/;
const route=id=>'apps/'+id+'/receipts';
const ids=page=>page.jobs.map(j=>j.id);
const endpoint='v1/receipts';

async function fixture(t){
  t.mock.timers.enable({apis:['setInterval']});
  let now=start;
  const admin=secret(),worker=secret(),node='private-machine';
  const {server,pool,apps}=createPoolServer({admin,workers:{[node]:worker},file:':memory:',clock:()=>now,
    accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,body,key=admin,status=200,headers={}){
    const config={'Content-Type':'application/json',...headers};
    if(key)config.Authorization='Bearer '+key;
    const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:config,
      body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(5000)});
    const data=await response.json();
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.ok([status].flat().includes(response.status),path+' '+response.status+' '+(data.error??''));
    return data;
  }
  const issue=(id='Desk',options={})=>api('apps',{id,name:'private-office',capabilities:[direct,secure],
    maxActive:100,dailyLimit:200,...options},admin,201);
  const member=async role=>(await api('users',{role,id:'private-'+role,agents:['private-editor'],department:'sales'},admin,201)).token;
  const submit=(key,body,status=201)=>api('v1/jobs',body,key,status);
  const receipts=(key,requestIds,status)=>api(endpoint,{requestIds},key,status);
  const managed=(id,requestIds,key,status)=>api(route(id),{requestIds},key,status);
  const decide=(job,action='approve')=>api('apps/Desk/jobs/'+job.id+'/'+action,{decisionId:randomUUID()});
  const catalog=async key=>(await api('v1/capabilities',undefined,key)).limits;
  const send=(action,fields={})=>api('worker/'+action,{id:node,instance:'private-runtime',...fields},worker);
  const beat=()=>send('heartbeat',{agents:['private-editor'],tags:[],slots:10,cpu:5,memory:15,running:[],mock:false,
    machine:{gateway:true,ready:true,managed:true,checkedAt:now,fingerprint:'a'.repeat(64),hostname:'private-host',
      agents:[{id:'private-editor'}],skills:[],model:'vendor/private-model'}});
  await beat();
  const claim=async()=>(await send('claim')).job;
  const finish=(job,fields={ok:true})=>send('finish',{jobId:job.id,lease:job.lease,output:'private-output',usage:{total:23},...fields});
  const totals=()=>Object.fromEntries(['jobs','app_jobs','app_decisions','resolutions','job_attempts','audits'].map(table=>
    [table,pool.sql('SELECT count(*) n FROM '+table).get().n]));
  return {admin,worker,api,pool,apps,server,base,issue,member,submit,receipts,managed,decide,catalog,
    beat,claim,finish,totals,advance:ms=>{now+=ms;}};
}

async function readOnly(pool,fn){
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes();
  pool.db.exec('PRAGMA query_only=ON');
  try{await fn();assert.equal(changes(),before);}
  finally{pool.db.exec('PRAGMA query_only=OFF');}
}

test('same request IDs in similar apps remain distinct; each receipt preserves input order, case and absence',async t=>{
  const {issue,submit,receipts,managed,totals,pool,member}=await fixture(t);
  const first=await issue(),second=await issue('Desk-2'),third=await issue('Desk2');
  const otherAdmin=await member('admin');
  const a=await submit(first.token,input('Report-01'));
  const b=await submit(first.token,input('report-01','proof'));
  const c=await submit(second.token,input('Report-01','proof'));
  const d=await submit(third.token,input('Report-01'));
  const accepted='Z'+'x'.repeat(63);
  const e=await submit(first.token,input(accepted));
  const query=['report-01','unknown','Report-01','REPORT-01',accepted];
  const expected={items:[row(b),missing('unknown'),row(a),missing('REPORT-01'),row(e)]};
  const before=totals();
  assert.deepEqual(await receipts(first.token,query),expected);
  assert.deepEqual(await receipts(second.token,query),{items:[missing('report-01'),missing('unknown'),row(c),missing('REPORT-01'),missing(accepted)]});
  assert.deepEqual(await receipts(third.token,['Report-01']),{items:[row(d)]});
  await readOnly(pool,async()=>{
    assert.deepEqual(await managed('Desk',query),expected);
    assert.deepEqual(await managed('Desk',query,otherAdmin),expected);
    assert.deepEqual(await managed('Desk-2',['Report-01']),{items:[row(c)]});
    await managed('desk',query,otherAdmin,404);
    await managed('Desk-3',query,otherAdmin,404);
  });
  assert.deepEqual(totals(),before);
  assert.equal(new Set([a.id,b.id,c.id,d.id,e.id]).size,5);
});

test('a lost submit response is recoverable while at quota; duplicate reads and identical retries do not consume another task',async t=>{
  const {issue,api,base,submit,receipts,managed,totals,catalog}=await fixture(t);
  const {token}=await issue('Desk',{dailyLimit:1,maxActive:1});
  const original=input('unconfirmed');
  assert.deepEqual(await receipts(token,[original.requestId]),{items:[missing(original.requestId)]});
  assert.equal(totals().jobs,0);
  // The client only received a successful HTTP status, not the receipt body.
  const sent=await fetch(base+'v1/jobs',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify(original),redirect:'error',signal:AbortSignal.timeout(5000)});
  assert.equal(sent.status,201);
  await sent.body.cancel();
  await submit(token,input('other'),429);
  const before=totals();
  const limits=await catalog(token);
  assert.deepEqual(limits,{today:1,active:1,dailyLimit:1,maxActive:1});
  const recovered=await receipts(token,[original.requestId,'other']);
  const [found]=recovered.items;
  assert.equal(found.found,true);
  assert.equal(found.status,'queued');
  assert.deepEqual(recovered.items[1],missing('other'));
  const calls=await Promise.all([receipts(token,['unconfirmed','other']),managed('Desk',['unconfirmed','other']),
    receipts(token,['unconfirmed','other'])]);
  for(const value of calls)assert.deepEqual(value,recovered);
  const replay=await submit(token,original,200);
  assert.equal(replay.duplicate,true);
  assert.deepEqual(row(replay),found);
  await submit(token,{...original,prompt:'different'},409);
  assert.deepEqual(await catalog(token),limits);
  assert.deepEqual(totals(),before);
  assert.equal((await api('jobs/'+found.id)).appRequestId,original.requestId);
});

test('pending, running, finished, failed, cancelled and manually closed results expose only receipt metadata',async t=>{
  const {api,admin,issue,submit,receipts,managed,decide,claim,finish,advance,totals}=await fixture(t);
  const {token}=await issue();
  const success=await submit(token,input('success','proof','private-head'+'文'.repeat(15970)+'private-tail'));
  const declined=await submit(token,input('declined','proof'));
  const failed=await submit(token,input('failed'));
  const review=await submit(token,input('review'));
  const withdrawn=await submit(token,input('withdrawn'));
  const check=async expected=>{
    const before=totals();
    const query=expected.map(r=>r.requestId);
    for(const result of [await receipts(token,query),await managed('Desk',query)]){
      assert.deepEqual(result,{items:expected});
      const text=JSON.stringify(result);
      assert.doesNotMatch(text,hidden);
      for(const value of [token,admin])assert.ok(!text.includes(value));
    }
    assert.deepEqual(totals(),before);
  };
  await check([success,declined,failed,review,withdrawn].map(r=>row(r)));
  advance(1);
  await decide(success);
  await decide(declined,'reject');
  await api('v1/jobs/'+withdrawn.id+'/cancel',{},token);
  const rejected=row(declined,{status:'cancelled',updatedAt:start+1});
  const cancelled=row(withdrawn,{status:'cancelled',updatedAt:start+1});
  await check([row(success,{status:'queued',updatedAt:start+1}),rejected,cancelled]);
  advance(1);
  const jobs=[await claim(),await claim(),await claim()];
  assert.deepEqual(jobs.map(j=>j.id),[success.id,failed.id,review.id]);
  await check([success,failed,review].map(r=>row(r,{status:'running',updatedAt:start+2})));
  advance(1);
  await finish(jobs[0]);
  await finish(jobs[1],{ok:false});
  await finish(jobs[2],{uncertain:true});
  const done=row(success,{status:'succeeded',updatedAt:start+3});
  const error=row(failed,{status:'failed',updatedAt:start+3});
  const uncertain=row(review,{status:'review',updatedAt:start+3,needsReview:true});
  await check([cancelled,uncertain,done,error,rejected]);
  assert.equal((await api('v1/jobs/'+success.id,undefined,token)).output,'private-output');
  advance(1);
  await api('jobs/'+review.id+'/resolve',{expectedAttempt:1,note:'private-case-note'});
  await check([{...uncertain,status:'cancelled',updatedAt:start+4},done,error,rejected,cancelled]);
  assert.equal(await claim(),null);
});

test('only the application itself or an administrator uses its respective route; job history app filters stay administrator-only',async t=>{
  const {api,admin,worker,issue,member,submit,managed,receipts}=await fixture(t);
  const app=await issue(),job=await submit(app.token,input('case'));
  const users=await Promise.all(['operator','viewer','employee'].map(role=>member(role)));
  const boss=await member('admin');
  for(const key of [null,worker,...users,admin,boss])await receipts(key,['case'],401);
  for(const key of [null,app.token,worker,...users]){
    const status=users.includes(key)?403:401;
    await managed(app.id,['case'],key,status);
    for(const query of ['appId=Desk','appId=Desk&status=queued','appId=Desk&appRequestId=case','appId=Desk&q=draft'])
      await api('jobs?'+query,undefined,key,status);
  }
  assert.deepEqual(await managed(app.id,['case'],boss),{items:[row(job)]});
  assert.deepEqual(ids(await api('jobs?appId=Desk',undefined,boss)),[job.id]);
  const ops=await api('jobs',undefined,users[0]);
  assert.deepEqual(ids(ops),[job.id]);
  assert.equal(ops.jobs[0].appRequestId,undefined);
});

test('a removed grant cancels waiting work but preserves old receipts, idempotency and in-flight ownership through rotation and revocation',async t=>{
  const {api,issue,submit,claim,finish,advance,managed,receipts,totals}=await fixture(t);
  const {token}=await issue();
  const held=await submit(token,input('active'));
  const lease=await claim();
  assert.equal(lease.id,held.id);
  const waiting=await submit(token,input('waiting'));
  const kept=await submit(token,input('keep','proof'));
  advance(1);
  const update={revision:0,maxActive:10,dailyLimit:100,capabilities:[secure]};
  const {confirmation}=await api('apps/Desk/grants/preview',update);
  await api('apps/Desk/grants/apply',{...update,confirmation,confirm:true,confirmId:'Desk',changeId:randomUUID()});
  const changes=[row(held,{status:'running'}),row(waiting,{status:'cancelled',updatedAt:start+1}),row(kept)];
  const keys=changes.map(r=>r.requestId);
  assert.deepEqual(await receipts(token,keys),{items:changes});
  const replay=await submit(token,input('waiting'),200);
  assert.equal(replay.duplicate,true);
  assert.deepEqual(row(replay),changes[1]);
  await submit(token,input('other'),403);
  const {token:replacement}=await api('apps/Desk/rotate',{days:2});
  await receipts(token,keys,401);
  assert.deepEqual(await receipts(replacement,keys),{items:changes});
  advance(1);
  await api('apps/Desk/revoke',{});
  await receipts(replacement,keys,401);
  changes[2]={...changes[2],status:'cancelled',updatedAt:start+2};
  assert.deepEqual(await managed('Desk',keys),{items:changes});
  advance(1);
  await finish(lease);
  changes[0]={...changes[0],status:'succeeded',updatedAt:start+3};
  assert.deepEqual(await managed('Desk',keys),{items:changes});
  assert.deepEqual(ids(await api('jobs?appId=Desk&status=succeeded')),[held.id]);
  assert.equal(totals().jobs,3);
  assert.equal(totals().app_decisions,0);
});

test('administrator reads preserve stored pending and queued states until application cleanup; expired credentials cannot query',async t=>{
  const {api,pool,issue,submit,managed,receipts,advance,totals}=await fixture(t);
  const app=await issue(),short=await issue('Short',{days:1});
  const waiting=await submit(app.token,input('waiting','proof'));
  const active=await submit(app.token,input('active'));
  advance(1);
  const expired=await submit(short.token,input('active'));
  const before=totals();
  advance(hour-1);
  await readOnly(pool,async()=>{
    assert.deepEqual(await managed('Desk',['waiting','active']),{items:[row(waiting),row(active)]});
    assert.deepEqual(ids(await api('jobs?appId=Desk&status=pending')),[waiting.id]);
  });
  const closed=row(waiting,{status:'cancelled',updatedAt:start+hour});
  assert.deepEqual(await receipts(app.token,['waiting','active']),{items:[closed,row(active)]});
  advance(day-hour);
  await readOnly(pool,async()=>{
    assert.deepEqual(await managed('Desk',['waiting','active']),{items:[closed,row(active)]});
    assert.deepEqual(await managed('Short',['active']),{items:[row(expired)]});
    await receipts(short.token,['active'],401);
  });
  const cancelled=row(active,{status:'cancelled',updatedAt:start+day});
  assert.deepEqual(await receipts(app.token,['active']),{items:[cancelled]});
  assert.deepEqual(await managed('Short',['active']),{items:[row(expired,{status:'cancelled',updatedAt:start+day})]});
  assert.deepEqual(totals(),before);
});

test('a batch costs one request in the existing app meter; personal admin queries never charge the app or change lastUsedAt',async t=>{
  const {apps,pool,api,issue,advance,member,receipts,managed,totals}=await fixture(t);
  const app=await issue(),other=await issue('Other');
  const boss=await member('admin');
  const query=Array.from({length:50},(_,i)=>'batch-'+i);
  const latest=()=>pool.sql('SELECT lastUsedAt FROM apps WHERE id=?').get(app.id).lastUsedAt;
  const before=totals();
  const expected={items:query.map(missing)};
  assert.deepEqual(await managed(app.id,query,boss),expected);
  assert.equal(latest(),null);
  for(let i=0;i<599;i++)apps.authenticate('Bearer '+app.token,true);
  assert.equal(latest(),start);
  advance(10_000);
  assert.deepEqual(await receipts(app.token,query),expected);
  assert.equal(latest(),start+10_000);
  await receipts(app.token,query,429);
  advance(10_000);
  assert.deepEqual(await managed(app.id,query,boss),expected);
  assert.equal(latest(),start+10_000);
  assert.deepEqual(await receipts(other.token,query),expected);
  assert.deepEqual(totals(),before);
  const {token}=await api('apps/Desk/rotate',{days:2});
  await receipts(token,query,429);
  advance(40_000);
  assert.deepEqual(await receipts(token,query),expected);
  assert.equal(latest(),start+60_000);
});

test('a credential rotated while a receipt request is being uploaded cannot retrieve the batch', {timeout:7000},async t=>{
  const {base,server,issue,submit,api,receipts}=await fixture(t);
  const {token}=await issue();
  const job=await submit(token,input('one'));
  const text=JSON.stringify({requestIds:['one']});
  const reading=once(server,'request');
  const req=request(base+endpoint,{method:'POST',headers:{authorization:'Bearer '+token,
    'content-type':'application/json','content-length':Buffer.byteLength(text)}});
  t.after(()=>{req.destroy();});
  const response=once(req,'response');
  req.write(text.slice(0,6));
  await reading;
  const next=await api('apps/Desk/rotate',{days:1});
  req.end(text.slice(6));
  const [reply]=await response;
  let content='';
  for await(const chunk of reply)content+=chunk;
  assert.equal(reply.statusCode,401);
  assert.ok(!content.includes(job.id));
  assert.deepEqual(await receipts(next.token,['one']),{items:[row(job)]});
});

test('exact application history isolates similarly named jobs across page boundaries and combines with status or request ID',async t=>{
  const {api,issue,admin,submit,pool}=await fixture(t);
  const first=await issue(),other=await issue('Desk-2');
  const own=[],foreign=[];
  for(let i=0;i<53;i++){
    const body=input('req-'+i,i%2?'proof':'draft',i%3?'ordinary':'special fixture');
    own.push(await submit(first.token,body));
    foreign.push(await submit(other.token,body));
  }
  await api('jobs',{agent:'private-editor',prompt:'Desk special fixture'},admin,201);
  const ordered=own.toReversed();
  await readOnly(pool,async()=>{
    let before='',pages=0;
    const seen=[];
    do{
      const result=await api('jobs?appId=Desk&limit=7'+(before?'&before='+before:''));
      assert.deepEqual(ids(result),ordered.slice(pages*7,pages*7+7).map(r=>r.id));
      for(const job of result.jobs){
        assert.equal(job.appId,'Desk');
        assert.equal(job.appRequestId,undefined);
      }
      seen.push(...ids(result));
      before=result.nextBefore;
      assert.ok(++pages<=8);
    }while(before);
    assert.equal(pages,8);
    assert.equal(new Set(seen).size,53);
    assert.deepEqual(ids(await api('jobs?appId=Desk&q=special&status=pending')),
      own.filter((_,i)=>i%3===0&&i%2===1).map(r=>r.id).reverse());
    assert.deepEqual(ids(await api('jobs?appId=Desk&q=draft')),ordered.filter(r=>r.capability==='draft').map(r=>r.id));
    assert.deepEqual(ids(await api('jobs?appRequestId=req-3')),[foreign[3].id,own[3].id]);
    const result=await api('jobs?appId=Desk&appRequestId=req-3&status=pending');
    assert.deepEqual(ids(result),[own[3].id]);
    assert.equal(result.jobs[0].appRequestId,'req-3');
    for(const query of ['appId=desk','appId=unknown','appId=Des','appId=Desk&appRequestId=REQ-3',
      'appId=Desk&appRequestId=req-3&status=queued'])
      assert.deepEqual(ids(await api('jobs?'+query)),[]);
    for(const query of ['appId=','appId=Desk&appId=Desk','appId=bad.id','appId=Desk&appRequestId=req-3&q=special',
      'appId=Desk&appRequestId=req-3&q=','appId=Desk&before=missing','appId=cp_'+'X'.repeat(43)])
      await api('jobs?'+query,undefined,admin,400);
  });
});

test('strict batch validation rejects duplicated, mixed, overlong or token-like request IDs and unsupported request metadata',async t=>{
  const {api,admin,issue,submit,receipts,managed,totals}=await fixture(t);
  const {token}=await issue();
  const before=totals();
  const ids=Array.from({length:51},(_,i)=>'key-'+i);
  const marker='cp_'+'A'.repeat(43);
  for(const data of [null,false,[],{}, {ids:['one']},{requestIds:[],appId:'Desk'},{requestIds:['one'],appId:'Desk'},
    {requestIds:['one'],prompt:'private-instruction'},...[null,'one',1,{},[],ids,['one','one'],['x','y','x'],
      ...[false,null,1,[],{},'','bad.id','bad id','bad/id','_start','x'.repeat(65),marker,'B'+marker+'C',token].map(value=>['ok',value])]
    .map(requestIds=>({requestIds}))]){
    for(const [path,key] of [[endpoint,token],[route('Desk'),admin]]){
      const error=await api(path,data,key,400);
      assert.ok(!JSON.stringify(error).includes(token));
      assert.ok(!JSON.stringify(error).includes(marker));
    }
  }
  for(const [path,key,code] of [[endpoint,token,404],[route('Desk'),admin,405]]){
    await api(path,undefined,key,code);
    await api(path+'?requestIds=one',{requestIds:['one']},key,400);
    await api(path,{requestIds:['x'.repeat(32768)]},key,413);
    await api(path,{requestIds:['one']},key,415,{'Content-Type':'text/plain'});
  }
  const valid=['a','A','0','number_1','b-c','x'.repeat(64)];
  assert.deepEqual((await receipts(token,valid)).items,valid.map(missing));
  assert.deepEqual(await managed('Desk',valid),{items:valid.map(missing)});
  for(const key of [marker,'B'+marker+'C'])await submit(token,input(key),400);
  assert.deepEqual(totals(),before);
});

test('opt-in receipt warnings are app-scoped and never imply execution review, even with a matching foreign ID',async t=>{
  const {issue,api,submit,claim,finish,admin,pool}=await fixture(t);
  const a=await issue(),b=await issue('Desk2');
  const first=await submit(a.token,input('Report'));
  await submit(b.token,input('Report'));
  await finish(await claim(),{ok:true,output:'private-output\n[仅返回文本，附件未传输]'});
  await finish(await claim(),{ok:true,output:'private-output'});
  const body={requestIds:['Report','Missing'],includeOutputWarnings:true};
  const batch=await api(endpoint,body,a.token);
  assert.deepEqual(batch.items,[row(first,{status:'succeeded',outputWarning:'omitted'}),missing('Missing')]);
  const other=await api(endpoint,body,b.token);
  assert.equal(other.items[0].outputWarning,'');
  assert.notEqual(other.items[0].id,first.id);
  await readOnly(pool,async()=>{
    assert.deepEqual(await api(route('Desk'),body,admin),batch);
    assert.deepEqual(await api(route('Desk2'),body,admin),other);
  });
  for(const includeOutputWarnings of [null,'true',1,{},[]])
    await api(endpoint,{...body,includeOutputWarnings},a.token,400);
});

test('effective manager receipts match order, approval and task detail exactly at expiry without altering the stored state',async t=>{
  const {api,pool,admin,issue,submit,managed,advance}=await fixture(t);
  const app=await issue(),short=await issue('Short',{days:1});
  const wait=await submit(app.token,input('wait','proof'));
  const active=await submit(app.token,input('active'));
  advance(1);
  const shortJob=await submit(short.token,input('short'));
  async function verify(name,job,status){
    const query={requestIds:[job.requestId],includeOutputWarnings:true};
    await readOnly(pool,async()=>{
      assert.deepEqual(await managed(name,query.requestIds),{items:[row(job)]});
      const current={'X-ClawPool-App-Status':'effective'};
      assert.deepEqual(await api(route(name),query,admin,200,current),{items:[row(job,{status})]});
      const orders=await api('apps/orders',{appId:name,requestId:job.requestId});
      assert.deepEqual(orders.items.map(o=>[o.id,o.status,o.decision]),[[job.id,status,null]]);
      assert.equal((await api('apps/'+name+'/jobs/'+job.id+'/review')).status,status);
      assert.equal((await api('jobs/'+job.id)).status,job.status);
      assert.equal((await api('jobs/'+job.id,undefined,admin,200,current)).status,status);
    });
  }
  advance(hour-2);await verify('Desk',wait,'pending');
  advance(1);await verify('Desk',wait,'cancelled');
  await verify('Desk',active,'queued');
  advance(day-hour-1);await verify('Desk',active,'queued');
  advance(1);await verify('Desk',active,'cancelled');await verify('Short',shortJob,'cancelled');
  await api(route('Desk'),{requestIds:['active'],effectiveStatus:true},admin,400);
  await api(endpoint,{requestIds:['active'],effectiveStatus:true},app.token,400);
});
