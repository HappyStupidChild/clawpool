import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

const key=()=>randomBytes(32).toString('base64url');
const order={ids:['mini-01','mini-02'],expected:{agents:['main','writer'],tags:['desk'],slots:3}};
const invite='invitations',preview=invite+'/preview';
const confirmed=(body,revision,replace=false)=>({...body,revision,confirm:true,replace});
async function fixture(t,demo=false){
  const admin=key();
  let now=Date.UTC(2027,2,8,8);
  const {server,pool}=createPoolServer({admin,clock:()=>now,demo,workers:{base:key()},accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const root='http://127.0.0.1:'+server.address().port+'/api/';
  async function call(path,body,status=200,token=admin){
    const r=await fetch(root+path,{headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
      method:body?'POST':'GET',body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(5000)});
    assert.equal(r.headers.get('cache-control'),'no-store');
    const result=await r.json();
    assert.equal(r.status,status,path+' HTTP '+r.status+' '+(result.error??''));
    return result;
  }
  const issue=async(body=order,replace=false)=>call(invite,confirmed(body,(await call(preview,body)).revision,replace),201);
  return {pool,call,admin,issue,set:v=>{now=v;}};
}

test('Worker hello is read-only and never needs or accepts an invitation',async t=>{
  const {call}=await fixture(t);
  const metadata=await call('worker/hello',{},200,null);
  assert.deepEqual(metadata,{service:'ClawPool',purpose:'worker',version:releaseVersion});
  await call('worker/hello',{id:'a'},400,null);
  await call('worker/hello?anything',{},400,null);
  await call('worker/hello',{code:'A'.repeat(300)},413,null);
  assert.deepEqual((await call('state')).enrollments,[]);
  assert.deepEqual(await call('audit'),[]);
  const demo=await fixture(t,true);
  await demo.call('worker/hello',{},403,null);
  await demo.call(preview,order,403,null);
});

test('preview performs no writes or issuance, rejects invalid options, and only allows administrators',async t=>{
  const {call,admin,pool}=await fixture(t);
  for(const token of [null,(await call('users',{id:'op',role:'operator'},201)).token]){
    await call(preview,order,token?403:401,token);
    await call(invite,order,token?403:401,token);
  }
  await call(preview,{ids:[admin]},400);
  await call(invite,{ids:[admin]},400);
  await call(preview,{...order,expected:{...order.expected,tags:[admin]}},400);
  const identifiers=Array.from({length:101},(_,i)=>'m'+i);
  for(const ids of [[],identifiers,['base','BASE'],['server'],['prototype'],['a',null],['A'.repeat(65)],'a'])
    await call(preview,{ids},400);
  const {expected}=order;
  for(const bad of [null,{}, {...expected,slots:0},{...expected,slots:65},{...expected,agents:[]},
    {...expected,agents:['main','main']},{...expected,tags:['prototype']},{...expected,tags:['bad tag']},
    {...expected,url:'https://pool.invalid'},{...expected,agents:identifiers.concat(identifiers,identifiers)}])
    await call(preview,{...order,expected:bad},400);
  await call(preview,{...order,extra:true},400);
  await call(preview+'?status=1',order,400);
  const before=pool.sql('SELECT total_changes() n').get().n;
  const data=await call(preview,order);
  assert.deepEqual(data.items,order.ids.map(id=>({id,state:'new'})));
  assert.equal(pool.sql('SELECT total_changes() n').get().n,before);
  for(const invalid of [{...order},{...order,revision:data.revision,confirm:true},
    {...confirmed(order,data.revision),confirm:false},{...confirmed(order,data.revision),foo:0}])
    await call(invite,invalid,400,admin);
  assert.equal((await call('invitations/batches')).total,0);
  assert.equal((await call('state')).enrollments.length,0);
});

test('registration conflicts block the entire selection, including case-insensitive static and retired IDs',async t=>{
  const {call,pool,issue}=await fixture(t);
  const [a,b]=(await issue()).invitations;
  await call('enroll',b);
  pool.sql("INSERT INTO retired VALUES('past')").run();
  const ids=['BASE','PAST','MINI-01','MINI-02','available'];
  const {items,revision}=await call(preview,{ids});
  assert.deepEqual(items.map(i=>i.state),['static','retired','active','registered','new']);
  assert.equal(items[2].expiresAt,a.expiresAt);
  await call(invite,confirmed({ids},revision,true),409);
  assert.deepEqual((await call('state')).enrollments.map(t=>t.id),order.ids);
  await call('enroll',a);
  assert.equal((await call('invitations/batches')).total,1);
});

test('confirmation binds the proposed device settings, order and generations, including same-ms replacement',async t=>{
  const {call,issue}=await fixture(t);
  const {revision}=await call(preview,order);
  for(const altered of [{...order,ids:[...order.ids].reverse()},{...order,ids:['mini-01']},
    {ids:order.ids},{...order,expected:{...order.expected,slots:2}}])
    await call(invite,confirmed(altered,revision),409);
  await call(invite,confirmed(order,revision,true),409);
  await issue({ids:['other']});
  const first=await call(invite,confirmed(order,revision),201);
  const a=first.invitations[0];
  await call(invite,confirmed(order,revision),409);
  const active=await call(preview,order);
  await call(invite,confirmed(order,active.revision),409);
  const second=await call(invite,confirmed(order,active.revision,true),201);
  const b=second.invitations[0];
  assert.equal(a.expiresAt,b.expiresAt);
  assert.notEqual(a.inviteId,b.inviteId);
  await call(invite,confirmed(order,active.revision,true),409);
  const path='nodes/mini-01/revoke';
  await call(path,{invitationOnly:true,expiresAt:a.expiresAt,inviteId:a.inviteId},409);
  await call('enroll',a,401);
  await call('enroll',b);
  await call(path,{invitationOnly:true,expiresAt:b.expiresAt,inviteId:b.inviteId},409);
  assert.equal((await call('state')).enrollmentRefs[b.id],b.inviteId);
  assert.equal((await call('invitations/batches/'+first.batchId)).counts.inactive,2);
  assert.equal((await call('invitations/batches/'+second.batchId)).counts.claimed,1);
  const text=JSON.stringify([await call('audit'),await call('state'),active]);
  for(const ticket of [a,b])assert.ok(!text.includes(ticket.code));
});

test('expiration while confirming forces a fresh preview. One hundred device codes remain independent',async t=>{
  const {call,issue,set}=await fixture(t);
  const active=(await issue()).invitations;
  const {revision}=await call(preview,order);
  set(active[0].expiresAt);
  await call(invite,confirmed(order,revision,true),409);
  assert.deepEqual((await call(preview,order)).items.map(i=>i.state),['expired','expired']);
  const body={...order,ids:Array.from({length:100},(_,i)=>'mini-'+String(i+1).padStart(2,'0'))};
  const batch=await issue(body);
  assert.equal(new Set(batch.invitations.map(i=>i.inviteId)).size,100);
  assert.equal(new Set(batch.invitations.map(i=>i.code)).size,100);
  for(const i of [0,47,99])await call('enroll',batch.invitations[i]);
  const report=await call('invitations/batches/'+batch.batchId);
  assert.equal(report.counts.waiting,97);
  assert.equal(report.counts.claimed,3);
  assert.deepEqual(report.items.map(i=>i.id),body.ids);
});

test('registration tracks the 256 granted IDs independently of all 512 discoveries, including the last member',async t=>{
  const {call,issue,pool}=await fixture(t);
  const [id]=order.ids;
  const ids=Array.from({length:512},(_,i)=>'id'+String(i).padStart(3,'0')+'x'.repeat(59));
  const agents=ids.slice(-256),tags=agents.map(v=>'t'+v.slice(1));
  const expected={agents,tags,slots:4};
  const extra=[...agents,ids[0]];
  await call(preview,{ids:[id],expected:{...expected,agents:extra}},400);
  const batch=await issue({ids:[id],expected});
  const {token}=await call('enroll',batch.invitations[0]);
  const {now}=await call('state');
  const machine={fingerprint:'c'.repeat(64),ready:true,gateway:true,managed:true,checkedAt:now,
    agents:ids.map(id=>({id,model:'fixture/model',skills:null})),skills:[]};
  const report={id,instance:'fixture',workerVersion:releaseVersion,machine,...expected,running:[],cpu:8,memory:20,mock:false};
  const beat=(changes,status=200)=>call('worker/heartbeat',{...report,...changes},status,token);
  await beat({});
  const {items}=await call('invitations/batches/'+batch.batchId);
  assert.equal(items[0].state,'ready');
  assert.equal(items[0].mismatch,false);
  await beat({agents:extra},400);
  await beat({tags:[...tags,'another']},400);
  await beat({machine:{...machine,agents:[...machine.agents,{id:'one-more'}]}},400);
  const [node]=(await call('state')).nodes;
  assert.equal(node.machine.agents.length,512);
  assert.deepEqual(node.reportedAgents,agents);
  assert.deepEqual(node.agents,agents);
  assert.equal(node.machine.agents.at(-1).dispatch.availability,'ready');
  assert.equal(node.machine.agents[0].dispatch.availability,'unavailable');
  assert.equal(node.freeSlots,4);

  // The Worker can renew an active lease while new claims are suspended.
  const target={pin:id,agent:agents.at(-1),tag:tags.at(-1),prompt:'fixture'};
  pool.create(target);
  const identity={id,instance:report.instance};
  const {job}=await call('worker/claim',identity,200,token);
  assert.equal(job.agent,target.agent);
  pool.create(target);
  const held=await beat({agents:[],running:[{id:job.id,lease:job.lease}],
    machine:{...machine,inventoryOverflow:true,ready:false,agents:[]}});
  assert.ok(!held.invalidated?.length);
  assert.equal((await call('worker/claim',identity,200,token)).job,null);
  await call('worker/finish',{...identity,jobId:job.id,lease:job.lease,ok:true,output:'fixture'},200,token);
  await beat({});
  assert.equal((await call('state')).counts.succeeded,1);
  assert.equal((await call('worker/claim',identity,200,token)).job.agent,target.agent);
});

test('audit failure rolls back both the issued batch and replacement of existing codes',async t=>{
  const {call,pool,issue}=await fixture(t);
  const {invitations}=await issue();
  const {revision}=await call(preview,order);
  pool.db.exec("CREATE TRIGGER audit_fault BEFORE INSERT ON audits WHEN NEW.target='mini-02' BEGIN SELECT RAISE(ABORT,'audit failed'); END");
  await call(invite,confirmed(order,revision,true),500);
  pool.db.exec('DROP TRIGGER audit_fault');
  assert.equal((await call('invitations/batches')).total,1);
  assert.equal((await call(preview,order)).revision,revision);
  for(const ticket of invitations)await call('enroll',ticket);
});
