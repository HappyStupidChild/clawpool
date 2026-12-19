import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {Pool} from '../lib/pool.mjs';
import {Accounting} from '../lib/accounting.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {attempts} from '../lib/attempts.mjs';
import {snapshot,recover} from '../lib/snapshot.mjs';
import {prepareDeliveries,trackClaim,finishDelivery,lateResult,lateList,lateSummary} from '../lib/deliveries.mjs';

const beat={id:'a',agents:['main'],tags:[],slots:64,mock:false,cpu:3,memory:10,running:[]};
const task={agent:'main',prompt:'private-request'};
const day=86400_000;
const duplicate={ok:true,duplicate:true},late={ok:true,late:true};
const count=(p,table)=>p.sql('SELECT count(*) n FROM '+table).get().n;
const report=(job,fields={ok:true})=>({id:'a',instance:'first',durable:true,jobId:job.id,lease:job.lease,
  output:'private-output',...fields});
function scratch(t){
  const parent=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(parent,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(parent,'delivery-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  return dir;
}
function setup(t){
  let now=100000;
  const p=new Pool({clock:()=>now});
  t.after(()=>p.close());
  const accounting=new Accounting(p,{});
  prepareDeliveries(p);
  p.heartbeat(beat);
  const advance=ms=>now+=ms;
  const expire=()=>{advance(45000);p.expire();};
  const claim=(id='a')=>p.transaction(()=>{
    const {job}=p.claim(id);
    trackClaim(p,id,job);
    return job;
  });
  const dispatch=(data={})=>{p.create({...task,...data});return claim();};
  const send=body=>p.transaction(()=>finishDelivery(p,accounting,body));
  return {p,accounting,advance,expire,claim,dispatch,send};
}

test('a durable receipt follows the authorized Mac across instances without relabeling later attempts',t=>{
  const {p,accounting,dispatch,claim,send}=setup(t);
  const first=dispatch({maxAttempts:2});
  const body=report(first,{ok:false,usage:{input:2,output:3,private:'discard'}});
  const proof=p.sql('SELECT * FROM delivery_leases').get();
  assert.deepEqual(Object.keys(proof),['jobId','attempt','node','digest','validUntil']);
  assert.equal(proof.digest.length,32);
  assert.ok(!JSON.stringify(proof).includes(first.lease));
  assert.deepEqual(send(body),{ok:true});
  assert.equal(count(p,'delivery_leases'),0);
  const next=claim();
  const before=p.get(first.id);
  assert.deepEqual(send({...body,instance:'second',usage:{output:3,input:2},uncertain:false}),duplicate);
  for(const patch of [{ok:true},{id:'b'},{usage:{total:5}},{output:'changed'},{lease:'another'},{durable:false}]){
    assert.throws(()=>send({...body,...patch}),{status:409});
  }
  assert.deepEqual(p.get(first.id),before);
  assert.equal(count(p,'delivery_leases'),1);
  assert.deepEqual(send(report(next,{ok:true,usage:{total:11}})),{ok:true});
  assert.deepEqual(send({...body,instance:'third'}),duplicate);
  assert.equal(count(p,'finish_receipts'),2);
  assert.equal(count(p,'delivery_leases'),0);
  assert.equal(accounting.report()[0].tokens,16);
  assert.deepEqual(attempts(p,first.id).runs.map(r=>[r.tokens,r.late]),[[11,undefined],[5,undefined]]);
});

test('legacy receipts retain their exact old digest and remain bound to a single instance',t=>{
  const {p,dispatch,send,expire}=setup(t);
  const job=dispatch();
  const old={id:'a',instance:'old',jobId:job.id,lease:job.lease,ok:true,output:'done',usage:{input:2,output:1}};
  assert.deepEqual(send({...old,usage:{output:1,input:2}}),{ok:true});
  const digest=createHash('sha256').update(JSON.stringify(old)).digest();
  assert.ok(p.sql('SELECT 1 FROM finish_receipts WHERE digest=?').get(digest));
  prepareDeliveries(p);
  assert.deepEqual(send(old),duplicate);
  assert.throws(()=>send({...old,instance:'replacement'}),{status:409});
  assert.throws(()=>send({...old,durable:true}),{status:409});
  const lost=dispatch();
  expire();
  const lateBody=report(lost);
  delete lateBody.durable;
  assert.throws(()=>send(lateBody),{status:409});
  assert.deepEqual(lateSummary(p),{total:0,latestAt:null});
  assert.equal(count(p,'usage_runs'),1);
});

test('late usage belongs to the original role assignment even after a different Mac succeeded',t=>{
  const {p,accounting,claim,expire,send,advance}=setup(t);
  const fleet=new Fleet(p);
  function register(id,agent){
    fleet.heartbeat({...beat,id,agents:[agent],instance:id,machine:{ready:true,gateway:true,checkedAt:p.clock(),
      fingerprint:id.repeat(64),agents:[{id:agent}],skills:[]}});
    fleet.agentSettings(id,agent,{roles:['writer'],limit:2,paused:false},'admin');
  }
  register('a','alpha');
  const {id}=p.create({...task,agent:'writer',byRole:true,maxAttempts:2,safeToReplay:true});
  const first=claim('a');
  expire();
  assert.equal(p.get(id).status,'queued');
  register('b','beta');
  const second=claim('b');
  assert.deepEqual(send(report(second,{id:'b',ok:true,usage:{total:13},output:'second-result'})),{ok:true});
  const before=p.get(id);
  const history=()=>p.sql('SELECT * FROM job_attempts WHERE jobId=? ORDER BY attempt').all(id);
  const original=history();
  advance(1100);
  const body=report(first,{ok:true,usage:{input:2,output:3},agent:'beta',attempt:2});
  assert.deepEqual(send(body),late);
  assert.deepEqual(send({...body,instance:'restarted'}),duplicate);
  assert.deepEqual(p.get(id),before);
  assert.deepEqual(history(),original);
  assert.equal(before.status,'succeeded');
  assert.equal(before.output,'second-result');
  assert.equal(count(p,'delivery_leases'),0);
  assert.equal(count(p,'usage_runs'),2);
  assert.deepEqual(accounting.report('pair').map(r=>[r.agent,r.succeeded,r.failed,r.uncertain??0,r.tokens]),
    [['a/alpha',0,0,1,5],['b/beta',1,0,0,13]]);
  const info={receivedAt:p.clock(),outcome:'succeeded',tokens:5};
  const [current,expired]=attempts(p,id).runs;
  assert.ok(!('late' in current));
  assert.equal(current.tokens,13);
  assert.deepEqual(expired.late,info);
  assert.equal(expired.outcome,'uncertain');
  assert.equal(expired.requeued,true);
  assert.equal(expired.tokens,5);
  assert.deepEqual(lateResult(p,id,'1'),{id,attempt:1,node:'a',agent:'alpha',...info,output:body.output});
  assert.throws(()=>lateResult(p,id,2),{status:404});
  assert.deepEqual(lateSummary(p),{total:1,latestAt:p.clock()});
  assert.deepEqual(lateList(p),{now:p.clock(),items:[{id,attempt:1,node:'a',agent:'alpha',
    receivedAt:p.clock(),outcome:'succeeded',status:'succeeded'}],nextBefore:null});
  const summary=JSON.stringify([lateSummary(p),lateList(p),attempts(p,id)]);
  for(const key of ['private-',first.lease,second.lease,'lease','digest','output','second-result'])assert.ok(!summary.includes(key));
});

test('late failure and uncertain evidence never override human resolution or unpause a queue',t=>{
  const {p,dispatch,send,expire,accounting}=setup(t);
  const reviewed=dispatch(),queued=dispatch({maxAttempts:2,safeToReplay:true});
  expire();
  p.resolve(reviewed.id,{expectedAttempt:1,note:'checked separately'},'operator');
  const decision=p.sql('SELECT * FROM resolutions').get();
  const snapshots=[reviewed,queued].map(j=>p.get(j.id));
  assert.deepEqual(send(report(reviewed,{ok:false})),late);
  assert.deepEqual(send(report(queued,{uncertain:true,usage:{total:0}})),late);
  assert.deepEqual([reviewed,queued].map(j=>p.get(j.id)),snapshots);
  assert.deepEqual(p.sql('SELECT * FROM resolutions').get(),decision);
  assert.equal(p.get(reviewed.id).status,'cancelled');
  assert.equal(p.get(queued.id).status,'queued');
  const failure=lateResult(p,reviewed.id,1);
  assert.equal(failure.outcome,'failed');
  assert.equal(failure.tokens,null);
  assert.deepEqual(attempts(p,queued.id).runs[0].late,{receivedAt:p.clock(),outcome:'uncertain',tokens:0});
  assert.equal(accounting.report()[0].uncertain,2);
  assert.equal(accounting.report()[0].failed,0);
});

test('proof requires the exact attempt, node and lease and excludes explicit reports and pre-upgrade claims',t=>{
  const {p,dispatch,send,expire}=setup(t);
  const reported=dispatch();
  const reportBody=report(reported,{uncertain:true});
  assert.deepEqual(send(reportBody),{ok:true});
  assert.equal(count(p,'delivery_leases'),0);
  p.create(task);
  const old=p.claim('a').job;
  const first=dispatch(),second=dispatch();
  expire();
  const body=report(first);
  assert.deepEqual(send({...reportBody,instance:'replacement'}),duplicate);
  for(const bad of [report(reported),report(old),{...body,id:'b'},{...body,jobId:second.id},{...body,lease:'absent'}])
    assert.throws(()=>send(bad),{status:409});
  for(const bad of [{ok:null},{output:3},{output:'x'.repeat(64001)},{ok:false,uncertain:true},{uncertain:'yes'}])
    assert.throws(()=>send({...body,...bad}),{status:400});
  assert.equal(count(p,'late_reports'),0);
  assert.equal(count(p,'delivery_leases'),2);
  assert.deepEqual(send(body),late);
  assert.deepEqual(send({...body,instance:'second'}),duplicate);
  for(const patch of [{output:'changed'},{usage:{total:23}},{ok:false}])
    assert.throws(()=>send({...body,...patch}),{status:409});
  assert.equal(count(p,'delivery_leases'),1);
  assert.equal(count(p,'late_reports'),1);
  assert.equal(count(p,'usage_runs'),2);
});

test('24h delivery window starts at the controller decision and old credentials are pruned',t=>{
  const {p,dispatch,send,expire,advance}=setup(t);
  const first=dispatch(),second=dispatch();
  // A delayed sweep must still give the Worker a full day from the decision.
  advance(60000);
  expire();
  const firstBody=report(first);
  advance(-1);
  assert.throws(()=>send(firstBody),{status:409});
  advance(day+1);
  p.expire();
  assert.deepEqual(send(firstBody),late);
  const seen=p.clock();
  advance(1);
  assert.throws(()=>send(report(second)),{status:409});
  p.expire();
  assert.equal(count(p,'delivery_leases'),0);
  advance(day-1);
  assert.deepEqual(lateSummary(p),{total:1,latestAt:seen});
  advance(1);
  assert.deepEqual(lateSummary(p),{total:0,latestAt:null});
  assert.equal(lateList(p).items.length,1);
  assert.deepEqual(send({...firstBody,instance:'later'}),duplicate);
  assert.equal(count(p,'usage_runs'),1);
});

test('two unacknowledged attempts of the same job can arrive out of order with independent receipts',t=>{
  const {p,dispatch,claim,send,expire,advance}=setup(t);
  const first=dispatch({maxAttempts:2,safeToReplay:true});
  expire();
  p.heartbeat(beat);
  const second=claim();
  expire();
  const before=p.get(first.id);
  assert.equal(before.status,'review');
  const newer=report(second,{ok:false,output:'second-only',usage:{total:8}});
  assert.deepEqual(send(newer),late);
  assert.equal(count(p,'delivery_leases'),1);
  advance(5);
  assert.deepEqual(send(report(first,{ok:true,usage:{total:3}})),late);
  assert.deepEqual(send({...newer,instance:'restarted'}),duplicate);
  assert.deepEqual(p.get(first.id),before);
  assert.equal(count(p,'delivery_leases'),0);
  assert.deepEqual(lateList(p).items.map(r=>[r.attempt,r.outcome]),[[1,'succeeded'],[2,'failed']]);
  assert.deepEqual(attempts(p,first.id).runs.map(r=>[r.attempt,r.late.tokens]),[[2,8],[1,3]]);
  assert.equal(lateResult(p,first.id,2).output,newer.output);
});

test('receipt and claim failures roll back every write, including usage and pending proofs',t=>{
  const {p,send,claim,expire}=setup(t);
  const {id}=p.create(task);
  assert.throws(()=>p.transaction(()=>{
    const {job}=p.claim('a');
    trackClaim(p,'other',job);
  }),{status:409});
  assert.equal(p.get(id).attempts,0);
  assert.equal(count(p,'job_attempts'),0);
  const body=report(claim(),{ok:true,usage:{total:4}});
  p.db.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON finish_receipts
    BEGIN SELECT RAISE(ABORT,'receipt failure'); END`);
  const empty=()=>{
    for(const table of ['finish_receipts','usage_runs','usage_nodes','late_reports'])assert.equal(count(p,table),0);
    assert.equal(count(p,'delivery_leases'),1);
  };
  assert.throws(()=>send(body),/receipt failure/);
  empty();
  assert.equal(p.get(id).status,'running');
  assert.equal(attempts(p,id).runs[0].outcome,'running');
  expire();
  assert.throws(()=>send(body),/receipt failure/);
  empty();
  assert.equal(p.get(id).status,'review');
  p.db.exec('DROP TRIGGER fail_receipt');
  assert.deepEqual(send(body),late);
  assert.deepEqual(send(body),duplicate);
  assert.equal(count(p,'delivery_leases'),0);
  assert.equal(count(p,'usage_runs'),1);
});

test('late list uses stable timestamp, job and attempt cursors without exposing result bodies',t=>{
  const {p,dispatch,send,expire,advance,claim}=setup(t);
  const jobs=Array.from({length:42},()=>dispatch());
  expire();
  for(const job of jobs)send(report(job));
  const page=before=>lateList(p,new URLSearchParams({before}));
  const first=lateList(p);
  assert.equal(first.items.length,20);
  assert.ok(first.nextBefore);
  p.heartbeat(beat);
  p.action(first.items.at(-1).id,'retry',1);
  const next=claim();
  expire();
  advance(1000);
  send(report(next,{ok:false}));
  const second=page(first.nextBefore),third=page(second.nextBefore);
  assert.equal(second.items.length,20);
  assert.equal(third.items.length,2);
  assert.equal(third.nextBefore,null);
  const items=[...first.items,...second.items,...third.items];
  assert.deepEqual(items.map(j=>j.id),jobs.map(j=>j.id).sort().reverse());
  assert.deepEqual(lateSummary(p),{total:43,latestAt:p.clock()});
  assert.equal(lateList(p).items[0].attempt,2);
  for(const item of items)assert.deepEqual(Object.keys(item).sort(),['agent','attempt','id','node','outcome','receivedAt','status']);
  for(const query of ['after=1','before=','before=0','before=1.a.0','before=1.a.01','before=9.mini.1&before=8.mini.2',
    'before=9007199254740992.mini.1','before=42.mini.9007199254740992','before=1._.1','before=4.a.1&all=1'])
    assert.throws(()=>lateList(p,new URLSearchParams(query)),{status:400});
  for(const attempt of [0,null,undefined,{},['1'],'01','1.5','-1','1e2','9007199254740992'])
    assert.throws(()=>lateResult(p,jobs[0].id,attempt),{status:400});
  assert.throws(()=>lateResult(p,'unknown',1),{status:404});
});

test('a controller restart keeps pending proof and receipts, gated by the active Worker instance',t=>{
  const file=join(scratch(t),'controller.db');
  let now=100000;
  const open=fn=>{
    const p=new Pool({file,clock:()=>now});
    try{
      const fleet=new Fleet(p),accounting=new Accounting(p,{});
      prepareDeliveries(p);
      const hello=instance=>fleet.heartbeat({...beat,instance,machine:{ready:true,gateway:true,checkedAt:now,
        fingerprint:'a'.repeat(64),agents:[{id:'main'}],skills:[]}});
      const send=body=>p.transaction(()=>{
        fleet.checkInstance(body.id,body.instance);
        return finishDelivery(p,accounting,body);
      });
      fn({p,hello,send});
    }finally{p.close();}
  };
  let done,pending;
  open(({p,hello,send})=>{
    hello('first');
    [done,pending]=[1,2].map(()=>p.transaction(()=>{
      p.create(task);
      const {job}=p.claim('a');
      trackClaim(p,'a',job);
      return report(job);
    }));
    assert.deepEqual(send(done),{ok:true});
  });
  now+=45000;
  open(({p,hello,send})=>{
    p.expire();
    hello('second');
    for(const body of [done,pending])assert.throws(()=>send(body),{status:409});
    assert.deepEqual(send({...done,instance:'second'}),duplicate);
    assert.deepEqual(send({...pending,instance:'second'}),late);
  });
  now+=21000;
  open(({p,hello,send})=>{
    hello('third');
    for(const body of [done,pending])assert.deepEqual(send({...body,instance:'third'}),duplicate);
    assert.equal(count(p,'delivery_leases'),0);
    assert.equal(count(p,'usage_runs'),2);
    assert.equal(count(p,'late_reports'),1);
  });
});

test('restoring an encrypted snapshot revokes both expired and active proofs while preserving accepted evidence',async t=>{
  const {p,dispatch,send,expire}=setup(t);
  const dir=scratch(t);
  const env={SNAPSHOT_DIR:dir,SNAPSHOT_KEY:randomBytes(32).toString('hex')};
  const received=dispatch(),missing=dispatch();
  expire();
  send(report(received));
  p.heartbeat(beat);
  const active=dispatch();
  assert.equal(count(p,'delivery_leases'),2);
  const archive=await snapshot(p.db,env);
  const {output}=await recover(archive,join(dir,'restored'),env);
  const restored=new Pool({file:output,clock:p.clock});
  try{
    prepareDeliveries(restored);
    const accounting=new Accounting(restored,{});
    assert.equal(count(restored,'delivery_leases'),0);
    assert.deepEqual(lateResult(restored,received.id,1),lateResult(p,received.id,1));
    for(const job of [missing,active]){
      assert.equal(restored.get(job.id).status,'review');
      assert.throws(()=>finishDelivery(restored,accounting,report(job)),{status:409});
    }
    assert.equal(count(restored,'late_reports'),1);
    assert.equal(count(restored,'usage_runs'),1);
  }finally{restored.close();}
  assert.equal(count(p,'delivery_leases'),2);
});
