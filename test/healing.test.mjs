import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

async function rig(t){
  let now=Date.UTC(2027,0,1);
  const key=()=>randomBytes(32).toString('hex'),admin=key();
  const {server,pool,fleet}=createPoolServer({file:':memory:',workers:{mini:key(),other:key()},admin,
    clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  const staff=pool.access.issue({id:'shift',role:'operator'},master).token;
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(r=>server.close(r)));
  const api=async(data,status=200,token=admin)=>{
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/healing',{
      method:data?'POST':'GET',body:data?JSON.stringify(data):undefined,
      headers:{authorization:'Bearer '+token,'content-type':'application/json'}});
    assert.equal(r.status,status);
    return r.json();
  };
  const beat=({node='mini',seconds=15,gateway=true,receipt,machine={},...rest}={})=>{
    now+=seconds*1000;
    return pool.transaction(()=>fleet.heartbeat({id:node,instance:node,agents:['main'],slots:6,tags:[],cpu:10,memory:20,
      running:[],mock:false,receipt,delivery:{blocked:false,fault:false,pending:0,oldestAt:null,expired:0},...rest,
      machine:{fingerprint:(node==='mini'?'a':'b').repeat(64),gateway,managed:true,ready:gateway,version:'2026.10.1',
        recoveryGuard:true,startup:{gateway:'ready'},agents:[{id:'main'}],skills:[],diskFreeGB:150,checkedAt:now,...machine}}));
  };
  const status=async()=>(await api()).items.find(n=>n.node==='mini');
  const body=async overrides=>{
    const {node,revision,policy,fingerprint}=await status();
    return {targets:[{node,revision,fingerprint}],policy:{...policy,enabled:true,restart:true,interval:15,failures:2,cooldown:60,...overrides}};
  };
  beat({seconds:0});
  return {api,staff,beat,status,body,pool,fleet,now:()=>now};
}

test('recovery is explicit, revision-bound, atomic and unavailable without local safeguards',async t=>{
  const {api,staff,beat,status,body}=await rig(t);
  assert.equal((await status()).policy.enabled,false);
  const request=await body({});
  await api(undefined,403,staff);await api(request,403,staff);
  await api(await body({cooldown:0}),400);
  await api(await body({attempts:100}),400);
  await api(await body({extra:true}),400);
  beat({node:'other',machine:{recoveryGuard:false}});
  await api({...request,targets:[...request.targets,{node:'other',fingerprint:'b'.repeat(64),revision:''}]},409);
  assert.equal((await status()).policy.enabled,false);
  await api(request);await api(request,409);
  assert.equal(beat().probeSeconds,15);
});

test('only distinct fresh probes count, retries are bounded and editing cannot erase attempt history',async t=>{
  const {api,beat,body,now,pool,status}=await rig(t);
  await api(await body({}));
  beat();
  const fail=(more={})=>beat({gateway:false,...more});
  assert.equal(fail().command,undefined);
  const probe=now();
  assert.equal(fail({machine:{checkedAt:probe}}).command,undefined);
  const first=fail().command;
  assert.equal(first.kind,'gateway.restart');assert.equal(first.healing,true);
  assert.equal(fail().command,undefined);
  assert.equal(fail({receipt:{id:first.id,ok:false}}).ack,first.id);
  assert.equal(fail().command,undefined);
  const second=fail().command;
  assert.notEqual(second.id,first.id);
  fail({receipt:{id:second.id,ok:false}});
  fail();
  const s=await status();
  assert.equal(s.attempts,2);assert.ok(s.locked);assert.match(s.hold,/上限/);
  assert.equal(pool.nodes()[0].ready,false);
  await api(await body({}));
  beat();fail();
  assert.equal(fail().command,undefined);
  assert.equal((await status()).attempts,2);
  beat();assert.equal(pool.nodes()[0].ready,true);
});

test('unknown outcome prevents automatic restart',async t=>{
  const {api,beat,body,pool,status}=await rig(t);
  await api(await body({failures:1}));
  beat();
  const fail=(more={})=>beat({gateway:false,...more});
  const op=fail().command;
  fail({receipt:{id:op.id,ok:false,uncertain:true}});
  assert.equal(pool.nodes()[0].paused,true);
  for(let i=0;i<6;i++)assert.equal(fail().command,undefined);
  assert.match((await status()).alert,/未确认/);
  assert.equal(pool.sql('SELECT status FROM operations WHERE id=?').get(op.id).status,'review');
  assert.equal((await status()).attempts,1);
});

test('an intentional Gateway stop survives policy changes and never causes a restart loop',async t=>{
  const {api,beat,body,fleet,status}=await rig(t);
  await api(await body({failures:1}));
  beat();
  const {ids}=fleet.submit({nodes:['mini'],kind:'gateway.stop',args:{}},master);
  assert.equal(beat().command.id,ids[0]);
  beat({gateway:false,receipt:{id:ids[0],ok:true}});
  assert.equal(beat({gateway:false}).command,undefined);
  assert.match((await status()).alert,/手动/);
  await api(await body({}));
  for(let i=0;i<4;i++)assert.equal(beat({gateway:false}).command,undefined);
});

test('delivery, power and permission checks win over healing',async t=>{
  const {api,beat,body,pool}=await rig(t);
  await api(await body({failures:1}));beat();
  for(const extra of [{delivery:{pending:1,oldestAt:1,expired:0,fault:false,blocked:true}},
    {machine:{power:{pendingPower:'power.restart',operations:['power.restart']}}},
    {machine:{managed:false}},{machine:{startup:{gateway:'disabled'}}},{machine:{recoveryGuard:false}}]){
    assert.equal(beat({gateway:false,...extra}).command,undefined);
  }
  pool.sql("UPDATE nodes SET paused=1 WHERE id='mini'").run();
  assert.equal(beat({gateway:false}).command,undefined);
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,0);
});

test('sustained CPU pressure limits real claims, memory and disk hold intake without dropping work or clearing a pause',async t=>{
  const {api,body,beat,pool}=await rig(t);
  await api(await body({restart:false}));
  beat({cpu:99});assert.equal(pool.nodes()[0].slots,6);
  beat({cpu:99});assert.equal(pool.nodes()[0].slots,3);
  beat({memory:99});assert.equal(pool.nodes()[0].ready,false);
  pool.create({agent:'main',prompt:'test'});
  assert.equal(pool.claim('mini').job,null);
  beat();assert.equal(pool.nodes()[0].ready,false);
  beat();assert.equal(pool.nodes()[0].ready,true);
  beat({machine:{diskFreeGB:2}});
  assert.equal(pool.nodes()[0].ready,false);
  pool.sql("UPDATE nodes SET paused=1 WHERE id='mini'").run();
  beat();beat();
  assert.equal(pool.nodes()[0].paused,true);
  assert.equal(pool.nodes()[0].slots,6);
});

test('CPU protection limits real dispatch and emergency intake holds leave existing leases intact',async t=>{
  const {api,beat,body,pool}=await rig(t);
  await api(await body({restart:false}));
  beat({cpu:94});beat({cpu:94});
  for(let i=0;i<5;i++)pool.create({agent:'main',prompt:'sample '+i});
  const running=Array.from({length:3},()=>{
    const {job}=pool.claim('mini');
    assert.ok(job);
    return {id:job.id,lease:job.lease};
  });
  assert.equal(pool.claim('mini').job,null);
  beat({running,memory:98,seconds:3});
  assert.equal(pool.claim('mini').job,null);
  assert.equal(pool.nodes()[0].ready,false);
  await api(await body({restart:false,disk:8}));
  assert.equal(pool.nodes()[0].ready,false);
  assert.equal(pool.sql("SELECT count(*) n FROM jobs WHERE status='running'").get().n,3);
});
