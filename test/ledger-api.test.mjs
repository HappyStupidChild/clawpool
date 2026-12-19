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
    const archive=await snapshot(r.pool.db,env);
    await r.stop();
    const {output}=await recover(archive,join(dir,'restored'),env);
    const rebuilt=await fixture(t,output);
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
