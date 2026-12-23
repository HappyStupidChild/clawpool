import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {localIntent} from '../lib/oncall-actions.mjs';
const key=()=>randomBytes(32).toString('base64url');
async function bind(t,s){
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>s.close(resolve)));
  return 'http://127.0.0.1:'+s.address().port;
}
async function lab(t,extra={}){
  const admin=key(),workers={mini:key()};
  let now=Date.now();
  const {server,pool:p,fleet}=createPoolServer({file:':memory:',admin,workers,clock:()=>now,accountingEnv:{},recoveryEnv:{},...extra});
  const url=await bind(t,server);
  const operator=p.access.issue({id:'operator2',role:'operator'},master).token;
  const second=p.access.issue({id:'supervisor',role:'admin'},master).token;
  function beat(gateway=true,receipt,opts={}){
    return p.transaction(()=>fleet.heartbeat({id:'mini',instance:'qa',receipt,mock:false,cpu:10,memory:10,slots:4,
      agents:['main'],tags:[],running:[],machine:{fingerprint:'b'.repeat(64),hostname:'private-host',
        agents:[{id:'main'}],skills:[],checkedAt:now,ready:gateway,managed:true,gateway,...opts}}));
  }
  beat();
  const api=async(verb,data={},status=200,auth=admin)=>{
    const r=await fetch(url+'/api/oncall/'+verb,{method:'POST',headers:{authorization:'Bearer '+auth,
      'content-type':'application/json'},body:JSON.stringify(data)});
    const body=await r.json();assert.equal(r.status,status,verb+' '+body.error);return body;
  };
  const settings=async(opts={},auth)=>{
    const v=await api('view');
    const scope=v.devices.map(({id,identity})=>({id,identity}));
    return api('settings',{revision:v.revision,policy:{...v.policy,scope,enabled:true,interval:30,threshold:2,...opts}},200,auth);
  };
  const confirm=(plan,s,auth)=>api('confirm',{id:plan.id,confirmed:true},s,auth);
  const tick=(gateway,step=30000)=>{
    now+=step;
    const reply=beat(gateway);
    p.duty.scan();
    return reply;
  };
  return {p,api,beat,settings,confirm,operator,second,tick,advance:n=>{now+=n;}};
}
test('Duty permissions require admin intent, scoped confirmation and live device binding',async t=>{
  const {api,operator,second,p,settings,confirm,advance}=await lab(t);
  await api('view',{},403,operator);
  await api('view?token=1',{},400);
  const v=await api('view');
  assert.equal(v.policy.enabled,false);
  assert.equal(v.devices.length,1);
  await api('plan',{kind:'capacity',node:'mini',value:2},403);
  await settings({grants:['pause','resume','probe']});
  await api('settings',{revision:v.revision,policy:v.policy},409);
  const {plan}=await api('chat',{text:'请授权助手调整并发权限'});
  assert.equal(plan.policy,true);
  assert.equal((await api('view')).policy.grants.includes('capacity'),false);
  await confirm(plan,404,second);
  await confirm(plan);
  const a=(await api('chat',{text:'把 mini 并发上限调到 2'})).plan;
  assert.equal(p.nodes()[0].cap,null);
  await confirm(a);
  assert.equal(p.nodes()[0].cap,2);
  assert.equal((await confirm(a)).duplicate,true);
  const old=await api('plan',{kind:'pause',node:'mini'});
  await confirm((await api('chat',{text:'撤销助手暂停接单'})).plan);
  await confirm(old,409);
  const other=await api('plan',{kind:'probe',node:'mini'});
  p.sql("UPDATE inventory SET department='sales'").run();
  await confirm(other,403);
  await settings({grants:['pause']});
  const pause=await api('plan',{kind:'pause',node:'mini'});
  advance(120001);
  await confirm(pause,409);
  assert.equal(p.nodes()[0].paused,false);
});
test('Explicit actions go through Worker heartbeat and receipt, replay does not enqueue again',async t=>{
  const {api,beat,settings,confirm,tick}=await lab(t);
  await settings({grants:['probe','gateway.restart']});
  const {plan}=await api('chat',{text:'重启 mini 的网关'});
  const r=await confirm(plan);
  assert.ok(r.operation);
  assert.equal((await confirm(plan)).duplicate,true);
  const cmd=beat().command;
  assert.equal(cmd.id,r.operation);
  assert.equal(cmd.kind,'gateway.restart');
  assert.equal(beat(true,{id:cmd.id,ok:true}).ack,cmd.id);
  assert.equal((await api('view')).activity.find(x=>x.operation===cmd.id).status,'done');
  tick(true);tick(true);
  const receipts=(await api('view')).messages.filter(x=>x.question==='操作回执');
  assert.equal(receipts.length,1);
  assert.ok(receipts[0].answer.includes(cmd.id));
  const next=await confirm(await api('plan',{node:'mini',kind:'probe'}));
  await settings({grants:[]});
  assert.equal(beat().command,undefined);
  assert.equal((await api('view')).activity.find(x=>x.operation===next.operation).status,'cancelled');
});
test('Background checks require consecutive observations, stop on takeover, resolve after two and avoid repeat',async t=>{
  const {api,tick,p,settings}=await lab(t);
  await settings({grants:['probe','auto.probe']});
  tick(false);tick(true);tick(false);
  assert.equal((await api('view')).incidents.length,0);
  tick(false);
  const r=(await api('view')).incidents[0];
  assert.ok(r.operation);
  assert.match(p.duty.badge(),/1 项/);
  await api('incident',{id:r.id,revision:r.revision,take:true});
  assert.equal(p.duty.badge(),null);
  assert.equal(tick(false).command,undefined);
  await api('incident',{id:r.id,revision:r.revision,take:true},409);
  tick(true);tick(true);
  assert.equal((await api('view')).incidents.length,0);
  tick(false);tick(false);tick(false);
  assert.equal(p.sql('SELECT count(*) n FROM operations').get().n,1);
  tick(false,1800000);
  assert.equal(tick(false).command.kind,'probe');
});
test('Remember, forget, periodic tracking, pause, resume and expire across scheduler ticks',async t=>{
  const {api,settings,tick,second}=await lab(t);
  await settings();
  await api('chat',{text:'记住 先汇报离线设备'});
  await api('chat',{text:'密码：不保存'},400);
  const v=await api('view');
  assert.equal(v.notes.length,1);
  assert.equal((await api('view',{},200,second)).messages.length,0);
  await api('forget',{id:v.notes[0].id},404,second);
  await api('forget',{id:v.notes[0].id});
  await api('chat',{text:'跟踪 mini 每 5 分钟 持续 1 小时'});
  tick(true);
  const a=await api('view');
  assert.match(a.messages.at(-1).answer,/1\/1/);
  const {id,revision}=a.goals[0];
  await api('goal',{id,revision,state:'paused'});
  const b=await api('view');
  await api('goal',{id,revision:b.goals[0].revision,state:'active',interval:15});
  tick(true,3600000);
  assert.equal((await api('view')).goals[0].state,'done');
  await api('clear',{confirm:true});
  assert.equal((await api('view')).messages.length,0);
});
test('Isolated model advice cannot grant rights and outage falls back to scheduler data',async t=>{
  const observerToken=key(),calls=[];
  let kind='grant';
  const observerUrl=await bind(t,createServer(async(req,res)=>{
    assert.equal(req.headers.authorization,'Bearer '+observerToken);
    assert.equal(req.url,'/v1/chat/completions');
    let raw='';for await(const chunk of req)raw+=chunk;
    assert.ok(!raw.includes('private-host')&&!raw.includes(observerToken));
    calls.push(JSON.parse(raw));
    if(!kind){res.writeHead(503);res.end();return;}
    const content=JSON.stringify({answer:'建议检查设备',intent:kind==='grant'?{kind,allow:true,value:'pause'}:{kind,node:'mini'}});
    res.end(JSON.stringify({choices:[{message:{content}}]}));
  }));
  const {api,p,settings,confirm}=await lab(t,{observerUrl,observerToken});
  const ask=()=>api('chat',{text:'有没有建议',askModel:true});
  await settings({grants:['pause'],share:true});
  assert.match((await ask()).answer,/超出/);
  kind='pause';
  const {plan}=await ask();
  assert.equal(plan.model,true);
  assert.equal(p.nodes()[0].paused,false);
  await confirm(plan);
  assert.equal(p.nodes()[0].paused,true);
  assert.equal(calls[0].model,'openclaw/ops-observer');
  kind=null;
  assert.match((await ask()).answer,/本地检查/);
});
test('Only unambiguous instructions map to changes',()=>{
  assert.equal(localIntent('不要重启 mini 的网关'),null);
  assert.equal(localIntent('把 mini 并发改成 3 然后重启'),null);
  assert.deepEqual(localIntent('授权助手修改默认模型'),{kind:'grant',value:'model.set',allow:true});
  assert.deepEqual(localIntent('巡检间隔改为 60 秒'),{kind:'interval',value:60});
});

test('Ordinary restart preserves tracking and a pending confirmation, disaster restore disarms them',async t=>{
  const {mkdtempSync,rmSync,mkdirSync}=await import('node:fs');
  const {quarantine}=await import('../lib/snapshot.mjs');
  const root=import.meta.dirname+'/../.local/tmp/';
  mkdirSync(root,{recursive:true});
  const dir=mkdtempSync(root+'oncall-db-');
  const config={admin:key(),workers:{mini:key()},file:dir+'/state.db',accountingEnv:{},recoveryEnv:{}};
  let app=createPoolServer(config);
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const first=app.pool;
  let plan;
  try{
    app.fleet.heartbeat({id:'mini',instance:'qa',mock:false,cpu:5,memory:9,slots:3,agents:['main'],tags:[],running:[],
      machine:{fingerprint:'b'.repeat(64),hostname:'Mac',agents:[{id:'main'}],skills:[],checkedAt:Date.now(),ready:true,managed:true,gateway:true}});
    const {policy,revision,devices:[{id,identity}]}=first.duty.overview(master);
    first.duty.save(master,{...policy,scope:[{id,identity}],enabled:true,grants:['pause']},revision);
    first.duty.goal(master,{node:id,interval:5,hours:2});
    plan=first.duty.plan(master,{kind:'pause',node:id});
  }finally{
    await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
    await new Promise(resolve=>app.server.close(resolve));
  }
  app=createPoolServer(config);
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>app.server.close(resolve)));
  const p=app.pool;
  assert.equal(p.duty.overview(master).goals[0].state,'active');
  p.transaction(()=>p.duty.confirm(master,plan.id));
  assert.ok(p.nodes()[0].paused);
  quarantine(p.db);
  assert.equal(p.duty.config().policy.enabled,false);
  for(const table of ['policy','goals','incidents','activity','dispatch','plans','notes','dialog'])
    assert.equal(p.sql('SELECT count(*) n FROM duty_'+table).get().n,0);
});
test('Background analysis waits for threshold, remains bounded, and revocation blocks old queued probes',async t=>{
  const {p,tick,settings,second,api}=await lab(t);
  const calls=[];
  p.duty.gateway=async d=>{calls.push(d);return {answer:'请核对网关'};};
  await settings({share:true,digest:true,grants:['probe','auto.probe']},second);
  tick(false);
  assert.equal(calls.length,0);
  tick(false);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,1);
  assert.ok(!calls[0].history&&!calls[0].notes);
  const a=await api('view');
  assert.ok(a.activity.some(r=>r.note.includes('请核对网关')));
  p.sql("UPDATE members SET revokedAt=? WHERE id='supervisor'").run(p.clock());
  assert.equal(tick(false).command,undefined);
  assert.equal(p.sql('SELECT status FROM operations').get().status,'cancelled');
  tick(false,3600000);
  assert.equal(calls.length,1);
});
