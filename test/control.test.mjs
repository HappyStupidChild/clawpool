import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash,randomBytes} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {createPoolServer} from '../lib/http.mjs';
import {startWorker} from '../lib/worker.mjs';

const token=()=>randomBytes(32).toString('hex');
const fp=id=>createHash('sha256').update(id).digest('hex');
const admin=token(),workers={a:token(),b:token(),c:token()};
const integrations=[{id:'inbound',token:token(),agent:'main',nodes:['a','b'],tag:'safe',replay:true},
  {id:'channel',token:token(),agent:'main',nodes:['c']}];
async function setup(t,demo=false) {
  let now=Date.now();
  const plane=createPoolServer({admin,workers,demo,integrations,clock:demo?Date.now:()=>now});
  const {server}=plane;
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  const active=[];
  t.after(async()=>{
    for(const w of active) await w.stop();
    await new Promise(r=>server.close(r));
  });
  const call=async(path,data,key=admin,status,idem)=>{
    const r=await fetch(url+'/api/'+path,{method:data?'POST':'GET',body:data?JSON.stringify(data):undefined,
      headers:{authorization:'Bearer '+key,'content-type':'application/json',...(idem?{'idempotency-key':idem}:{})}});
    const content=await r.json();
    if(status) assert.equal(r.status,status,path+JSON.stringify(content.error));
    else assert.ok(r.ok,path+' '+r.status+' '+content.error);
    return content;
  };
  const beat=(id,extra={},status=200,key=workers[id])=>call('worker/heartbeat',{
    id,instance:'proc-'+id,agents:['main','reviewer'],tags:['safe'],slots:4,cpu:20,memory:40,mock:false,running:[],
    machine:{fingerprint:fp(id),os:'macOS',version:'2026.12.14',gateway:true,ready:true,managed:true,
      checkedAt:now,agents:[{id:'main'},{id:'reviewer'}],skills:[{name:'reports',enabled:true}],leak:'never-share'},
    ...extra},key,status);
  const claim=async(id,extra={},status)=> (await call('worker/claim',{id,instance:'proc-'+id,...extra},workers[id],status)).job;
  const member=async(id,role,department='',agents=[])=> (await call('users',{id,role,department,agents})).token;
  const advance=ms=>{now+=ms;plane.pool.expire();};
  return {...plane,url,active,call,beat,claim,member,advance};
}

test('only fresh healthy agents receive work, fingerprints and duplicate worker instances are enforced',async t=>{
  const {call,beat,claim,advance}=await setup(t);
  const {id}=await call('jobs',{agent:'main',prompt:'ready?'});
  await beat('a',{machine:null});
  assert.equal(await claim('a'),null);
  await beat('a',{agents:[],machine:{fingerprint:fp('a'),gateway:false,ready:false,agents:[],skills:[]}});
  assert.equal(await claim('a'),null);
  const state=await call('state');
  assert.equal(state.nodes[0].online,true);
  assert.equal(state.nodes[0].ready,false);
  assert.equal(state.alerts[0].level,'critical');
  await beat('a',{instance:'another'},409);
  await beat('a',{machine:null},409);
  await beat('b',{machine:{...state.nodes[0].machine},agents:[]},409);
  await beat('a');
  await claim('a',{instance:'wrong'},409);
  assert.equal((await claim('a')).id,id);
  advance(21000);
  await beat('a',{instance:'another'});
  assert.equal(JSON.stringify(await call('state')).includes('never-share'),false);
});

test('management batches are atomic, require approval and drain jobs, never reissue missing or repeated receipts',async t=>{
  const {call,beat,claim,member,advance}=await setup(t);
  const op=await member('ops','operator');
  await beat('a');await beat('b');
  await call('commands',{nodes:['a','missing'],kind:'gateway.stop'},admin,409);
  await call('commands',{nodes:['a'],kind:'shell',args:{command:'invalid'}},admin,400);
  await call('commands',{nodes:['a'],kind:'probe',args:{path:'invalid'}},admin,400);
  assert.equal((await call('state')).commands.length,0);
  await call('jobs',{pin:'a',agent:'main',prompt:'in flight'});
  const j=await claim('a');
  const {ids:[id]}=await call('commands',{nodes:['a'],kind:'gateway.restart'},op);
  assert.equal((await beat('a')).command,undefined);
  await call('commands/'+id+'/approve',{},op,403);
  await call('commands/'+id+'/approve',{});
  assert.equal((await beat('a')).command,undefined);
  await call('jobs',{pin:'a',agent:'main',prompt:'second'});
  assert.equal(await claim('a'),null);
  await call('worker/finish',{id:'a',instance:'proc-a',jobId:j.id,lease:j.lease,ok:true,output:'ok'},workers.a);
  assert.equal((await beat('a')).command.id,id);
  assert.equal((await beat('a')).command,undefined);
  const receipt={id,ok:true,message:'ready'};
  await beat('b',{receipt},409);
  assert.equal((await beat('a',{receipt})).ack,id);
  assert.equal((await beat('a',{receipt})).ack,id);
  assert.equal((await call('state')).commands[0].status,'done');
  const lost=await call('commands',{nodes:['a'],kind:'backup'});
  await beat('a');
  advance(16*60000);
  assert.equal((await beat('a')).command,undefined);
  assert.equal((await call('state')).commands[0].status,'review');
  assert.equal(await claim('a'),null);
  await call('commands/'+lost.ids[0]+'/resolve',{});
  assert.equal(await claim('a'),null);
  await call('nodes/a/resume',{});
  assert.ok(await claim('a'));
});

test('an old single-node resume cannot clear maintenance, including an unresolved operation on an upgraded database',async t=>{
  const {pool,member,beat,call,advance,claim}=await setup(t);
  const op=await member('oncall','operator');
  await beat('a');await beat('b');
  for(const id of ['a','b'])await call('nodes/'+id+'/pause',{},op);
  const {ids}=await call('commands',{nodes:['a'],kind:'backup'});
  const paused=async()=>assert.equal((await call('state')).nodes.find(n=>n.id==='a').paused,true);
  const blocked=async()=>{
    const {error}=await call('nodes/a/resume',{},op,409);
    assert.match(error,/运维/);
    await call('nodes/intake',{ids:['b','a'],paused:false},op,409);
    await paused();
    assert.equal((await call('state')).nodes.find(n=>n.id==='b').paused,true);
    assert.equal((await call('audit/history?action=nodes/a/resume')).rows.length,0);
  };
  await blocked();
  assert.equal((await beat('a')).command.id,ids[0]);
  await blocked();
  advance(16*60000);
  await beat('a');await blocked();
  const job=await call('jobs',{pin:'a',agent:'main',prompt:'resume only by hand'});
  // Reproduce a prior release's persisted inconsistent flag.
  pool.sql("UPDATE nodes SET paused=0 WHERE id='a'").run();
  assert.equal(await claim('a'),null);
  await call('commands/'+ids[0]+'/resolve',{expectedStatus:'review'});
  await paused();
  assert.equal(await claim('a'),null);
  await call('nodes/a/resume',{},op);
  assert.equal((await claim('a')).id,job.id);
  assert.equal((await call('audit/history?action=nodes/a/resume')).rows.length,1);
});

test('department, file, job, credential and viewer permissions hold at the API even outside the dashboard',async t=>{
  const {call,beat,member,claim,advance}=await setup(t);
  const alice=await member('alice','employee','sales',['main']);
  const bob=await member('bob','employee','hr',['reviewer']);
  const viewer=await member('viewer','viewer');
  await beat('a'); await beat('b');
  await call('nodes/a/settings',{department:'sales',group:'writing'});
  await call('nodes/b/settings',{department:'hr'});
  const doc={kind:'knowledge',name:'销售.md',department:'hr',data:Buffer.from('Sales 内容 蓝色月亮').toString('base64')};
  const {id}=await call('files',doc,alice);
  const link='files/'+id;
  assert.equal((await call(link,null,alice)).department,'sales');
  await call(link,null,bob,404);await call(link,null,viewer,404);
  await call('files',{...doc,name:'../test.md'},admin,400);
  await call('files',{...doc,data:'**'},admin,400);
  assert.equal((await call('knowledge?q=月亮',null,bob)).hits.length,0);
  assert.equal((await call('knowledge?q=月亮',null,alice)).hits.length,1);
  const input={agent:'main',prompt:'private',knowledge:[id]};
  await call('jobs',input,bob,403);
  await call('jobs',{...input,agent:'reviewer'},bob,404);
  await call('jobs',{...input,pin:'b'},alice,403);
  await call('jobs',input,viewer,403);
  const j=await call('jobs',input,alice,201,'mail');
  assert.equal((await call('jobs',input,alice,200,'mail')).id,j.id);
  await call('jobs/'+j.id,null,bob,404);
  await call('jobs/'+j.id,null,viewer,404);
  const state=await call('state',null,bob);
  assert.equal(state.nodes.length+state.jobs.length+state.files.length,0);
  assert.ok(!JSON.stringify(await call('state',null,viewer)).includes('private'));
  advance(5000);
  assert.equal(await claim('b'),null);
  const job=await claim('a');
  assert.match(job.prompt,/蓝色月亮/);
  await call('users/alice/revoke',{});
  await call('state',null,alice,401);
  await call('users',{id:'ALICE',role:'operator'},admin,409);
  await call('invitations',{ids:['m1']},bob,403);
  const audit=JSON.stringify(await call('audit'));
  assert.ok(audit.includes('alice')&&!audit.includes(alice)&&!audit.includes('private'));
});

test('integration failover uses only allowed nodes, retains idempotency and isolates every channel',async t=>{
  const {call,beat,advance,claim}=await setup(t);
  await beat('b');await beat('c');
  const submit=key=>call('integration/jobs',{prompt:'analyze',pin:'c',agent:'reviewer'},key,undefined,'sample');
  const {id}=await submit(integrations[0].token);
  assert.equal((await submit(integrations[0].token)).id,id);
  const fromOther=await submit(integrations[1].token);
  assert.notEqual(fromOther.id,id);
  await call('integration/jobs/'+id,null,integrations[1].token,404);
  assert.equal((await claim('c')).id,fromOther.id);
  const job=await claim('b');
  assert.equal(job.id,id);
  assert.equal(job.agent,'main');
  advance(46000);await beat('a');await beat('c');
  advance(5000);
  assert.equal(await claim('c'),null);
  assert.equal((await claim('a')).id,id);
});

test('resource limits and agent permissions intersect. RustDesk is admin-only and remains accessible while the Worker is offline', async t=>{
  const {call,beat,member,advance}=await setup(t);
  const op=await member('maintainer','operator');
  await beat('a',{memory:90});
  await call('nodes/a/settings',{name:'桌面一',group:'writer',allowedAgents:['main','reviewer']});
  await call('policies',{name:'*',autoThrottle:true,maxSlots:3});
  await call('policies',{name:'writer',maxSlots:2,allowedAgents:['main']});
  const n=(await call('state')).nodes[0];
  assert.equal(n.slots,1);assert.deepEqual(n.agents,['main']);
  await call('nodes/a/remote',{remoteId:'100200300?password=any'},admin,400);
  await call('nodes/a/remote',{remoteId:'100200300'},op,403);
  await call('nodes/a/remote',{remoteId:'100200300'});
  advance(25_000);
  await call('nodes/a/connect',{reason:'check'},op,403);
  assert.ok(!JSON.stringify((await call('state',null,op)).nodes).includes('100200300'));
  const quick={expectedId:'100200300',reason:'例行巡检'};
  await call('nodes/a/connect',quick,op,403);
  await call('nodes/a/connect',{...quick,expectedId:'123456789'},admin,409);
  await call('nodes/a/connect',{...quick,expectedId:100200300},admin,400);
  await call('nodes/a/connect',{...quick,password:'forbidden'},admin,400);
  await call('nodes/a/remote',{remoteId:quick.expectedId,password:'forbidden'},admin,400);
  assert.equal((await call('state')).events.filter(e=>e.kind==='申请远程桌面').length,0);
  assert.deepEqual(await call('nodes/a/connect',quick),{id:quick.expectedId,url:'rustdesk://connection/new/100200300'});
  assert.equal((await call('state')).events.filter(e=>e.kind==='申请远程桌面'&&e.detail.includes(quick.reason)).length,1);
  const r=await call('nodes/a/connect',{reason:'检查显示器'});
  assert.deepEqual(r,{id:'100200300',url:'rustdesk://connection/new/100200300'});
  assert.ok((await call('state')).events.some(e=>e.detail.includes('检查显示器')));
  await call('nodes/a/remote',{remoteId:''});
  await call('nodes/a/connect',{reason:'已解绑'},admin,400);
  await call('nodes/a/connect',quick,admin,409);
});

test('RustDesk stale editors cannot bind, replace or remove a changed desktop',async t=>{
  const {call,beat}=await setup(t);
  await beat('a');
  const old='100200300',fresh='400500600',api='nodes/a/remote';
  const first={remoteId:old,expectedId:'',expectedFingerprint:fp('a')};
  await call(api,{...first,expectedFingerprint:fp('b')},admin,409);
  await call(api,{...first,expectedFingerprint:''},admin,400);
  await call(api,{...first,expectedId:null},admin,400);
  await call(api,first);
  await call(api,{...first,remoteId:fresh},admin,409);
  await call(api,{...first,remoteId:fresh,expectedId:old});
  await call(api,{...first,expectedId:old,remoteId:''},admin,409);
  await call(api,{...first,expectedId:old,remoteId:'123456'},admin,409);
  const state=await call('state');
  assert.equal(state.nodes[0].remoteId,fresh);
  assert.equal(state.events.filter(e=>e.kind==='绑定远程桌面').length,2);
  assert.equal(state.events.filter(e=>e.kind==='解除远程桌面').length,0);
  await call('nodes/a/connect',{reason:'例行巡检',expectedId:fresh,expectedFingerprint:fp('b')},admin,409);
  await call(api,{...first,expectedId:fresh,remoteId:''});
  assert.equal((await call('state')).nodes[0].remoteId,'');
});

test('a demo Worker runs through a lifecycle with a simulated outage, backup and recovery', async t=>{
  const {call,url,active}=await setup(t,true);
  active.push(startWorker({id:'a',agents:['main'],url,token:workers.a,mock:true,heartbeatMs:35,intervalMs:10,mockDelayMs:5}));
  async function until(test){
    for(let i=0;i<150;i++){
      const s=await call('state');
      if(test(s)) return s;
      await sleep(25);
    }
    assert.fail('operation did not complete');
  }
  await until(s=>s.nodes[0]?.ready);
  async function command(kind) {
    const {ids:[id]}=await call('commands',{nodes:['a'],kind});
    return until(s=>s.commands.some(c=>c.id===id&&c.status==='done'));
  }
  assert.equal((await command('gateway.stop')).nodes[0].ready,false);
  const {id}=await call('jobs',{agent:'main',prompt:'test'});
  assert.equal((await command('backup')).nodes[0].machine.backups.length,1);
  assert.equal((await call('jobs/'+id)).status,'queued');
  await command('gateway.start');
  await until(s=>s.jobs[0]?.status==='succeeded');
});

test('eligible skills and a per-node desktop lock constrain scheduling, accounting follows the accepted node', async t=>{
  const {call,beat,claim,member}=await setup(t);
  const a={fingerprint:fp('a'),agents:[{id:'main'},{id:'reviewer'}],gateway:true,ready:true,
    checkedAt:Date.now(),skills:[{name:'excel',enabled:true,eligible:false}]};
  await beat('a',{machine:a});
  const input={agent:'main',skill:'excel',desktop:true,prompt:'one'};
  const first=await call('jobs',input,admin,201,'one');
  await call('jobs',{...input,desktop:false},admin,409,'one');
  assert.equal(await claim('a'),null);
  a.skills[0].eligible=true;
  await beat('a',{machine:a});
  assert.equal(await claim('a'),null,'legacy machine-wide discovery cannot certify an agent');
  a.agents[0].skills=a.skills;
  await beat('a',{machine:a});
  const j=await claim('a');
  assert.equal(j.id,first.id);
  const next=await call('jobs',{...input,prompt:'two'});
  assert.equal(await claim('a'),null);
  const light=await call('jobs',{agent:'main',prompt:'light'});
  assert.equal((await claim('a')).id,light.id);
  await call('worker/finish',{id:'a',instance:'proc-a',jobId:j.id,lease:j.lease,ok:true,output:'ok',usage:{total:42}},workers.a);
  assert.equal((await claim('a')).id,next.id);
  assert.equal((await call('state')).nodes[0].usage.tokens,42);
  assert.equal((await call('jobs/'+next.id)).desktop,true);
  const editor=await member('edit','operator');
  await call('nodes/a/settings',{department:'new'},editor,403);
});

test('retiring a dynamic device cancels old pinned work and blocks name reuse',async t=>{
  const {call,beat}=await setup(t);
  const invitation=(await call('invitations',{ids:['temp']})).invitations[0];
  const {token}=await call('enroll',invitation);
  await beat('temp',{},200,token);
  const {id}=await call('jobs',{pin:'temp',agent:'main',prompt:'sensitive task'});
  await call('nodes/temp/revoke',{});
  assert.equal((await call('jobs/'+id)).status,'cancelled');
  await call('invitations',{ids:['TEMP']},admin,409);
  await beat('temp',{},401,token);
});
