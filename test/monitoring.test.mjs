import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {Access,master} from '../lib/access.mjs';
import {Accounting} from '../lib/accounting.mjs';
import {Ledger} from '../lib/ledger.mjs';
import {Budgets} from '../lib/budgets.mjs';
import {Devices} from '../lib/devices.mjs';
import {prepareDeliveries} from '../lib/deliveries.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {Pool} from '../lib/pool.mjs';
import {metrics,snapshotHealth} from '../lib/monitoring.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {WorkerConnections} from '../lib/worker-connections.mjs';
import {Schedules} from '../lib/schedules.mjs';
import {quarantine} from '../lib/snapshot.mjs';

const budgetStates=['configured','warning','exceeded','incomplete'];
const versionStates=['current','mismatch','unknown','unseen'];
const heartbeatStates=['recent','repeating','recovered'];
const scheduleStates=['active','paused','review','finished','archived'];
const runStates=['skipped','expired','pending','queued','running','review','succeeded','failed','cancelled','other'];
const usageStates=['priced','legacy','missing_rate','incomplete_usage','unreported','overflow','other'];

const key=()=>randomBytes(32).toString('base64url');
const agent='privateAgent',prompt='privateTask';
function fixture(t,enabled=['mini']) {
  let now=1800000000000;
  const pool=new Pool({clock:()=>now,enabled:new Set(enabled)});
  t.after(()=>pool.close());
  return {pool,advance:ms=>now+=ms};
}
function heartbeat(p,id='mini') {
  return {id,instance:'privateInstance',agents:[agent],tags:['privateTag'],slots:4,mock:false,
    cpu:11,memory:50,running:[],machine:{fingerprint:'a'.repeat(64),gateway:true,ready:true,managed:true,
      checkedAt:p.clock(),hostname:'privateHost',agents:[{id:agent,skills:[]}],skills:[]}};
}
function parse(text) {
  assert.match(text,/\n$/);
  assert.doesNotMatch(text,/private|NaN|Infinity|undefined/);
  const values={};
  for(const line of text.trimEnd().split('\n')) {
    if(line.startsWith('#')) continue;
    const [k,v]=line.split(' ');
    assert.match(k,/^clawpool_[a-z_][a-z0-9_]*(?:\{(?:status|state|kind|node)="[a-zA-Z0-9_-]+"\})?$/);
    assert.ok(Number.isFinite(+v) && (+v>=0 || k.startsWith('clawpool_tls_certificate_remaining_seconds{')),line);
    assert.ok(!Object.hasOwn(values,k),k);
    values[k]=+v;
  }
  return (metric,label)=>values['clawpool_'+metric+(label?'{'+label+'}':'')];
}

const detailed={provider:'privateProvider',model:'privateModel',input:20,output:30};
function setupUsage(pool){
  const rates={'privateProvider/privateModel':{input:654321.12345,output:10},
    'privateProvider/privateHuge':{input:Number.MAX_VALUE,output:0},
    'privateProvider/privateFree':{input:0,output:0}};
  const accounting=new Accounting(pool,{MODEL_RATES:JSON.stringify(rates),
    AGENT_DEPARTMENTS:JSON.stringify({[agent]:'privateDepartment'})});
  new Ledger(pool,accounting);
  return accounting;
}
function usageSnapshot(pool){
  const raw=pool.metrics(),read=parse(raw);
  assert.equal(raw.match(/^clawpool_usage_24h\{/gm)?.length,usageStates.length);
  assert.doesNotMatch(raw,/654321\.12345/);
  return Object.fromEntries(usageStates.map(state=>[state,read('usage_24h','state="'+state+'"')]));
}

function budgetSnapshot(pool){
  const raw=pool.metrics(),read=parse(raw);
  assert.equal(raw.match(/^clawpool_budget_departments\{/gm)?.length,budgetStates.length);
  assert.doesNotMatch(raw,/194875\.123456|2027-01|unconfigured/);
  return Object.fromEntries(budgetStates.map(state=>[state,read('budget_departments','state="'+state+'"')]));
}

test('budget telemetry uses four fixed counts and does not mistake missing evidence for zero',t=>{
  const {pool}=fixture(t);
  assert.doesNotMatch(pool.metrics(),/clawpool_budget_departments/);
  const values={configured:3,warning:1,exceeded:2,incomplete:3};
  pool.budgets={summary:()=>({...values,month:'2027-01',unconfigured:99,privateDepartment:194875.123456})};
  assert.deepEqual(budgetSnapshot(pool),values);
  for(const patch of [{warning:2},{incomplete:4},{warning:-1},{configured:3.5},{incomplete:undefined}]){
    pool.budgets={summary:()=>({...values,...patch})};
    assert.doesNotMatch(pool.metrics(),/clawpool_budget_departments/);
    assert.equal(parse(pool.metrics())('queue_oldest_seconds'),0);
  }
});

test('monthly budget telemetry follows the Shanghai boundary, shared refreshes and overlapping coverage gaps',t=>{
  const {pool,advance}=fixture(t);
  advance(Date.UTC(2027,0,31,15,59,20)-pool.clock());
  const access=new Access(pool),fleet=new Fleet(pool),accounting=setupUsage(pool);
  const budgets=new Budgets(pool,pool.ledger,access);
  const empty={configured:0,warning:0,exceeded:0,incomplete:0};
  assert.deepEqual(budgetSnapshot(pool),empty);
  const policy={month:'2027-01',department:'privateDepartment',action:'set',revision:0,confirm:true,
    limitUsd:194875.123456,limitTokens:60,warningPct:80};
  budgets.change(master,policy);
  assert.deepEqual(budgetSnapshot(pool),{...empty,configured:1});
  const run=usage=>{
    fleet.heartbeat(heartbeat(pool));
    const {id}=pool.create({agent,prompt});
    const {job}=pool.claim('mini');
    assert.equal(job.id,id);
    const body={id:'mini',jobId:id,lease:job.lease,ok:true,usage,output:'privateResult'};
    pool.transaction(()=>{pool.finish(body);accounting.record(body);});
  };
  run({total:48});
  advance(29_999);
  assert.deepEqual(budgetSnapshot(pool),{...empty,configured:1});
  advance(1);
  assert.deepEqual(budgetSnapshot(pool),{configured:1,warning:1,exceeded:0,incomplete:1});
  run({total:12});
  budgets.list(); // The live budget panel bypasses the metrics cache.
  assert.deepEqual(budgetSnapshot(pool),{configured:1,warning:0,exceeded:1,incomplete:1});
  budgets.change(master,{...policy,revision:1,limitUsd:null});
  assert.deepEqual(budgetSnapshot(pool),{...empty,configured:1,exceeded:1});
  run(detailed); // Alerts must not block work.
  advance(9_999);
  assert.equal(budgetSnapshot(pool).exceeded,1);
  advance(1);
  assert.deepEqual(budgetSnapshot(pool),empty);
});

test('usage telemetry distinguishes a missing ledger or trace table from an empty reporting window',t=>{
  const {pool}=fixture(t);
  new Accounting(pool,{});
  assert.doesNotMatch(pool.metrics(),/clawpool_usage_24h/);
  setupUsage(pool);
  for(const n of Object.values(usageSnapshot(pool)))assert.equal(n,0);
  pool.db.exec('DROP TABLE job_attempts');
  assert.doesNotMatch(pool.metrics(),/clawpool_usage_24h/);
  assert.equal(parse(pool.metrics())('queue_oldest_seconds'),0);
});

test('usage categories distinguish zero prices, missing rates, incomplete reports and legacy rows without exposing labels',t=>{
  const {pool,advance}=fixture(t);
  new Accounting(pool,{});
  const old=pool.sql('INSERT INTO usage_runs(jobId,attempt,agent,recordedAt) VALUES(?,1,?,?)');
  const now=pool.clock(),day=86400_000;
  old.run('privateOld',agent,now-day-1);
  old.run('privateBoundary',agent,now-day);
  old.run('privateFuture',agent,now+1000);
  const accounting=setupUsage(pool);
  pool.heartbeat(heartbeat(pool));
  const submit=(usage,ok=true)=>{
    const {id}=pool.create({agent,prompt});
    const {job}=pool.claim('mini');
    const body={id:'mini',jobId:id,lease:job.lease,ok,usage,output:'privateResult'};
    pool.transaction(()=>{pool.finish(body);accounting.record(body);accounting.record(body);});
    return id;
  };
  const id=submit(detailed);
  submit({...detailed,model:'privateFree'},false);
  submit({...detailed,model:'privateUnknown'});
  submit({...detailed,cacheRead:3});
  submit({...detailed,model:'privateHuge'});
  submit({...detailed,total:100});
  submit(undefined);
  assert.deepEqual(usageSnapshot(pool),{priced:2,legacy:1,missing_rate:2,incomplete_usage:2,
    unreported:0,overflow:1,other:0});
  assert.ok(!pool.metrics().includes(id));
  pool.sql("UPDATE ledger_entries SET priceState='privateUnexpected' WHERE jobId=?").run(id);
  assert.equal(usageSnapshot(pool).other,1,'unrecognized price states cannot become labels');
  advance(1);
  assert.equal(usageSnapshot(pool).legacy,0);
  advance(999);
  assert.equal(usageSnapshot(pool).legacy,1);
  advance(day);
  assert.equal(usageSnapshot(pool).priced,0);
  assert.equal(usageSnapshot(pool).legacy,1);
  advance(1);
  for(const n of Object.values(usageSnapshot(pool)))assert.equal(n,0);
});

test('an expired attempt stays unreported across a successful retry until its own late receipt arrives',t=>{
  const {pool,advance}=fixture(t);
  const accounting=setupUsage(pool);
  pool.heartbeat(heartbeat(pool));
  const {id}=pool.create({agent,prompt,maxAttempts:2,safeToReplay:true});
  pool.claim('mini');
  assert.equal(usageSnapshot(pool).unreported,0,'in-flight attempts are excluded');
  advance(45000);
  pool.expire();
  assert.equal(usageSnapshot(pool).unreported,1);
  pool.heartbeat(heartbeat(pool));
  const {job}=pool.claim('mini');
  const body={id:'mini',jobId:id,lease:job.lease,ok:true,output:'privateReply',usage:detailed};
  pool.transaction(()=>{pool.finish(body);accounting.record(body);});
  const before=usageSnapshot(pool);
  assert.equal(before.unreported,1);
  assert.equal(before.priced,1);
  advance(60000);
  const late={id:'mini',jobId:id,usage:detailed};
  for(let i=0;i<2;i++)accounting.recordLate(late,1,pool.clock());
  const after=usageSnapshot(pool);
  assert.equal(after.unreported,0);
  assert.equal(after.priced,2);
  advance(86400_000-59_999);
  assert.equal(usageSnapshot(pool).priced,1,'late receipt window starts when received');
  advance(60000);
  assert.equal(usageSnapshot(pool).priced,0);
});

test('the unreported window follows the end of each attempt, including a restored in-flight record',t=>{
  const {pool,advance}=fixture(t);
  setupUsage(pool);
  pool.heartbeat(heartbeat(pool));
  pool.create({agent,prompt});
  const {job}=pool.claim('mini');
  assert.equal(usageSnapshot(pool).unreported,0);
  quarantine(pool.db);
  const {endedAt}=pool.sql('SELECT endedAt FROM job_attempts WHERE jobId=?').get(job.id);
  advance(endedAt-pool.clock()-1);
  assert.equal(usageSnapshot(pool).unreported,0);
  advance(1);
  assert.equal(usageSnapshot(pool).unreported,1);
  advance(86400_000);
  assert.equal(usageSnapshot(pool).unreported,1);
  advance(1);
  assert.equal(usageSnapshot(pool).unreported,0);
});

function schedule(pool,requestId='privateRequest') {
  const draft={name:'privatePlan',prompt,agent,zone:'UTC',time:'00:00',days:[1,2,3,4,5,6,7],limit:5};
  const [expectedNextAt]=pool.schedules.preview(master,draft).slots;
  return pool.schedules.create(master,{...draft,expectedNextAt,confirm:true},requestId);
}

function schedulesSnapshot(pool) {
  const raw=metrics(pool),read=parse(raw);
  const byState=(name,states)=>{
    assert.equal(raw.split('\n').filter(l=>l.startsWith('clawpool_'+name+'{')).length,states.length);
    return Object.fromEntries(states.map(state=>[state,read(name,'state="'+state+'"')]));
  };
  return {plans:byState('schedules',scheduleStates),runs:byState('schedule_runs_24h',runStates),
    due:read('schedule_due'),delay:read('schedule_oldest_seconds')};
}

test('an idle scheduler reports explicit zeros while a bare, old or incomplete database lacks the corresponding samples',t=>{
  const {pool}=fixture(t);
  assert.doesNotMatch(pool.metrics(),/clawpool_schedule/);
  new Schedules(pool,new Access(pool));
  const {plans,runs,due,delay}=schedulesSnapshot(pool);
  for(const value of [...Object.values(plans),...Object.values(runs),due,delay])assert.equal(value,0);
  pool.db.exec('DROP TABLE schedule_runs');
  const get=parse(pool.metrics());
  assert.equal(get('schedule_due'),0);
  assert.equal(get('schedule_runs_24h','state="skipped"'),undefined);
  pool.db.exec('DROP TABLE schedules');
  assert.doesNotMatch(pool.metrics(),/clawpool_schedule/);
  assert.equal(parse(pool.metrics())('queue_oldest_seconds'),0);
});

test('only active plans contribute to due backlog, irrespective of pages, paused history and backward clock changes',t=>{
  const {pool,advance}=fixture(t);
  new Schedules(pool,new Access(pool));
  const at=pool.clock();
  const insert=pool.sql(`INSERT INTO schedules(id,owner,requestId,name,prompt,agent,byRole,pin,zone,time,days,
    runLimit,nextAt,initialAt,status,reason,createdAt) VALUES(?,?,?,?,?,?,0,'','UTC','09:00','[1]',5,?,?,?,?,?)`);
  let count=0;
  const add=(status,offset)=>{
    const id='privatePlan'+(++count);
    insert.run(id,'privateOwner',id,'privateName',prompt,agent,at+offset,at+offset,status,'privateReason',at);
  };
  add('active',-81250);
  add('active',0);
  add('active',1);
  add('review',-3600000);
  add('paused',-3600000);
  add('finished',-3600000);
  add('privateUnexpected',-3600000);
  for(let i=0;i<200;i++)add('archived',-3600000);
  const snapshot=schedulesSnapshot(pool);
  assert.deepEqual(snapshot.plans,{active:3,paused:1,review:1,finished:1,archived:200});
  assert.equal(snapshot.due,2);
  assert.equal(snapshot.delay,81.25);
  assert.equal(parse(metrics(pool))('queue_oldest_seconds'),0);
  advance(1);
  assert.equal(schedulesSnapshot(pool).due,3);
  advance(-81252);
  const early=schedulesSnapshot(pool);
  assert.equal(early.due,0);
  assert.equal(early.delay,0);
  assert.equal(pool.sql('SELECT count(*) n FROM schedule_runs').get().n,0,'sampling cannot dispatch');
});

test('the rolling schedule window uses due time, separates expiry from cancellations, and never exports unexpected states',t=>{
  const {pool,advance}=fixture(t);
  const schedules=new Schedules(pool,new Access(pool));
  const {id}=schedule(pool);
  const now=pool.clock(),day=86400_000;
  const job=pool.sql('INSERT INTO jobs(id,status,createdAt,updatedAt,output) VALUES(?,?,?,?,?)');
  const run=pool.sql('INSERT INTO schedule_runs(scheduleId,dueAt,jobId,reason) VALUES(?,?,?,?)');
  const add=(offset,status,reason='privateReason')=>{
    const jobId=status?'privateJob'+offset:null;
    if(jobId)job.run(jobId,status,now-day*2,now-day*2,'privateOutput');
    run.run(id,now+offset,jobId,reason);
  };
  add(-day-1,'failed');
  add(-day,null);
  add(-day+1,'cancelled',schedules.expiryReason);
  add(-6,'cancelled');
  add(-5,'review');
  add(-4,'privateUnexpected');
  add(-3,'queued');
  add(-2,'running');
  add(-1,'succeeded');
  add(0,'failed',schedules.expiryReason);
  add(1,null);
  const get=()=>schedulesSnapshot(pool).runs;
  assert.deepEqual(get(),{skipped:1,expired:1,pending:0,queued:1,running:1,review:1,succeeded:1,failed:1,cancelled:1,other:1});
  assert.ok(!pool.metrics().includes(id));
  advance(1);
  assert.equal(get().expired,1);
  assert.equal(get().skipped,1);
  advance(1);
  assert.equal(get().expired,0);
  advance(day);
  for(const value of Object.values(get()))assert.equal(value,0);
});

test('metrics follow real schedule ticks, queue expiry and skipped slots without consuming them',t=>{
  const {pool,advance}=fixture(t);
  const schedules=new Schedules(pool,new Access(pool));
  const plan=schedule(pool);
  advance(plan.nextAt-pool.clock());
  pool.heartbeat(heartbeat(pool));
  assert.equal(schedulesSnapshot(pool).due,1);
  assert.equal(schedulesSnapshot(pool).delay,0);
  schedules.tick();
  const current=schedulesSnapshot(pool);
  assert.equal(current.due,0);
  assert.equal(current.runs.queued,1);
  const [{jobId}]=schedules.detail(master,plan.id).runs;
  advance(30*60_000);
  assert.equal(schedulesSnapshot(pool).runs.queued,1,'scrapes do not expire work');
  pool.expire();
  assert.equal(schedulesSnapshot(pool).runs.expired,1);
  assert.equal(schedulesSnapshot(pool).runs.cancelled,0);
  assert.ok(!pool.metrics().includes(jobId));
  const late=schedule(pool,'privateLate');
  advance(late.nextAt-pool.clock()+11*60_000);
  schedules.tick();
  const missed=schedulesSnapshot(pool);
  assert.ok(missed.runs.skipped>0);
  assert.equal(missed.runs.expired,0);
  assert.equal(missed.due,0);
});

test('work claimed just before the queue deadline remains visible as a plan on hold after a failed or uncertain finish',t=>{
  const {pool,advance}=fixture(t);
  const schedules=new Schedules(pool,new Access(pool));
  const plans=[schedule(pool,'privateFailure'),schedule(pool,'privateUncertain')];
  advance(plans[0].nextAt-pool.clock());
  for(const _ of plans)schedules.tick();
  advance(30*60_000-1000);
  pool.heartbeat(heartbeat(pool));
  const jobs=plans.map(()=>pool.claim('mini').job);
  advance(2000);
  pool.expire();
  assert.equal(schedulesSnapshot(pool).runs.running,2);
  for(const [i,job] of jobs.entries())
    pool.finish({id:'mini',jobId:job.id,lease:job.lease,...(i?{uncertain:true}:{ok:false}),output:'privateError'});
  const {plans:counts,runs}=schedulesSnapshot(pool);
  assert.equal(counts.review,2);
  assert.equal(counts.active,0);
  assert.equal(runs.review,1);
  assert.equal(runs.failed,1);
  assert.equal(runs.expired,0);
  advance(86400_000);
  schedules.tick();
  assert.equal(schedulesSnapshot(pool).plans.review,2,'review persists after the rolling window');
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,2);
});

test('the recovery quarantine retires due plans and distinguishes cancelled, uncertain and previously expired scheduled work',t=>{
  const {pool,advance}=fixture(t);
  const schedules=new Schedules(pool,new Access(pool));
  const plan=schedule(pool);
  advance(plan.nextAt-pool.clock());
  const at=pool.clock();
  const insert=pool.sql('INSERT INTO schedule_runs(scheduleId,dueAt,jobId,reason,waitingUntil) VALUES(?,?,?,?,?)');
  for(const [i,status] of ['queued','running','cancelled'].entries()) {
    const id='privateJob'+i;
    pool.sql('INSERT INTO jobs(id,status) VALUES(?,?)').run(id,status);
    insert.run(plan.id,at-i,id,i===2?schedules.expiryReason:'',i===0?at+1000:null);
  }
  assert.equal(schedulesSnapshot(pool).due,1);
  quarantine(pool.db);
  const {plans,runs,due,delay}=schedulesSnapshot(pool);
  assert.equal(plans.archived,1);
  assert.equal(plans.active,0);
  assert.equal(due,0);
  assert.equal(delay,0);
  assert.equal(runs.cancelled,1);
  assert.equal(runs.review,1);
  assert.equal(runs.expired,1);
  advance(2000);
  schedules.tick();
  assert.deepEqual(schedulesSnapshot(pool).runs,runs);
});

test('empty pools emit explicit zeros for all bounded task and availability states',t=>{
  const {pool}=fixture(t,[]);
  prepareDeliveries(pool);
  const get=parse(pool.metrics());
  for(const state of versionStates)assert.equal(get('worker_versions','state="'+state+'"'),0);
  for(const state of ['reported','unknown','blocked','fault'])assert.equal(get('delivery_nodes','state="'+state+'"'),0);
  for(const key of ['delivery_pending','delivery_expired','delivery_oldest_seconds','late_reports_24h'])assert.equal(get(key),0);
  for(const s of ['pending','queued','running','review','succeeded','failed','cancelled']) assert.equal(get('jobs','status="'+s+'"'),0);
  for(const s of ['registered','online','offline','available']) assert.equal(get('nodes','state="'+s+'"'),0);
  for(const k of ['available_slots','queue_oldest_seconds','uncertain_replays_24h','snapshot_interval_seconds','snapshot_last_failed','snapshot_overdue'])
    assert.equal(get(k),0);
  for(const k of ['job','operation','workflow']) assert.equal(get('review','kind="'+k+'"'),0);
  for(const k of ['app','operation']) assert.equal(get('approvals','kind="'+k+'"'),0);
  assert.doesNotMatch(metrics(pool),/\{node=/);
});

test('enrollment, stale heartbeats and removal cannot leave phantom capacity or stale node labels',t=>{
  const {pool,advance}=fixture(t,[]);
  const fleet=new Fleet(pool),devices=new Devices(pool,{});
  const [invite]=devices.issue(['mini']).invitations;
  assert.equal(parse(pool.metrics())('nodes','state="registered"'),0);
  devices.enroll(invite);
  assert.equal(parse(pool.metrics())('nodes','state="offline"'),1);
  fleet.heartbeat(heartbeat(pool));
  let get=parse(pool.metrics());
  assert.equal(get('available_slots'),4);
  assert.equal(get('nodes','state="available"'),1);
  assert.equal(get('node_cpu','node="mini"'),11);
  fleet.agentSettings('mini',agent,{paused:false,limit:1,roles:[]},'privateOperator');
  assert.equal(parse(pool.metrics())('available_slots'),1);
  pool.create({agent,prompt});
  const {job}=pool.claim('mini');
  assert.equal(parse(pool.metrics())('available_slots'),0);
  pool.finish({id:'mini',jobId:job.id,lease:job.lease,ok:true,output:'privateResult'});
  pool.action('mini','pause');
  assert.equal(parse(pool.metrics())('available_slots'),0);
  pool.action('mini','resume');
  advance(20_001);
  get=parse(pool.metrics());
  assert.equal(get('nodes','state="online"'),0);
  assert.equal(get('nodes','state="offline"'),1);
  assert.equal(get('available_slots'),0);
  assert.equal(get('node_online','node="mini"'),0);
  devices.revoke('mini');
  assert.doesNotMatch(pool.metrics(),/mini/);
  assert.equal(parse(pool.metrics())('nodes','state="registered"'),0);
  // A static worker can be removed from configuration with an old SQL heartbeat still present.
  pool.heartbeat(heartbeat(pool,'retired'));
  assert.doesNotMatch(pool.metrics(),/retired/);
});

test('Worker heartbeat gauges distinguish missing telemetry, transient handovers, ongoing refusal and recovery',async t=>{
  assert.doesNotMatch(fixture(t).pool.metrics(),/clawpool_worker_heartbeats/);
  let now=1800000000000;
  const token=key(),workers={mini:key(),waiting:key()};
  const {server,pool}=createPoolServer({admin:key(),workers,metrics:token,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port;
  const beat=async(id,instance,expected=200,auth=workers[id])=>{
    const body={...heartbeat(pool,id),instance,workerVersion:'58.42.9'};
    if(id==='waiting')body.machine.fingerprint='b'.repeat(64);
    if(expected===400)body.agents=['privateAbsent'];
    const r=await fetch(url+'/api/worker/heartbeat',{method:'POST',headers:{
      Authorization:'Bearer '+auth,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal(r.status,expected);
    await r.text();
  };
  const sample=(recent,repeating,recovered,raw=pool.metrics())=>{
    const get=parse(raw);
    assert.deepEqual(heartbeatStates.map(s=>get('worker_heartbeats','state="'+s+'"')),[recent,repeating,recovered]);
    const lines=raw.match(/^clawpool_worker_heartbeats\{.*$/gm);
    assert.equal(lines.length,3);
    assert.doesNotMatch(lines.join('\n'),/mini|waiting|58\.42\.9|mismatch|instance_busy/);
  };
  sample(0,0,0);
  await beat('mini','privateOld');
  await beat('mini','privateNew',401,key());
  sample(0,0,0);
  await beat('mini','privateNew',409);
  const mismatch=()=>beat('waiting','privateWaiting',400);
  await mismatch();
  sample(2,0,0); // Includes the registration with no accepted heartbeats.
  now+=20_000;
  await beat('mini','privateNew',409);
  now++;
  await beat('mini','privateNew');
  sample(2,0,1);
  now+=9999;
  await mismatch();
  now+=29_999;
  await mismatch();
  now++;
  sample(2,0,1); // Elapsed time alone cannot prove a minute of rejections.
  await mismatch();
  sample(2,1,1);
  now+=29_999;
  const response=await fetch(url+'/metrics',{headers:{Authorization:'Bearer '+token}});
  assert.equal(response.status,200);
  sample(2,1,1,await response.text());
  now++;
  sample(2,0,1);
  now++;
  await mismatch();
  sample(2,0,1); // The gap exceeded 30 seconds, so this is a new episode.
  for(let i=0;i<2;i++){ now+=30_000; await mismatch(); }
  sample(2,1,1);
  await beat('waiting','privateOther');
  sample(2,1,1); // Another instance succeeding cannot resolve this observation.
  now+=20_001;
  await beat('waiting','privateWaiting');
  sample(2,0,2);
  pool.enabled.delete('mini');
  sample(1,0,1);
  now+=30*60_000-20_002;
  sample(1,0,1);
  now++;
  sample(0,0,0); // Expires from last rejection, not last accepted heartbeat.
});

test('Worker versions use the active registry and distinguish absence of heartbeat from missing version',t=>{
  const {pool,advance}=fixture(t,['current','old','legacy']);
  const fleet=new Fleet(pool),devices=new Devices(pool,{current:key(),old:key(),legacy:key()});
  const different='333.222.111-rc.99';
  const send=(id,fingerprint,workerVersion)=>{
    const message=heartbeat(pool,id);
    message.machine.fingerprint=fingerprint.repeat(64);
    fleet.heartbeat({...message,workerVersion});
  };
  const verify=(...expected)=>{
    const raw=pool.metrics(),get=parse(raw);
    assert.deepEqual(versionStates.map(state=>get('worker_versions','state="'+state+'"')),expected);
    assert.equal(get('nodes','state="registered"'),expected.reduce((n,v)=>n+v,0));
    assert.equal(raw.match(/^clawpool_worker_versions\{/gm).length,4);
    for(const text of [releaseVersion,different,'privateInstance','privateHost'])assert.ok(!raw.includes(text));
  };
  const [ticket]=devices.issue(['waiting']).invitations;
  verify(0,0,0,3);
  devices.enroll(ticket);
  verify(0,0,0,4);
  send('current','a',releaseVersion);
  send('old','b',different);
  send('legacy','c',undefined);
  verify(1,1,1,1);
  advance(21000);
  assert.equal(parse(pool.metrics())('nodes','state="online"'),0);
  verify(1,1,1,1);
  send('waiting','d',releaseVersion);
  send('old','b',releaseVersion);
  verify(3,0,1,0);
  pool.enabled.delete('old');
  devices.revoke('waiting');
  verify(1,0,1,0);
  send('current','a',undefined);
  verify(0,0,2,0);
  pool.sql('UPDATE nodes SET lastSeen=0 WHERE id=?').run('legacy');
  verify(0,0,1,1);
});

test('queue age resets on retry and ignores closed history, even beyond the console page',t=>{
  const {pool,advance}=fixture(t);
  pool.heartbeat(heartbeat(pool));
  const j=pool.create({agent,prompt,maxAttempts:2});
  const {job}=pool.claim('mini');
  advance(8000);
  pool.finish({id:'mini',jobId:job.id,lease:job.lease,ok:false,output:'privateFailure'});
  advance(2000);
  pool.sql("INSERT INTO jobs(id,status,createdAt,updatedAt) VALUES('privateReview','review',?,?)").run(0,0);
  const add=pool.sql("INSERT INTO jobs(id,status,createdAt,updatedAt) VALUES(?,'succeeded',?,?)");
  for(let i=0;i<1200;i++) add.run('private'+i,pool.clock(),pool.clock());
  pool.sql('INSERT INTO jobs(id,status) VALUES(?,?)').run('privateBad','private"\nexposed 1');
  const text=metrics(pool),get=parse(text);
  assert.ok(!text.includes(job.id)&&!text.includes(job.lease));
  assert.equal(get('queue_oldest_seconds'),2);
  assert.equal(get('review','kind="job"'),1);
  assert.equal(get('jobs','status="succeeded"'),1200);
  pool.action(j.id,'cancel');
  assert.equal(parse(pool.metrics())('queue_oldest_seconds'),0);
});

test('uncertain replays count attempts across successful retries, device removal and the exact 24h boundary',t=>{
  const {pool,advance}=fixture(t,[]);
  const fleet=new Fleet(pool),devices=new Devices(pool,{});
  devices.enroll(devices.issue(['mini']).invitations[0]);
  fleet.heartbeat(heartbeat(pool));
  const replayCount=()=>parse(pool.metrics())('uncertain_replays_24h');
  const {id}=pool.create({agent,prompt,maxAttempts:3,safeToReplay:true});
  const first=pool.claim('mini').job;
  advance(45000);
  pool.expire();
  assert.equal(replayCount(),1);
  fleet.heartbeat(heartbeat(pool));
  const second=pool.claim('mini').job;
  advance(100);
  pool.finish({id:'mini',jobId:id,lease:second.lease,uncertain:true,output:'privateUncertain'});
  assert.equal(replayCount(),2);
  const third=pool.claim('mini').job;
  pool.finish({id:'mini',jobId:id,lease:third.lease,ok:true,output:'privateSuccess'});
  assert.equal(pool.get(id).status,'succeeded');
  devices.revoke('mini');
  for(let i=0;i<220;i++)pool.create({agent,prompt});
  assert.ok(!pool.state().jobs.some(j=>j.id===id));
  const raw=pool.metrics();
  assert.equal(parse(raw)('nodes','state="registered"'),0);
  assert.deepEqual(raw.match(/^clawpool_uncertain_replays_24h.*$/gm),['clawpool_uncertain_replays_24h 2']);
  for(const field of [id,first.lease,second.lease,third.lease,'mini','private'])assert.ok(!raw.includes(field));
  advance(86400_000-100);
  assert.equal(replayCount(),2);
  advance(1);
  assert.equal(replayCount(),1);
  advance(100);
  assert.equal(replayCount(),0);
});

test('ordinary retries, unresolved reviews, manual retries and future timestamps are not replay evidence',t=>{
  const {pool,advance}=fixture(t);
  const replayCount=()=>parse(pool.metrics())('uncertain_replays_24h');
  pool.heartbeat(heartbeat(pool));
  const {id}=pool.create({agent,prompt,maxAttempts:2});
  const finish=result=>pool.finish({id:'mini',jobId:id,lease:pool.claim('mini').job.lease,output:'private',...result});
  finish({ok:false});
  assert.equal(pool.get(id).status,'queued');
  finish({uncertain:true});
  assert.equal(pool.get(id).status,'review');
  pool.action(id,'retry',2);
  finish({ok:true});
  assert.equal(replayCount(),0);
  const next=pool.create({agent,prompt,maxAttempts:2,safeToReplay:true});
  pool.finish({id:'mini',jobId:next.id,lease:pool.claim('mini').job.lease,uncertain:true,output:'private'});
  advance(-1);
  assert.equal(replayCount(),0);
  advance(1);
  assert.equal(replayCount(),1);
});

test('missing trace storage leaves the replay gauge absent without dropping other metrics',t=>{
  const {pool}=fixture(t);
  pool.db.exec('DROP TABLE job_attempts');
  const get=parse(pool.metrics());
  assert.equal(get('uncertain_replays_24h'),undefined);
  assert.equal(get('queue_oldest_seconds'),0);
});

test('delivery gauges include offline reports, distinguish unknown workers, clamp clock skew and forget retired machines',t=>{
  const {pool,advance}=fixture(t,['mini','office','legacy','new']);
  const fleet=new Fleet(pool);
  const beat=(id,fingerprint,delivery)=>{
    const body=heartbeat(pool,id);
    body.machine.fingerprint=fingerprint.repeat(64);
    fleet.heartbeat({...body,delivery});
  };
  const snapshot=()=>{
    const read=parse(metrics(pool));
    const count=state=>read('delivery_nodes','state="'+state+'"');
    return [count('reported'),count('unknown'),count('blocked'),count('fault'),
      read('delivery_pending'),read('delivery_oldest_seconds'),read('delivery_expired')];
  };
  assert.deepEqual(snapshot(),[0,4,0,0,0,0,0]);
  beat('legacy','b');
  beat('mini','a',{pending:2,expired:1,oldestAt:pool.clock()+60000,blocked:true,fault:false});
  assert.deepEqual(snapshot(),[1,3,1,0,2,0,1]);
  beat('office','c',{pending:5,expired:3,oldestAt:pool.clock()-1500,blocked:false,fault:true});
  assert.deepEqual(snapshot(),[2,2,2,1,7,1.5,4]);
  assert.equal(parse(metrics(pool))('available_slots'),4);
  advance(22000);
  assert.deepEqual(snapshot(),[2,2,2,1,7,23.5,4]);
  assert.equal(parse(metrics(pool))('available_slots'),0);
  pool.enabled.delete('office');
  assert.deepEqual(snapshot(),[1,2,1,0,2,0,1]);
  beat('mini','a',{pending:0,expired:2,oldestAt:null,blocked:false,fault:false});
  assert.deepEqual(snapshot(),[1,2,0,0,0,0,2]);
  beat('mini','a');
  assert.deepEqual(snapshot(),[0,3,0,0,0,0,0]);
  for(const line of metrics(pool).split('\n').filter(row=>row.startsWith('clawpool_delivery_')))
    assert.match(line,/^clawpool_delivery_[a-z_]+(?:\{state="(?:reported|unknown|blocked|fault)"\})? [0-9.]+$/);
});

test('accepted late reports produce one aggregate sample per attempt without late content, even after a retry',async t=>{
  let now=1800000000000;
  const worker=key(),token=key();
  const {pool,server,fleet}=createPoolServer({admin:key(),workers:{mini:worker},metrics:token,clock:()=>now,
    accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port;
  const send=async(verb,input={})=>{
    const r=await fetch(url+'/api/worker/'+verb,{method:'POST',headers:{Authorization:'Bearer '+worker,'content-type':'application/json'},
      body:JSON.stringify({id:'mini',instance:'privateInstance',...input})});
    assert.equal(r.status,200);
    return r.json();
  };
  const sample=()=>parse(pool.metrics())('late_reports_24h');
  fleet.heartbeat(heartbeat(pool));
  const {id}=pool.create({agent,prompt,maxAttempts:3,safeToReplay:true});
  const leases=[];
  for(let i=0;i<2;i++){
    leases.push((await send('claim')).job.lease);
    now+=46000;
    pool.expire();
    fleet.heartbeat(heartbeat(pool));
    assert.equal(sample(),0);
    assert.equal(usageSnapshot(pool).unreported,i+1);
  }
  const last=(await send('claim')).job;
  await send('finish',{jobId:id,lease:last.lease,ok:true,output:'privateCurrent'});
  for(const [i,lease] of leases.entries()){
    now+=100;
    const report={jobId:id,lease,durable:true,ok:!i,output:'privateLateReport',usage:{total:1234567}};
    assert.equal((await send('finish',report)).late,true);
    assert.equal((await send('finish',report)).duplicate,true);
    assert.equal(sample(),i+1);
    assert.equal(usageSnapshot(pool).unreported,1-i);
  }
  assert.equal(pool.get(id).status,'succeeded');
  pool.enabled.delete('mini');
  const response=await fetch(url+'/metrics',{headers:{Authorization:'Bearer '+token}});
  assert.equal(response.status,200);
  const text=await response.text();
  assert.deepEqual(text.match(/^clawpool_late_reports_24h.*$/gm),['clawpool_late_reports_24h 2']);
  const exported=parse(text);
  assert.equal(exported('usage_24h','state="incomplete_usage"'),3);
  assert.equal(exported('usage_24h','state="unreported"'),0);
  for(const field of [id,last.lease,...leases,'private','mini',token,worker,'1234567'])assert.ok(!text.includes(field));
  now-=1;
  assert.equal(sample(),1,'future-dated reports are excluded');
  now+=86400_000-99;
  assert.equal(sample(),2,'inclusive lower boundary');
  now++;
  assert.equal(sample(),1);
  now+=100;
  assert.equal(sample(),0);
});

test('missing late storage is distinct from an empty rolling window',t=>{
  const {pool}=fixture(t);
  assert.equal(parse(metrics(pool))('late_reports_24h'),undefined);
  prepareDeliveries(pool);
  assert.equal(parse(metrics(pool))('late_reports_24h'),0);
});

test('native TLS telemetry reports only fixed listener kinds, suppressing demo and absent listeners',t=>{
  const {pool}=fixture(t);
  const validFrom=pool.clock(),validTo=validFrom+86400_000;
  const leaf={kind:'WORKER',validFrom,validTo,path:'privatePath',host:'privateHost',fingerprint:'privateFingerprint'};
  assert.doesNotMatch(pool.metrics(),/tls_certificate/);
  for(const certificates of [[],[null,{...leaf,kind:'private"\nlabel'},{...leaf,validTo:NaN},{...leaf,kind:'MOBILE',validFrom:validTo}]]){
    pool.tlsCertificates=certificates;
    assert.doesNotMatch(pool.metrics(),/tls_certificate|private/);
  }
  pool.tlsCertificates=[leaf,{...leaf,kind:'privateHost'},leaf];
  const raw=pool.metrics(),get=parse(raw);
  assert.equal(raw.match(/^clawpool_tls_certificate_/gm).length,4);
  assert.equal(get('tls_certificate_valid','kind="worker"'),1);
  assert.equal(get('tls_certificate_valid','kind="app"'),undefined);
  pool.demo=true;
  assert.doesNotMatch(pool.metrics(),/tls_certificate|private/);
});

test('native TLS gauges use the controller clock, exact window boundaries and signed seconds',t=>{
  const {pool,advance}=fixture(t);
  const now=pool.clock(),day=86400_000;
  pool.tlsCertificates=[
    {kind:'WORKER',validFrom:now,validTo:now+30*day},
    {kind:'APP',validFrom:now+1,validTo:now+7*day},
    {kind:'MOBILE',validFrom:now-day,validTo:now}
  ];
  function sample(kind){
    const get=parse(pool.metrics());
    return ['not_before_timestamp_seconds','not_after_timestamp_seconds','remaining_seconds','valid']
      .map(metric=>get('tls_certificate_'+metric,'kind="'+kind+'"'));
  }
  assert.deepEqual(sample('worker'),[now/1000,(now+30*day)/1000,2592000,1]);
  assert.deepEqual(sample('app'),[(now+1)/1000,(now+7*day)/1000,604800,0]);
  assert.deepEqual(sample('mobile'),[(now-day)/1000,now/1000,0,0]);
  advance(1);
  assert.deepEqual(sample('app').slice(2),[604799.999,1]);
  assert.deepEqual(sample('mobile').slice(2),[-0.001,0]);
  advance(23*day-1);
  assert.deepEqual(sample('worker').slice(2),[604800,1]);
  advance(7*day);
  assert.deepEqual(sample('worker').slice(2),[0,0]);
});

test('snapshot status uses the latest restore boundary, event order, configured interval and controller clock',t=>{
  const {pool,advance}=fixture(t);
  assert.deepEqual(snapshotHealth(pool),{enabled:false,intervalSeconds:null,lastSuccess:null,lastFailed:false,overdue:false});
  pool.snapshotIntervalSeconds=60;
  assert.equal(snapshotHealth(pool).overdue,true);
  pool.event('备份完成','privatePath');
  const at=pool.clock();
  pool.event('备份失败','privateError');
  for(let i=0;i<300;i++) pool.event('其他','privateDetail');
  assert.deepEqual(snapshotHealth(pool),{enabled:true,intervalSeconds:60,lastSuccess:at,lastFailed:true,overdue:false});
  assert.equal(parse(pool.metrics())('snapshot_last_failed'),1);
  pool.event('备份完成','privatePath');
  assert.equal(snapshotHealth(pool).lastFailed,false);
  advance(-1);
  assert.equal(snapshotHealth(pool).overdue,true);
  advance(120001);
  assert.equal(snapshotHealth(pool).overdue,false);
  advance(1);
  assert.equal(parse(pool.metrics())('snapshot_overdue'),1);
  assert.equal(parse(pool.metrics())('snapshot_last_success_timestamp_seconds'),at/1000);
  pool.event('灾备恢复','privateRecovery');
  assert.deepEqual(snapshotHealth(pool),{enabled:true,intervalSeconds:60,lastSuccess:null,lastFailed:false,overdue:true});
  assert.equal(parse(pool.metrics())('snapshot_last_success_timestamp_seconds'),0);
  pool.event('备份完成','privatePath');
  assert.equal(snapshotHealth(pool).overdue,false);
});

test('authenticated metrics report separate app, operation and workflow queues without credentials or identifiers',async t=>{
  let now=1800000000000;
  const admin=key(),worker=key(),token=key();
  const {pool,server,apps,fleet,workflows}=createPoolServer({admin,workers:{mini:worker},metrics:token,clock:()=>now});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/metrics';
  const fetchMetrics=auth=>fetch(url,{headers:{authorization:'Bearer '+auth}});
  fleet.heartbeat(heartbeat(pool));
  const plan=schedule(pool);
  const {token:appToken}=apps.issue({id:'privateApp',name:'privateName',capabilities:[
    {id:'privateAbility',description:'privateDesc',agent,nodes:['mini']}]});
  const app=apps.authenticate('Bearer '+appToken);
  const job=apps.submit(app,{capability:'privateAbility',prompt,requestId:'privateRequest'});
  const {ids:[op]}=fleet.submit({kind:'backup',nodes:['mini']},{id:'privateUser',role:'operator'});
  const flow=workflows.start({name:'privateFlow',steps:[{agent,prompt},{agent,prompt}]},'privateActor');
  const {job:step}=pool.claim('mini');
  now+=46000;
  pool.expire();
  workflows.tick();
  for(const deny of [admin,worker,appToken]) assert.equal((await fetchMetrics(deny)).status,401);
  const r=await fetchMetrics(token);
  assert.equal(r.status,200);
  assert.match(r.headers.get('content-type'),/^text\/plain/);
  const raw=await r.text(),get=parse(raw);
  for(const secret of [admin,worker,token,appToken,op,job.id,flow.id,step.id,step.lease,plan.id]) assert.ok(!raw.includes(secret));
  for(const state of budgetStates)assert.equal(get('budget_departments','state="'+state+'"'),0);
  assert.equal(get('schedules','state="active"'),1);
  assert.equal(get('schedule_runs_24h','state="skipped"'),0);
  for(const k of ['app','operation']){
    assert.equal(get('approvals','kind="'+k+'"'),1);
    assert.equal(get('approval_oldest_seconds','kind="'+k+'"'),46);
  }
  assert.equal(get('queue_oldest_seconds'),0);
  assert.equal(get('review','kind="job"'),1);
  assert.equal(get('review','kind="workflow"'),1);
  apps.decide(app.id,job.id,'approve');
  fleet.decide(op,'approve',{role:'admin',id:'privateManager'});
  fleet.heartbeat(heartbeat(pool));
  now+=3000;
  assert.equal(parse(pool.metrics())('available_slots'),0);
  assert.equal(parse(pool.metrics())('queue_oldest_seconds'),3);
  now+=900_000;
  pool.expire();
  const final=parse(pool.metrics());
  assert.equal(final('review','kind="operation"'),1);
  assert.equal(final('approvals','kind="operation"'),0);
  assert.equal(final('approvals','kind="app"'),0);
});

test('provisioned dashboard and alert rules only refer to exported metrics, with unique panel positions',t=>{
  const {pool}=fixture(t);
  pool.tlsCertificates=[{kind:'APP',validFrom:pool.clock(),validTo:pool.clock()+86400_000}];
  pool.workerConnections=new WorkerConnections();
  prepareDeliveries(pool);
  new Schedules(pool,new Access(pool));
  new Fleet(pool);
  setupUsage(pool);
  new Budgets(pool,pool.ledger,pool.access);
  const read=file=>readFileSync(new URL('../observability/'+file,import.meta.url),'utf8');
  const text=metrics(pool),rules=read('clawpool.rules.yml'),cases=read('clawpool.rules.test.yml');
  const {panels}=JSON.parse(read('grafana/fleet.json'));
  const ids=new Set(),used=new Set(),expressions=[];
  for(const {id,gridPos:{x,y,w,h},targets,datasource} of panels){
    assert.ok(!ids.has(id));
    ids.add(id);
    assert.ok(x>=0&&y>=0&&w>0&&h>0&&x+w<=24);
    for(let i=x;i<x+w;i++)for(let j=y;j<y+h;j++){
      assert.ok(!used.has(i+','+j),'panel overlap at '+id);
      used.add(i+','+j);
    }
    assert.equal(datasource.uid,'clawpool-prom');
    for(const {expr} of targets) expressions.push(expr);
  }
  for(const expr of [...expressions,rules]) {
    for(const name of expr.match(/\bclawpool_[a-z_][a-z0-9_]*/g)??[]) assert.ok(text.includes('# TYPE '+name+' gauge'),name);
  }
  const alertNames=Array.from(rules.matchAll(/- alert: (\w+)/g),m=>m[1]);
  assert.ok(alertNames.length>=37);
  for(const suffix of ['Renewal','Urgent','Expired','NotYetValid'])
    assert.ok(alertNames.includes('ClawPoolTLSCertificate'+suffix));
  assert.ok(panels.length>=41);
  assert.ok(alertNames.includes('ClawPoolWorkerHeartbeatRejected'));
  for(const state of heartbeatStates)
    assert.ok(expressions.includes('clawpool_worker_heartbeats{job="clawpool",state="'+state+'"}'));
  for(const suffix of ['BudgetWarning','BudgetExceeded','BudgetIncomplete'])
    assert.ok(alertNames.includes('ClawPool'+suffix));
  for(const state of budgetStates)
    assert.ok(expressions.includes('clawpool_budget_departments{job="clawpool",state="'+state+'"}'));
  for(const suffix of ['UsageMissingRate','UsageIncomplete','UsageUnreported','UsageInvalid'])
    assert.ok(alertNames.includes('ClawPool'+suffix));
  for(const state of usageStates)
    assert.ok(expressions.includes('clawpool_usage_24h{job="clawpool",state="'+state+'"}'));
  for(const suffix of ['ScheduleDelay','ScheduleReview','ScheduleExpired','ScheduleSkipped'])
    assert.ok(alertNames.includes('ClawPool'+suffix));
  for(const state of ['active','review','paused'])
    assert.ok(expressions.includes('clawpool_schedules{job="clawpool",state="'+state+'"}'));
  for(const state of runStates)
    assert.ok(expressions.includes('clawpool_schedule_runs_24h{job="clawpool",state="'+state+'"}'));
  for(const name of ['schedule_due','schedule_oldest_seconds'])
    assert.ok(expressions.includes('clawpool_'+name+'{job="clawpool"}'));
  for(const state of versionStates)
    assert.ok(expressions.includes('clawpool_worker_versions{job="clawpool",state="'+state+'"}'));
  for(const suffix of ['WorkerVersion','AwaitingHeartbeat','LateReports','DeliveryFault','DeliveryBlocked','DeliveryBacklog'])
    assert.ok(alertNames.includes('ClawPool'+suffix));
  for(const name of ['delivery_nodes','delivery_pending','delivery_expired','delivery_oldest_seconds','late_reports_24h'])
    assert.ok(expressions.some(expr=>expr.includes('clawpool_'+name+'{job="clawpool"')),name);
  assert.ok(alertNames.includes('ClawPoolUncertainReplay'));
  assert.ok(expressions.includes('clawpool_uncertain_replays_24h{job="clawpool"}'));
  for(const name of alertNames) assert.ok(cases.includes('alertname: '+name),name);
  assert.ok(read('compose.yaml').includes('./clawpool.rules.yml:/etc/prometheus/clawpool.rules.yml:ro'));
  assert.ok(read('prometheus.yml').includes('  - clawpool.rules.yml'));
});
