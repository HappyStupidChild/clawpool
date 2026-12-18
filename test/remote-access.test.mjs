import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const token=()=>randomBytes(32).toString('base64url');
const fingerprint='c'.repeat(64);
const target={provider:'homeassistant',fingerprint,entity:'switch.lab01'};
const settings={
  HA_URL:'https://power.example.invalid',HA_TOKEN:token(),POWER_TARGETS:JSON.stringify({mac:target}),
  BITWARDEN_URL:'https://vault.example.invalid',UNLOCK_TARGETS:JSON.stringify({mac:{fingerprint,alias:'mac-lab'}})
};
const power={autoRestart:true,fileVault:'on',operations:['power.autorestart','power.schedule','power.shutdown','power.restart','shell']};
async function fixture(t,{env=settings,request,demo=false}={}){
  let now=Date.now();
  const admin=token(),worker=token();
  const calls=[];
  const {server,pool}=createPoolServer({admin,workers:{mac:worker},demo,clock:()=>now,
    recoveryEnv:env,recoveryRequest:async(url,options)=>{
      calls.push({url,...options});
      if(request) return request(url,options);
      return Response.json(options.method==='POST'?[]:{entity_id:target.entity,state:'off',last_changed:new Date(now-35000)});
    }});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  async function call(path,body,status=200,key=admin){
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      method:body?'POST':'GET',body:JSON.stringify(body),headers:{authorization:'Bearer '+key,'content-type':'application/json'}
    });
    const data=await r.json();
    assert.equal(r.status,status,path+' '+(data.error||''));
    return data;
  }
  const pulse=(p=power,receipt)=>call('worker/heartbeat',{id:'mac',instance:'worker',tags:[],slots:3,cpu:4,memory:10,
    running:[],mock:demo,agents:['main'],receipt,machine:{fingerprint,ready:true,managed:true,gateway:true,checkedAt:now,
    agents:[{id:'main',skills:[]}],skills:[],power:p}},200,worker);
  await pulse();
  return {call,pulse,pool,worker,calls,now,advance:ms=>{now+=ms;pool.expire();}};
}

test('vault references and SSH aliases require an admin, no passwords, shell or remote actions',async t=>{
  const {pool,call,calls}=await fixture(t);
  const operator=(await call('users',{role:'operator',id:'tech'},201)).token;
  const viewer=(await call('users',{role:'viewer',id:'audit'},201)).token;
  const refs={login:randomUUID(),recovery:randomUUID(),remote:randomUUID()};
  const path='nodes/mac/';
  await call(path+'vault',{...refs,password:'must-not-appear'},400);
  await call(path+'vault',{...refs,login:'must-not-appear'},400);
  await call(path+'vault',refs,403,operator);
  await call(path+'vault',refs);
  const state=await call('state');
  assert.equal(state.vaultEnabled,true);
  assert.deepEqual(state.nodes[0].vault,refs);
  assert.equal(state.nodes[0].unlockAlias,'mac-lab');
  assert.equal(state.nodes[0].startProvider,'Home Assistant');
  assert.deepEqual(state.nodes[0].machine.power.operations.sort(),power.operations.slice(0,4).sort());
  for(const key of [operator,viewer]){
    const other=await call('state',undefined,200,key);
    assert.equal(other.vaultEnabled,false);
    assert.equal(other.nodes[0].vault,undefined);
    assert.equal(other.nodes[0].machine.power,undefined);
    assert.equal(other.nodes[0].unlockAlias,undefined);
    assert.equal(other.nodes[0].startProvider,undefined);
    for(const action of ['unlock','start','vault/open']) await call(path+action,{confirm:'mac'},403,key);
  }
  for(const purpose of Object.keys(refs)){
    assert.deepEqual(await call(path+'vault/open',{purpose}),{url:settings.BITWARDEN_URL+'/#/vault?itemId='+refs[purpose]});
  }
  await call(path+'vault/open',{purpose:'constructor'},400);
  await call(path+'unlock',{confirm:'mac',alias:'cmd'},409);
  assert.deepEqual(await call(path+'unlock',{confirm:'mac'}),{alias:'mac-lab'});
  await call(path+'vault',{login:'',recovery:'',remote:''});
  await call(path+'vault/open',{purpose:'login'},409);
  assert.equal(calls.length,0);
  const audit=JSON.stringify([pool.sql('SELECT * FROM events').all(),pool.sql('SELECT * FROM audits').all()]);
  for(const x of ['must-not-appear',...Object.values(refs),settings.HA_TOKEN]) assert.ok(!audit.includes(x));
});

test('HA requires an offline bound device, sends only a turn_on for a known off outlet and rate limits requests', async t=>{
  const {call,calls,advance}=await fixture(t);
  const path='nodes/mac/start',confirm={confirm:'mac'};
  await call(path,confirm,409);
  advance(25000);
  await call(path,{...confirm,entity:'switch.other'},409);
  await call(path,{confirm:'wrong'},409);
  assert.equal(calls.length,0);
  assert.equal((await call(path,confirm)).ok,true);
  await call(path,confirm,409);
  assert.deepEqual(calls.map(c=>c.url),['https://power.example.invalid/api/states/switch.lab01','https://power.example.invalid/api/services/switch/turn_on']);
  assert.equal(calls[1].method,'POST');
  assert.equal(calls[1].redirect,'error');
  assert.deepEqual(JSON.parse(calls[1].body),{entity_id:'switch.lab01'});
  assert.ok(calls.every(c=>c.headers.authorization==='Bearer '+settings.HA_TOKEN));
  assert.ok(!JSON.stringify(await call('state')).includes(settings.HA_TOKEN));
});

test('HA refuses stale mappings, live/recently switched outlets and unconfirmed upstream calls without retries',async t=>{
  for(const state of ['on','unavailable','off','broken']){
    const {call,calls,advance}=await fixture(t,{request:()=>{
      if(state==='broken') throw Error(settings.HA_TOKEN);
      return Response.json({state,entity_id:target.entity,last_changed:new Date(Date.now()+1000)});
    }});
    advance(21000);
    const r=await call('nodes/mac/start',{confirm:'mac'},state==='broken'?502:409);
    assert.ok(!r.error.includes(settings.HA_TOKEN));
    assert.equal(calls.length,1);
    assert.equal(calls[0].method,undefined);
  }
  const wrong='a'.repeat(64);
  const {call,advance,calls}=await fixture(t,{env:{...settings,
    POWER_TARGETS:JSON.stringify({mac:{...target,fingerprint:wrong}}),
    UNLOCK_TARGETS:JSON.stringify({mac:{alias:'alias',fingerprint:wrong}})}});
  advance(22000);
  await call('nodes/mac/start',{confirm:'mac'},409);
  await call('nodes/mac/unlock',{confirm:'mac'},409);
  assert.equal(calls.length,0);
});

test('only a single drained, paused Mac can receive shutdown and a lost request is never re-delivered',async t=>{
  const {call,pulse,advance,worker,now}=await fixture(t);
  const op=(await call('users',{role:'operator',id:'ops'},201)).token;
  const body={kind:'power.shutdown',nodes:['mac'],args:{confirm:'mac'}};
  await call('commands',body,403,op);
  await call('commands',body,409);
  await call('commands',{...body,nodes:['mac','mac2']},400);
  await call('commands',{...body,args:{confirm:'mac',flags:'-f'}},400);
  await call('jobs',{agent:'main',prompt:'sample'},201);
  const {job}=await call('worker/claim',{id:'mac',instance:'worker'},200,worker);
  await call('nodes/mac/pause',{});
  await call('commands',body,409);
  await call('worker/finish',{id:'mac',instance:'worker',jobId:job.id,lease:job.lease,ok:true,output:'ok'},200,worker);
  await call('commands',{...body,args:{confirm:'wrong'}},400);
  const {ids}=await call('commands',body,201);
  await call('nodes/mac/resume',{},409);
  const {command}=await pulse();
  assert.deepEqual(command,{kind:body.kind,id:ids[0],args:{},expiresAt:now+30000});
  assert.equal((await pulse()).command,undefined);
  await pulse({...power,pendingPower:'power.shutdown'},{id:ids[0],ok:true,message:'scheduled'});
  await call('nodes/mac/resume',{},409);
  advance(60000);
  await call('nodes/mac/start',{confirm:'mac'},409);
  advance(3*60000);
  await call('nodes/mac/start',{confirm:'mac'});
  await pulse();
  await call('nodes/mac/resume',{});
});

test('schedule and autorestart are strictly typed, expire quickly and respect local withdrawal',async t=>{
  const {call,pulse,advance,now}=await fixture(t);
  const body={kind:'power.schedule',nodes:['mac'],args:{confirm:'mac',at:Math.floor(now/60000)*60000+900000}};
  await call('commands',{...body,args:{...body.args,at:120000}},400);
  await call('commands',body,201);
  advance(31000);
  assert.equal((await pulse()).command,undefined);
  const toggle={kind:'power.autorestart',nodes:['mac'],args:{confirm:'mac',enabled:true}};
  await call('commands',toggle,201);
  assert.equal((await pulse({...power,operations:[]})).command,undefined);
  await call('commands',toggle,409);
  await pulse();
  await call('commands',toggle,201);
  assert.deepEqual((await pulse()).command.args,{enabled:true});
});

test('demo has no access to real providers even if the environment is populated',async t=>{
  const {call,advance,calls}=await fixture(t,{demo:true});
  const s=await call('state');
  assert.equal(s.vaultEnabled,false);
  assert.equal(s.nodes[0].startProvider,undefined);
  await call('commands',{kind:'power.restart',nodes:['mac'],args:{confirm:'mac'}},403);
  advance(30000);
  await call('nodes/mac/start',{confirm:'mac'},409);
  assert.equal(calls.length,0);
});
