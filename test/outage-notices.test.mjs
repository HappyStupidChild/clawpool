// The local recording transport and all Workers use one manual controller
// clock. Timer tests exercise the same sweeps as the production server.
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {visibleOutages} from '../lib/outage-notices.mjs';
import {snapshot,recover} from '../lib/snapshot.mjs';

const minute=60_000,delay=120_000,day=86_400_000,start=Date.UTC(2027,3,21,12);
const key=()=>randomBytes(32).toString('hex');
const set=(revision,enabled)=>({action:'set',revision,enabled});
const testMessage=revision=>({action:'test',revision});
const off={available:false,enabled:false,revision:null,last:null,testAfter:0,now:start};

function directory(t){
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const parent=process.env.TMPDIR?.startsWith(root+'/')?process.env.TMPDIR:root;
  const dir=mkdtempSync(join(parent,'outage-notices-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function fixture(t,{file=':memory:',bindings=new Map([[master.id,key()]]),send,demo=false,disabled=false,time=start,
  workers={mini:key(),spare:key()}}={}){
  let now=time,closed=false;
  const sent=[],admin=key();
  const transport={
    binding:id=>bindings.get(id)??null,
    async publish(owner,kind,signal){
      sent.push([owner,kind]);
      assert.equal(arguments.length,3);
      assert.ok(signal instanceof AbortSignal&&!signal.aborted);
      return send?send(owner,kind,signal):'accepted';
    }
  };
  const {pool:p,server,fleet,expiryNotices,outageNotices:alerts}=createPoolServer({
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
  const beat=(id='mini')=>p.heartbeat({id,agents:['writer'],tags:[],slots:2,cpu:4,memory:20,mock:demo,running:[]});
  const pause=(hold=true,id='mini')=>p.sql('UPDATE nodes SET paused=? WHERE id=?').run(+hold,id);
  const issue=(id,role='operator')=>{
    const {token}=p.access.issue({id,role,department:'sales',agents:['writer']},master);
    bindings.set(id,key());
    return {...p.access.identity(id),token};
  };
  const read=(user=master)=>alerts.read(user);
  const configure=(enabled,user=master)=>alerts.change(user,set(read(user).revision,enabled));
  const checkPhone=(user=master)=>alerts.change(user,testMessage(read(user).revision));
  const count=()=>p.sql('SELECT count(*) n FROM outage_events').get().n;
  const changes=()=>p.sql('SELECT total_changes() n').get().n;
  const settings=()=>p.sql('SELECT count(*) n FROM outage_notices').get().n;
  const rows=()=>alerts.snapshot().map(row=>({...row}));
  const history=(id='mini')=>visibleOutages(p,now,id).map(row=>({...row}));
  return {p,server,admin,workers,expiryNotices,alerts,fleet,close,bindings,sent,issue,beat,pause,read,configure,checkPhone,
    count,changes,settings,rows,history,tick:()=>alerts.tick(),advance:ms=>{now+=ms;}};
}

test('outage detection runs without a destination, including disabled and demo deployments',async t=>{
  for(const options of [{bindings:new Map()},{disabled:true},{demo:true}]){
    const {beat,advance,read,alerts,rows,sent,tick}=fixture(t,options);
    assert.deepEqual(read(),off);
    assert.throws(()=>alerts.change(master,testMessage(key())),{status:403});
    assert.throws(()=>alerts.change(master,set(key(),true)),{status:403});
    beat();
    advance(delay-1);
    await tick();
    assert.deepEqual(rows(),[]);
    advance(1);
    assert.deepEqual(rows(),[]);
    await tick();
    assert.deepEqual(rows(),[{id:'mini',lastSeen:start,detectedAt:start+delay,recoveredAt:null,occurrences:1}]);
    assert.deepEqual(sent,[]);
  }
});

test('the periodic timer tracks registered heartbeats and sends only to opted-in staff',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const {server,admin,workers,p,beat,advance,issue,sent,expiryNotices,changes}=fixture(t);
  const operator=issue('Alice'),bob=issue('Bob','admin');
  const viewer=issue('Observer','viewer'),employee=issue('Staff','employee');
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const path='http://127.0.0.1:'+server.address().port+'/api/outage-notifications';
  async function api(auth,body,expected=200,query=''){
    const response=await fetch(path+query,{method:body===undefined?'GET':'POST',redirect:'error',
      headers:{authorization:'Bearer '+auth,'content-type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
    const text=await response.text();
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.status,expected,text);
    assert.doesNotMatch(text,/binding|topic|owner|Alice|secret|cursor|mini|spare|deferred/);
    assert.ok(!text.includes(auth));
    return JSON.parse(text);
  }
  const before=changes(),initial=await api(operator.token),{revision}=initial;
  assert.match(revision,/^[0-9a-f]{64}$/);
  assert.deepEqual(initial,{...off,available:true,revision});
  assert.deepEqual(await api(operator.token),initial);
  assert.equal(changes(),before);
  for(const {token} of [viewer,employee]){
    await api(token,undefined,403);
    await api(token,testMessage(revision),403);
  }
  await api(workers.mini,undefined,401);
  for(const body of [undefined,set(revision,true)])await api(operator.token,body,400,'?force=1');
  for(const body of [null,[],{},testMessage('A'.repeat(64)),testMessage([revision]),{...testMessage(revision),enabled:true},
    {...set(revision,true),owner:bob.id},set(revision,undefined),set(revision,1),set(revision,null),
    set(revision,'false'),{action:'other',revision}])await api(operator.token,body,400);
  await api(operator.token,{...testMessage(revision),extra:'x'.repeat(1024)},413);
  for(const auth of [bob.token,admin])await api(auth,testMessage(revision),409);
  const expiry=expiryNotices.read(bob);
  await api(bob.token,testMessage(expiry.revision),409);
  const enabled=await api(operator.token,set(revision,true));
  assert.notEqual(enabled.revision,revision);
  assert.deepEqual(enabled,{...initial,revision:enabled.revision,enabled:true});
  await api(operator.token,set(revision,false),409);
  await api(operator.token,testMessage(revision),409);
  const notify=await api(operator.token,testMessage(enabled.revision));
  await api(operator.token,testMessage(notify.revision),429);
  t.mock.timers.tick(2000);
  assert.equal((await api(operator.token)).last.status,'accepted');
  beat();
  advance(delay);
  t.mock.timers.tick(2000);
  assert.deepEqual((await api(operator.token)).last,{kind:'outage',at:p.clock(),status:'accepted'});
  assert.deepEqual(sent,[['Alice','outageTest'],['Alice','outage']]);
  assert.equal((await api(bob.token)).enabled,false);
  assert.equal((await api(admin)).last,null);
  assert.equal(expiryNotices.read(bob).enabled,false);
  assert.equal((await api(bob.token,set((await api(bob.token)).revision,true))).last.status,'queued');
  t.mock.timers.tick(2000);
  assert.equal((await api(bob.token)).last.status,'accepted');
  assert.deepEqual(sent.at(-1),['Bob','outage']);
});

test('unreported, reset, future, paused, unregistered and maintenance devices are excluded',async t=>{
  const {p,beat,advance,alerts,rows,count,history}=fixture(t);
  beat('not-registered');
  advance(delay);
  alerts.sweep();
  assert.equal(count(),0);
  beat();
  p.sql('UPDATE nodes SET lastSeen=0 WHERE id=?').run('mini');
  alerts.sweep();
  assert.equal(count(),0);
  advance(delay);
  beat();
  advance(-minute);
  alerts.sweep();
  assert.equal(count(),0);
  advance(3*minute);
  p.sql("INSERT INTO operations(id,node,kind,args,status,actor,createdAt,updatedAt) VALUES('op','mini','probe','{}','queued','admin',?,?)")
    .run(p.clock(),p.clock());
  for(const status of ['queued','running','review']){
    p.sql('UPDATE operations SET status=?').run(status);
    alerts.sweep();
    assert.equal(count(),0);
  }
  p.sql("UPDATE operations SET status='pending'").run();
  p.sql('UPDATE nodes SET paused=1 WHERE id=?').run('mini');
  alerts.sweep();
  assert.equal(count(),0);
  p.sql('UPDATE nodes SET paused=0 WHERE id=?').run('mini');
  alerts.sweep();
  assert.equal(count(),1);
  assert.equal(rows().length,1);
  assert.deepEqual(history('Mini'),[]);
  p.enabled.delete('mini');
  assert.deepEqual(rows(),[]);
  assert.deepEqual(history(),[]);
  p.enabled.add('mini');
  p.sql('DELETE FROM nodes WHERE id=?').run('mini');
  assert.equal(count(),0);
});

test('only a committed accepted heartbeat ends an outage, including recovery during maintenance',async t=>{
  const {p,fleet,advance,alerts,rows,count,history,pause}=fixture(t);
  const pulse=()=>({id:'mini',instance:'fixture',agents:['writer'],tags:[],slots:2,
    cpu:4,memory:20,mock:false,running:[],machine:{fingerprint:'1'.repeat(64),checkedAt:p.clock(),
      gateway:true,ready:true,managed:true,skills:[],agents:[{id:'writer'}]}});
  fleet.heartbeat(pulse());
  advance(delay+234);
  alerts.sweep();
  const original=history(),seq=original[0].seq;
  assert.deepEqual(original,[{seq,node:'mini',lastSeen:start,detectedAt:p.clock(),recoveredAt:null}]);
  advance(1);
  const bad=pulse();
  bad.machine.fingerprint='2'.repeat(64);
  assert.throws(()=>p.transaction(()=>fleet.heartbeat(bad)),{status:409});
  assert.throws(()=>p.transaction(()=>{
    fleet.heartbeat(pulse());
    assert.equal(history()[0].recoveredAt,p.clock());
    throw Error('rollback');
  }),/rollback/);
  assert.deepEqual(history(),original);
  pause();
  assert.deepEqual(rows(),[]);
  assert.deepEqual(history(),[]);
  pause(false);
  assert.deepEqual(history(),original);
  pause();
  fleet.heartbeat(pulse());
  assert.deepEqual(history(),[{...original[0],recoveredAt:p.clock()}]);
  assert.equal(rows()[0].occurrences,1);
  advance(day-1);
  alerts.sweep();
  assert.equal(count(),1);
  advance(1);
  assert.deepEqual(rows(),[]);
  assert.deepEqual(history(),[]);
  alerts.sweep();
  assert.equal(count(),0);
});

test('snapshot groups by exact ID, keeping old open incidents and pruning recoveries at 24 hours',async t=>{
  const {p,beat,advance,alerts,rows,history,count,changes}=fixture(t);
  beat();
  beat('spare');
  advance(delay);
  alerts.sweep();
  const first=history()[0];
  beat();
  advance(delay);
  alerts.sweep();
  const second=history()[0];
  assert.ok(second.seq>first.seq);
  assert.deepEqual(history(),[second,{...first,recoveredAt:start+delay}]);
  assert.equal(visibleOutages(p,p.clock()).length,0);
  assert.equal(visibleOutages(p,p.clock(),'spare').length,1);
  assert.equal(visibleOutages(p,p.clock(),'MINI').length,0);
  assert.equal(rows().length,2);
  assert.deepEqual(rows()[0],{id:'mini',lastSeen:start+delay,detectedAt:p.clock(),recoveredAt:null,occurrences:2});
  assert.equal(rows()[1].occurrences,1);
  const before=changes();
  advance(day-delay);
  assert.equal(rows()[0].occurrences,1);
  assert.deepEqual(history(),[second]);
  assert.equal(changes(),before);
  alerts.sweep();
  assert.equal(count(),2);
  p.sql("UPDATE nodes SET lastSeen=0 WHERE id='mini'").run();
  assert.equal(count(),1);
  assert.equal(rows()[0].id,'spare');
});

test('clock rollback does not show future episodes or create negative durations',async t=>{
  const {beat,advance,alerts,rows,count,history}=fixture(t);
  beat();
  advance(delay);
  alerts.sweep();
  advance(-minute);
  assert.deepEqual(history(),[]);
  assert.deepEqual(rows(),[]);
  beat();
  assert.equal(count(),0);
  advance(delay);
  alerts.sweep();
  advance(minute);
  beat();
  assert.equal(rows()[0].recoveredAt,start+4*minute);
  advance(-1);
  assert.deepEqual(history(),[]);
  assert.deepEqual(rows(),[]);
  advance(1);
  assert.equal(history()[0].recoveredAt,start+4*minute);
});

test('maintenance suppresses open incidents without skipping a held Mac or replaying a sent alert',async t=>{
  const {beat,advance,alerts,rows,history,configure,read,sent,tick,pause}=fixture(t);
  beat();
  advance(1);
  beat('spare');
  advance(delay-1);
  alerts.sweep();
  const first=history();
  pause();
  advance(1);
  configure(true);
  await tick();
  assert.deepEqual(rows().map(n=>n.id),['spare']);
  assert.deepEqual(sent,[['admin','outage']]);
  pause(false);
  assert.deepEqual(history(),first);
  assert.equal(read().last.status,'queued');
  advance(minute-1);
  await tick();
  assert.equal(sent.length,1);
  advance(1);
  await tick();
  assert.equal(sent.length,2);
  pause();
  advance(minute);
  await tick();
  pause(false);
  configure(false);
  configure(true);
  await tick();
  assert.equal(sent.length,2);
  beat();
  advance(delay);
  await tick();
  assert.equal(sent.length,3);
});

test('a recovery or opt-out during cooldown suppresses pending messages, no queued delivery on rolled-back work',async t=>{
  const {p,beat,advance,configure,read,sent,tick,pause}=fixture(t);
  configure(true);
  beat();
  advance(1);
  beat('spare');
  advance(delay-1);
  await tick();
  advance(1);
  await tick();
  assert.equal(read().last.status,'queued');
  beat('spare');
  assert.equal(read().last.status,'accepted');
  advance(minute);
  await tick();
  assert.equal(sent.length,1);
  advance(minute);
  pause(true,'spare');
  await tick();
  assert.equal(sent.length,1);
  configure(false);
  pause(false,'spare');
  await tick();
  assert.throws(()=>p.transaction(()=>{
    configure(true);
    void tick();
    throw Error('rollback');
  }),/rollback/);
  await tick();
  assert.equal(sent.length,1);
  assert.equal(read().enabled,false);
  configure(true);
  await tick();
  assert.equal(sent.length,2);
});

test('every delivery reservation rechecks heartbeats, roles and topic changes',async t=>{
  const {p,beat,advance,configure,issue,tick,bindings,sent,settings}=fixture(t,{send:()=>{
    if(sent.length===1)beat();
  }});
  const [a,b,c]=['Alpha','Bravo','Charlie'].map(id=>issue(id));
  for(const member of [a,b,c])configure(true,member);
  beat();
  advance(delay);
  await tick();
  assert.deepEqual(sent,[['Alpha','outage']]);
  bindings.set(b.id,key());
  p.sql("UPDATE members SET role='viewer' WHERE id=?").run(c.id);
  advance(delay);
  await tick();
  assert.equal(settings(),1);
  assert.deepEqual(sent,[['Alpha','outage'],['Alpha','outage']]);
});

test('tests are explicit and separately throttled, business digests remain private without retries',async t=>{
  const replies=['accepted','rejected',Error('private-provider-detail'),'unknown'];
  const {beat,configure,advance,checkPhone,tick,read,sent}=fixture(t,{send:()=>{
    const reply=replies.shift();
    if(reply instanceof Error)throw reply;
    return reply;
  }});
  checkPhone();
  await tick();
  assert.equal(read().enabled,false);
  assert.throws(()=>checkPhone(),{status:429});
  advance(minute);
  checkPhone();
  configure(false);
  await tick();
  assert.equal(sent.length,1);
  advance(minute);
  checkPhone();
  advance(15*minute+1);
  await tick();
  assert.equal(sent.length,1);
  configure(true);
  for(const expected of ['rejected','unknown','unknown']){
    beat();
    advance(delay);
    await tick();
    const current=read();
    assert.deepEqual(current.last,{kind:'outage',status:expected,at:current.now});
    assert.doesNotMatch(JSON.stringify(current),/private-/);
    advance(minute);
    await tick();
  }
  assert.equal(sent.length,4);
  assert.equal(replies.length,0);
});

test('a fleet-wide outage stores one incident per Mac, fairly batches recipients and does not write on idle ticks',async t=>{
  const {p,beat,advance,configure,issue,tick,rows,sent,count,changes}=fixture(t);
  const users=Array.from({length:37},(_,i)=>issue('Duty'+i));
  for(const user of users)configure(true,user);
  p.transaction(()=>{
    for(let i=0;i<250;i++){
      const id='mini-'+i;
      p.enabled.add(id);
      beat(id);
    }
  });
  advance(delay);
  await tick();
  assert.equal(sent.length,16);
  await Promise.all([tick(),tick()]);
  assert.equal(sent.length,32);
  await tick();
  assert.equal(count(),250);
  assert.equal(rows().length,250);
  assert.equal(sent.length,users.length);
  assert.deepEqual(new Set(sent.map(([id])=>id)),new Set(users.map(user=>user.id)));
  const before=changes();
  for(let i=0;i<100;i++){advance(2000);await tick();}
  assert.equal(changes(),before);
  assert.equal(sent.length,users.length);
});

test('restart grace applies to new episodes, in-flight delivery is never replayed, active tracking survives restart',async t=>{
  const file=join(directory(t),'controller.db'),pending=Promise.withResolvers();
  let signal;
  const first=fixture(t,{file,send:(_owner,_kind,s)=>{signal=s;return pending.promise;}});
  first.beat();
  first.configure(true);
  first.advance(delay);
  const delivery=first.tick();
  assert.equal(first.read().last.status,'sending');
  first.beat('spare');
  const open=first.history();
  await first.close();
  assert.equal(signal.aborted,true);
  pending.resolve('accepted');
  await delivery;
  const next=fixture(t,{file,bindings:first.bindings,time:start+day});
  await next.tick();
  assert.equal(next.read().last.status,'unknown');
  assert.deepEqual(next.history(),open);
  assert.equal(next.rows().length,1);
  next.advance(delay-1);
  await next.tick();
  assert.deepEqual(next.sent,[]);
  next.advance(1);
  await next.tick();
  assert.deepEqual(next.sent,[['admin','outage']]);
  assert.equal(next.rows().length,2);
  assert.deepEqual(next.history(),open);
  await next.close();
  const third=fixture(t,{file,bindings:first.bindings,workers:{mini:key()},time:start+day+delay});
  await third.tick();
  assert.equal(third.count(),1);
  assert.deepEqual(third.history(),open);
  assert.deepEqual(third.sent,[]);
});

test('topic rebinding clears consent, while unsubscribed operational records remain visible',async t=>{
  const file=join(directory(t),'controller.db');
  const first=fixture(t,{file});
  first.beat();
  const initial=first.configure(true);
  first.advance(delay);
  first.alerts.sweep();
  await first.close();
  const second=fixture(t,{file,bindings:new Map([[master.id,key()]]),time:start+delay});
  assert.equal(second.settings(),0);
  assert.equal(second.count(),1);
  await second.close();
  const third=fixture(t,{file,bindings:first.bindings,time:start+delay});
  assert.throws(()=>third.alerts.change(master,testMessage(initial.revision)),{status:409});
  await third.tick();
  assert.equal(third.read().enabled,false);
  assert.equal(third.rows().length,1);
  assert.deepEqual(third.sent,[]);
});

test('offboarding removes outage consent despite a late provider response and disabled foreign keys',async t=>{
  const pending=Promise.withResolvers();
  const {p,beat,advance,configure,issue,read,tick,sent,count,settings}=fixture(t,{send:()=>pending.promise});
  const user=issue('Duty');
  p.db.exec('PRAGMA foreign_keys=OFF');
  configure(true,user);
  beat();
  advance(delay);
  const delivery=tick();
  assert.equal(count(),1);
  p.access.revoke(user.id,master);
  assert.equal(settings(),0);
  assert.throws(()=>read(user),{status:403});
  pending.resolve('accepted');
  await delivery;
  await tick();
  assert.equal(settings(),0);
  assert.deepEqual(sent,[['Duty','outage']]);
});

test('disaster recovery resets outage subscriptions and episode history',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const dir=directory(t),env={SNAPSHOT_DIR:join(dir,'archive'),SNAPSHOT_KEY:key()};
  const first=fixture(t,{file:join(dir,'controller.db')});
  first.configure(true);
  first.configure(true,first.issue('Duty'));
  first.beat();
  first.beat('spare');
  first.advance(delay);
  first.alerts.sweep();
  first.beat();
  first.checkPhone();
  assert.equal(first.count(),2);
  const archive=await snapshot(first.p.db,env);
  await first.close();
  const {output}=await recover(archive,join(dir,'restored'),env);
  const restored=fixture(t,{file:output,bindings:first.bindings});
  assert.equal(restored.settings(),0);
  assert.equal(restored.count(),0);
  assert.deepEqual(restored.read(),{...off,available:true,revision:restored.read().revision});
  restored.advance(day);
  await restored.tick();
  assert.deepEqual(restored.rows(),[]);
  assert.deepEqual(restored.sent,[]);
});

test('global outage settings require an admin, retain open incidents and survive restart',async t=>{
  const file=join(directory(t),'outage.db');
  const {server,admin,beat,issue,configure,tick,advance,rows,sent,p,close}=fixture(t,{file});
  const operator=issue('operator').token;
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  async function policy(auth,body,expected=200){
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/outage-policy',{
      method:body?'POST':'GET',headers:{authorization:'Bearer '+auth,'content-type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
    const text=await response.text();
    assert.equal(response.status,expected,text);
    return JSON.parse(text);
  }
  const first={minutes:1,revision:0};
  await policy(operator,undefined,403);
  await policy(operator,first,403);
  assert.deepEqual(await policy(admin),{minutes:2,revision:0});
  for(const minutes of [0,61,1.5,'5',null])await policy(admin,{...first,minutes},400);
  await policy(admin,{...first,extra:true},400);
  await policy(admin,{minutes:1},400);
  assert.deepEqual(await policy(admin,first),{minutes:1,revision:1});
  await policy(admin,{minutes:3,revision:0},409);
  configure(true);
  beat();
  advance(minute-1);
  await tick();
  assert.deepEqual(rows(),[]);
  advance(1);
  await tick();
  const ongoing=rows();
  assert.equal(ongoing[0].detectedAt,start+minute);
  assert.deepEqual(sent,[['admin','outage']]);
  assert.deepEqual(await policy(admin,{minutes:60,revision:1}),{minutes:60,revision:2});
  assert.deepEqual(rows(),ongoing);
  beat('spare');
  advance(2*minute);
  await tick();
  assert.deepEqual(rows(),ongoing);
  assert.equal(sent.length,1);
  assert.equal(p.sql("SELECT count(*) n FROM audits WHERE action='调整离线告警阈值' AND actor='admin'").get().n,2);
  await close();
  const again=fixture(t,{file,time:start+3*minute});
  assert.deepEqual({...again.alerts.policy()},{minutes:60,revision:2});
  assert.deepEqual(again.rows(),ongoing);
  again.beat();
  assert.equal(again.rows()[0].recoveredAt,start+3*minute);
});

test('review survives ordinary restart, respects account removal and is cleared with recovery data',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const dir=directory(t),file=join(dir,'controller.db'),env={SNAPSHOT_DIR:join(dir,'archive'),SNAPSHOT_KEY:key()};
  const first=fixture(t,{file});
  first.beat();
  for(let i=0;i<2;i++){
    first.advance(delay);first.alerts.sweep();first.beat();
  }
  const user=first.issue('Reviewer');
  const seq=first.history()[0].seq;
  for(const actor of [master,user])first.alerts.review(actor,'mini',{seq,revision:0,acknowledged:true});
  await first.close();
  const second=fixture(t,{file,time:start+delay*2});
  const reviewed=actor=>second.alerts.snapshot(undefined,actor)[0].review.acknowledged;
  assert.ok(reviewed(master)&&reviewed(user));
  second.p.access.revoke(user.id,master);
  assert.equal(second.p.sql('SELECT count(*) n FROM outage_reviews').get().n,1);
  assert.throws(()=>second.alerts.review(user,'mini',{seq,revision:1,acknowledged:false}),{status:403});
  const archive=await snapshot(second.p.db,env);
  await second.close();
  const {output}=await recover(archive,join(dir,'restored'),env);
  const restored=fixture(t,{file:output,time:start+delay*2});
  assert.equal(restored.p.sql('SELECT count(*) n FROM outage_reviews').get().n,0);
  assert.equal(restored.count(),0);
});
