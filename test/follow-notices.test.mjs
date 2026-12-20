// No external transport or network listener. Each fixture uses a local
// controller with an in-memory recorder and a manually advanced clock.
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {changeFollows,followList} from '../lib/follows.mjs';
import {snapshot,recover} from '../lib/snapshot.mjs';

const key=()=>randomBytes(32).toString('hex');
const start=Date.UTC(2027,3,18,12);
const node='test-mac',department='制造部',agent='writer';
const set=(mode,revision)=>({action:'set',mode,revision});
const testSend=revision=>({action:'test',revision});
const initial=now=>({available:false,mode:'off',revision:null,last:null,testAfter:0,now});

function directory(t){
  const root=join(import.meta.dirname,'../.local/tmp');
  const parent=process.env.TMPDIR?.startsWith(root+'/')?process.env.TMPDIR:root;
  mkdirSync(parent,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(parent,'notice-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

function open(t,{file=':memory:',bindings=new Map(),demo=false,send,disabled=false,time=start}={}){
  let now=time;
  const sent=[];
  const transport={
    binding:id=>bindings.get(id)??null,
    async publish(owner,kind,signal){
      sent.push([owner,kind]);
      assert.equal(arguments.length,3);
      assert.ok(signal instanceof AbortSignal&&!signal.aborted);
      return send?send(owner,kind,signal):'accepted';
    }
  };
  const app=createPoolServer({file,admin:key(),workers:{[node]:key()},demo,
    clock:()=>now,noticeTransport:disabled?null:transport,recoveryEnv:{},accountingEnv:{}});
  const {pool:p,server,fleet,notices}=app;
  let closed=false;
  async function close(){
    if(closed)return;
    closed=true;
    const done=once(server,'close');
    server.close();
    await done;
  }
  if(t)t.after(close);
  const issue=(id,role='employee')=>{
    p.access.issue({id,role,department,agents:[agent]},master);
    bindings.set(id,key());
    return p.access.identity(id);
  };
  const heartbeat=()=>{
    fleet.heartbeat({id:node,instance:'fake',agents:[agent],tags:[],slots:3,cpu:5,memory:15,
      mock:false,running:[],machine:{fingerprint:'2'.repeat(64),ready:true,gateway:true,managed:true,
        checkedAt:now,skills:[],agents:[{id:agent}]}});
    fleet.settings(node,{department});
  };
  const read=user=>notices.read(user);
  const configure=(user,mode)=>notices.change(user,set(mode,read(user).revision));
  const probe=user=>notices.change(user,testSend(read(user).revision));
  const follow=(user,id)=>changeFollows(p,user,{action:'follow',id});
  const enqueue=(user,watch=true)=>{
    const {id}=app.jobInputs.submit(user,{title:'内部标题',agent,prompt:'不得外发的指令'});
    if(watch)follow(user,id);
    return id;
  };
  const finish=(id,result)=>{
    heartbeat();
    const {job}=p.claim(node);
    assert.equal(job?.id,id);
    p.finish({id:node,jobId:id,lease:job.lease,output:'记录仅留在本地',...result});
  };
  const cancel=(user)=>p.action(enqueue(user),'cancel');
  const queue=()=>p.sql('SELECT * FROM follow_notice_queue ORDER BY owner,job').all();
  return {p,notices,bindings,sent,issue,close,read,configure,probe,follow,enqueue,finish,cancel,queue,
    tick:()=>notices.tick(), advance:ms=>{now+=ms;}};
}

test('notice setup requires a bound, active personal actor, explicit choice and current per-owner version',async t=>{
  const {p,issue,bindings,notices,read,configure,probe,cancel,tick,sent}=open(t);
  const alice=issue('Alice'),bob=issue('Bob','operator'),viewer=issue('Reader','viewer');
  assert.deepEqual(read(master),initial(start));
  assert.throws(()=>notices.change(master,set('finished',key())),{status:403});
  for(const actor of [viewer,null,{...alice,id:'alice'},{...alice,role:'admin'},{...alice,department:'其他'}]){
    assert.throws(()=>read(actor),{status:403});
    assert.throws(()=>notices.change(actor,testSend(key())),{status:403});
  }
  const changes=()=>p.sql('SELECT total_changes() n').get().n;
  const before=changes(),state=read(alice),first=state.revision;
  assert.deepEqual(state,{...initial(start),available:true,revision:first});
  assert.match(first,/^[0-9a-f]{64}$/);
  assert.notEqual(first,bindings.get('Alice'));
  assert.notEqual(first,read(bob).revision);
  assert.deepEqual(read(alice),state);
  assert.equal(changes(),before);
  for(const body of [null,undefined,{},[],{action:'set'},set('all',first),set('finished',null),
    {...testSend(first),url:'external'}, {...set('off',first),owner:'Bob'}, {...testSend(first),mode:'off'},
    {action:'pause',revision:first},testSend('abc'),testSend('A'.repeat(64)),testSend([first])])
    assert.throws(()=>notices.change(alice,body),{status:400});
  assert.throws(()=>notices.change(bob,testSend(first)),{status:409});
  const active=configure(alice,'finished');
  assert.notEqual(active.revision,first);
  assert.throws(()=>notices.change(alice,testSend(first)),{status:409});
  assert.throws(()=>notices.change(alice,set('off',first)),{status:409});
  assert.equal(read(bob).mode,'off');
  bindings.set('admin',key());
  configure(master,'attention');
  probe(bob);
  cancel(alice);
  await tick();
  assert.deepEqual(sent,[['Alice','finished'],['Bob','test']]);
  assert.equal(read(master).last,null);
  assert.equal(read(alice).revision,active.revision);
  assert.deepEqual(read(alice).last,{kind:'finished',status:'accepted',at:start});
  assert.ok(!JSON.stringify([state,read(alice),sent]).includes('内部'));
});

test('demo and disabled transports stay unavailable even with a configured destination',async t=>{
  for(const option of [{demo:true},{disabled:true}]){
    const {read,bindings,notices,sent,tick}=open(t,option);
    bindings.set('admin',key());
    assert.deepEqual(read(master),initial(start));
    assert.throws(()=>notices.change(master,testSend(key())),{status:403});
    await tick();
    assert.deepEqual(sent,[]);
  }
});

test('ignore old unread, newly followed history and progress, merge finished and attention without marking read',async t=>{
  const {p,issue,configure,enqueue,finish,follow,cancel,queue,read,advance,tick,sent}=open(t);
  const user=issue('Owner');
  cancel(user);
  const old=enqueue(user,false);
  p.action(old,'cancel');
  configure(user,'finished');
  follow(user,old);
  const id=enqueue(user);
  assert.deepEqual(queue(),[]);
  finish(id,{ok:true});
  assert.equal(queue().length,1);
  assert.deepEqual(read(user).last,{kind:'finished',status:'queued',at:start});
  cancel(user);
  finish(enqueue(user),{ok:false});
  assert.equal(read(user).last.kind,'attention');
  const original=followList(p,user);
  await Promise.all([tick(),tick(),tick()]);
  assert.deepEqual(sent,[[user.id,'attention']]);
  assert.deepEqual(followList(p,user),original);
  assert.deepEqual(queue(),[]);
  advance(1);
  cancel(user);
  assert.equal(read(user).last.status,'queued');
  advance(59_998);
  await tick();
  assert.equal(sent.length,1);
  advance(1);
  await tick();
  assert.deepEqual(sent,[[user.id,'attention'],[user.id,'finished']]);
  const stable=read(user).revision;
  advance(60_000);
  p.sql('UPDATE jobs SET updatedAt=? WHERE id=?').run(p.clock(),id);
  await tick();
  assert.equal(sent.length,2);
  assert.equal(read(user).revision,stable);
});

test('successful but incomplete results trigger one private attention notice in either enabled mode',async t=>{
  const {p,issue,configure,enqueue,finish,queue,read,advance,tick,sent}=open(t);
  const user=issue('Owner');
  const outputs={
    empty:' \n\t ',omitted:'内部文本\n[仅返回文本，附件未传输]',
    invalid:'内部\0文本',truncated:'内部文本\n[结果过长，已截断]'
  };
  for(const mode of ['attention','finished']){
    configure(user,mode);
    for(const [warning,output] of Object.entries(outputs)){
      advance(60_000);
      const id=enqueue(user);
      finish(id,{ok:true,output});
      const current=followList(p,user).items.find(item=>item.id===id);
      assert.equal(current.outputWarning,warning);
      assert.equal(current.status,'succeeded');
      assert.equal(current.resolved,false);
      assert.equal(current.unread,true);
      assert.deepEqual(queue().map(row=>({...row})),[
        {owner:user.id,job:id,kind:'attention',at:p.clock(),due:p.clock()}
      ]);
      assert.deepEqual(read(user).last,{kind:'attention',status:'queued',at:p.clock()});
      const count=sent.length;
      await tick();await tick();
      assert.equal(sent.length,count+1);
      assert.deepEqual(sent.at(-1),[user.id,'attention']);
      assert.deepEqual(read(user).last,{kind:'attention',status:'accepted',at:p.clock()});
    }
  }
  // Output checks can't revive an acknowledged update or a removed grant.
  configure(user,'attention');
  advance(60_000);
  const seen=enqueue(user);
  finish(seen,{ok:true,output:outputs.empty});
  const {revision}=followList(p,user).items.find(item=>item.id===seen);
  changeFollows(p,user,{action:'seen',items:[{id:seen,revision}]});
  assert.deepEqual(queue(),[]);
  const moved=enqueue(user);
  finish(moved,{ok:true,output:outputs.omitted});
  p.sql('UPDATE grants SET department=? WHERE job=?').run('财务部',moved);
  await tick();
  assert.equal(sent.length,8);
  assert.equal(followList(p,user).items.some(item=>item.id===moved),false);
});

test('notice trigger upgrade and warning backfill never reannounce historical results',async t=>{
  const file=join(directory(t),'state.db'),bindings=new Map();
  const old=open(null,{file,bindings});
  let actor,id,before;
  try{
    actor=old.issue('Owner');
    id=old.enqueue(actor);
    old.finish(id,{ok:true,output:''});
    old.configure(actor,'attention');
    before=followList(old.p,actor,true);
  }finally{await old.close();}
  // Simulate an old controller without a JS warning classifier.
  const db=new DatabaseSync(file);
  try{
    db.exec(`CREATE TRIGGER notice_transition AFTER UPDATE OF status ON jobs BEGIN
      SELECT RAISE(ABORT,'stale trigger');
    END;
    UPDATE jobs SET output=' ' WHERE status='succeeded'`);
  }finally{db.close();}
  const next=open(t,{file,bindings});
  assert.deepEqual(followList(next.p,actor,true),before);
  assert.equal(followList(next.p,actor).items[0].outputWarning,'empty');
  assert.deepEqual(next.queue(),[]);
  await next.tick();
  assert.deepEqual(next.sent,[]);
  next.finish(next.enqueue(actor),{ok:true,output:''});
  await next.tick();
  assert.deepEqual(next.sent,[[actor.id,'attention']]);
});

test('only fresh unread terminal records survive acknowledgement, retry, resolution and grant checks',async t=>{
  const {p,issue,configure,enqueue,finish,cancel,advance,queue,tick,sent}=open(t);
  const user=issue('Owner');
  configure(user,'attention');
  finish(enqueue(user),{ok:true});cancel(user);
  assert.equal(queue().length,0);
  for(const action of ['seen','unfollow']){
    const id=enqueue(user);
    finish(id,{ok:false});
    const {revision}=followList(p,user).items.find(j=>j.id===id);
    assert.equal(queue().length,1);
    changeFollows(p,user,{action,items:[{id,revision}]});
    assert.deepEqual(queue(),[]);
  }
  const review=enqueue(user);
  finish(review,{uncertain:true});
  assert.equal(queue().length,1);
  p.action(review,'retry',1);
  assert.deepEqual(queue(),[]);
  finish(review,{uncertain:true});
  assert.equal(queue().length,1);
  p.resolve(review,{note:'人工核实完毕',expectedAttempt:2},master.id);
  assert.deepEqual(queue(),[]);
  configure(user,'finished');
  const another=enqueue(user);
  finish(another,{uncertain:true});
  p.resolve(another,{note:'人工核实完毕',expectedAttempt:1},master.id);
  assert.deepEqual(queue(),[]);
  const moved=enqueue(user);
  finish(moved,{ok:false});
  p.sql('UPDATE grants SET department=? WHERE job=?').run('财务部',moved);
  await tick();
  assert.deepEqual(sent,[]);
  cancel(user);
  configure(user,'off');
  configure(user,'finished');
  assert.deepEqual(queue(),[]);
  cancel(user);
  advance(15*60_000+1);
  await tick();
  assert.deepEqual(sent,[]);
  assert.deepEqual(queue(),[]);
  finish(enqueue(user),{uncertain:true});
  await tick();
  assert.deepEqual(sent,[[user.id,'attention']]);
});

test('a test while off requires a new version, rate limit survives edits, queued tests can be cancelled',async t=>{
  const {p,issue,read,configure,notices,probe,advance,cancel,tick,sent,queue}=open(t);
  const user=issue('Ops','operator');
  const first=read(user).revision;
  const queued=probe(user);
  assert.notEqual(queued.revision,first);
  assert.equal(queued.mode,'off');
  assert.equal(queued.testAfter,start+60_000);
  assert.deepEqual(queued.last,{kind:'test',status:'queued',at:start});
  assert.throws(()=>notices.change(user,testSend(first)),{status:409});
  assert.throws(()=>probe(user),{status:429});
  const original=read(user);
  assert.throws(()=>p.transaction(()=>{
    configure(user,'finished');
    assert.equal(queue().length,0);
    throw Error('test rollback');
  }),/test rollback/);
  assert.deepEqual(read(user),original);
  cancel(user);
  await tick();
  assert.deepEqual(sent,[[user.id,'test']]);
  assert.deepEqual(read(user).last,{kind:'test',status:'accepted',at:start});
  assert.equal(read(user).revision,queued.revision);
  configure(user,'attention');
  configure(user,'off');
  advance(59_999);
  assert.throws(()=>probe(user),{status:429});
  advance(1);
  probe(user);
  configure(user,'off');
  await tick();
  assert.equal(sent.length,1);
  assert.equal(read(user).testAfter,start+120_000);
});

test('late or ambiguous provider replies never resend, change follow state, or leak transport details',async t=>{
  const responses=['rejected','unknown',null,Error('private-channel-value')];
  const {issue,probe,tick,advance,read,sent}=open(t,{send:()=>{
    const value=responses.shift();
    if(value instanceof Error)throw value;
    return value;
  }});
  const user=issue('Ops','operator');
  for(const expected of ['rejected','unknown','unknown','unknown']){
    advance(60_000);
    probe(user);
    await tick();
    await tick();
    const current=read(user);
    assert.equal(current.last.status,expected);
    assert.equal(current.last.kind,'test');
    assert.ok(!JSON.stringify(current).includes('private-channel-value'));
  }
  assert.equal(sent.length,4);
  assert.equal(responses.length,0);
});

test('overlapping maintenance ticks reserve each account once, allow a later event and enforce concurrency',async t=>{
  const deferred=Promise.withResolvers();
  const {issue,configure,probe,read,tick,advance,cancel,sent,queue}=open(t,{send:()=>deferred.promise});
  const users=Array.from({length:20},(_,i)=>issue('User'+i));
  for(const user of users)probe(user);
  const pending=tick();
  assert.equal(sent.length,16);
  assert.equal(queue().length,4);
  await tick();
  assert.deepEqual(read(users[0]).last,{kind:'test',status:'sending',at:start});
  assert.equal(sent.length,16);
  advance(60_000);
  assert.throws(()=>probe(users[0]),{status:429});
  configure(users[0],'finished');
  cancel(users[0]);
  assert.equal(queue().length,5);
  deferred.resolve('accepted');
  await pending;
  await tick();
  assert.deepEqual(queue(),[]);
  assert.equal(sent.length,21);
  assert.equal(new Set(sent.map(([id,kind])=>id+':'+kind)).size,21);
  assert.equal(read(users[0]).last.kind,'finished');
  assert.equal(read(users[0]).mode,'finished');
});

test('a concurrent test and business notification remain independent and late acknowledgement cannot recreate a revoked account',async t=>{
  const deferred=Promise.withResolvers();
  const {p,issue,read,configure,probe,tick,cancel,sent,queue}=open(t,{send:()=>deferred.promise});
  const alice=issue('Alice'),bob=issue('Bob');
  configure(alice,'finished');
  cancel(alice);
  const pending=tick();
  assert.equal(read(alice).last.status,'sending');
  const testState=probe(alice);
  assert.equal(testState.last.kind,'test');
  assert.equal(testState.last.status,'queued');
  await tick();
  assert.equal(sent.length,1);
  probe(bob);
  assert.throws(()=>p.transaction(()=>{
    p.access.revoke(alice.id,master);
    throw Error('test rollback');
  }),/test rollback/);
  assert.deepEqual(read(alice),testState);
  p.access.revoke(alice.id,master);
  assert.equal(queue().length,1);
  assert.equal(queue()[0].owner,bob.id);
  assert.throws(()=>read(alice),{status:403});
  deferred.resolve('accepted');
  await pending;
  await tick();
  assert.deepEqual(sent,[[alice.id,'finished'],[bob.id,'test']]);
  assert.equal(p.sql('SELECT count(*) n FROM follow_notices WHERE owner=?').get(alice.id).n,0);
  assert.equal(read(bob).last.status,'accepted');
});

test('close aborts delivery before database shutdown, a restart exposes unknown and never retries the attempt',async t=>{
  const file=join(directory(t),'state.db');
  const deferred=Promise.withResolvers();
  let signal;
  const first=open(null,{file,send:(_owner,_kind,s)=>{signal=s;return deferred.promise;}});
  let user,state;
  try{
    user=first.issue('Alice');
    first.configure(user,'finished');
    first.probe(user);
    const pending=first.tick();
    state=first.read(user);
    assert.equal(state.last.status,'sending');
    await first.close();
    assert.equal(signal.aborted,true);
    deferred.resolve('accepted');
    await pending;
    await first.tick();
  }finally{await first.close();}
  const next=open(t,{file,bindings:first.bindings});
  assert.deepEqual(next.read(user),{...state,last:{...state.last,status:'unknown'}});
  assert.throws(()=>next.probe(user),{status:429});
  await next.tick();
  assert.deepEqual(next.sent,[]);
});

test('restart retains pending events and cooldowns only for unchanged accounts and destinations',async t=>{
  const file=join(directory(t),'state.db');
  const bindings=new Map(),aliceBinding=key();
  const first=open(null,{file,bindings});
  let alice,bob,carol,previous;
  try{
    alice=first.issue('Alice');bob=first.issue('Bob');carol=first.issue('Carol');
    bindings.set(alice.id,aliceBinding);
    for(const user of [alice,bob,carol]){
      first.configure(user,'finished');
      first.cancel(user);
    }
    previous=first.read(alice).revision;
    first.p.access.rotate(carol.id,master,{confirmId:carol.id,version:1});
    assert.equal(first.read(carol).mode,'finished');
  }finally{await first.close();}
  bindings.set(alice.id,key());
  bindings.delete(bob.id);
  const second=open(null,{file,bindings});
  try{
    assert.equal(second.read(alice).mode,'off');
    assert.equal(second.read(alice).last,null);
    assert.throws(()=>second.notices.change(alice,testSend(previous)),{status:409});
    assert.deepEqual(second.read(bob),initial(start));
    assert.equal(second.read(carol).mode,'finished');
    assert.equal(second.queue().length,1);
    await second.tick();
    assert.deepEqual(second.sent,[[carol.id,'finished']]);
    second.cancel(carol);
  }finally{await second.close();}
  bindings.set(alice.id,aliceBinding);
  bindings.set(bob.id,key());
  const third=open(null,{file,bindings});
  try{
    assert.equal(third.read(alice).mode,'off');
    assert.equal(third.read(bob).mode,'off');
    await third.tick();
    assert.deepEqual(third.sent,[]);
    third.advance(60_000);
    await third.tick();
    assert.deepEqual(third.sent,[[carol.id,'finished']]);
    third.probe(carol);
  }finally{await third.close();}
  const absent=open(null,{file,disabled:true});
  try{assert.deepEqual(absent.queue(),[]);}finally{await absent.close();}
  const again=open(t,{file,bindings});
  assert.equal(again.read(carol).mode,'off');
  assert.equal(again.read(carol).last,null);
  await again.tick();
  assert.deepEqual(again.sent,[]);
});

test('recovery discards every persisted opt-in and test, including the built-in administrator',async t=>{
  const dir=directory(t),file=join(dir,'state.db');
  const bindings=new Map([['admin',key()]]),env={SNAPSHOT_DIR:join(dir,'archive'),SNAPSHOT_KEY:key()};
  const source=open(null,{file,bindings});
  let archive;
  try{
    const user=source.issue('Alice');
    source.configure(master,'finished');
    source.cancel(master);
    source.enqueue(master);
    source.probe(user);
    source.probe(master);
    assert.equal(source.queue().length,3);
    archive=await snapshot(source.p.db,env);
  }finally{await source.close();}
  const {output}=await recover(archive,join(dir,'restored'),env);
  const restored=open(t,{file:output,bindings});
  assert.equal(restored.read(master).mode,'off');
  assert.equal(restored.read(master).testAfter,0);
  assert.equal(restored.read(master).last,null);
  assert.deepEqual(restored.queue(),[]);
  assert.equal(restored.p.sql('SELECT count(*) n FROM follow_notices').get().n,0);
  await restored.tick();
  assert.deepEqual(restored.sent,[]);
});

test('new work stays queued across a late receipt, equal timestamps and an explicit test in the same batch',async t=>{
  const deferred=Promise.withResolvers();
  const {issue,configure,probe,read,tick,advance,cancel,sent}=open(t,{send:()=>deferred.promise});
  const user=issue('Owner');
  configure(user,'finished');
  cancel(user);
  const pending=tick();
  advance(10);
  cancel(user);
  assert.equal(read(user).last.status,'sending');
  advance(500);
  deferred.resolve('accepted');
  await pending;
  assert.deepEqual(read(user).last,{kind:'finished',status:'queued',at:start+10});
  advance(60_000);
  await tick();
  assert.equal(read(user).last.status,'accepted');
  cancel(user);
  assert.equal(read(user).last.status,'queued');
  advance(60_000);
  probe(user);
  await tick();
  assert.deepEqual(read(user).last,{kind:'test',status:'accepted',at:start+120_510});
  await tick();
  assert.equal(read(user).last.kind,'finished');
  assert.deepEqual(sent.map(([,kind])=>kind),['finished','finished','test','finished']);
});

test('delayed test and out-of-order business timestamps do not shorten either delivery interval',async t=>{
  const {issue,configure,probe,read,tick,advance,cancel,sent}=open(t);
  const user=issue('Owner');
  configure(user,'finished');
  probe(user);
  advance(50_000);
  await tick();
  assert.equal(read(user).testAfter,start+110_000);
  advance(10_000);
  assert.throws(()=>probe(user),{status:429});
  cancel(user);
  advance(-10_000);
  cancel(user);
  await tick();
  advance(10_000);
  await tick();
  assert.deepEqual(sent.map(([,kind])=>kind),['test','finished']);
  advance(50_000);
  await tick();
  assert.deepEqual(sent.map(([,kind])=>kind),['test','finished','finished']);
});
