// Real controller and app lifecycle, a manual clock and a local recording
// transport. No pending reminder can reach an external notification service.
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {snapshot,recover} from '../lib/snapshot.mjs';

const minute=60_000,day=1440*minute,start=Date.UTC(2027,3,21,12);
const key=()=>randomBytes(32).toString('hex');
const set=(revision,enabled)=>({action:'set',revision,enabled});
const probe=revision=>({action:'test',revision});
const off={available:false,enabled:false,revision:null,last:null,testAfter:0,now:start};
const status=(value,at=start,kind='expiry')=>({kind,status:value,at});

function directory(t){
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const parent=process.env.TMPDIR?.startsWith(root+'/')?process.env.TMPDIR:root;
  const dir=mkdtempSync(join(parent,'expiry-notices-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function open(t,{file=':memory:',bindings=new Map([[master.id,key()]]),send,demo=false,disabled=false,time=start}={}){
  let now=time,closed=false;
  const sent=[],admin=key(),workers={mini:key()};
  const transport={
    binding:id=>bindings.get(id)??null,
    async publish(owner,kind,signal){
      sent.push([owner,kind]);
      assert.equal(arguments.length,3);
      assert.ok(signal instanceof AbortSignal&&!signal.aborted);
      return send?send(owner,kind,signal):'accepted';
    }
  };
  const {pool:p,server,fleet,apps,approvalNotices,expiryNotices:alerts}=createPoolServer({
    file,admin,workers,demo,noticeTransport:disabled?null:transport,clock:()=>now,accountingEnv:{},recoveryEnv:{}
  });
  async function close(){
    if(closed)return;
    closed=true;
    const done=once(server,'close');
    server.close();
    await done;
  }
  t.after(close);
  if(!demo)fleet.heartbeat({id:'mini',instance:'fixture',agents:['writer'],tags:[],slots:2,
    cpu:4,memory:20,mock:false,running:[],machine:{fingerprint:'1'.repeat(64),checkedAt:now,
      gateway:true,ready:true,managed:true,skills:[],agents:[{id:'writer'}]}});
  const issue=(id,role='admin')=>{
    const {token}=p.access.issue({id,role,department:'sales',agents:['writer']},master);
    bindings.set(id,key());
    return {...p.access.identity(id),token};
  };
  const app=(id,days=1)=>apps.issue({id,name:'private-account',days,capabilities:[
    {id:'Report',description:'private-description',agent:'writer',nodes:['mini'],approval:true}]});
  const read=(user=master)=>alerts.read(user);
  const configure=(enabled,user=master)=>alerts.change(user,set(read(user).revision,enabled));
  const checkPhone=(user=master)=>alerts.change(user,probe(read(user).revision));
  const events=()=>p.sql('SELECT count(*) n FROM expiry_notice_events').get().n;
  const settings=()=>p.sql('SELECT count(*) n FROM expiry_notices').get().n;
  return {p,server,admin,workers,apps,approvalNotices,alerts,close,bindings,sent,issue,app,read,configure,checkPhone,
    events,settings,tick:()=>alerts.tick(),advance:ms=>{now+=ms;}};
}

test('expiry opt-in is personal, administrator-only and independent from other channels',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const {p,server,admin,workers,app,bindings,issue,approvalNotices,sent}=open(t);
  const alice=issue('Alice'),bob=issue('Bob'),{token}=app('private-vendor',7);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const path='http://127.0.0.1:'+server.address().port+'/api/expiry-notifications';
  async function api(auth,body,expected=200,query=''){
    const response=await fetch(path+query,{method:body===undefined?'GET':'POST',redirect:'error',
      headers:{authorization:'Bearer '+auth,'content-type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
    const text=await response.text();
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.status,expected,text);
    assert.doesNotMatch(text,/private-|binding|topic|owner|Alice|secret|cursor|tokenVersion/);
    assert.ok(!text.includes(auth));
    return JSON.parse(text);
  }
  const changes=()=>p.sql('SELECT total_changes() n').get().n;
  const before=changes(),initial=await api(alice.token),{revision}=initial;
  assert.match(revision,/^[0-9a-f]{64}$/);
  assert.notEqual(revision,bindings.get(alice.id));
  assert.deepEqual(initial,{...off,available:true,revision});
  assert.deepEqual(await api(alice.token),initial);
  assert.equal(changes(),before);
  for(const role of ['operator','viewer','employee']){
    const user=issue('U-'+role,role);
    await api(user.token,undefined,403);
    await api(user.token,probe(revision),403);
  }
  for(const value of [token,workers.mini])await api(value,undefined,401);
  await api(alice.token,undefined,400,'?page=1');
  await api(alice.token,probe(revision),400,'?page=1');
  for(const body of [null,[],{},probe('A'.repeat(64)),probe([revision]),{...probe(revision),enabled:true},
    {...set(revision,true),owner:bob.id},set(revision,undefined),set(revision,1),set(revision,null),
    set(revision,'false'),{action:'other',revision}])await api(alice.token,body,400);
  await api(alice.token,{...probe(revision),extra:'x'.repeat(1024)},413);
  for(const other of [bob.token,admin])await api(other,probe(revision),409);
  const approval=approvalNotices.read(alice);
  await api(alice.token,probe(approval.revision),409);
  const enabled=await api(alice.token,set(revision,true));
  assert.notEqual(enabled.revision,revision);
  assert.deepEqual(enabled,{...initial,revision:enabled.revision,enabled:true,last:status('queued')});
  await api(alice.token,set(revision,false),409);
  await api(alice.token,probe(revision),409);
  assert.deepEqual(sent,[]);
  t.mock.timers.tick(2000);
  const delivered=await api(alice.token);
  assert.deepEqual(delivered,{...enabled,last:status('accepted')});
  const test=await api(alice.token,probe(enabled.revision));
  assert.notEqual(test.revision,enabled.revision);
  assert.deepEqual(test,{...enabled,revision:test.revision,last:status('queued',start,'test'),testAfter:start+minute});
  await api(alice.token,probe(test.revision),429);
  t.mock.timers.tick(2000);
  assert.deepEqual((await api(alice.token)).last,status('accepted',start,'test'));
  assert.equal((await api(bob.token)).enabled,false);
  assert.equal((await api(admin)).last,null);
  assert.deepEqual(approvalNotices.read(alice),approval);
  assert.deepEqual(sent,[['Alice','expiry'],['Alice','expiryTest']]);
});

test('no destination, disabled transport and demo cannot opt in or send a test',async t=>{
  for(const options of [{bindings:new Map()},{disabled:true},{demo:true}]){
    const {read,alerts,sent,tick}=open(t,options);
    assert.deepEqual(read(),off);
    assert.throws(()=>alerts.change(master,probe(key())),{status:403});
    assert.throws(()=>alerts.change(master,set(key(),true)),{status:403});
    await tick();
    assert.deepEqual(sent,[]);
  }
});

test('notify at exactly seven days, one day and expiry, before or after the secret is erased',async t=>{
  const {app,p,read,configure,sent,tick,advance,events}=open(t);
  const {expiresAt}=app('Report',8);
  assert.equal(events(),0);
  assert.equal(configure(true).last,null);
  assert.equal(events(),1);
  for(const [i,delta] of [day,6*day,day].entries()){
    advance(delta-1);
    await tick();
    assert.equal(sent.length,i);
    advance(1);
    assert.deepEqual(read().last,status('queued',p.clock()));
    if(i===2){
      p.expire();
      assert.equal(p.sql("SELECT secret FROM apps WHERE id='Report'").get().secret,null);
    }
    await Promise.all([tick(),tick(),tick()]);
    assert.equal(sent.length,i+1);
    assert.equal(events(),1);
    assert.deepEqual(read().last,status('accepted',p.clock()));
    assert.equal(p.sql('SELECT stage FROM expiry_notice_events').get().stage,i+1);
  }
  assert.equal(p.clock(),expiresAt);
  advance(-2*day);
  await tick();
  advance(3*day-1);
  await tick();
  assert.equal(events(),1);
  advance(1);
  await tick();
  assert.equal(events(),0);
  assert.deepEqual(sent,Array(3).fill(['admin','expiry']));
});

test('after calendar cleanup a clock rollback and reactivation cannot revive a delivered phase',async t=>{
  const {app,configure,advance,tick,sent,events}=open(t);
  app('Old');
  advance(day);
  configure(true);
  await tick();
  advance(day);
  await tick();
  assert.equal(events(),0);
  configure(false);
  advance(-day/2);
  configure(true);
  await tick();
  assert.equal(sent.length,1);
  configure(false);
  app('New');
  await tick();
  assert.equal(sent.length,1);
  configure(true);
  await tick();
  assert.equal(sent.length,2);
});

test('enable late or jump over missed phases and send only the current window, excluding revoked grants',async t=>{
  const {app,apps,configure,read,advance,tick,sent,events}=open(t);
  app('Expired');
  app('Offline',2);
  app('Far',365);
  app('Revoked',3);
  apps.revoke('Revoked');
  advance(2*day);
  configure(true);
  assert.equal(events(),2);
  await tick();
  assert.deepEqual(sent,[['admin','expiry']]);
  assert.equal(read().last.status,'accepted');
  advance(363*day+day-1);
  await tick();
  assert.equal(events(),1);
  assert.equal(sent.length,2);
  assert.deepEqual(read().last,status('accepted',start+366*day-1));
  advance(1);
  await tick();
  assert.equal(events(),0);
  configure(false);
  configure(true);
  await tick();
  assert.equal(sent.length,2);
});

test('a same-millisecond rotation is a new grant, while disabling and enabling preserves the phase cursor',async t=>{
  const {app,apps,p,configure,read,advance,tick,sent,events}=open(t);
  configure(true);
  const {expiresAt}=app('Vendor',7);
  await tick();
  configure(false);
  configure(true);
  await tick();
  assert.equal(read().last.status,'accepted');
  configure(false);
  assert.equal(apps.rotate('Vendor',{days:7}).expiresAt,expiresAt);
  assert.equal(events(),1);
  assert.equal(p.sql('SELECT tokenVersion FROM expiry_notice_events').get().tokenVersion,2);
  configure(true);
  assert.equal(read().last.status,'queued');
  await tick();
  advance(minute-1);
  await tick();
  assert.equal(sent.length,1);
  advance(1);
  await tick();
  assert.equal(sent.length,2);
  assert.equal(events(),1);
  assert.equal(p.sql('SELECT tokenVersion FROM expiry_notice_events').get().tokenVersion,2);
  apps.rotate('Vendor',{days:5});
  await tick();
  assert.equal(read().last.status,'queued');
  apps.rotate('Vendor',{days:30});
  advance(minute);
  await tick();
  assert.equal(sent.length,2);
  apps.rotate('Vendor',{days:1});
  apps.revoke('Vendor');
  await tick();
  assert.equal(events(),0);
  assert.equal(sent.length,2);
});

test('same-tick batches are shared, bounded and fair across administrators, idle ticks perform no writes',async t=>{
  const {p,app,configure,issue,tick,sent,events,advance}=open(t);
  const users=Array.from({length:37},(_,i)=>issue('Duty'+i));
  for(const user of users)configure(true,user);
  p.transaction(()=>{for(let i=0;i<250;i++)app('Api-'+i,7);});
  assert.equal(events(),250);
  await tick();
  assert.equal(sent.length,16);
  await tick();
  await tick();
  assert.equal(events(),250);
  assert.equal(sent.length,users.length);
  assert.deepEqual(new Set(sent.map(([id])=>id)),new Set(users.map(user=>user.id)));
  const changes=()=>p.sql('SELECT total_changes() n').get().n;
  const before=changes();
  for(let i=0;i<100;i++){advance(2000);await tick();}
  assert.equal(changes(),before);
  assert.equal(sent.length,users.length);
  configure(true);
  await tick();
  assert.deepEqual(sent.at(-1),['admin','expiry']);
});

test('each reservation rechecks the grant, actor and destination, even during the same tick',async t=>{
  const {app,apps,p,sent,bindings,configure,issue,tick,advance,settings}=open(t,{send:()=>{
    if(sent.length===1)apps.revoke('Vendor');
  }});
  const [alice,bob,chris]=['Alice','Bob','Chris'].map(id=>issue(id));
  for(const user of [alice,bob,chris])configure(true,user);
  app('Vendor');
  await tick();
  assert.deepEqual(sent,[['Alice','expiry']]);
  bindings.set(bob.id,key());
  p.sql("UPDATE members SET role='operator' WHERE id=?").run(chris.id);
  app('New');
  advance(minute);
  await tick();
  assert.equal(settings(),1);
  assert.deepEqual(sent,[['Alice','expiry'],['Alice','expiry']]);
});

test('test delivery has a separate cooldown and priority, and saving cancels queued tests',async t=>{
  const {p,app,configure,advance,checkPhone,tick,read,sent}=open(t);
  checkPhone();
  await tick();
  assert.equal(read().enabled,false);
  configure(true);
  app('New');
  await tick();
  advance(minute);
  app('Newer');
  checkPhone();
  await tick();
  assert.equal(read().last.kind,'test');
  await tick();
  assert.equal(read().last.kind,'expiry');
  advance(minute);
  checkPhone();
  configure(false);
  configure(true);
  assert.throws(()=>checkPhone(),{status:429});
  await tick();
  advance(minute);
  checkPhone();
  advance(15*minute+1);
  await tick();
  assert.throws(()=>p.transaction(()=>{
    app('Rollback');
    void tick();
    throw Error('rollback');
  }),/rollback/);
  await tick();
  assert.deepEqual(sent.map(([,kind])=>kind),['expiryTest','expiry','expiryTest','expiry']);
});

test('unconfirmed and rejected deliveries are not retried and provider errors stay private',async t=>{
  const replies=['rejected','unknown',Error('private-provider-detail')];
  const {app,configure,tick,sent,read,advance}=open(t,{send:()=>{
    const reply=replies.shift();
    if(reply instanceof Error)throw reply;
    return reply;
  }});
  configure(true);
  for(const expected of ['rejected','unknown','unknown']){
    app('Api-'+replies.length);
    await tick();
    const current=read();
    assert.deepEqual(current.last,status(expected,current.now));
    assert.doesNotMatch(JSON.stringify(current),/private-/);
    advance(minute);
    await tick();
  }
  assert.equal(sent.length,3);
  assert.equal(replies.length,0);
});

test('shutdown aborts in-flight delivery, retains consent and cursor, and never resends an uncertain receipt',async t=>{
  const file=join(directory(t),'controller.db'),pending=Promise.withResolvers();
  let signal;
  const first=open(t,{file,send:(_owner,_kind,s)=>{signal=s;return pending.promise;}});
  first.app('First');
  first.configure(true);
  const delivery=first.tick();
  assert.deepEqual(first.read().last,status('sending'));
  await first.close();
  assert.equal(signal.aborted,true);
  pending.resolve('accepted');
  await delivery;
  const next=open(t,{file,bindings:first.bindings});
  assert.deepEqual(next.read().last,status('unknown'));
  next.advance(minute);
  await next.tick();
  assert.deepEqual(next.sent,[]);
  next.configure(false);
  next.configure(true);
  await next.tick();
  assert.deepEqual(next.sent,[]);
  next.advance(day);
  await next.tick();
  assert.deepEqual(next.sent,[['admin','expiry']]);
});

test('rebinding or removing a topic forgets consent permanently, even when the old topic returns',async t=>{
  const file=join(directory(t),'controller.db');
  const first=open(t,{file});
  const alice=first.issue('Alice'),original=new Map(first.bindings);
  const previous=first.configure(true,alice);
  first.configure(true);
  first.checkPhone(alice);
  first.app('Vendor');
  await first.close();
  const next=open(t,{file,bindings:new Map([[master.id,key()]])});
  assert.equal(next.settings(),0);
  assert.equal(next.events(),0);
  assert.deepEqual(next.read(alice),off);
  assert.equal(next.read().enabled,false);
  await next.close();
  const again=open(t,{file,bindings:original});
  assert.throws(()=>again.alerts.change(alice,probe(previous.revision)),{status:409});
  await again.tick();
  assert.equal(again.read().enabled,false);
  assert.equal(again.read(alice).enabled,false);
  assert.deepEqual(again.sent,[]);
});

test('offboarding deletes the cursor and prevents late receipts from restoring consent with foreign keys off',async t=>{
  const pending=Promise.withResolvers();
  const {p,app,configure,issue,read,tick,sent,events,settings}=open(t,{send:()=>pending.promise});
  const user=issue('Duty');
  p.db.exec('PRAGMA foreign_keys=OFF');
  configure(true,user);
  app('Vendor');
  const delivery=tick();
  assert.equal(events(),1);
  p.access.revoke(user.id,master);
  assert.equal(settings(),0);
  assert.equal(events(),0);
  assert.throws(()=>read(user),{status:403});
  pending.resolve('accepted');
  await delivery;
  await tick();
  assert.equal(settings(),0);
  assert.deepEqual(sent,[['Duty','expiry']]);
});

test('snapshot recovery clears all expiry subscriptions, test reminders and calendar entries',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const dir=directory(t),env={SNAPSHOT_DIR:join(dir,'archive'),SNAPSHOT_KEY:key()};
  const first=open(t,{file:join(dir,'controller.db')});
  first.configure(true);
  first.configure(true,first.issue('Duty'));
  first.app('Private');
  first.checkPhone();
  const archive=await snapshot(first.p.db,env);
  await first.close();
  const {output}=await recover(archive,join(dir,'restored'),env);
  const restored=open(t,{file:output,bindings:first.bindings});
  assert.equal(restored.settings(),0);
  assert.equal(restored.events(),0);
  assert.deepEqual(restored.read(),{...off,available:true,revision:restored.read().revision});
  await restored.tick();
  assert.deepEqual(restored.sent,[]);
});
