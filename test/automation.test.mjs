import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {once} from 'node:events';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {offboard,offboardingPreview} from '../lib/offboarding.mjs';
import {quarantine} from '../lib/snapshot.mjs';

const token=()=>randomBytes(32).toString('base64url');
const base={name:'任务提醒',kind:'job.succeeded',source:'',threshold:0,hold:0,calendar:null,limit:10,cooldown:0,
  version:'',body:'{{time}} · {{subject}} · {{event}} · {{value}}'};
const calendar={zone:'UTC',days:[1,2,3,4,5,6,7],time:'09:00'};
function lab(t,{file=':memory:',admin=token(),worker=token(),clock=Date.UTC(2027,0,4,8,59)}={}){
  let now=clock;
  const {server,pool:p,jobInputs,fleet}=createPoolServer({file,admin,workers:{mini:worker},clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  t.after(()=>{if(p.db.isOpen)server.close();});
  const beat=(cpu=10,memory=32)=>p.transaction(()=>fleet.heartbeat({id:'mini',instance:'x',slots:3,cpu,memory,
    agents:['main'],tags:[],mock:false,running:[],machine:{fingerprint:'a'.repeat(64),hostname:'mini',managed:true,gateway:true,
      ready:true,agents:[{id:'main',name:'调研'}],checkedAt:now,skills:[]}}));
  beat();
  const api=(op,d={},u=master,key=randomUUID())=>p.automation.handle(u,op,d,key);
  const prepare=(changes={},u=master,id='',revision=0)=>{
    const spec={id,revision,config:{...base,...changes}};
    const {confirmation}=api('preview',spec,u);
    return {...spec,enable:true,confirmation};
  };
  const add=(changes={},u=master)=>api('save',prepare(changes,u),u).id;
  const flow=(name,type='notify',u=master,more={})=>p.studio.handle(u,'save',{name,nodes:[
    {id:'n1',type,name:'节点',from:[],x:70,y:110,...more}]},randomUUID());
  const finish=(u=master,ok=true)=>{
    const {id}=jobInputs.submit(u,{agent:'main',prompt:'禁止转发任务原文'});
    const j=p.claim('mini').job;
    assert.equal(j.id,id);
    p.finish({id:'mini',jobId:id,lease:j.lease,ok,output:'禁止转发任务结果'});
    return id;
  };
  const tick=(ms=0)=>{now+=ms;p.automation.tick();};
  const logs=(id,u=master)=>api('history',{id},u).items;
  const op=id=>{p.access.issue({id,role:'operator'},master);return p.access.identity(id);};
  return {server,p,admin,worker,jobInputs,beat,api,prepare,add,flow,finish,tick,logs,op,advance:ms=>now+=ms};
}

test('preview is read-only, requires confirmation and covers explicit ownership and revision changes',t=>{
  const {api,prepare,op,tick,finish,logs}=lab(t),u=op('operator');
  const d=prepare();
  assert.equal(api('list').rules.length,0);
  assert.throws(()=>api('save',{...d,config:{...d.config,name:'changed'}}),/重新核对/);
  assert.throws(()=>api('save',d,u),/重新核对/);
  for(const invalid of [{kind:'unknown'},{limit:0},{body:'{{output}}'},{hold:1},{body:'密码=abc'},{pin:'other'}])
    assert.throws(()=>prepare(invalid));
  const k=randomUUID(),row=api('save',{...d,enable:false},master,k);
  assert.deepEqual(api('save',{...d,enable:false},master,k),row);
  assert.throws(()=>api('save',d,master,k),/请求号/);
  finish();tick();
  assert.deepEqual(logs(row.id),[]);
  const enabled=api('save',prepare({},master,row.id,1));
  assert.throws(()=>api('pause',row),/重新核对/);
  assert.throws(()=>api('archive',enabled),/暂停/);
  assert.throws(()=>api('pause',enabled,u),/未找到/);
  finish();api('pause',enabled);tick();
  assert.deepEqual(logs(row.id),[]);
  api('archive',{id:row.id,revision:3});
  assert.equal(api('list').rules.length,0);
});

test('real job dispatch and completion enqueue once and expose no prompt, output or other account event',t=>{
  const {api,p,add,op,finish,tick,logs}=lab(t),u=op('other');
  const id=add({limit:1}),fail=add({kind:'job.failed',name:'失败'});
  finish(u);tick();
  assert.equal(logs(id).length,0);
  const job=finish();tick();tick();
  assert.equal(logs(id).length,1);
  assert.match(logs(id)[0].reason,new RegExp(job));
  assert.doesNotMatch(JSON.stringify(logs(id)),/禁止转发/);
  assert.equal(p.automation.rule(master,id).status,'finished');
  const {seq}=logs(id)[0];
  assert.throws(()=>api('seen',{seq},u),/未找到/);
  api('seen',{seq});
  assert.equal(logs(id)[0].seen,1);
  finish(master,false);tick();
  assert.equal(logs(fail).length,1);
  assert.deepEqual(api('history',{},u).items,[]);
});

test('calendar uses next wall time, skips missed grace, does not dispatch twice after clock reversal',t=>{
  const {add,p,tick,logs,prepare,advance,api}=lab(t);
  const id=add({kind:'clock',calendar,limit:2});
  const stale=prepare({name:'另一个',kind:'clock',calendar});
  advance(59999);tick();
  assert.deepEqual(logs(id),[]);
  tick(1);tick(-5000);tick(5000);
  assert.throws(()=>api('save',stale),/重新核对/);
  assert.equal(logs(id).length,1);
  tick(86400000+601000);
  assert.equal(logs(id)[0].outcome,'skipped');
  tick(86400000-601000);
  assert.equal(p.automation.rule(master,id).used,2);
  assert.equal(p.automation.rule(master,id).status,'finished');
});

test('continuous threshold, interrupted sampling, device recovery and department change',t=>{
  const {beat,add,logs,tick,p}=lab(t);
  const id=add({kind:'cpu',source:'mini',threshold:80,hold:1});
  const offline=add({kind:'offline',source:'mini',name:'心跳中断'});
  beat(85);tick();
  tick(70000);assert.equal(logs(id).length,0);
  assert.equal(logs(offline).length,1);
  for(let i=0;i<9;i++){beat(90);tick(10000);}
  assert.equal(logs(id).length,1);
  beat(10);tick(10000);
  for(let i=0;i<7;i++){beat(90);tick(10000);}
  assert.equal(logs(id).length,2);
  p.sql("UPDATE inventory SET department='新部门' WHERE node='mini'").run();
  tick(10000);
  assert.equal(p.automation.rule(master,id).status,'review');
  assert.equal(logs(id)[0].outcome,'error');
});

test('queue recovery, cooldown and overlapping approval flow cannot dispatch duplicate work',t=>{
  const {p,add,tick,logs,jobInputs,flow,finish}=lab(t);
  const id=add({kind:'queue',threshold:1,cooldown:5});
  const submit=()=>jobInputs.submit(master,{agent:'main',prompt:'等待'}).id;
  const first=submit();tick();p.action(first,'cancel');tick(10000);
  const next=submit();tick(10000);p.action(next,'cancel');
  assert.equal(logs(id)[0].outcome,'skipped');
  const v=flow('复核','approval'),rule=add({name:'复核',version:v.id});
  finish();tick();p.studio.tick();
  finish();tick();
  const [second,one]=logs(rule);
  assert.equal(second.outcome,'skipped');
  assert.equal(one.runStatus,'active');
  assert.equal(p.studio.row(one.run).states.n1.status,'approval');
});

test('full workflow completion drives a pinned second flow, cycles stop and debug runs stay local',t=>{
  const {p,flow,add,tick,logs}=lab(t);
  const a=flow('来源'),b=flow('后续');
  const chain=add({name:'交接',kind:'flow.done',source:a.flow,version:b.id});
  const back=add({name:'返回',kind:'flow.done',source:b.flow,version:a.id});
  assert.throws(()=>add({kind:'flow.done',source:a.flow,version:a.id}),/同一个流程/);
  p.studio.start(master,p.studio.version(master,a.id),'调试','n1');p.studio.tick();tick();
  assert.deepEqual(logs(chain),[]);
  p.studio.start(master,p.studio.version(master,a.id),'只留在画布的输入');
  for(let n=0;n<5;n++){p.studio.tick();tick();}
  const [skip,start]=logs(chain);
  assert.equal(skip.outcome,'skipped');
  assert.doesNotMatch(p.studio.row(start.run).input,/只留在画布/);
  assert.equal(p.studio.row(start.run).versionId,b.id);
  assert.equal(logs(back).length,1);
});

test('reopening on-disk database preserves unconsumed events, rolls back faults and never duplicates committed runs',async t=>{
  const root=mkdtempSync(join(import.meta.dirname,'../.local/tmp/au-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const settings={file:join(root,'db'),admin:token(),worker:token()};
  const a=lab(t,settings),v=a.flow('接收');
  const id=a.add({version:v.id});
  a.finish();
  a.p.db.exec("CREATE TRIGGER test_fault BEFORE INSERT ON automation_history BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  assert.throws(()=>a.tick(),/rollback/);
  assert.equal(a.p.sql('SELECT count(*) n FROM studio_runs').get().n,0);
  a.p.db.exec('DROP TRIGGER test_fault');
  a.server.close();await new Promise(r=>setImmediate(r));
  const b=lab(t,settings);b.tick();assert.equal(b.logs(id).length,1);
  b.server.close();await new Promise(r=>setImmediate(r));
  const c=lab(t,settings);c.tick();assert.equal(c.logs(id).length,1);
  c.finish();quarantine(c.p.db);c.tick();
  assert.equal(c.p.automation.rule(master,id).status,'review');
  assert.equal(c.logs(id).length,1);
});

test('offboarding disarms queued work, archived rule still has no cross-account access',t=>{
  const {p,op,add,finish,tick,logs}=lab(t),u=op('ops');
  const id=add({},u);finish(u);
  assert.equal(offboardingPreview(p,u.id).impact.automations,1);
  offboard(p,u.id);tick();
  assert.equal(p.automation.rule(u,id).status,'archived');
  assert.deepEqual(logs(id,u),[]);
  assert.throws(()=>logs(id),/未找到/);
});

test('management routes require staff identity, POST and write idempotency',async t=>{
  const {server,admin,p,prepare}=lab(t);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const api=(op,auth=admin,data={},method='POST')=>fetch('http://127.0.0.1:'+server.address().port+'/api/automation/'+op,
    {method,headers:{authorization:'Bearer '+auth,'content-type':'application/json'},body:method==='POST'?JSON.stringify(data):undefined});
  const u=p.access.issue({id:'emp',role:'employee',department:'市场',agents:['main']},master);
  const viewer=p.access.issue({id:'readonly',role:'viewer'},master);
  for(const actor of [u,viewer])assert.equal((await api('list',actor.token)).status,403);
  assert.equal((await api('list')).status,200);
  assert.equal((await api('list',admin,{},'GET')).status,400);
  assert.equal((await api('save',admin,prepare())).status,400);
});

test('matching by target distinguishes role from agent, even with identical IDs',t=>{
  const {add,finish,tick,logs,p,jobInputs}=lab(t);
  const agent=add({source:'agent:main'}),role=add({source:'role:main',name:'岗位'});
  assert.throws(()=>add({source:'main'}),/核对 ID/);
  finish();tick();
  assert.equal(logs(agent).length,1);
  assert.deepEqual(logs(role),[]);
  p.fleet.agentSettings('mini','main',{roles:['main'],paused:false,limit:1},master.id);
  const {id}=jobInputs.submit(master,{agent:'main',byRole:true,prompt:'按岗位路由'});
  const {job}=p.claim('mini');
  assert.equal(job.id,id);
  p.finish({id:'mini',jobId:id,lease:job.lease,ok:true,output:'完成'});
  tick();
  assert.equal(logs(agent).length,1);
  assert.equal(logs(role).length,1);
});

test('a burst above the pending limit pauses only the overloaded rule and records the dropped work',t=>{
  const {add,p,tick,logs,finish}=lab(t);
  const id=add({}),other=add({name:'正常规则'});
  const insert=p.sql("INSERT INTO automation_events(rule,source,at,value) VALUES(?,?,?,'succeeded')");
  p.transaction(()=>{for(let n=0;n<257;n++)insert.run(id,randomUUID(),p.clock());});
  assert.equal(p.automation.rule(master,id).status,'review');
  assert.match(logs(id)[0].reason,/256/);
  finish();tick();
  assert.equal(logs(other).length,1);
  assert.equal(p.sql('SELECT count(*) n FROM automation_events').get().n,0);
});

test('unavailable flow resources block the launch and require fresh review',t=>{
  const {add,p,tick,logs,finish,flow}=lab(t);
  const target=p.conversations.roster(master)[0];
  const v=flow('岗位执行','agent',master,{target:target.key,guard:target.device});
  const id=add({version:v.id});
  finish();
  p.sql("UPDATE inventory SET department='new' WHERE node='mini'").run();
  tick();
  assert.equal(p.automation.rule(master,id).status,'review');
  assert.equal(logs(id)[0].outcome,'error');
  assert.equal(p.sql('SELECT count(*) n FROM studio_runs').get().n,0);
});
