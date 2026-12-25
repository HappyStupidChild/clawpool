import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {outageHistory} from '../lib/outage-history.mjs';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';

async function fixture(t){
  let now=Date.UTC(2027,3,23,12);
  const key=()=>randomBytes(32).toString('base64url');
  const workers={Mini:key(),spare:key(),absent:key()},admin=key();
  const {pool,server,fleet,outageNotices}=createPoolServer({
    admin,workers,clock:()=>now,file:':memory:',recoveryEnv:{},accountingEnv:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const user=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
  const operator=user('duty','operator'),viewer=user('observer','viewer');
  const employee=user('editor','employee',{department:'office',agents:['writer']});
  const beat=(id='Mini')=>pool.transaction(()=>fleet.heartbeat({id,agents:['writer'],instance:'private-instance',
    tags:[],slots:2,cpu:22,memory:41,running:[],mock:false,
    machine:{checkedAt:now,hostname:'private-host',gateway:true,ready:true,managed:true,
      fingerprint:(id==='Mini'?'a':'b').repeat(64),agents:[{id:'writer'}],skills:[]}}));
  const api=async(path,token=admin,status=200,body)=>{
    const r=await fetch(base+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,
      'content-type':'application/json'},redirect:'error',body:body&&JSON.stringify(body)});
    const reply=await r.json();
    assert.equal(r.status,status,path);
    assert.equal(r.headers.get('cache-control'),'no-store');
    if(path!=='state'){
      for(const secret of [admin,operator,viewer,employee,...Object.values(workers),'private-host','private-instance','writer','a'.repeat(64)])
        assert.ok(!JSON.stringify(reply).includes(secret));
    }
    if(status>=400)assert.deepEqual(Object.keys(reply),['error']);
    return reply;
  };
  const later=ms=>{now+=ms;};
  const check=()=>outageNotices.sweep(now);
  return {pool,api,operator,viewer,employee,workers,beat,check,later};
}
const path='nodes/Mini/outages';

test('outage history is limited to staff and the exact registered identity, with strict method and cursor validation',async t=>{
  const {api,operator,viewer,employee,workers,beat,check,later}=await fixture(t);
  beat();later(120000);check();
  for(const token of [viewer,employee]){
    await api(path,token,403);
    assert.equal((await api('state',token)).workerOutages,undefined);
  }
  await api(path,workers.Mini,401);
  await api(path,operator,405,{});
  await api('nodes/mini/outages',operator,404);
  await api('nodes/other/outages',operator,404);
  assert.equal((await api('nodes/absent/outages',operator)).total,0);
  for(const query of ['after=1','before=','before=-1','before=0','before=01','before=1e3','before=1.5',
    'before=1&before=1','before=1&node=Mini','before=9007199254740992'])
    await api(path+'?'+query,operator,400);
  const item=await api(path,operator);
  assert.deepEqual(item,await api(path));
  assert.deepEqual(Object.keys(item).sort(),['events','id','nextBefore','now','total']);
  assert.deepEqual(item.events,[{seq:1,lastSeen:item.now-120000,detectedAt:item.now,recoveredAt:null}]);
  assert.deepEqual((await api('state',operator)).workerOutages,
    [{id:'Mini',lastSeen:item.now-120000,detectedAt:item.now,recoveredAt:null,occurrences:1}]);
});

test('paging uses an event from the same device and tolerates new incidents while reading older pages',async t=>{
  const {api,beat,check,later,pool}=await fixture(t);
  beat();beat('spare');
  for(let i=0;i<21;i++){
    later(120001);check();later(1000);beat();
  }
  const writes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=writes(),first=await api(path);
  assert.equal(first.total,21);
  assert.equal(first.nextBefore,first.events.at(-1).seq);
  assert.equal(first.events.length,10);
  const other=await api('nodes/spare/outages');
  await api(path+'?before='+other.events[0].seq,undefined,409);
  assert.equal(writes(),before);
  later(120000);check();
  const second=await api(path+'?before='+first.nextBefore);
  const third=await api(path+'?before='+second.nextBefore);
  assert.deepEqual([second.total,second.events.length,third.events.length,third.nextBefore],[22,10,1,null]);
  const all=[...first.events,...second.events,...third.events];
  assert.ok(all.every((r,i)=>r.recoveredAt===r.detectedAt+1000&&(!i||r.seq<all[i-1].seq)));
  later(86400000);
  await api(path+'?before='+second.nextBefore,undefined,409);
  const current=await api(path);
  assert.equal(current.total,1);
  assert.equal(current.events[0].recoveredAt,null);
  assert.ok(current.events[0].seq>first.events[0].seq);
});

test('queries do not create an outage or interpret a maintenance pause as recovery',async t=>{
  const {api,beat,check,later,pool}=await fixture(t);
  beat();later(120000);
  // Query synchronously so the real sweep timer cannot run in between.
  const writes=pool.sql('SELECT total_changes() n').get().n;
  assert.equal(outageHistory(pool,'Mini',new URLSearchParams()).total,0);
  assert.equal(pool.sql('SELECT total_changes() n').get().n,writes);
  check();
  const first=(await api(path)).events[0];
  pool.sql('UPDATE nodes SET paused=1 WHERE id=?').run('Mini');
  assert.equal((await api(path)).total,0);
  assert.deepEqual((await api('state')).workerOutages,[]);
  pool.sql('UPDATE nodes SET paused=0 WHERE id=?').run('Mini');
  assert.deepEqual((await api(path)).events,[first]);
  later(60000);beat();
  const end=(await api(path)).events[0];
  assert.deepEqual(end,{...first,recoveredAt:first.detectedAt+60000});
  later(86400000-1);beat();
  assert.equal((await api(path)).total,1);
  later(1);
  assert.equal((await api(path)).total,0);
});

test('a recovered repeat can be cleared and restored per operator without hiding new outages or destroying evidence',async t=>{
  const {pool,api,operator,viewer,employee,workers,beat,check,later}=await fixture(t);
  const route=path+'/review';
  const incident=async token=>(await api('state',token)).workerOutages[0];
  const review=async (item,acknowledged,status=200,token=operator)=>
    api(route,token,status,{seq:item.seq,revision:item.revision,acknowledged});
  beat();later(120001);check();beat();
  assert.equal((await incident(operator)).review,undefined);
  const first=(await api(path)).events[0];
  await review({...first,revision:0},true,409);
  later(120001);check();beat();
  const history=await api(path),previous=(await incident(operator)).review;
  assert.deepEqual(previous,{seq:history.events[0].seq,revision:0,acknowledged:false,expiresAt:first.recoveredAt+86400000});
  await api(route,operator,405);
  await api(route,operator,400,{...previous,acknowledged:true});
  await api(route+'?seq=1',operator,400,{});
  for(const token of [employee,viewer,workers.Mini])await review(previous,true,token===workers.Mini?401:403,token);
  const ack=await review(previous,true);
  assert.equal(ack.revision,1);
  assert.equal((await incident(operator)).review.acknowledged,true);
  assert.equal((await incident()).review.acknowledged,false);
  assert.deepEqual(await api(path),history);
  await review(previous,true,409);
  const undone=await review(ack,false);
  assert.equal(undone.revision,2);
  assert.equal((await incident(operator)).review.acknowledged,false);
  await review(previous,true,409);
  const current=await review(undone,true);
  later(21000);
  await api(route,undefined,409,{seq:previous.seq,revision:0,acknowledged:true});
  later(100000);check();
  const active=await incident(operator);
  assert.equal(active.recoveredAt,null);
  assert.equal(active.review,undefined);
  await review(current,false,409);
  await review({...((await api(path)).events[0]),revision:0},true,409);
  beat();
  const fresh=(await incident(operator)).review;
  assert.notEqual(fresh.seq,current.seq);
  assert.equal(fresh.acknowledged,false);
  assert.equal(fresh.expiresAt,history.events[0].recoveredAt+86400000);
  await review(previous,true,409);
  await review(fresh,true);
  assert.equal(pool.sql("SELECT count(*) n FROM audits WHERE actor='duty' AND action IN ('核对反复中断','撤回中断确认')").get().n,4);
  later(fresh.expiresAt-(await api(path)).now);beat();check();
  assert.equal((await incident(operator)).occurrences,1);
  assert.equal((await incident(operator)).review,undefined);
  later(86400000);beat();check();
  assert.equal(pool.sql('SELECT count(*) n FROM outage_reviews').get().n,0);
});
