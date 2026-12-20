import test from 'node:test';
import assert from 'node:assert/strict';
import {Pool} from '../lib/pool.mjs';
import {Access,master} from '../lib/access.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {Accounting} from '../lib/accounting.mjs';
import {Workflows} from '../lib/business.mjs';
import {quarantine} from '../lib/snapshot.mjs';
import {prepareTrials,startTrials,getTrial,listTrials} from '../lib/trials.mjs';
import {trialPrompt,releaseVersion} from '../lib/protocol.mjs';
import {trialVersion} from '../lib/trial-target.mjs';

const pair=(node='a',agent='main')=>({node,agent});
const body=(...targets)=>({targets,confirm:true});
const first=body(pair()),two=body(pair(),pair('b','editor'));
const total=(p,name)=>p.sql('SELECT count(*) n FROM '+name).get().n;

function fixture(t,demo=false){
  let now=100000;
  const p=new Pool({demo,clock:()=>now});
  t.after(()=>p.close());
  const access=new Access(p),fleet=new Fleet(p),account=new Accounting(p,{});
  new Workflows(p);
  prepareTrials(p);
  const hello=(id='a',patch={},extra={})=>{
    const machine={ready:true,gateway:true,checkedAt:now,fingerprint:id.repeat(64),skills:[],version:'2026.12.14',
      model:'fixture/default',agents:[{id:'main',model:'fixture/main'},{id:'editor',model:'fixture/editor'}],...patch};
    fleet.heartbeat({id,instance:id,workerVersion:releaseVersion,mock:demo,agents:machine.agents.map(a=>a.id),
      tags:[],slots:2,cpu:2,memory:5,running:[],machine,...extra});
  };
  hello();hello('b');
  const user=(role='operator',id=role)=>{
    const {token}=access.issue({id,role,agents:['main'],department:'office'},master);
    return access.authenticate('Bearer '+token);
  };
  const preview=(data=first)=>{
    if(!Array.isArray(data?.targets))return data;
    const nodes=p.nodes();
    return {...data,targets:data.targets.map(target=>{
      const n=nodes.find(n=>n.id===target?.node);
      return n && !Object.hasOwn(target,'version')?{...target,version:trialVersion(n,target.agent)}:target;
    })};
  };
  const create=(id,data=first,u=master)=>startTrials(p,u,preview(data),id);
  const finish=(node='a',result={ok:true,output:'CLAWPOOL_OK'})=>{
    const {job}=p.claim(node);
    const reply={id:node,jobId:job.id,lease:job.lease,usage:{total:12},...result};
    p.transaction(()=>{p.finish(reply);account.record(reply);});
    return job;
  };
  return {p,access,fleet,account,hello,user,create,finish,preview,advance:ms=>now+=ms};
}

test('one confirmed batch creates fixed direct, metered jobs and no sensitive batch fields',t=>{
  const {p,access,account,user,create,finish}=fixture(t);
  const op=user(),batch=create('verify',two,op);
  assert.equal(trialPrompt,'只回复 CLAWPOOL_OK，不要调用工具或修改任何数据。');
  const [a,b]=batch.items;
  assert.deepEqual(batch,{id:'verify',createdAt:p.clock(),items:[
    {...pair(),jobId:a.jobId,status:'queued',matched:null},
    {...pair('b','editor'),jobId:b.jobId,status:'queued',matched:null}
  ]});
  for(const {node,agent,jobId} of batch.items){
    const j=p.get(jobId);
    assert.equal(j.agent,agent);
    assert.equal(j.pin,node);
    assert.equal(j.prompt,trialPrompt);
    assert.equal(j.byRole,false);
    assert.equal(j.maxAttempts,1);
    assert.equal(j.timeoutSec,120);
    assert.equal(j.safeToReplay,false);
    assert.equal(j.desktop,false);
    assert.equal(j.skill,'');
    assert.ok(access.owns('user:'+op.id,jobId));
  }
  assert.equal(finish('a',{ok:true,output:'\ufeff\u00a0\nCLAWPOOL_OK\u2007\t'}).id,a.jobId);
  assert.equal(finish('b',{ok:true,output:'CLAWPOOL_OK secret-output'}).id,b.jobId);
  const result=getTrial(p,op,'verify');
  assert.deepEqual(result.items.map(r=>[r.status,r.matched]),[['succeeded',true],['succeeded',false]]);
  assert.deepEqual(p.trials.successes(),[{...pair(),updatedAt:p.clock()}]);
  assert.equal(account.report().reduce((n,r)=>n+r.tokens,0),24);
  const audit=p.sql('SELECT actor,action,target FROM audits ORDER BY seq').all();
  assert.equal(audit.length,2);
  for(const [i,row] of audit.entries()){
    assert.equal(row.actor,op.id);
    assert.ok(row.target.includes(batch.items[i].jobId));
  }
  assert.doesNotMatch(JSON.stringify([result,listTrials(p,op),audit]),/CLAWPOOL_OK|secret-output|prompt|lease|不要调用/);
});

test('requests require explicit confirmation, exact fields, bounded distinct valid targets and valid keys',t=>{
  const {p,create,hello}=fixture(t);
  for(const invalid of [undefined,null,'',' bad','a.b','x'.repeat(65),3,['first']])
    assert.throws(()=>create(invalid),{status:400});
  for(const data of [null,false,[],{},body(),{targets:first.targets},{...first,confirm:1},{...first,confirm:'true'},
    {...first,confirm:false},{...first,prompt:'change'},{...first,targets:'a'},{...first,targets:[null]},
    body(pair(),pair()),body({...pair(),pin:'a'}),body({...pair(),maxAttempts:2}),body({node:'a'}),
    body(pair('a','')),body(pair('bad id')),body(['a','main']),body(...Array.from({length:11},(_,i)=>pair('a','m'+i)))])
    assert.throws(()=>create('same',data),{status:400});
  assert.throws(()=>startTrials(p,master,first,'same'),{status:400});
  for(const version of [null,undefined,0,{},'g'.repeat(64),'c'.repeat(63),'a'.repeat(65)]){
    assert.throws(()=>create('same',body({...pair(),version})),{status:400});
  }
  assert.equal(total(p,'jobs'),0);
  assert.equal(total(p,'audits'),0);
  const agents=Array.from({length:10},(_,i)=>({id:'m'+i}));
  hello('a',{agents});
  const batch=create('same',body(...agents.map(a=>pair('a',a.id))));
  assert.equal(batch.items.length,10);
});

test('new batches compare every preview, while repeated requests compare the original versions only',t=>{
  const {p,create,preview,hello}=fixture(t);
  const saved=preview(two);
  hello('b',{model:'fixture/new-model'});
  assert.throws(()=>create('batch',saved),{status:409});
  for(const table of ['jobs','audits','trial_batches','trial_items'])assert.equal(total(p,table),0);
  const current=preview(two);
  const batch=create('batch',current);
  assert.equal(batch.items.length,2);
  hello('b',{model:'fixture/another-model'});
  const replay=create('batch',current);
  assert.deepEqual(replay,{...getTrial(p,master,'batch'),duplicate:true});
  assert.deepEqual(replay.items.map(r=>r.status),['queued','cancelled']);
  assert.throws(()=>create('batch',saved),{status:409});
  assert.throws(()=>create('batch',two),{status:409});
  assert.equal(total(p,'jobs'),2);
  const visible=JSON.stringify([replay,listTrials(p,master),p.sql('SELECT * FROM audits').all()]);
  for(const target of current.targets)assert.ok(!visible.includes(target.version));
});

test('only active staff may access their own batches, including after revocation',t=>{
  const {p,user,access,create}=fixture(t);
  const op=user(),other=user('admin','other');
  create('owned',first,op);
  for(const stranger of [master,other]){
    assert.throws(()=>getTrial(p,stranger,'owned'),{status:404});
    assert.deepEqual(listTrials(p,stranger),{items:[],nextBefore:null});
  }
  const second=create('owned',body(pair('b')),other);
  assert.notEqual(second.items[0].jobId,getTrial(p,op,'owned').items[0].jobId);
  access.revoke(op.id,master);
  for(const denied of [user('viewer'),user('employee'),op,null,{id:'missing',role:'operator'}]){
    assert.throws(()=>create('forbidden',first,denied),{status:403});
    assert.throws(()=>getTrial(p,denied,'owned'),{status:403});
    assert.throws(()=>listTrials(p,denied),{status:403});
  }
  assert.equal(total(p,'trial_batches'),2);
  assert.equal(create('new').items[0].status,'queued');
});

test('batch idempotency survives state changes and does not consume regular job keys',t=>{
  const {p,create,access,user}=fixture(t);
  const regular=access.job(master,{pin:'a',agent:'main',prompt:'regular'},'same');
  const batch=create('same',two);
  assert.notEqual(regular.id,batch.items[0].jobId);
  assert.equal(access.receipt(master,'same').id,regular.id);
  const other=user();
  assert.throws(()=>create('new',first,other),{status:409});
  p.action(regular.id,'cancel');
  assert.equal(p.claim('a').job.id,batch.items[0].jobId);
  assert.throws(()=>create('new',first,other),{status:409});
  p.action('a','pause');
  const current=getTrial(p,master,'same');
  assert.equal(current.items[0].matched,null);
  assert.deepEqual(create('same',two),{...current,duplicate:true});
  assert.throws(()=>create('same',first),{status:409});
  assert.throws(()=>create('same',body(...two.targets.toReversed())),{status:409});
  assert.equal(total(p,'jobs'),3);
  assert.equal(total(p,'audits'),2);
  assert.throws(()=>access.receipt(master,'new'),{status:404});
});

test('all targets must be online, ready, installed, authorized and outside maintenance',t=>{
  const {p,hello,fleet,create}=fixture(t,true);
  const reject=()=>{
    assert.throws(()=>create('batch',two),{status:409});
    for(const table of ['jobs','audits','trial_batches','trial_items','trial_heads'])assert.equal(total(p,table),0);
  };
  for(const patch of [{ready:false},{gateway:false},{checkedAt:p.clock()-90000},{agents:[{id:'main'}]}]){
    hello('b',patch);reject();
  }
  hello('b',{}, {agents:['main']});reject();
  hello('b',{}, {delivery:{pending:0,oldestAt:null,expired:0,blocked:true,fault:true}});reject();
  hello('b');
  p.action('b','pause');reject();p.action('b','resume');
  p.sql("UPDATE nodes SET lastSeen=0 WHERE id='b'").run();reject();hello('b');
  p.sql("INSERT INTO operations (id,node,kind,args,status,actor,createdAt,updatedAt) VALUES('op','b','probe','{}','running','admin',1,1)").run();
  reject();p.sql("UPDATE operations SET status='done'").run();
  fleet.settings('b',{allowedAgents:['main']});reject();
  fleet.settings('b',{allowedAgents:null});
  for(const paused of [true,false]){
    fleet.agentSettings('b','editor',{roles:[],paused,limit:1},'admin');
    if(paused)reject();
  }
  assert.equal(create('batch',two).items.length,2);
});

test('a failure after the first job and audit rolls back the entire batch and its idempotency record',t=>{
  const {p,create,finish}=fixture(t);
  create('old');finish();
  const previous=p.trials.successes();
  const tables=['jobs','grants','events','audits','trial_batches','trial_items','trial_heads'];
  const counts=()=>tables.map(name=>total(p,name));
  const before=counts();
  p.db.exec(`CREATE TRIGGER reject_second BEFORE INSERT ON trial_items WHEN NEW.position=1
    BEGIN SELECT RAISE(ABORT,'second target rejected'); END`);
  assert.throws(()=>create('retry',two),/second target rejected/);
  assert.deepEqual(counts(),before);
  assert.deepEqual(p.trials.successes(),previous);
  assert.throws(()=>getTrial(p,master,'retry'),{status:404});
  p.db.exec('DROP TRIGGER reject_second');
  assert.equal(create('retry',two).items.length,2);
});

test('same-Mac trial receipts reject partial, reordered or inconsistent rows without replay or disclosure',t=>{
  const {p,create,user,preview,finish}=fixture(t);
  const operator=user(),id='same-mac',targets=preview(body(pair(),pair('a','editor')));
  const initial=create(id,targets,operator);
  const read=()=>getTrial(p,operator,id);
  assert.deepEqual(read(),initial);
  assert.match(p.sql('SELECT targetDigest FROM trial_batches').get().targetDigest,/^[a-f0-9]{64}$/);
  for(const sql of [
    "DELETE FROM trial_heads WHERE agent='editor'; DELETE FROM trial_items WHERE position=1",
    "UPDATE trial_items SET position=2 WHERE position=1",
    "UPDATE trial_items SET position=3 WHERE position=1; UPDATE trial_items SET position=1 WHERE position=0; UPDATE trial_items SET position=0 WHERE position=3",
    "UPDATE trial_items SET version=lower(hex(zeroblob(32))) WHERE position=1",
    "UPDATE jobs SET agent='main' WHERE agent='editor'",
    "UPDATE jobs SET agent='another' WHERE agent='editor'",
    "UPDATE jobs SET pin='b' WHERE agent='editor'",
    "UPDATE grants SET owner='user:other'",
    "UPDATE trial_items SET matched=1 WHERE position=0",
    "UPDATE jobs SET status='succeeded',node=pin",
    "UPDATE trial_batches SET createdAt=createdAt+1"
  ]){
    p.db.exec('SAVEPOINT damage');
    try{
      p.db.exec(sql);
      for(const act of [read,()=>listTrials(p,operator),()=>create(id,targets,operator)])assert.throws(act,{status:409});
      assert.deepEqual(listTrials(p,master),{items:[],nextBefore:null});
      assert.equal(total(p,'jobs'),2);
      assert.equal(total(p,'audits'),2);
    }finally{p.db.exec('ROLLBACK TO damage; RELEASE damage');}
  }
  finish();finish('a',{ok:false,output:'unavailable'});
  const completed=read();
  assert.deepEqual(completed.items.map(i=>[i.status,i.matched]),[['succeeded',true],['failed',null]]);
  assert.deepEqual(create(id,targets,operator),{...completed,duplicate:true});
  assert.deepEqual(listTrials(p,operator),{items:[completed],nextBefore:null});
  assert.doesNotMatch(JSON.stringify(completed),/targetDigest|version|unavailable/);
});

test('legacy trial receipts survive schema upgrade without inferring a digest from existing members',t=>{
  const {p,create,preview,finish}=fixture(t);
  const targets=preview(body(pair(),pair('a','editor')));
  create('older',targets);finish();finish();
  const older=getTrial(p,master,'older');
  p.db.exec('ALTER TABLE trial_batches DROP COLUMN targetDigest');
  prepareTrials(p);prepareTrials(p);
  assert.equal(p.sql('SELECT targetDigest FROM trial_batches').get().targetDigest,null);
  assert.deepEqual(getTrial(p,master,'older'),older);
  assert.deepEqual(create('older',targets),{...older,duplicate:true});
  const recent=create('recent',targets);
  assert.deepEqual(listTrials(p,master),{items:[recent,older],nextBefore:null});
  p.db.exec("UPDATE trial_items SET position=2 WHERE batch=(SELECT seq FROM trial_batches WHERE id='older') AND position=1");
  assert.throws(()=>getTrial(p,master,'older'),{status:409});
  assert.deepEqual(getTrial(p,master,'recent'),recent);
});

test('unclaimed trials expire before claim at ten minutes, leaving regular and running jobs alone',t=>{
  const {p,create,advance,hello,access}=fixture(t);
  const {items:[running,waiting]}=create('expires',two);
  const regular=access.job(master,{pin:'b',agent:'editor',prompt:'ordinary'});
  advance(599999);
  hello();hello('b');
  p.expire();
  assert.equal(p.get(waiting.jobId).status,'queued');
  const current=p.claim('a').job;
  assert.equal(current.id,running.jobId);
  advance(1);
  assert.equal(p.claim('b').job.id,regular.id);
  assert.equal(p.get(waiting.jobId).status,'cancelled');
  assert.equal(p.get(waiting.jobId).attempts,0);
  assert.equal(p.get(running.jobId).status,'running');
  p.finish({id:'a',jobId:current.id,lease:current.lease,ok:true,output:'CLAWPOOL_OK'});
  assert.deepEqual(p.trials.successes(),[{...pair(),updatedAt:p.clock()}]);
  p.expire();p.expire();
  assert.equal(total(p,'audits'),3);
  assert.equal(create('expires',two).items[1].status,'cancelled');
  create('new',body(pair('b','editor')));
  advance(600001);
  p.expire();
  assert.equal(getTrial(p,master,'new').items[0].status,'cancelled');
  assert.equal(total(p,'audits'),5);
});

test('the newest trial controls acceptance even for tied timestamps, retries cannot bypass consent',t=>{
  const {p,create,finish,access}=fixture(t);
  const successes=()=>p.trials.successes();
  access.job(master,{pin:'a',agent:'main',prompt:trialPrompt});
  finish();
  assert.deepEqual(successes(),[]);
  const valid={...pair(),updatedAt:p.clock()};
  for(const [label,result,status,matched] of [
    ['incorrect',{ok:true,output:'clawpool_ok'},'succeeded',false],
    ['hidden',{ok:true,output:'CLAWPOOL_OK\u200b'},'succeeded',false],
    ['failed',{ok:false,output:'CLAWPOOL_OK'},'failed',null],
    ['review',{uncertain:true,output:'CLAWPOOL_OK'},'review',null]
  ]){
    create('positive-'+label);finish();
    assert.deepEqual(successes(),[valid]);
    const {items:[item]}=create(label);
    assert.deepEqual(successes(),[]);
    const job=p.claim('a').job;
    assert.deepEqual(successes(),[]);
    p.finish({id:'a',jobId:job.id,lease:job.lease,...result});
    assert.deepEqual(successes(),[]);
    assert.deepEqual(getTrial(p,master,label).items,[{...item,status,matched}]);
    if(status!=='succeeded'){
      assert.match(p.get(item.jobId).retryBlocked,/验收试单/);
      assert.throws(()=>p.action(item.jobId,'retry',1),{status:409});
    }
  }
  const regular=access.job(master,{agent:'main',prompt:trialPrompt,pin:'a'});
  finish('a',{ok:false,output:'regular failure'});
  assert.deepEqual(p.action(regular.id,'retry',1),{ok:true});
});

test('only affected models lose live evidence and pending consent, including individual Agent removal',t=>{
  const {p,hello,create,finish}=fixture(t);
  const sameMac=body(pair(),pair('a','editor'));
  create('pair',sameMac);finish();finish();
  const before=getTrial(p,master,'pair');
  assert.equal(p.trials.successes().length,2);
  const agents=[{id:'editor',model:'fixture/editor'},{id:'main',model:'fixture/main'}];
  hello('a',{agents,hostname:'cosmetic'});
  assert.equal(p.trials.successes().length,2);
  hello('a',{agents:[agents[0],{id:'main',model:'fixture/new'}]});
  assert.deepEqual(p.trials.successes(),[{...pair('a','editor'),updatedAt:p.clock()}]);
  hello('a');
  assert.equal(p.trials.successes().length,1);
  assert.deepEqual(getTrial(p,master,'pair'),before);
  const next=create('pending',sameMac);
  hello('a',{agents:[agents[1]]});
  assert.deepEqual(getTrial(p,master,'pending').items.map(i=>i.status),['queued','cancelled']);
  hello('a');
  assert.equal(p.claim('a').job.id,next.items[0].jobId);
  hello('a',{agents:[{id:'main',model:'fixture/changed'},agents[0]]});
  assert.equal(p.claim('a').job,null);
  assert.equal(getTrial(p,master,'pending').items[0].status,'running');
  assert.throws(()=>create('another'),{status:409});
});

test('Worker, OpenClaw, default model or hardware changes revoke evidence and cancel unclaimed trials',t=>{
  const {p,hello,create,finish,advance}=fixture(t);
  const changed=[
    ()=>hello('a',{model:'fixture/other'}),
    ()=>hello('a',{version:'2027.1.1'}),
    ()=>hello('a',{}, {workerVersion:'1.2.3'}),
    ()=>p.trials.observe('a',{fingerprint:'a'},{fingerprint:'b'}),
    ()=>p.trials.observe('a',null,null)
  ];
  for(const [i,change] of changed.entries()){
    hello();
    create('passes-'+i);finish();
    const batch=create('pending-'+i,body(pair('a','editor')));
    assert.equal(p.trials.successes().length,1);
    change();
    assert.deepEqual(p.trials.successes(),[]);
    assert.equal(getTrial(p,master,batch.id).items[0].status,'cancelled');
    assert.equal(getTrial(p,master,'passes-'+i).items[0].matched,true);
    assert.equal(p.claim('a').job,null);
  }
  const audits=total(p,'audits');
  advance(600001);p.expire();
  assert.equal(total(p,'audits'),audits);
});

test('an in-flight trial remains historical if its target changes while executing',t=>{
  const {p,create,hello}=fixture(t);
  create('started');
  const {job}=p.claim('a');
  hello('a',{version:'2027.1.1'});
  p.finish({id:'a',jobId:job.id,lease:job.lease,ok:true,output:'CLAWPOOL_OK'});
  assert.equal(getTrial(p,master,'started').items[0].matched,true);
  assert.deepEqual(p.trials.successes(),[]);
  create('reconfirm');
});

test('recovery retires historic evidence and queued jobs without reactivating previous request IDs',t=>{
  const {p,create,finish,hello,preview}=fixture(t);
  const original=preview();
  create('verified',original);finish();
  create('queued',body(pair('b')));
  assert.equal(p.trials.successes().length,1);
  assert.equal(quarantine(p.db).jobs,1);
  prepareTrials(p);
  assert.deepEqual(p.trials.successes(),[]);
  assert.equal(getTrial(p,master,'queued').items[0].status,'cancelled');
  const receipt=create('verified',original);
  assert.equal(receipt.duplicate,true);
  assert.equal(receipt.items[0].matched,true);
  assert.equal(total(p,'jobs'),2);
  hello();p.action('a','resume');
  assert.deepEqual(p.trials.successes(),[]);
  create('after-recovery');finish();
  assert.equal(p.trials.successes().length,1);
  assert.equal(p.sql('PRAGMA foreign_key_check').get(),undefined);
});

test('owner history is stable at equal timestamps and never leaks jobs, outputs or other batches across pages',t=>{
  const {p,user,create}=fixture(t),op=user();
  const send=(id,owner)=>{
    const {items:[item]}=create(id,first,owner);
    p.action(item.jobId,'cancel');
  };
  for(let i=0;i<24;i++){
    send('trial-'+i,op);
    send('private-'+i,master);
  }
  const recent=listTrials(p,op);
  assert.equal(recent.items.length,20);
  assert.ok(Number.isSafeInteger(recent.nextBefore));
  send('latest',op);
  const earlier=listTrials(p,op,new URLSearchParams({before:recent.nextBefore}));
  assert.equal(earlier.nextBefore,null);
  assert.deepEqual([...recent.items,...earlier.items].map(x=>x.id),Array.from({length:24},(_,i)=>'trial-'+(23-i)));
  assert.equal(getTrial(p,op,'trial-0').items[0].status,'cancelled');
  for(const invalid of ['before=-1','before=0','before=1&before=2','before=9007199254740992','after=1',
    'owner=admin','before=','before=1&owner=admin','before=1.25'])
    assert.throws(()=>listTrials(p,op,new URLSearchParams(invalid)),{status:400});
});
