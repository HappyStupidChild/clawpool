import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

const key=()=>randomBytes(32).toString('base64url');
const start=Date.UTC(2027,4,8,11),lifetime=30*60000;
const cleanup='invitations/clear-expired',batches='invitations/batches/';
const body=(...rows)=>({confirm:true,items:rows.map(({id,inviteId,expiresAt})=>({id,inviteId,expiresAt}))});
const report=(batch,ids)=>'readiness?sourceBatch='+batch+'&nodes='+ids.join(',');
const expected={agents:['main','writer'],tags:['reports'],slots:3};

async function setup(t,demo=false){
  const admin=key();
  let now=start;
  const {pool,server}=createPoolServer({admin,workers:{},demo,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function call(path,data,status=200,token=admin,method=data===undefined?'GET':'POST'){
    const response=await fetch(base+path,{method,body:JSON.stringify(data),
      headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
      signal:AbortSignal.timeout(5000),redirect:'error'});
    assert.equal(response.headers.get('cache-control'),'no-store');
    const result=await response.json();
    assert.equal(response.status,status,method+' '+path.slice(0,100)+' '+(result.error??''));
    if(status>=400)assert.deepEqual(Object.keys(result),['error']);
    return result;
  }
  async function issue(...ids){
    const {revision,items}=await call('invitations/preview',{ids,expected});
    return call('invitations',{ids,expected,revision,replace:items.some(i=>i.state==='active'),confirm:true},201);
  }
  async function register({id,code}){
    const {token}=await call('enroll',{id,code},200,null);
    const fingerprint=randomBytes(32).toString('hex');
    const beat=(extra={})=>call('worker/heartbeat',{id,instance:'private-instance',workerVersion:releaseVersion,
      ...expected,cpu:10,memory:20,running:[],mock:false,...extra,
      machine:{fingerprint,checkedAt:now,hostname:'private-host',ready:true,gateway:true,skills:[],
        agents:expected.agents.map(id=>({id,skills:[]}))},
      delivery:{pending:0,oldestAt:null,expired:0,fault:false,blocked:false}},200,token);
    return {beat,token,fingerprint};
  }
  const member=async role=>(await call('users',{id:'qa-'+role,role,department:'QA',agents:['main']},201)).token;
  const set=value=>{now=value;};
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  return {pool,call,issue,register,member,set,changes};
}

test('only administrators can inspect a source batch or clear codes, ordinary readiness remains available to operators',async t=>{
  const {call,issue,register,member,set,changes}=await setup(t);
  const {batchId,invitations:[mac,ticket]}=await issue('Mini','expired');
  const worker=await register(mac);
  const manager=await member('admin'),operator=await member('operator');
  const denied=[null,worker.token,operator,await member('employee'),await member('viewer')];
  set(start+lifetime);
  await worker.beat();
  const path=report(batchId,[mac.id]),selection=body(ticket);
  const before=changes();
  for(const token of denied){
    const status=!token||token===worker.token?401:403;
    await call(path,undefined,status,token);
    await call(cleanup,selection,status,token);
  }
  const ordinary=await call('readiness',undefined,200,operator);
  assert.ok(!Object.hasOwn(ordinary,'sourceBatch'));
  assert.deepEqual(ordinary.nodes.map(n=>n.id),[mac.id]);
  assert.equal((await call(path,undefined,200,manager)).sourceBatch,batchId);
  assert.equal(changes(),before);
  assert.deepEqual(await call(cleanup,selection,200,manager),{cleared:[ticket.id]});
  const entries=(await call('audit')).filter(row=>row.action===cleanup);
  assert.deepEqual(entries.map(({actor,target})=>[actor,target]),[['qa-admin',ticket.id]]);
  const demo=await setup(t,true);
  assert.equal((await demo.call('readiness')).demo,true);
  await demo.call(path,undefined,403);
  await demo.call(cleanup,selection,403);
});

test('batch readiness only accepts a canonical batch and an explicit, bounded GET selection',async t=>{
  const {call,issue,changes}=await setup(t);
  const {batchId}=await issue('Mini');
  const query='sourceBatch='+batchId,valid=query+'&nodes=Mini';
  const other='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const before=changes();
  await call('readiness',{},405);
  await call('readiness?'+valid,{},405);
  await call('readiness?'+valid,undefined,405,undefined,'POST');
  for(const params of [query,'sourceBatch=&nodes=Mini','sourceBatch=x&nodes=Mini',query+'&nodes=',
    'sourceBatch='+other.toUpperCase()+'&nodes=Mini',valid+'&'+query,valid+'&nodes=Mini',valid+'&unknown=1',
    valid+',Mini',valid+',',valid+'%20',query+'&nodes='+Array.from({length:101},(_,i)=>'n'+i).join(',')])
    await call('readiness?'+params,undefined,400);
  await call(report(other,['Mini']),undefined,404);
  assert.equal(changes(),before);
});

test('batch readiness projects just the selected devices in order and never creates trials or exposes private fields',async t=>{
  const {pool,call,issue,register,changes}=await setup(t);
  const {batchId,invitations}=await issue('Mini','other','unreported','last','waiting');
  const units=[];
  for(const ticket of invitations.slice(0,-1)){
    const unit=await register(ticket);
    units.push(unit);
    if(ticket.id!=='unreported')await unit.beat();
  }
  pool.create({pin:'Mini',agent:'writer',prompt:'private-prompt'});
  const before=changes();
  const options='nodes=last,Mini&agent=writer&hours=1&requireTrials=1&trialDetails=1';
  const plain=await call('readiness?'+options);
  const scoped=await call('readiness?'+options+'&sourceBatch='+batchId);
  assert.deepEqual(scoped,{...plain,sourceBatch:batchId});
  assert.deepEqual(scoped.nodes.map(n=>n.id),['last','Mini']);
  for(const node of scoped.nodes){
    assert.equal(node.trialReady,true);
    assert.deepEqual(node.agents.map(a=>a.id),['writer']);
    assert.deepEqual(node.coverage.map(a=>a.state),['missing']);
  }
  assert.equal(scoped.automaticPass,false);
  assert.equal(changes(),before);
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,1);
  const text=JSON.stringify(scoped);
  assert.doesNotMatch(text,/private-|registrationId|inviteId|unreported|waiting/);
  for(const value of [...invitations.flatMap(i=>[i.code,i.inviteId]),...units.flatMap(u=>[u.token,u.fingerprint])])
    assert.ok(!text.includes(value));
});

test('batch scope requires exact membership, current enrollment and current readiness for every selected ID',async t=>{
  const {call,issue,register,pool,changes,set}=await setup(t);
  const {batchId,invitations:[a,b,c,d,e]}=await issue('Mini','B','renewed','claimed','waiting');
  const first=await register(a),second=await register(b);
  await first.beat();
  await second.beat();
  await register(d);
  const replacement=await issue(c.id,'outside');
  assert.equal(replacement.invitations[0].expiresAt,c.expiresAt);
  for(const ticket of replacement.invitations)await (await register(ticket)).beat();
  const selected=report(batchId,[a.id,b.id]);
  await call(selected);
  await call(report(replacement.batchId,[c.id]));
  const before=changes();
  for(const id of ['mini','outside','unknown',c.id,d.id,e.id])
    await call(report(batchId,[b.id,id]),undefined,409);
  assert.equal(changes(),before);
  await second.beat({slots:1});
  await call(selected,undefined,409);
  await call(report(batchId,[a.id]));
  await second.beat();
  await call(selected);
  await call('nodes/B/pause',{});
  await call(selected,undefined,409);
  await call('nodes/B/resume',{});
  await call(selected);
  set(start+20001);
  const samples=()=>pool.nodes({readOnly:true}).find(n=>n.id===b.id).cpuHistory;
  const history=samples(),prior=changes();
  assert.ok(history.length>0);
  await call(selected,undefined,409);
  const detail=await call(batches+batchId);
  assert.equal(detail.counts.offline,2);
  assert.equal(changes(),prior);
  assert.deepEqual(samples(),history);
  await first.beat();
  await second.beat();
  await call(selected);
  await call('nodes/B/revoke',{});
  await call(selected,undefined,409);
  await call(report(batchId,[a.id]));
});

test('a full batch of 100 ready devices fits one read-only report with exact node order',async t=>{
  const {call,issue,register,changes}=await setup(t);
  const ids=Array.from({length:100},(_,i)=>String(i).padStart(64,'m'));
  const {batchId,invitations}=await issue(...ids);
  for(const ticket of invitations)await (await register(ticket)).beat();
  const before=changes(),selection=ids.reverse();
  const data=await call(report(batchId,selection)+'&trialDetails=1');
  assert.equal(data.sourceBatch,batchId);
  assert.deepEqual(data.nodes.map(n=>n.id),selection);
  assert.ok(data.nodes.every(n=>n.trialReady&&n.coverage.length===expected.agents.length));
  assert.equal(changes(),before);
});

test('cleanup requires a confirmed JSON POST without query parameters, fails before writing on malformed input',async t=>{
  const {issue,call,set,changes}=await setup(t);
  const {invitations:[ticket]}=await issue('Mini');
  set(start+lifetime);
  const selection=body(ticket),before=changes();
  await call(cleanup,undefined,405);
  await call(cleanup,undefined,400,undefined,'POST');
  await call(cleanup,selection,405,undefined,'PUT');
  for(const suffix of ['?unknown=x','?confirm=1&confirm=1','?nodes=Mini'])await call(cleanup+suffix,selection,400);
  for(const invalid of [{},null,{...selection,confirm:false},{...selection,extra:0},body(),body(ticket,ticket),
    body(ticket,{...ticket,id:'mini'}),{confirm:true,items:[ticket]}])await call(cleanup,invalid,400);
  await call(cleanup,{...selection,extra:'x'.repeat(32768)},413);
  assert.equal(changes(),before);
});

test('an active, replaced or redeemed invitation blocks the entire cleanup and a failed audit rolls it back',async t=>{
  const {pool,call,issue,register,changes,set}=await setup(t);
  const {batchId,invitations:[a,b,c,d]}=await issue('a','Mini','replaced','claimed');
  const {invitations:[newC]}=await issue(c.id);
  await register(d);
  set(start+lifetime-1);
  await call(cleanup,body(a,b),409);
  set(start+lifetime);
  const {invitations:[active]}=await issue('active');
  const before=changes();
  for(const ticket of [{...b,id:'mini'},c,d,active])await call(cleanup,body(a,ticket),409);
  assert.equal(changes(),before);
  const selection=body(a,b,newC);
  const pending=async()=>(await call('state')).enrollments;
  const rows=await pending(),events=pool.sql('SELECT * FROM events').all();
  pool.db.exec("CREATE TRIGGER reject_cleanup BEFORE INSERT ON audits WHEN NEW.target='replaced' BEGIN SELECT RAISE(ABORT,'audit failed'); END");
  await call(cleanup,selection,500);
  pool.db.exec('DROP TRIGGER reject_cleanup');
  assert.deepEqual(await pending(),rows);
  assert.deepEqual(pool.sql('SELECT * FROM events').all(),events);
  assert.equal((await call('audit')).filter(r=>r.action===cleanup).length,0);
  assert.deepEqual(await call(cleanup,selection),{cleared:[a.id,b.id,c.id]});
  await call(cleanup,selection,409);
  assert.deepEqual((await call(batches+batchId)).items.map(i=>i.state),['inactive','inactive','inactive','claimed']);
  assert.deepEqual((await pending()).map(row=>row.id),['active','claimed']);
});

test('100 maximum-length IDs fit a single cleanup and audit contains each selected ID exactly once',async t=>{
  const {call,issue,set}=await setup(t);
  const ids=Array.from({length:100},(_,i)=>String(i).padStart(64,'n'));
  const {batchId,invitations}=await issue(...ids);
  const {invitations:[extra]}=await issue('one-more');
  set(start+lifetime);
  await call(cleanup,body(...invitations,extra),400);
  const selection=body(...invitations.reverse());
  const cleared=selection.items.map(i=>i.id);
  assert.deepEqual(await call(cleanup,selection),{cleared});
  assert.equal((await call(batches+batchId)).counts.inactive,100);
  const audit=(await call('audit')).filter(r=>r.action===cleanup);
  assert.deepEqual(audit.map(row=>row.target),cleared);
  assert.ok(audit.every(row=>row.actor==='admin'&&row.at===start+lifetime));
  assert.deepEqual((await call('state')).enrollments.map(t=>t.id),[extra.id]);
});
