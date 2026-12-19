import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {recover,snapshot} from '../lib/snapshot.mjs';

const key=()=>randomBytes(32).toString('base64url');
const model='fixture/assistant',base={input:1,output:3},rate={input:0,output:7,cacheRead:0};
const department='=财务,"一组"';
const options={MODEL_RATES:JSON.stringify({[model]:base}),NODE_AGENT_DEPARTMENTS:JSON.stringify({'mini/main':department})};
const change=revision=>({model,action:'set',revision,rate,confirm:true});
const detail='pricing?model='+encodeURIComponent(model);
const clock=()=>Date.UTC(2027,4,15,13,15);

async function fixture(t,file,accountingEnv=options) {
  const admin=key(),worker=key(),id='mini',instance='mini-test';
  const {pool,pricing,server}=createPoolServer({file,admin,workers:{mini:worker},clock,accountingEnv,recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const stop=()=>server.listening?new Promise(resolve=>server.close(resolve)):undefined;
  t.after(stop);
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,token=admin,body,status=200) {
    const headers={'Content-Type':'application/json'};
    if(token)headers.Authorization='Bearer '+token;
    const r=await fetch(url+path,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,
      redirect:'error',signal:AbortSignal.timeout(5000)});
    const data=await r.json();
    assert.equal(r.status,status,path+' '+r.status+' '+(data.error||''));
    return data;
  }
  const member=async role=>(await api('users',admin,{id:'user-'+role,role,department:'office',agents:['main']},201)).token;
  const claim=async()=>{
    await api('worker/heartbeat',worker,{id,instance,mock:false,slots:2,cpu:10,memory:20,agents:['main'],tags:[],running:[],
      machine:{ready:true,gateway:true,checkedAt:clock(),fingerprint:'a'.repeat(64),agents:[{id:'main'}],skills:[]}});
    await api('jobs',admin,{agent:'main',prompt:'private-prompt'},201);
    const {job}=await api('worker/claim',worker,{id,instance});
    assert.ok(job);
    return {id,instance,jobId:job.id,lease:job.lease,output:'private-output',ok:true,durable:true,
      usage:{provider:'fixture',model:'assistant',input:1000,output:1000,total:2000}};
  };
  return {api,member,claim,admin,worker,pool,pricing,stop};
}

test('month reports, exports, and price changes require separate capabilities',async t=>{
  const {api,admin,worker,member}=await fixture(t);
  const revision=(await api('pricing')).revision;
  const operator=await member('operator');
  for(const token of [null,worker,await member('employee'),await member('viewer'),operator]){
    const denied=token===worker||!token?401:403;
    await api('ledger',token,null,token===operator?200:denied);
    await api('pricing',token,null,denied);
    await api('pricing',token,change(revision),denied);
    await api('ledger/export',token,{format:'csv'},denied);
  }
  await api('pricing',admin,{...change(revision),model:'fixture/'+admin},400);
  assert.equal((await api('pricing')).revision,revision);
  assert.equal((await api('ledger')).total,0);
});

test('price changes validate input, prevent conflicting edits, and roll back on audit failure',async t=>{
  const {api,member,admin,pricing,pool}=await fixture(t);
  const other=await member('admin');
  const {revision}=await api(detail,other);
  for(const bad of ['?page=0','?model=missing','?model=a/b&q=x','?q=x&q=y','?extra=1'])
    await api('pricing'+bad,admin,null,400);
  const first=change(revision);
  for(const patch of [{rate:null},{rate:{input:1}},{rate:{...rate,output:-1}},{rate:{...rate,cacheRead:'0'}},
    {rate:{...rate,currency:'EUR'}},{model:[]},{confirm:false},{extra:1},{action:'reset'}])
    await api('pricing',admin,{...first,...patch},400);
  pool.db.exec("CREATE TRIGGER reject_audit BEFORE INSERT ON audits BEGIN SELECT RAISE(ABORT,'audit offline'); END");
  assert.throws(()=>pricing.change({role:'admin',id:'admin'},first),/audit offline/);
  pool.db.exec('DROP TRIGGER reject_audit');
  const before=await api(detail);
  assert.deepEqual(before.rate,base);
  assert.deepEqual(before.history,[]);
  assert.equal(before.revision,revision);
  const saved=await api('pricing',admin,first);
  assert.equal(saved.origin,'override');
  await api('pricing',other,{...first,rate:base},409);
  await api('pricing',other,change(saved.revision),409);
  const reset=await api('pricing',other,{action:'reset',confirm:true,revision:saved.revision,model});
  assert.deepEqual(reset.rate,base);
  assert.equal(reset.origin,'config');
  const {history}=await api(detail);
  assert.deepEqual(history.map(r=>[r.actor,r.action,r.previous,r.rate]),
    [['user-admin','reset',rate,base],['admin','set',base,rate]]);
  const log=JSON.stringify(await api('audit'));
  assert.match(log,/设置模型单价/);
  assert.match(log,/撤回模型单价/);
  assert.ok(!log.includes(model));
});

test('in-flight work and duplicate deliveries preserve the original amount in both export formats',async t=>{
  const {api,admin,worker,claim}=await fixture(t);
  const receipt=await claim();
  await api('pricing',admin,change((await api(detail)).revision));
  for(let i=0;i<2;i++)await api('worker/finish',worker,receipt);
  const month=await api('ledger');
  assert.equal(month.items[0].key,department);
  assert.equal(month.summary.priced,1);
  assert.equal(month.summary.costUsd,.004);
  assert.equal((await api('report'))[0].costUsd,.007);
  const path='ledger/export?agent=main&month=2027-05';
  await api(path+'&page=1',admin,{format:'json'},400);
  await api(path,admin,{format:'csv',extra:1},400);
  assert.doesNotMatch(JSON.stringify(await api('audit')),/导出用量月报/);
  const json=await api(path,admin,{format:'json'}),csv=await api(path,admin,{format:'csv'});
  const data=JSON.parse(json.content);
  assert.deepEqual(data.filters,{agent:'main'});
  assert.deepEqual(data.items,month.items);
  assert.ok(!('page' in data));
  assert.ok(csv.content.startsWith('\uFEFF'));
  assert.match(csv.content,/"'=财务,""一组"""/);
  assert.equal(csv.content.trimEnd().split('\r\n').length,3);
  assert.equal(csv.filename,'ClawPool-2027-05-department.csv');
  const audit=JSON.stringify(await api('audit'));
  assert.equal(audit.match(/导出用量月报/g).length,2);
  assert.doesNotMatch(audit,/财务/);
  for(const s of [json.content,csv.content]){
    for(const field of ['private-prompt','private-output',receipt.lease,receipt.jobId,admin,worker])assert.ok(!s.includes(field));
  }
});

test('restart retains overrides, disaster recovery keeps historical costs and clears active overrides',async t=>{
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(root,'ledger-recovery-'));
  try{
    const file=join(dir,'source.db'),f=await fixture(t,file);
    const saved=await f.api('pricing',f.admin,change((await f.api(detail)).revision));
    await f.api('worker/finish',f.worker,await f.claim());
    await f.stop();
    const r=await fixture(t,file);
    assert.equal((await r.api(detail)).revision,saved.revision);
    assert.equal((await r.api('ledger')).summary.costUsd,.007);
    const env={SNAPSHOT_DIR:join(dir,'snapshots'),SNAPSHOT_KEY:randomBytes(32).toString('hex')};
    await r.api('budgets',r.admin,policy);
    const archive=await snapshot(r.pool.db,env);
    await r.stop();
    const {output}=await recover(archive,join(dir,'restored'),env);
    const rebuilt=await fixture(t,output);
    const restored=await account(rebuilt.api);
    assert.equal(restored.status,'exceeded');
    assert.equal(restored.usage.costUsd,.007);
    assert.equal((await rebuilt.api(history)).items[0].revision,1);
    const after=await rebuilt.api(detail);
    assert.deepEqual(after.rate,base);
    assert.equal(after.origin,'config');
    assert.equal(after.history.length,1);
    assert.notEqual(after.revision,saved.revision);
    await rebuilt.api('pricing',rebuilt.admin,change(saved.revision),409);
    assert.equal((await rebuilt.api('ledger')).summary.costUsd,.007);
    await rebuilt.stop();
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('observed cache use flags missing rates, and a confirmed free rate never reprices old claims',async t=>{
  const {api,admin,worker,claim}=await fixture(t);
  const receipt=await claim();
  receipt.usage={...receipt.usage,cacheRead:100,cacheWrite:0,total:2100};
  await api('worker/finish',worker,receipt);
  const {revision,items,unconfigured,incomplete}=await api('pricing');
  assert.equal(unconfigured,0);
  assert.equal(incomplete,1);
  assert.deepEqual(items[0].missing,['cacheRead']);
  assert.deepEqual((await api(detail)).missing,['cacheRead']);
  await api('pricing',admin,change(revision));
  assert.equal((await api('pricing')).incomplete,0);
  assert.deepEqual((await api(detail)).missing,[]);
  assert.equal((await api('ledger')).summary.unpriced,1);
  assert.equal((await api('ledger')).summary.costUsd,null);
});

const policy={action:'set',month:'2027-05',department,limitUsd:.005,limitTokens:3000,
  warningPct:80,revision:0,confirm:true};
const history='budgets/history?month='+policy.month+'&department='+encodeURIComponent(department);
const remove=revision=>({action:'remove',month:policy.month,department,revision,confirm:true});
const account=async api=>(await api('budgets')).items.find(x=>x.department===department);

test('budget endpoints separate staff access, administrative writes and public state',async t=>{
  const {api,admin,member,worker}=await fixture(t);
  const operator=await member('operator'),subadmin=await member('admin');
  assert.deepEqual(await api('budgets',subadmin,policy),{ok:true,revision:1});
  for(const token of [null,worker,await member('viewer'),await member('employee'),operator]){
    const denied=token===worker||!token?401:403;
    await api('budgets',token,null,token===operator?200:denied);
    await api(history,token,null,token===operator?200:denied);
    await api('budgets',token,remove(1),denied);
    if(denied===403){
      const state=await api('state',token);
      assert.equal(state.attention?.budgets?.configured,token===operator?1:undefined);
      if(token!==operator)assert.ok(!JSON.stringify(state).includes('设置部门预算'));
    }
  }
  assert.deepEqual((await api(history,operator)).items,[{action:'set',actor:'user-admin',at:clock(),
    revision:1,limitUsd:.005,limitTokens:3000,warningPct:80}]);
  assert.deepEqual((await api('audit/history?actor=user-admin',admin)).rows.map(x=>x.target),['2027-05 / '+department+' / v1']);
});

test('department and month validation rejects ambiguous updates and non-finite or imprecise limits',async t=>{
  const {api,admin}=await fixture(t);
  for(const bad of ['?month=2027-05&month=2027-04','?zone=UTC','?month=2027-13','?month=','?month=1999-11',
    '/history','/history?department=team','/history?month=2027-05&department=','/history?department=a&department=b',
    '/history?month=2027-05&department=team&extra=1'])await api('budgets'+bad,admin,null,400);
  await api('budgets?month=2027-05',admin,policy,400);
  for(const patch of [{limitUsd:0},{limitUsd:.0000001},{limitUsd:1.0000001},{limitUsd:1e10},{limitUsd:'1'},
    {limitUsd:null,limitTokens:null},{limitTokens:0},{limitTokens:-1},{limitTokens:1.5},{limitTokens:2**53},
    {warningPct:0},{warningPct:100},{warningPct:1.5},{revision:-1},{revision:'0'},{action:'delete'},
    {month:'2027-5'},{month:[]},{department:null},{department:' A'},{department:'a\nb'},{department:'\u202eabc'},
    {department:'a'.repeat(101)},{department:'\ud800'},{department:'avoid-'+admin},{extra:1},{confirm:'true'},
    {action:'remove'},{limitTokens:undefined},{limitUsd:undefined}])await api('budgets',admin,{...policy,...patch},400);
  assert.deepEqual((await api(history)).items,[]);
  assert.equal((await api('state')).attention.budgets,undefined);
  for(const [i,usd] of [.000001,.000249,999999999.999999,1000000000].entries()){
    const data={...policy,department:'new-'+i,limitUsd:usd,limitTokens:Number.MAX_SAFE_INTEGER,warningPct:i+1};
    assert.equal((await api('budgets',admin,data)).revision,1);
    assert.equal((await api('budgets')).items.find(x=>x.department===data.department).limitUsd,usd);
  }
});

test('stale editors cannot recreate removed budgets, writes roll back on audit failure, revisions are per month',async t=>{
  const {api,admin,pool}=await fixture(t);
  const f=()=>api('budgets',admin,policy);
  const rollback=()=>{
    pool.db.exec("CREATE TRIGGER offline BEFORE INSERT ON audits BEGIN SELECT RAISE(ABORT,'audit unavailable'); END");
    assert.throws(()=>pool.budgets.change({role:'admin',id:'admin'},policy),/audit unavailable/);
    pool.db.exec('DROP TRIGGER offline');
  };
  rollback();
  assert.equal((await api(history)).items.length,0);
  await api('budgets',admin,remove(0),409);
  await f();
  await api('budgets',admin,{...policy,revision:1},409);
  await api('budgets',admin,{...policy,limitUsd:.1},409);
  await api('budgets',admin,{...policy,month:'2027-06'});
  await api('budgets',admin,remove(1));
  await api('budgets',admin,remove(2),409);
  await api('budgets',admin,policy,409);
  const row=await account(api);
  assert.equal(row.revision,2);
  assert.equal(row.status,'unconfigured');
  assert.equal(row.limitTokens,null);
  assert.equal((await api('state')).attention.budgets,undefined);
  assert.equal((await api('budgets?month=2027-06')).summary.configured,1);
  assert.deepEqual((await api(history)).items.map(h=>h.action),['remove','set']);
  for(let revision=2;revision<35;revision++)await api('budgets',admin,{...policy,limitTokens:revision,revision});
  assert.deepEqual((await api(history)).items.map(h=>h.revision),Array.from({length:30},(_,i)=>35-i));
});

test('budget thresholds use the same frozen prices as monthly reports and expose independent coverage gaps',async t=>{
  const {api,admin,claim,worker}=await fixture(t);
  await api('budgets',admin,policy);
  const first=await claim();
  assert.equal((await account(api)).status,'ok');
  await api('pricing',admin,change((await api(detail)).revision));
  await api('worker/finish',worker,first);
  await api('worker/finish',worker,first);
  const initial=await account(api);
  assert.equal(initial.status,'warning');
  assert.equal(initial.usage.costUsd,.004);
  assert.deepEqual(initial.usage,(await api('ledger?department='+encodeURIComponent(department))).summary);
  const missing={...await claim(),usage:{total:1000},ok:false};
  await api('worker/finish',worker,missing);
  const report=await api('budgets');
  const item=report.items.find(x=>x.department===department);
  assert.equal(item.usage.failed,1);
  assert.equal(item.usage.knownCostUsd,.004);
  assert.equal(item.usage.costUsd,null);
  assert.equal(item.usage.tokens,3000);
  assert.deepEqual(report.summary,{configured:1,exceeded:1,warning:0,incomplete:1,unconfigured:0});
  assert.equal(item.status,'exceeded');
  assert.ok(item.incomplete);
  assert.deepEqual((await api('state')).attention.budgets,{month:policy.month,...report.summary});
  assert.doesNotMatch(JSON.stringify(report),/private-|lease|fixture\/assistant/);
  await api('budgets',admin,{...policy,limitUsd:.02,limitTokens:null,revision:1});
  assert.equal((await account(api)).status,'incomplete');
  await api('budgets',admin,{...policy,limitUsd:null,revision:2});
  assert.equal((await account(api)).incomplete,false);
  // Reaching an estimate never interrupts worker claims.
  await api('worker/finish',worker,await claim());
  assert.equal((await account(api)).usage.reported,3);
});

test('missing reports, late posting and the Shanghai month cutoff keep independent allocations',async t=>{
  const {api,admin,pool}=await fixture(t);
  let now=Date.parse('2027-05-31T15:59:59.999Z');
  pool.clock=()=>now;
  await api('budgets',admin,policy);
  await api('budgets',admin,{...policy,month:'2027-06',limitTokens:5});
  const db=pool.db;
  db.exec("INSERT INTO ledger_rates VALUES('static','[]')");
  const orphan=pool.sql(`INSERT INTO job_attempts(jobId,attempt,node,agent,startedAt,endedAt,outcome)
    VALUES('waiting',1,'mini','main',?,?,'uncertain')`);
  orphan.run(now-100,now);
  pool.sql(`INSERT INTO ledger_entries(jobId,attempt,node,agent,department,source,claimedAt,rateVersion)
    VALUES('waiting',1,'mini','main',?,'manual',?,'static')`).run(department,now-100);
  const before=await account(api);
  assert.equal(before.status,'incomplete');
  assert.equal(before.usage.unreported,1);
  assert.equal(before.usage.tokens,null);
  now++;
  assert.equal((await api('state')).attention.budgets.month,'2027-06');
  assert.equal((await account(api)).status,'ok');
  pool.sql(`INSERT INTO usage_runs(jobId,attempt,agent,recordedAt,tokens)
    VALUES('waiting',1,'main',?,6),('old',1,'main',?,12)`).run(now,now);
  pool.sql(`UPDATE ledger_entries SET recordedAt=?,costUsd=0.001,priceState='priced' WHERE jobId='waiting'`).run(now);
  const june=await api('budgets'),may=await api('budgets?month=2027-05');
  assert.equal(june.items.find(x=>x.department===department).status,'exceeded');
  assert.equal(may.items.find(x=>x.department===department).usage.unreported,0);
  const legacy=june.items.find(x=>x.department===null);
  assert.equal(legacy.status,'unconfigured');
  assert.equal(legacy.editable,false);
  assert.equal(legacy.usage.legacy,1);
  assert.equal((await api('state')).attention.budgets.exceeded,1);
});

test('a department just one token below a huge quota stays below, overflow is marked incomplete',async t=>{
  const {api,admin,pool}=await fixture(t);
  const max=Number.MAX_SAFE_INTEGER;
  await api('budgets',admin,{...policy,limitUsd:null,limitTokens:max});
  pool.db.exec("INSERT INTO ledger_rates VALUES('static','[]')");
  for(const [i,n] of [max-1,1,1].entries()){
    const id='sample-'+i;
    pool.sql(`INSERT INTO ledger_entries(jobId,attempt,node,agent,department,source,claimedAt,rateVersion)
      VALUES(?,1,'mini','main',?,'app',?,'static')`).run(id,department,clock());
    pool.sql(`INSERT INTO usage_runs(jobId,attempt,agent,recordedAt,tokens)
      VALUES(?,1,'main',?,?)`).run(id,clock(),n);
    const item=await account(api);
    assert.equal(item.status,['warning','exceeded','incomplete'][i]);
    assert.equal(item.usage.tokens,[max-1,max,null][i]);
  }
});
