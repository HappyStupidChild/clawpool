// Local controllers, a manual clock and a recording transport. Use the same
// submission and decision paths as the application and operations endpoints.
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {snapshot,recover} from '../lib/snapshot.mjs';

const key=()=>randomBytes(32).toString('hex');
const start=Date.UTC(2027,3,21,12),minute=60_000;
const nodes=['mini-a','mini-b','mini-c','mini-d'];
const set=(revision,apps,operations)=>({action:'set',revision,apps,operations});
const probe=revision=>({action:'test',revision});
const off={available:false,apps:false,operations:false,revision:null,last:null,testAfter:0,now:start};
const status=(kind,value,at=start)=>({kind,status:value,at});
const report={id:'Report',description:'private-description',agent:'writer',nodes,approval:true};
const automatic={...report,id:'Auto',approval:false};

function directory(t){
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const parent=process.env.TMPDIR?.startsWith(root+'/')?process.env.TMPDIR:root;
  const dir=mkdtempSync(join(parent,'approval-notices-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

function open(t,{file=':memory:',bindings=new Map([[master.id,key()]]),send,demo=false,disabled=false,time=start}={}){
  let now=time,closed=false;
  const sent=[],admin=key(),workers=Object.fromEntries(nodes.map(id=>[id,key()]));
  const transport={
    binding:id=>bindings.get(id)??null,
    async publish(owner,kind,signal){
      sent.push([owner,kind]);
      assert.equal(arguments.length,3);
      assert.ok(signal instanceof AbortSignal&&!signal.aborted);
      return send?send(owner,kind,signal):'accepted';
    }
  };
  const {pool:p,server,fleet,apps,notices,approvalNotices:alerts}=createPoolServer({
    file,admin,workers,demo,noticeTransport:disabled?null:transport,clock:()=>now,accountingEnv:{},recoveryEnv:{}
  });
  async function close(){
    if(closed)return;
    closed=true;
    const done=once(server,'close');
    server.close();
    await done;
  }
  if(t)t.after(close);
  const issue=(id,role='admin')=>{
    const {token}=p.access.issue({id,role,department:'sales',agents:['writer']},master);
    bindings.set(id,key());
    return {...p.access.identity(id),token};
  };
  const read=(user=master)=>alerts.read(user);
  const configure=(apps,operations,user=master)=>alerts.change(user,set(read(user).revision,apps,operations));
  const checkPhone=(user=master)=>alerts.change(user,probe(read(user).revision));
  const provision=()=>{
    const operator=issue('Operator','operator');
    nodes.forEach((id,i)=>fleet.heartbeat({id,instance:'fixture',agents:['writer'],tags:[],slots:2,
      cpu:4,memory:20,mock:false,running:[],machine:{fingerprint:String(i+1).repeat(64),checkedAt:now,
        gateway:true,ready:true,managed:true,skills:[],agents:[{id:'writer'}]}}));
    const {id,token}=apps.issue({id:'Desk',name:'private-app',days:1,maxActive:200,dailyLimit:500,
      capabilities:[report,automatic]});
    const submit=(requestId=randomUUID(),capability=report.id)=>apps.submit(apps.authenticate('Bearer '+token),
      {capability,requestId,prompt:'private-request'});
    const operate=(targets=nodes.slice(0,1),requestId=randomUUID(),user=operator,kind='backup')=>
      p.transaction(()=>fleet.submit({nodes:targets,requestId,kind},user));
    return {id,token,operator,submit,operate};
  };
  return {p,server,admin,workers,fleet,apps,notices,alerts,close,bindings,sent,issue,read,configure,checkPhone,
    provision,tick:()=>alerts.tick(),advance:ms=>{now+=ms;}};
}

test('approval settings are administrator-only, personal, strictly versioned and separate from task follows',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const {server,p,admin,workers,bindings,issue,provision,read,notices,sent}=open(t);
  const alice=issue('Alice'),bob=issue('Bob'),{operator,token,submit}=provision();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const path='http://127.0.0.1:'+server.address().port+'/api/approval-notifications';
  async function api(user,body,expected=200,query=''){
    const response=await fetch(path+query,{method:body===undefined?'GET':'POST',redirect:'error',
      headers:{authorization:'Bearer '+user,'content-type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
    const text=await response.text();
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.status,expected,text);
    assert.doesNotMatch(text,/private-|prompt|requestId|binding|topic|owner|mini-/);
    assert.ok(!text.includes(user));
    return JSON.parse(text);
  }
  const changes=()=>p.sql('SELECT total_changes() n').get().n;
  const before=changes(),initial=await api(alice.token),{revision}=initial;
  assert.match(revision,/^[0-9a-f]{64}$/);
  assert.notEqual(revision,bindings.get(alice.id));
  assert.deepEqual(initial,{...off,available:true,revision});
  assert.deepEqual(await api(alice.token),initial);
  assert.equal(changes(),before);
  const follow=notices.read(alice);
  for(const user of [operator,issue('Viewer','viewer'),issue('Writer','employee')]){
    await api(user.token,undefined,403);
    await api(user.token,probe(revision),403);
  }
  for(const value of [token,workers[nodes[0]]])await api(value,undefined,401);
  await api(alice.token,undefined,400,'?page=1');
  await api(alice.token,probe(revision),400,'?page=1');
  for(const body of [null,[],{},probe('A'.repeat(64)),probe([revision]),{...probe(revision),apps:true},
    {...set(revision,true,false),owner:bob.id},set(revision,true,undefined),set(revision,1,true),
    set(revision,null,false),set(revision,true,'false'),{action:'other',revision}])
    await api(alice.token,body,400);
  await api(alice.token,{...probe(revision),extra:'x'.repeat(1024)},413);
  for(const other of [bob.token,admin])await api(other,probe(revision),409);
  await api(alice.token,probe(follow.revision),409);
  const active=await api(alice.token,set(revision,true,false));
  assert.notEqual(active.revision,revision);
  assert.deepEqual(active,{...initial,apps:true,revision:active.revision});
  await api(alice.token,set(revision,false,false),409);
  await api(alice.token,probe(revision),409);
  const queued=await api(alice.token,probe(active.revision));
  assert.notEqual(queued.revision,active.revision);
  assert.deepEqual(queued,{...active,revision:queued.revision,last:status('test','queued'),testAfter:start+minute});
  await api(alice.token,probe(queued.revision),429);
  assert.equal(read(bob).last,null);
  assert.equal(read().apps,false);
  assert.deepEqual(notices.read(alice),follow);
  assert.deepEqual(sent,[]);
  t.mock.timers.tick(2000);
  assert.deepEqual((await api(alice.token)).last,status('test','accepted'));
  submit();
  t.mock.timers.tick(2000);
  assert.deepEqual((await api(alice.token)).last,status('apps','accepted'));
  assert.deepEqual(sent,[['Alice','approvalTest'],['Alice','approvalApps']]);
  assert.deepEqual(notices.read(alice),follow);
});

test('no destination, disabled transport and demo never let an administrator opt in',async t=>{
  for(const options of [{bindings:new Map()},{disabled:true},{demo:true}]){
    const {read,alerts,sent,tick}=open(t,options);
    assert.deepEqual(read(),off);
    assert.throws(()=>alerts.change(master,probe(key())),{status:403});
    assert.throws(()=>alerts.change(master,set(key(),true,true)),{status:403});
    await tick();
    assert.deepEqual(sent,[]);
  }
});

test('opt in only to new pending requests, coalesce by administrator and ignore duplicate receipts',async t=>{
  const {provision,issue,configure,read,tick,sent,p,advance}=open(t);
  const {submit,operate}=provision(),alice=issue('Alice'),bob=issue('Bob');
  const events=()=>p.sql('SELECT count(*) n FROM approval_notice_events').get().n;
  const old=submit('old'),batch=operate([nodes[0]],'old');
  assert.equal(old.status,'pending');
  assert.equal(batch.status,'pending');
  assert.equal(events(),0);
  const current=configure(true,true);
  configure(true,false,alice);
  configure(false,true,bob);
  assert.equal(submit('old').duplicate,true);
  assert.equal(operate([nodes[0]],'old').duplicate,true);
  assert.equal(submit('auto',automatic.id).status,'queued');
  assert.equal(operate([nodes[1]],'direct',master).status,'queued');
  assert.equal(operate([nodes[2]],'read',undefined,'probe').status,'queued');
  assert.equal(read().last,null);
  await tick();
  assert.deepEqual(sent,[]);
  for(let i=0;i<103;i++)submit('bulk-'+i);
  const request=operate([nodes[3]],'new');
  assert.equal(request.status,'pending');
  assert.equal(events(),104); // One record per request, shared by the three subscribers.
  assert.deepEqual(read().last,status('both','queued'));
  assert.deepEqual(read(alice).last,status('apps','queued'));
  assert.deepEqual(read(bob).last,status('operations','queued'));
  await Promise.all([tick(),tick(),tick()]);
  const expected=[['Alice','approvalApps'],['Bob','approvalOperations'],['admin','approvalBoth']];
  assert.deepEqual(sent.slice().sort(),expected);
  assert.deepEqual(read(),{...current,last:status('both','accepted')});
  assert.equal(p.sql("SELECT count(*) n FROM jobs WHERE status='pending'").get().n,104);
  assert.equal(p.sql("SELECT count(*) n FROM operations WHERE status='pending'").get().n,2);
  assert.equal(submit('bulk-102').duplicate,true);
  assert.equal(operate([nodes[3]],'new').duplicate,true);
  advance(minute);
  await tick();
  assert.deepEqual(sent.slice().sort(),expected);
});

test('approval decisions, withdrawal, changed grants and expired credentials suppress undelivered items',async t=>{
  const {provision,configure,tick,sent,apps,fleet,p,advance}=open(t);
  const {id,token,submit,operate}=provision();
  configure(true,true);
  for(const action of ['approve','reject'])apps.decide(id,submit().id,action);
  apps.cancel(apps.authenticate('Bearer '+token),submit().id);
  const operations=operate().ids;
  fleet.decide(operations[0],'approve',master);
  for(const action of ['reject','cancel'])fleet.decide(operate([nodes[1]]).ids[0],action,master);
  await tick();
  assert.deepEqual(sent,[]);
  const job=submit();
  const grant={revision:0,maxActive:200,dailyLimit:500,capabilities:[automatic]};
  const {confirmation}=apps.grants.change(master,id,grant,false);
  apps.grants.change(master,id,{...grant,confirmation,confirmId:id,confirm:true,changeId:randomUUID()},true);
  assert.equal(p.get(job.id).status,'cancelled');
  await tick();
  assert.deepEqual(sent,[]);
  // An application can expire before the next controller cleanup interval.
  const {token:short}=apps.issue({id:'Soon',name:'private-expiring-app',days:1,capabilities:[report]});
  advance(24*60*minute-1);
  const last=apps.submit(apps.authenticate('Bearer '+short),{requestId:'soon',capability:report.id,prompt:'private'});
  advance(1);
  assert.equal(p.get(last.id).status,'pending');
  await tick();
  assert.deepEqual(sent,[]);
});

test('each recipient sees the requests still pending when their delivery starts',async t=>{
  let decide;
  const {provision,issue,configure,apps,read,sent,tick}=open(t,{send:()=>{
    if(sent.length===1)decide();
    return 'accepted';
  }});
  const {id,submit,operate}=provision();
  const users=[master,issue('Alice'),issue('Bob')];
  for(const user of users)configure(true,true,user);
  const job=submit();
  operate();
  // Simulate an application decision between two deliveries within one tick.
  decide=()=>apps.decide(id,job.id,'approve',sent[0][0]);
  await tick();
  assert.deepEqual(sent.map(([,kind])=>kind),['approvalBoth','approvalOperations','approvalOperations']);
  for(const user of users){
    const expected=user.id===sent[0][0]?'both':'operations';
    assert.deepEqual(read(user).last,status(expected,'accepted'));
  }
});

test('a disappearing item does not hide another pending item in the same batch or category',async t=>{
  const {provision,configure,tick,sent,apps,fleet,advance,p}=open(t);
  const {id,operator,submit,operate}=provision();
  configure(true,true);
  const [a,b]=operate(nodes.slice(0,2)).ids;
  fleet.decide(a,'reject',master);
  submit();
  apps.revoke(id);
  await tick();
  assert.deepEqual(sent,[['admin','approvalOperations']]);
  assert.equal(p.sql('SELECT status FROM operations WHERE id=?').get(b).status,'pending');
  advance(minute);
  operate([nodes[2]]);
  p.access.revoke(operator.id,master);
  await tick();
  assert.equal(sent.length,1);
});

test('new submissions remain visible after the previous high-water mark was removed in the same millisecond',async t=>{
  const {provision,configure,tick,sent,apps,fleet,advance,read}=open(t);
  const {id,submit,operate}=provision();
  configure(true,true);
  const job=submit(),first=operate().ids[0];
  await tick();
  apps.decide(id,job.id,'reject');
  fleet.decide(first,'reject',master);
  submit();
  operate();
  assert.deepEqual(read().last,status('both','queued'));
  await tick();
  assert.equal(sent.length,1);
  advance(minute);
  await tick();
  assert.deepEqual(sent,[['admin','approvalBoth'],['admin','approvalBoth']]);
});

test('edits preserve enabled categories, cancel tests and never backfill disabled work even on the same clock tick',async t=>{
  const {provision,configure,read,tick,sent,p,checkPhone,advance}=open(t);
  const {submit,operate}=provision();
  configure(true,true);
  submit();
  operate();
  const state=checkPhone();
  assert.throws(()=>p.transaction(()=>{
    configure(false,false);
    throw Error('rollback');
  }),/rollback/);
  assert.deepEqual(read(),state);
  configure(false,true);
  configure(true,true);
  assert.throws(()=>checkPhone(),{status:429});
  await tick();
  assert.deepEqual(sent,[['admin','approvalOperations']]);
  submit();
  operate([nodes[1]]);
  configure(true,false);
  configure(true,true);
  advance(minute-1);
  await tick();
  assert.equal(sent.length,1);
  advance(1);
  await tick();
  assert.deepEqual(sent,[['admin','approvalOperations'],['admin','approvalApps']]);
  operate([nodes[2]]);
  submit();
  checkPhone();
  configure(false,false);
  configure(true,true);
  advance(minute);
  await tick();
  assert.equal(sent.length,2);
});

test('new submissions inside a rolled back transaction or older than fifteen minutes do not send',async t=>{
  const {provision,configure,tick,sent,p,checkPhone,advance}=open(t);
  const {submit,operate}=provision();
  configure(true,true);
  assert.throws(()=>p.transaction(()=>{
    submit();
    operate();
    void tick();
    throw Error('rollback');
  }),/rollback/);
  await tick();
  assert.deepEqual(sent,[]);
  submit();
  operate();
  checkPhone();
  advance(15*minute+1);
  await tick();
  await tick();
  assert.deepEqual(sent,[]);
  operate([nodes[1]]);
  await tick();
  assert.deepEqual(sent,[['admin','approvalOperations']]);
});

test('the business interval spans both categories and is independent of the test interval',async t=>{
  const {provision,configure,tick,sent,checkPhone,advance,read}=open(t);
  const {submit,operate}=provision();
  configure(true,true);
  submit();
  await tick();
  operate();
  checkPhone();
  advance(50_000);
  await tick();
  assert.deepEqual(sent.map(([,kind])=>kind),['approvalApps','approvalTest']);
  assert.equal(read().testAfter,start+110_000);
  advance(9_999);
  await tick();
  assert.equal(sent.length,2);
  advance(1);
  assert.throws(()=>checkPhone(),{status:429});
  await tick();
  assert.equal(sent.at(-1)[1],'approvalOperations');
  submit();
  operate([nodes[1]]);
  advance(50_000);
  checkPhone();
  await tick();
  advance(10_000);
  await tick();
  assert.deepEqual(sent.map(([,kind])=>kind),
    ['approvalApps','approvalTest','approvalOperations','approvalTest','approvalBoth']);
});

test('slow approval delivery caps active requests while a personal follow test still runs independently',async t=>{
  const pending=Promise.withResolvers();
  const {provision,configure,issue,notices,sent,tick}=open(t,{
    send:(_owner,kind)=>kind==='approvalApps'?pending.promise:'accepted'
  });
  const {submit}=provision();
  const admins=Array.from({length:20},(_,i)=>issue('Staff'+i));
  for(const user of admins)configure(true,false,user);
  submit();
  const delivery=tick();
  assert.equal(sent.length,16);
  await tick();
  assert.equal(sent.length,16);
  const busy=admins.find(a=>a.id===sent[0][0]);
  notices.change(busy,probe(notices.read(busy).revision));
  await notices.tick();
  assert.deepEqual(sent[16],[busy.id,'test']);
  assert.equal(notices.read(busy).last.status,'accepted');
  pending.resolve('accepted');
  await delivery;
  await tick();
  assert.equal(sent.length,21);
  const notified=sent.filter(([,kind])=>kind==='approvalApps').map(([owner])=>owner);
  assert.deepEqual(notified.sort(),admins.map(a=>a.id).sort());
});

test('a late acknowledgement cannot consume newer requests or restore a deactivated administrator',async t=>{
  const pending=Promise.withResolvers();
  const {p,provision,issue,configure,read,tick,sent,advance}=open(t,{send:()=>pending.promise});
  const alice=issue('Alice'),{submit,operate}=provision();
  configure(true,true);
  configure(true,true,alice);
  submit();
  const delivery=tick();
  assert.deepEqual(read().last,status('apps','sending'));
  assert.deepEqual(read(alice).last,status('apps','sending'));
  operate();
  advance(minute);
  await tick();
  assert.equal(sent.length,2);
  const count=()=>p.sql('SELECT count(*) n FROM approval_notices WHERE owner=?').get(alice.id).n;
  assert.equal(count(),1);
  p.access.revoke(alice.id,master);
  assert.equal(count(),0);
  assert.throws(()=>read(alice),{status:403});
  pending.resolve('accepted');
  await delivery;
  await tick();
  await tick();
  assert.equal(count(),0);
  assert.deepEqual(sent.slice(0,2).sort(),[['Alice','approvalApps'],['admin','approvalApps']]);
  assert.deepEqual(sent.slice(2),[['admin','approvalOperations']]);
  assert.deepEqual(read().last,status('operations','accepted',start+minute));
});

test('failed or ambiguous replies are summarized once and never retried or reflected into the controller',async t=>{
  const replies=['rejected','unknown',null,Error('private-provider-detail')];
  const {provision,configure,tick,sent,read,advance}=open(t,{send:()=>{
    const reply=replies.shift();
    if(reply instanceof Error)throw reply;
    return reply;
  }});
  const {submit}=provision();
  configure(true,false);
  for(const expected of ['rejected','unknown','unknown','unknown']){
    submit();
    await tick();
    const current=read();
    assert.deepEqual(current.last,status('apps',expected,current.now));
    assert.doesNotMatch(JSON.stringify(current),/private-/);
    advance(minute);
    await tick();
  }
  assert.equal(sent.length,4);
  assert.equal(replies.length,0);
});

test('shutdown aborts a pending send and restart records an unknown result without resending it',async t=>{
  const file=join(directory(t),'controller.db'),pending=Promise.withResolvers();
  let signal;
  const first=open(t,{file,send:(_owner,_kind,s)=>{signal=s;return pending.promise;}});
  const {submit}=first.provision();
  const initial=first.configure(true,true);
  submit();
  const delivery=first.tick();
  assert.deepEqual(first.read().last,status('apps','sending'));
  await first.close();
  assert.equal(signal.aborted,true);
  pending.resolve('accepted');
  await delivery;
  await first.tick();
  const next=open(t,{file,bindings:first.bindings});
  assert.deepEqual(next.read(),{...initial,last:status('apps','unknown')});
  next.advance(minute);
  await next.tick();
  assert.deepEqual(next.sent,[]);
});

test('restart retains pending work only for unchanged destinations, even when a previous destination is restored',async t=>{
  const file=join(directory(t),'controller.db');
  const first=open(t,{file}),{bindings}=first;
  const {submit,operate}=first.provision();
  const alice=first.issue('Alice'),bob=first.issue('Bob');
  const original=new Map(bindings);
  first.configure(true,true);
  const previous=first.configure(true,true,alice);
  first.configure(true,true,bob);
  submit();
  operate();
  first.checkPhone(alice);
  first.checkPhone(bob);
  await first.close();
  bindings.set(alice.id,key());
  bindings.delete(bob.id);
  const next=open(t,{file,bindings});
  assert.equal(next.read(alice).apps,false);
  assert.equal(next.read(alice).operations,false);
  assert.equal(next.read(alice).last,null);
  assert.equal(next.read(alice).testAfter,0);
  assert.throws(()=>next.alerts.change(alice,probe(previous.revision)),{status:409});
  assert.deepEqual(next.read(bob),off);
  await next.tick();
  assert.deepEqual(next.sent,[['admin','approvalBoth']]);
  await next.close();
  const again=open(t,{file,bindings:original});
  for(const user of [alice,bob]){
    const state=again.read(user);
    assert.deepEqual(state,{...off,available:true,revision:state.revision});
  }
  await again.tick();
  assert.deepEqual(again.sent,[]);
  again.checkPhone();
  await again.close();
  const disabled=open(t,{file,disabled:true});
  assert.deepEqual(disabled.read(),off);
  await disabled.close();
  const restored=open(t,{file,bindings:original});
  assert.deepEqual(restored.read(),{...off,available:true,revision:restored.read().revision});
  await restored.tick();
  assert.deepEqual(restored.sent,[]);
});

test('both cooldowns survive administrator token rotation and controller restart',async t=>{
  const file=join(directory(t),'controller.db');
  const first=open(t,{file}),{bindings}=first;
  const {submit,operate}=first.provision();
  const alice=first.issue('Alice');
  first.configure(true,true,alice);
  first.checkPhone(alice);
  await first.tick();
  submit();
  await first.tick();
  operate();
  first.p.access.rotate(alice.id,master,{confirmId:alice.id,version:1});
  const before=first.read(alice);
  await first.close();
  const next=open(t,{file,bindings});
  assert.deepEqual(next.read(alice),before);
  next.advance(minute-1);
  assert.throws(()=>next.checkPhone(alice),{status:429});
  await next.tick();
  assert.deepEqual(next.sent,[]);
  next.advance(1);
  await next.tick();
  next.checkPhone(alice);
  await next.tick();
  assert.deepEqual(next.sent,[['Alice','approvalOperations'],['Alice','approvalTest']]);
});

test('snapshot recovery forgets approval opt-ins and pending tests including the built-in administrator',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const dir=directory(t),env={SNAPSHOT_DIR:join(dir,'archive'),SNAPSHOT_KEY:key()};
  const first=open(t,{file:join(dir,'controller.db')});
  const {submit,operate}=first.provision();
  const alice=first.issue('Alice');
  first.configure(true,true);
  first.configure(true,true,alice);
  submit();
  operate();
  assert.deepEqual(first.read().last,status('both','queued'));
  first.checkPhone();
  first.checkPhone(alice);
  const archive=await snapshot(first.p.db,env);
  await first.close();
  const {output}=await recover(archive,join(dir,'restored'),env);
  const restored=open(t,{file:output,bindings:first.bindings});
  assert.equal(restored.p.sql('SELECT count(*) n FROM approval_notices').get().n,0);
  assert.equal(restored.p.sql('SELECT count(*) n FROM approval_notice_events').get().n,0);
  assert.deepEqual(restored.read(),{...off,available:true,revision:restored.read().revision});
  await restored.tick();
  await restored.tick();
  assert.deepEqual(restored.sent,[]);
});
