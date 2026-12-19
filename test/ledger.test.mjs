import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {Pool} from '../lib/pool.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {Access,master} from '../lib/access.mjs';
import {Accounting} from '../lib/accounting.mjs';
import {Ledger} from '../lib/ledger.mjs';
import {Workflows} from '../lib/business.mjs';
import {Schedules} from '../lib/schedules.mjs';
import {prepareTrials,startTrials} from '../lib/trials.mjs';
import {trialVersion} from '../lib/trial-target.mjs';
import {prepareDeliveries,trackClaim,finishDelivery} from '../lib/deliveries.mjs';
import {monthRange} from '../lib/calendar.mjs';

const now=Date.UTC(2027,0,10,8,55);
const example='fixture/assistant';
const defaults={MODEL_RATES:JSON.stringify({[example]:{input:2,output:5,cacheRead:1,cacheWrite:3}})};
const usage={provider:'fixture',model:'assistant',input:3,output:2,cacheRead:2,cacheWrite:1,total:8};
const task={agent:'main',prompt:'private-instruction'};
const values={reported:0,succeeded:0,failed:0,uncertain:0,unreported:0,legacy:0,priced:0,unpriced:0,
  tokens:0,knownTokens:0,costUsd:0,knownCostUsd:0};
const query=params=>new URLSearchParams(params);
const count=(p,table)=>p.sql('SELECT count(*) n FROM '+table).get().n;
const near=(a,b)=>assert.ok(typeof a==='number'&&Math.abs(a-b)<1e-12,String(a)+' != '+b);
function fixture(t,env=defaults,{file,time=now,install=true}={}){
  let at=time;
  const p=new Pool({file,clock:()=>at}),access=new Access(p),fleet=new Fleet(p);
  t.after(()=>{if(p.db.isOpen)p.close();});
  const accounting=new Accounting(p,env);
  if(install)new Ledger(p,accounting);
  prepareDeliveries(p);
  const hello=(id='a',agent='main')=>fleet.heartbeat({id,instance:'private-instance',mock:false,agents:[agent],
    tags:[],slots:10,cpu:2,memory:10,running:[],machine:{ready:true,gateway:true,checkedAt:at,
      hostname:'private-host',fingerprint:id.repeat(64),skills:[],agents:[{id:agent}]}});
  const claim=(id='a')=>p.transaction(()=>{
    const {job}=p.claim(id);
    assert.ok(job);
    trackClaim(p,id,job);
    return job;
  });
  const dispatch=(patch={})=>{p.create({...task,...patch});return claim();};
  const report=(params={},opts)=>p.ledger.report(query(params),opts);
  const send=(job,patch={})=>finishDelivery(p,accounting,{id:'a',instance:'private-instance',jobId:job.id,
    lease:job.lease,output:'private-output',durable:true,...('uncertain' in patch?{}:{ok:true}),usage,...patch});
  return {p,access,fleet,accounting,hello,claim,dispatch,report,send,set:v=>at=v};
}

test('empty periods expose explicit zeros and running attempts do not count as missing reports',t=>{
  const {p,hello,dispatch,report}=fixture(t);
  assert.deepEqual(report(),{month:'2027-01',zone:'Asia/Shanghai',from:Date.UTC(2026,11,31,16),until:Date.UTC(2027,0,31,16),
    group:'department',page:1,total:0,summary:values,items:[],generatedAt:now});
  hello();dispatch();
  assert.equal(count(p,'ledger_entries'),1);
  assert.deepEqual(report().summary,values);
  assert.deepEqual(report({quality:'unreported'}).items,[]);
});

test('claims freeze department precedence, actual role agent and rate card despite live repricing',t=>{
  const {p,access,fleet,accounting,hello,claim,send,report}=fixture(t,{...defaults,
    AGENT_DEPARTMENTS:JSON.stringify({main:'智能体组',writer:'不使用角色映射'}),
    NODE_AGENT_DEPARTMENTS:JSON.stringify({'a/main':'节点智能体组'})});
  access.issue({id:'staff',role:'employee',department:'员工部',agents:['main']},master);
  const employee=access.identity('staff');
  hello();
  fleet.settings('a',{department:'员工部'});
  access.job(employee,task);
  const emp=claim();
  fleet.agentSettings('a','main',{paused:false,roles:['writer'],limit:3},'admin');
  access.job(master,{...task,pin:'a',agent:'writer',byRole:true});
  const role=claim();
  assert.equal(role.agent,'main');
  hello('b');
  fleet.settings('b',{department:'B部'});
  access.job(master,{...task,pin:'b'});
  const global=claim('b');
  hello('c','device');fleet.settings('c',{department:'设备部'});
  access.job(master,{...task,pin:'c',agent:'device'});
  const device=claim('c');
  hello('d','plain');
  access.job(master,{...task,pin:'d',agent:'plain'});
  const missing=claim('d');
  assert.equal(count(p,'ledger_rates'),1);
  assert.throws(()=>fleet.settings('a',{department:'调整后'}),{status:409});
  accounting.departments.set('main','调整后');
  accounting.nodeDepartments.set('a/main','调整后');
  accounting.rates=new Map([[example,{input:0,output:0,cacheRead:0,cacheWrite:0}]]);
  for(const [job,id] of [[emp,'a'],[role,'a'],[global,'b'],[device,'c'],[missing,'d']])send(job,{id});
  fleet.settings('a',{department:'调整后'});
  fleet.settings('c',{department:'调整后'});
  const frozen=report();
  assert.deepEqual(new Set(frozen.items.map(r=>r.key)),new Set(['员工部','节点智能体组','智能体组','设备部',null]));
  assert.equal(frozen.summary.priced,5);
  near(frozen.summary.costUsd,105/1_000_000);
  assert.equal(accounting.report().find(r=>r.agent==='main').costUsd,0);
  assert.equal(report({department:'节点智能体组',agent:'main',node:'a',source:'manual',model:example}).summary.reported,1);
  assert.equal(report({agent:'writer'}).summary.reported,0);
  assert.equal(report({department:''}).summary.reported,1);
  assert.equal(report({group:'agent'}).items.find(r=>r.key==='main').reported,3);
  access.job(master,{...task,pin:'a'});
  send(claim());
  assert.equal(count(p,'ledger_rates'),2);
  const free=report({department:'调整后'}).summary;
  assert.equal(free.priced,1);
  assert.equal(free.costUsd,0);
  assert.equal(free.unpriced,0);
  const stored=JSON.stringify([report(),p.sql('SELECT * FROM ledger_entries').all(),p.sql('SELECT * FROM ledger_rates').all()]);
  for(const text of ['private-',emp.lease,role.lease,'不使用角色映射'])assert.ok(!stored.includes(text));
});

test('rollback after a cached rate version cannot orphan claims or attach a later price',t=>{
  const {p,accounting,hello,claim,send,report}=fixture(t);
  hello();
  p.create(task);
  assert.throws(()=>p.transaction(()=>{claim();throw Error('rollback');}),/rollback/);
  for(const name of ['ledger_rates','ledger_entries','job_attempts'])assert.equal(count(p,name),0);
  const first=claim();
  assert.equal(count(p,'ledger_rates'),1);
  assert.deepEqual(send(first),{ok:true});
  assert.deepEqual(send(first,{instance:'replacement'}),{ok:true,duplicate:true});
  p.ledger.record(first.id,1,p.clock());
  assert.equal(count(p,'usage_runs'),1);
  assert.equal(count(p,'ledger_entries'),1);
  accounting.rates=new Map([[example,{cacheWrite:3,cacheRead:1,output:5,input:2}]]);
  p.create(task);
  const job=claim();
  assert.equal(count(p,'ledger_rates'),1);
  p.db.exec(`CREATE TRIGGER reject_post BEFORE UPDATE ON ledger_entries
    BEGIN SELECT RAISE(ABORT,'ledger failure'); END`);
  assert.throws(()=>send(job),/ledger failure/);
  assert.equal(p.get(job.id).status,'running');
  assert.equal(count(p,'usage_runs'),1);
  p.db.exec('DROP TRIGGER reject_post');
  send(job);
  near(report().summary.costUsd,42/1_000_000);
  assert.equal(p.sql('PRAGMA foreign_key_check').get(),undefined);
});

test('known totals are separate from incomplete, unpriced, genuinely free and absent usage',t=>{
  const {p,accounting,hello,dispatch,send,report}=fixture(t);
  accounting.rates=new Map([[example,{input:2,output:5}],['fixture/free',{input:0,output:0}]]);
  hello();
  const raw={provider:'fixture',model:'assistant',input:3,output:2};
  send(dispatch(),{usage:raw});
  send(dispatch(),{ok:false,usage:{...raw,model:'free'}});
  send(dispatch(),{usage:{...raw,model:'unknown'}});
  send(dispatch(),{uncertain:true,usage:{...raw,cacheRead:1}});
  send(dispatch(),{usage:{...raw,total:7}});
  send(dispatch(),{usage:{total:10}});
  send(dispatch(),{usage:null});
  const all=report().summary;
  assert.deepEqual(all,{reported:7,succeeded:5,failed:1,uncertain:1,unreported:0,legacy:0,
    priced:2,unpriced:5,tokens:null,knownTokens:38,knownCostUsd:16/1_000_000,costUsd:null});
  assert.equal(report({model:'fixture/free'}).summary.costUsd,0);
  assert.equal(report({model:''}).summary.reported,2);
  assert.equal(report({quality:'unpriced'}).summary.reported,5);
  assert.equal(report({quality:'unpriced',model:example}).summary.tokens,13);
  assert.deepEqual(p.sql('SELECT priceState,count(*) n FROM ledger_entries GROUP BY 1 ORDER BY 1').all().map(r=>[r.priceState,r.n]),
    [['incomplete_usage',3],['missing_rate',2],['priced',2]]);
});

test('old and in-flight claims cannot inherit a new department, source or price',t=>{
  const {p,access,hello,accounting,claim,dispatch,send,report}=fixture(t,{
    ...defaults,AGENT_DEPARTMENTS:'{"main":"after-upgrade"}'},{install:false});
  hello();
  const old=dispatch();
  send(old);
  p.sql('DELETE FROM usage_nodes WHERE jobId=?').run(old.id);
  access.job(master,task);
  const pending=claim();
  new Ledger(p,accounting);
  send(pending,{ok:false});
  assert.equal(count(p,'ledger_entries'),0);
  assert.deepEqual(report({quality:'legacy'}).summary,{...values,reported:2,succeeded:1,failed:1,
    unpriced:2,legacy:2,knownTokens:16,tokens:16,costUsd:null});
  assert.equal(report({quality:'unpriced',source:'',department:'',model:example}).summary.reported,2);
  assert.equal(report({node:''}).summary.legacy,1);
  assert.equal(report({node:'a'}).summary.failed,1);
  assert.equal(report({source:'manual'}).summary.reported,0);
  assert.equal(report({group:'agent'}).items[0].key,'main');
  send(dispatch());
  assert.equal(report({department:'after-upgrade'}).summary.priced,1);
  assert.equal(report({group:'source'}).items[0].key,null);
});

test('a late report moves to the receiving month after a restart and retains the original node, agent and price',t=>{
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(root,'ledger-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'pool.sqlite'),time=Date.UTC(2027,0,31,23,58);
  const first=fixture(t,{...defaults,AGENT_DEPARTMENTS:'{"alpha":"old"}'},{file,time});
  first.hello('a','alpha');
  first.fleet.agentSettings('a','alpha',{roles:['writer'],limit:2,paused:false},'admin');
  const old=first.dispatch({agent:'writer',byRole:true,maxAttempts:2,safeToReplay:true});
  first.set(time+45000);
  first.p.expire();
  const jan={month:'2027-01',zone:'UTC'},feb={month:'2027-02',zone:'UTC'};
  const absent=first.report({...jan,quality:'unreported',department:'old',node:'a',agent:'alpha',model:''});
  assert.deepEqual(absent.summary,{...values,unreported:1,tokens:null,costUsd:null});
  assert.equal(first.report({...jan,quality:'unpriced'}).total,0);
  assert.equal(first.report({zone:'Asia/Shanghai'}).month,'2027-02');
  first.p.close();
  const next=fixture(t,{MODEL_RATES:JSON.stringify({[example]:{input:0,output:0,cacheRead:0,cacheWrite:0}}),
    AGENT_DEPARTMENTS:'{"alpha":"new","beta":"other"}'},{file,time:Date.UTC(2027,1,1,0,1)});
  next.hello('b','beta');
  next.fleet.agentSettings('b','beta',{roles:['writer'],limit:2,paused:false},'admin');
  const second=next.claim('b');
  assert.equal(second.id,old.id);
  next.send(second,{id:'b'});
  assert.equal(next.report(jan).summary.unreported,1);
  assert.equal(next.report(feb).summary.costUsd,0);
  assert.deepEqual(next.send(old),{ok:true,late:true});
  assert.deepEqual(next.send(old,{instance:'another'}),{ok:true,duplicate:true});
  assert.equal(next.p.get(old.id).status,'succeeded');
  assert.deepEqual(next.report(jan).summary,values);
  const oldCharge=next.report({...feb,node:'a',agent:'alpha',department:'old'}).summary;
  assert.equal(oldCharge.uncertain,1);
  near(oldCharge.costUsd,21/1_000_000);
  assert.equal(next.report({...feb,node:'b',agent:'beta',department:'other'}).summary.succeeded,1);
  assert.equal(next.report({...feb,department:'new'}).total,0);
  assert.deepEqual(next.report(feb).summary,{...values,reported:2,priced:2,succeeded:1,uncertain:1,
    tokens:16,knownTokens:16,costUsd:21/1_000_000,knownCostUsd:21/1_000_000});
  assert.equal(count(next.p,'ledger_rates'),2);
});

test('source classification follows the owning subsystem including late module registration',t=>{
  const {p,access,hello,claim,dispatch,send,report,set}=fixture(t);
  hello();
  send(dispatch());
  access.job(master,task);
  send(claim());
  for(const owner of ['app:private-app','integration:private-integration']){
    p.create(task,null,false,{owner});
    send(claim());
  }
  const workflow=new Workflows(p);
  const schedules=new Schedules(p,access);
  prepareTrials(p);
  startTrials(p,master,{confirm:true,targets:[{node:'a',agent:'main',version:trialVersion(p.nodes()[0],'main')}]},'trial');
  send(claim());
  workflow.start({name:'Task',steps:[task,{...task,agent:'more'}]},'admin');
  send(claim());
  const plan={name:'plan',...task,time:'09:00',zone:'UTC',days:[1,2,3,4,5,6,7],limit:2};
  const {nextAt}=schedules.create(master,{...plan,confirm:true,expectedNextAt:schedules.preview(master,plan).slots[0]},'plan');
  set(nextAt);hello();schedules.tick();
  send(claim());
  const result=report({group:'source'});
  assert.deepEqual(result.items.map(r=>r.key),['app','integration','manual','other','schedule','trial','workflow']);
  for(const {key} of result.items)assert.equal(report({source:key}).summary.succeeded,1);
  assert.ok(!JSON.stringify(result).includes('private-'));
});


test('aggregate precision loss never produces a fabricated token total or zero price',t=>{
  const {p,accounting,hello,dispatch,send,report}=fixture(t);
  hello();
  send(dispatch(),{usage:{total:Number.MAX_SAFE_INTEGER}});
  assert.equal(report().summary.tokens,Number.MAX_SAFE_INTEGER);
  send(dispatch(),{usage:{total:1}});
  const result=report().summary;
  assert.equal(result.tokens,null);
  assert.equal(result.knownTokens,null);
  for(const input of [Number.MAX_VALUE,Number.MIN_VALUE]){
    accounting.rates=new Map([[example,{input,output:0}]]);
    send(dispatch(),{usage:{provider:'fixture',model:'assistant',input:3,output:0}});
  }
  assert.equal(p.sql("SELECT count(*) n FROM ledger_entries WHERE priceState='overflow'").get().n,2);
  const overflow=report({model:example}).summary;
  assert.equal(overflow.unpriced,2);
  assert.equal(overflow.knownCostUsd,null);
  assert.equal(overflow.costUsd,null);
  assert.equal(overflow.tokens,6);
  accounting.rates=new Map([['fixture/large',{input:5e15,output:0}]]);
  for(let i=0;i<2;i++)send(dispatch(),{usage:{provider:'fixture',model:'large',input:1_000_000,output:0}});
  const large=report({model:'fixture/large'}).summary;
  assert.equal(large.priced,2);
  assert.equal(large.knownCostUsd,null);
  assert.equal(large.costUsd,null);
});

test('posting and unreported attempt filters honor both halves of a repeated month boundary',t=>{
  const {p,report}=fixture(t);
  const params={month:'2009-11',zone:'America/St_Johns'};
  const {segments}=monthRange(params.month,params.zone);
  assert.equal(segments.length,2);
  const insert=p.sql('INSERT INTO usage_runs(jobId,attempt,agent,ok,recordedAt,tokens) VALUES(?,1,?,1,?,1)');
  const pending=p.sql(`INSERT INTO job_attempts(jobId,attempt,agent,node,startedAt,endedAt,outcome)
    VALUES(?,1,'main','a',?,?,'uncertain')`);
  for(const {from,until} of segments){
    for(const at of [from-1,from,until-1,until]){
      insert.run('j'+at,'main',at);
      pending.run('p'+at,at-500,at);
    }
  }
  const view=report(params);
  assert.equal(view.summary.reported,4);
  assert.equal(view.summary.unreported,4);
  assert.equal(view.summary.knownTokens,4);
  assert.equal(view.summary.tokens,null);
  for(const [month,n] of [['2009-10',3],['2009-12',1]]){
    const other=report({...params,month});
    assert.equal(other.summary.reported,n);
    assert.equal(other.summary.unreported,n);
  }
});

test('pagination preserves the whole filtered summary and enforces the export cap',t=>{
  const {p,report}=fixture(t);
  const params={group:'agent'};
  p.sql(`WITH RECURSIVE rows(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM rows WHERE i<5001)
    INSERT INTO usage_runs(jobId,attempt,agent,ok,recordedAt,tokens,provider,model)
    SELECT 'j'||i,1,'agent'||i,1,?,i,'fixture',CASE WHEN i=5001 THEN 'other' ELSE 'assistant' END FROM rows`).run(now);
  const first=report(params),second=report({...params,page:2}),last=report({...params,page:251}),empty=report({...params,page:252});
  assert.equal(first.total,5001);
  assert.equal(first.page,1);
  assert.equal(first.summary.tokens,5001*5002/2);
  for(const view of [second,last,empty])assert.deepEqual(view.summary,first.summary);
  assert.equal(first.items.length,20);
  assert.equal(new Set(first.items.concat(second.items).map(r=>r.key)).size,40);
  assert.equal(last.items.length,1);
  assert.deepEqual(empty.items,[]);
  assert.throws(()=>report(params,{all:true}),{status:413});
  const all=report({...params,page:'ignored',model:example},{all:true});
  assert.equal(all.total,5000);
  assert.equal(all.items.length,5000);
  assert.equal(all.summary.legacy,5000);
  assert.equal(all.page,1);
  assert.equal(report({...params,agent:'agent100'}).summary.tokens,100);
});

test('query parameters reject ambiguity, invalid ranges and unsupported filters',t=>{
  const {report}=fixture(t);
  for(const raw of ['month=2027-1','month=','month=2100-01','zone=','zone=PST','zone=%2B08%3A00',
    'group=owner','group=source&group=source','group=constructor','quality=','quality=constructor',
    'quality=priced','page=1.5','page=0','page=01','page=-1','page=1234567890123456','source=legacy',
    'department=%0D','department=%20','agent=../../a','model=no-provider','node=bad%20id','key=foo']){
    assert.throws(()=>report(raw),{status:400},raw);
  }
  for(const group of ['source','node','department','agent','model']){
    assert.deepEqual(report({group,[group]:''}).items,[]);
  }
});


test('standalone pools with no fleet or dispatch services record usage without inventing a department',t=>{
  const p=new Pool({clock:()=>now});
  t.after(()=>p.close());
  const accounting=new Accounting(p,defaults);
  const ledger=new Ledger(p,accounting);
  p.heartbeat({id:'a',agents:['main'],tags:[],slots:1,mock:false,cpu:3,memory:10,running:[]});
  p.create(task);
  const {job}=p.claim('a');
  const result={id:'a',jobId:job.id,lease:job.lease,ok:true,output:'private-output',usage};
  p.transaction(()=>{p.finish(result);accounting.record(result);});
  const month=ledger.report(query({source:'other',node:'a'}));
  assert.equal(month.total,1);
  assert.equal(month.items[0].key,null);
  assert.equal(month.items[0].priced,1);
  near(month.summary.costUsd,21/1_000_000);
});
