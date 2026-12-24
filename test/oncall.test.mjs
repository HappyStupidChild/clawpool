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
  function beat(gateway=true,receipt,opts={},delivery){
    return p.transaction(()=>fleet.heartbeat({id:'mini',instance:'qa',receipt,delivery,mock:false,cpu:10,memory:10,slots:4,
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
    if(req.url==='/v1/models')return res.end(JSON.stringify({data:[{id:'openclaw/ops-observer'}]}));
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
    first.duty.goal(master,{node:id,condition:'idle',hours:2});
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
  assert.equal(p.duty.overview(master).goals[0].condition,'idle');
  p.transaction(()=>p.duty.confirm(master,plan.id));
  assert.ok(p.nodes()[0].paused);
  quarantine(p.db);
  assert.equal(p.duty.config().policy.enabled,false);
  for(const table of ['policy','goals','checks','incidents','activity','dispatch','plans','notes','dialog'])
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
test('Completion waits for distinct healthy samples, resetting after a flap or a long gap',async t=>{
  const {api,settings,tick,p}=await lab(t);
  await settings();
  await api('chat',{text:'等 mini 恢复接单后告诉我，最多 2 小时'});
  const first=async()=>(await api('view')).goals[0];
  assert.equal((await first()).condition,'ready');
  p.duty.scan();
  assert.equal((await first()).hits,0);
  tick(true);
  assert.equal((await first()).hits,1);
  tick(false);
  assert.equal((await first()).hits,0);
  tick(true);tick(true,90000);
  assert.equal((await first()).state,'active');
  tick(true);tick(true);
  const v=await api('view');
  assert.equal(v.goals[0].outcome,'met');
  assert.equal(v.messages.filter(m=>m.question==='条件跟踪').length,1);
  assert.deepEqual(v.policy.grants,[]);
});
test('Missing or unhealthy outbox reports do not certify delivery',async t=>{
  const {api,settings,tick,advance,beat,p}=await lab(t);
  await settings();
  for(const condition of [null,{},'bad','toString'])await api('track',{node:'mini',hours:1,condition},400);
  await api('track',{node:'mini',hours:1,interval:5,condition:'ready'},400);
  await api('track',{node:'mini',hours:1,condition:'delivered'});
  tick(true);tick(true);
  assert.match((await api('view')).goals[0].reason,/未收到/);
  for(const expired of [0,1,0,0]){
    advance(30000);
    beat(true,undefined,{}, {expired,pending:0,fault:false,blocked:false,oldestAt:null});
    p.duty.scan();
  }
  assert.equal((await api('view')).goals[0].outcome,'met');
});
test('Pausing, manual stop, expiration and device replacement never count as success',async t=>{
  const {api,settings,tick,p}=await lab(t);
  await settings();
  const item=async()=>(await api('view')).goals[0];
  const change=async state=>{const {id,revision}=await item();await api('goal',{id,revision,state});};
  await api('chat',{text:'等 mini 上线通知我'});
  tick(false);
  await change('paused');tick(true);
  await change('active');tick(true);
  assert.equal((await item()).hits,1);
  await change('done');
  assert.equal((await item()).outcome,'stopped');
  await api('chat',{text:'等 mini 空闲时提醒我，最多 1 小时'});
  tick(true);tick(true,3600000);
  assert.equal((await item()).outcome,'expired');
  await api('track',{node:'mini',hours:1,condition:'online'});
  tick(true);
  p.sql("UPDATE inventory SET department='sales'").run();
  tick(true);
  assert.equal((await item()).state,'paused');
  assert.equal((await item()).hits,0);
});

test('Multi-device plans are atomic at admission and share a fleet batch at delivery',async t=>{
  const {api,p,settings,confirm,second}=await lab(t,{workers:{mini:key(),studio:key()}});
  p.transaction(()=>p.fleet.heartbeat({id:'studio',instance:'qa',mock:false,cpu:20,memory:15,slots:3,
    agents:['main'],tags:[],running:[],machine:{fingerprint:'c'.repeat(64),hostname:'another-host',
    agents:[{id:'main'}],skills:[],checkedAt:p.clock(),ready:true,managed:true,gateway:true}}));
  await settings({grants:['probe','pause','resume','capacity']});
  const nodes=['mini','studio'];
  assert.deepEqual(localIntent('批量调整并发 mini、studio 到 2'),{kind:'capacity',nodes,value:2});
  await api('plan',{kind:'pause',nodes:['mini','mini']},400);
  await api('plan',{kind:'pause',nodes:['mini','unknown']},403);
  const bad=await api('plan',{kind:'pause',nodes});
  p.action('studio','pause');
  await confirm(bad,409);
  assert.equal(!!p.nodes().find(n=>n.id==='mini').paused,false);
  p.action('studio','resume');
  const a=await api('chat',{text:'批量调整并发 mini、studio 到 2'});
  assert.equal(a.plan.items.length,2);
  await confirm(a.plan);
  assert.ok(p.nodes().every(n=>n.cap===2));
  const {plan}=await api('chat',{text:'批量核验设备 mini、studio'});
  await confirm(plan,404,second);
  const result=await confirm(plan);
  assert.equal(result.operations.length,2);assert.ok(result.batchId);
  assert.deepEqual((await confirm(plan)).operations,result.operations);
  assert.equal((await api('view')).pending.length,2);
  assert.equal((await api('view',{},200,second)).pending.length,0);
  assert.equal(p.sql("SELECT count(*) n FROM operations WHERE kind='probe'").get().n,2);
});
test('Daily reporting respects owner, civil days, pause, clock advances, private details and idempotency',async t=>{
  const {api,p,settings,confirm,second,advance}=await lab(t);
  await settings();
  const question='每天上午九点汇总所有部门昨天完成的工作，并发送给我。';
  const {plan}=await api('chat',{text:question});
  assert.match(plan.description,/09:00/);
  assert.equal((await api('view')).reports.enabled,false);
  await confirm(plan);
  const {reports}=await api('view');
  assert.ok(reports.due>p.clock());
  assert.equal(reports.calendar.zone,'Asia/Shanghai');
  assert.equal(reports.calendar.time,'09:00');
  const attempt=p.sql('INSERT INTO job_attempts(jobId,attempt,node,agent,startedAt,endedAt,outcome) VALUES(?,?,?,?,?,?,?)');
  p.sql("INSERT INTO org_departments VALUES('sales','市场部','',0,1)").run();
  p.sql("INSERT INTO grants VALUES('job1','user:qa',NULL,'sales')").run();
  for(const [i,time] of [10,11,9,34].entries()){
    const ms=reports.due-time*3600000;
    attempt.run(i<2?'job1':'job'+i,i+1,'mini','main',ms-300,ms,i?'succeeded':'failed');
  }
  await settings({enabled:false});
  advance(reports.due-p.clock());p.duty.scan();
  assert.equal((await api('view')).reports.history.length,0);
  await settings();advance(31000);p.duty.scan();
  const v=await api('view');
  assert.equal(v.reports.history.length,1);
  assert.equal(v.messages.at(-1).source,'report');
  const {date,zone}=v.reports.history[0];
  await api('report',{date,zone},404,second);
  assert.deepEqual((await api('report',{date,zone})).details,[{id:'sales',name:'市场部',completed:1,failed:1,uncertain:0}]);
  advance(60000);p.duty.scan();
  assert.equal((await api('view')).reports.history.length,1);
  advance(5*86400000);p.duty.scan();
  assert.equal((await api('view')).reports.history.length,2);
  await api('briefing',{revision:reports.revision,calendar:reports.calendar,enabled:false});
  await api('briefing',{revision:reports.revision,calendar:reports.calendar,enabled:true},409);
  assert.equal((await api('view')).reports.enabled,false);
});

test('duty hiring requires both grants, explicit review, scoped hardware, and stops after withdrawal',async t=>{
  const {api,settings,p,beat,confirm}=await lab(t);
  const text='帮我创建一个市场调研部门，配置五个不同岗位的智能体，分配到当前资源最充足的设备上。';
  const report={delegation:{create:true,agents:false,slots:false,models:false,skills:false,upgrades:false,
    allowedAgents:['main'],allowedSkills:[],removable:[],availableModels:[],allowedModels:[]}};
  beat(true,null,report);
  await settings({grants:['agent.add']});
  await api('chat',{text},403);
  await settings({grants:['staff.provision','agent.add']});
  const {plan}=await api('chat',{text});
  assert.equal(plan.items.length,6);
  assert.match(plan.items[0],/整台设备/);
  assert.equal(p.organization.department.get('市场调研'),undefined);
  assert.equal(p.staffing.options().plans.length,0);
  const result=await confirm(plan);
  assert(result.staffBatch);
  assert.equal((await confirm(plan)).staffBatch,result.staffBatch);
  assert.equal(p.nodes()[0].department,'市场调研');
  assert.equal(p.organization.list().positions.length,5);
  assert.equal(p.staffing.options().plans.length,5);
  p.staffing.tick();
  assert.equal(p.staffing.options().plans.filter(x=>x.operation).length,1);
  await settings({grants:['agent.add']});
  assert(!beat(true,null,report).command);
  p.staffing.tick();p.staffing.tick();
  assert(p.staffing.options().plans.some(x=>x.state==='stopped'));
});
test('duty never transfers a device from another department and does not invent a latest model',async t=>{
  const {api,settings,p}=await lab(t);
  p.fleet.settings('mini',{department:'finance'});
  await settings({grants:['staff.provision','agent.add']});
  await api('chat',{text:'创建一个市场调研部门，配置五个不同岗位的智能体'},409);
  assert.equal(p.nodes()[0].department,'finance');
  const result=await api('chat',{text:'找出所有没有使用最新模型配置的智能体，生成统一修改方案。'});
  assert.match(result.answer,/通用路由/);
  assert(!result.plan);
});
