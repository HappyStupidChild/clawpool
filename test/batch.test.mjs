import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

const token=()=>randomBytes(32).toString('hex');
async function fixture(t,count=2){
  const admin=token();
  const ids=Array.from({length:count},(_,i)=>'mini-'+(i+1));
  const workers=Object.fromEntries(ids.map(id=>[id,token()]));
  const now=1767225600000;
  const {server,pool,fleet}=createPoolServer({admin,workers,clock:()=>now,recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const member=role=>pool.access.issue({id:'test-'+role,role,agents:['main'],department:'office'},master).token;
  ids.forEach((id,i)=>fleet.heartbeat({id,instance:'test',agents:['main'],slots:2,tags:[],running:[],
    mock:false,cpu:10,memory:20,machine:{fingerprint:i.toString(16).padStart(64,'0'),checkedAt:now,
      ready:true,gateway:true,managed:true,agents:[{id:'main'}],skills:[]}}));
  const post=async(body,status=200,key=admin)=>{
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/nodes/intake',{
      method:'POST',body:JSON.stringify(body),headers:{authorization:'Bearer '+key,'content-type':'application/json'}
    });
    const data=await r.json();
    assert.equal(r.status,status,data.error);
    return data;
  };
  const paused=()=>pool.nodes().filter(n=>n.paused).map(n=>n.id);
  const audit=()=>pool.sql('SELECT actor,action,target FROM audits ORDER BY seq').all().map(r=>({...r}));
  const events=()=>pool.sql("SELECT kind,detail FROM events WHERE kind IN ('暂停节点','恢复节点','操作记录')").all();
  return {pool,fleet,ids,post,member,paused,audit,events};
}

test('batch intake is staff only and validates all inputs before changing up to 50 nodes',async t=>{
  const {post,ids,paused,member,audit}=await fixture(t,50);
  const command={ids,paused:true};
  for(const role of ['employee','viewer'])await post(command,403,member(role));
  await post(command,401,token());
  for(const body of [{},{ids},{ids,paused:1},{ids,paused:'false'},{...command,other:1},
    ...[null,[],ids[0],[ids[0],null],['bad id'],[...ids,ids[0]]].map(ids=>({ids,paused:true}))]){
    await post(body,400);
  }
  assert.deepEqual(paused(),[]);
  assert.deepEqual(audit(),[]);
  assert.deepEqual(await post(command),{changed:50,unchanged:0});
  assert.equal(paused().length,50);
  assert.equal(audit().length,50);
});

test('unique nodes in an intake batch change once, preserving in-flight jobs and per-node audit',async t=>{
  const {post,pool,ids:[a,b],paused,member,audit}=await fixture(t);
  const op=member('operator');
  const job=()=>pool.create({agent:'main',pin:a,prompt:'sample'}).id;
  const first=job(),second=job();
  assert.equal(pool.claim(a).job.id,first);
  const pause={ids:[a,b,a],paused:true};
  assert.deepEqual(await post(pause,200,op),{changed:2,unchanged:0});
  assert.deepEqual(paused(),[a,b]);
  assert.equal(pool.get(first).status,'running');
  assert.equal(pool.claim(a).job,null);
  assert.deepEqual(await post(pause,200,op),{changed:0,unchanged:2});
  assert.deepEqual(await post({ids:[a],paused:false}),{changed:1,unchanged:0});
  assert.equal(pool.claim(a).job.id,second);
  assert.deepEqual(await post({...pause,paused:false}),{changed:1,unchanged:1});
  assert.deepEqual(paused(),[]);
  assert.deepEqual(audit(),[
    ...[a,b].map(target=>({actor:'test-operator',action:'nodes/'+target+'/pause',target})),
    ...[a,b].map(target=>({actor:'admin',action:'nodes/'+target+'/resume',target}))
  ]);
});

test('missing or maintenance nodes roll back earlier state changes, events and audits',async t=>{
  const {post,ids:[a,b],fleet,paused,audit,events}=await fixture(t);
  const missing=await post({ids:[a,'missing'],paused:true},404);
  assert.match(missing.error,/missing/);
  const {ids:[id]}=fleet.submit({nodes:[b],kind:'probe'},master);
  const rejected=await post({ids:[a,b],paused:true},409);
  assert.ok(rejected.error.includes(b));
  assert.deepEqual(paused(),[]);
  assert.deepEqual(audit(),[]);
  assert.deepEqual(events(),[]);
  fleet.decide(id,'cancel',master);
  await post({ids:[a,b],paused:true});
  const before=audit();
  fleet.submit({nodes:[b],kind:'probe'},master);
  assert.deepEqual(await post({ids:[a,b],paused:true}),{changed:0,unchanged:2});
  await post({ids:[a,b],paused:false},409);
  assert.deepEqual(paused(),[a,b]);
  assert.deepEqual(audit(),before);
});

test('the normal delayed power check still applies on a batch resume',async t=>{
  const {post,ids:[a,b],pool,paused,audit,events}=await fixture(t);
  await post({ids:[a,b],paused:true});
  const before={audit:audit(),events:events()};
  pool.sql("INSERT INTO operations(id,node,kind,args,status,actor,createdAt,updatedAt) VALUES('sample',?,'power.restart','{}','done','admin',?,?)")
    .run(b,pool.clock(),pool.clock());
  const {error}=await post({ids:[a,b],paused:false},409);
  assert.ok(error.includes(b));
  assert.match(error,/重启/);
  assert.deepEqual(paused(),[a,b]);
  assert.deepEqual({audit:audit(),events:events()},before);
});
