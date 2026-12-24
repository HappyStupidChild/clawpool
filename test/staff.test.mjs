import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {shiftBlock} from '../lib/staff.mjs';
import {previewDispatch} from '../lib/dispatch-preview.mjs';

const token=()=>randomBytes(32).toString('base64url');
function setup(t){
  const admin=token(),workers={aa:token(),bb:token()};
  let now=Date.parse('2026-11-02T08:00:00Z');
  const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  t.after(()=>server.close());
  const beat=(id,agents=['main'],other={},receipt)=>pool.transaction(()=>fleet.heartbeat({id,receipt,mock:false,instance:'test',running:[],agents,tags:[],slots:3,cpu:12,memory:18,
    machine:{fingerprint:id.repeat(32),checkedAt:now,ready:true,gateway:true,managed:true,agents:agents.map(id=>({id,name:'分析师'})),skills:[],...other}}));
  for(const id in workers){
    beat(id);fleet.settings(id,{department:'market',name:'研究部'});
  }
  const list=()=>pool.staff.list().items.sort((a,b)=>a.key.localeCompare(b.key));
  const save=(item,overrides={},roles=item.roles,user=master)=>{
    const {version,...profile}=item.profile;
    return pool.staff.handle(user,'save',{identity:item.identity,revision:item.revision,profile:{...profile,...overrides},roles},randomUUID());
  };
  return {admin,workers,pool,server,fleet,list,beat,save,advance:ms=>{now+=ms;}};
}
test('overnight and daytime shifts use local weekdays and exclusive end, including DST',()=>{
  const allowed=(iso,start='22:00',end='06:00',zone='Asia/Shanghai',days=[7])=>!shiftBlock({state:'active',shift:{zone,days,start,end}},Date.parse(iso));
  assert(allowed('2026-11-01T14:00:00Z'));assert(allowed('2026-11-01T21:59:59Z'));
  assert(!allowed('2026-11-01T22:00:00Z'));assert(!allowed('2026-11-02T14:00:00Z'));
  for(const hour of [5,6])assert(allowed('2026-11-01T0'+hour+':30:00Z','01:00','02:00','America/New_York'));
});
test('same-name profiles keep department and device semantics, reject hierarchy cycles and stale changes',t=>{
  const {pool,list,save,fleet}=setup(t);
  pool.organization.save(master,'positions',{id:'analyst',name:'调研',department:'market',description:'分析',archived:false,revision:0});
  const [a,b]=list();
  save(a,{name:'调研员',supervisor:b.identity,state:'leave'},['analyst']);
  assert.throws(()=>save(a),/更改/);
  assert.throws(()=>save(b,{supervisor:a.identity}),/循环/);
  assert.throws(()=>save(b,{},[],{id:'bob',role:'operator'}),/管理员/);
  assert.equal(list()[1].name,'分析师');assert.equal(list()[0].status,'休假中');
  assert.deepEqual(list()[0].roles,['analyst']);
  const job=pool.create({agent:'main',prompt:'执行'});
  assert(!(pool.claim('aa').job));const claimed=pool.claim('bb').job;assert.equal(claimed.id,job.id);
  pool.finish({id:'bb',jobId:job.id,lease:claimed.lease,output:'任务完成',ok:true});
  assert.match(previewDispatch(pool,master,{agent:'main',pin:'aa'}).options[0].reason,/休假/);
  fleet.settings('bb',{department:'other',name:'更换部门'});
  assert.notEqual(list()[1].identity,b.identity);
  assert.throws(()=>save(list()[0],{supervisor:b.identity}),/同部门/);
});
test('shift and employment state gate only new claims, retain outcomes, reviews and accepted usage',t=>{
  const {pool,list,beat,advance,save}=setup(t);
  const id='aa',pin=id;
  save(list()[0],{shift:{days:[1],zone:'UTC',start:'09:00',end:'17:00'}});
  pool.create({agent:'main',pin,prompt:'执行'});
  assert.equal(pool.claim(id).job,null);
  advance(3600000);beat(id);
  const job=pool.claim(id).job;assert(job);
  save(list()[0],{state:'inactive'});
  pool.create({agent:'main',pin,prompt:'再来一项'});
  assert.equal(pool.claim(id).job,null);
  const finish={id,jobId:job.id,lease:job.lease,output:'工作成果',ok:true,usage:{total:320}};
  pool.finish(finish);pool.ledger.accounting.record(finish);
  const {identity}=list()[0];
  const work=pool.staff.work(master,{identity});
  assert.equal(work.items[0].excerpt,'工作成果');
  const review={identity,jobId:job.id,attempt:1,score:5,note:'按要求完成',revision:'initial'};
  pool.staff.handle(master,'rate',review,randomUUID());
  assert.throws(()=>pool.staff.handle(master,'rate',review,randomUUID()),/已更改/);
  const {stats}=list()[0];assert.equal(stats.tokens,320);assert.equal(stats.score,5);assert.equal(stats.done,1);
  save(list()[0],{state:'active'});assert(pool.claim(id).job);
});

test('batch staffing honors local grants, pins exact targets, serializes per Mac and verifies new roster before activation',t=>{
  const {pool,beat,list}=setup(t);
  const send=(verb,d,request=randomUUID())=>pool.staff.handle(master,verb,d,request);
  const mac=(id,agents=['main'],receipt,create=true)=>beat(id,agents,{
    delegation:{create,agents:false,slots:false,models:false,skills:false,upgrades:false,allowedAgents:agents,
      allowedSkills:[],removable:[],availableModels:[],allowedModels:[]}
  },receipt);
  const row={node:'',agent:'analysis',model:'',name:'数据顾问',duties:'调研',role:''};
  const spec={department:'market',rows:[row,{...row,agent:'design'},{...row,agent:'sales',node:'aa'}]};
  assert.throws(()=>send('preview',spec),/空闲受管/);
  mac('aa');mac('bb');
  const view=send('preview',spec);
  assert.deepEqual(view.plan.map(x=>x.node),['aa','bb','aa']);
  assert.throws(()=>send('provision',{spec,confirmed:true,revision:'stale'}),/分配结果/);
  const key=randomUUID(),body={spec,confirmed:true,revision:view.revision};
  const {id}=send('provision',body,key);
  assert(send('provision',body,key).duplicate);
  pool.staffing.tick();
  assert.equal(pool.sql("SELECT count(*) n FROM operations WHERE kind='agent.add'").get().n,2);
  const op=mac('aa').command;
  assert.equal(op.args.agent,'analysis');
  mac('aa',['main','analysis'],{id:op.id,ok:true});
  assert.equal(list().find(x=>x.agent==='analysis').status,'待核对创建结果');
  pool.staffing.tick();
  assert.equal(list().find(x=>x.agent==='analysis').name,'数据顾问');
  assert.equal(send('stop',{batch:id,confirmed:true}).stopped,1);
  const other=mac('bb').command;
  mac('bb',['main'],{id:other.id,ok:false});pool.staffing.tick();
  assert.deepEqual(send('options').plans.map(x=>x.state).sort(),['done','failed','stopped']);
  assert.equal(pool.sql('SELECT count(*) n FROM staff_profiles').get().n,1);
});

test('changing department after queuing but before delivery cancels the operation',t=>{
  const {pool,beat,fleet}=setup(t);
  const mac=()=>beat('aa',['main'],{delegation:{create:true,agents:false,slots:false,models:false,skills:false,upgrades:false,
    allowedAgents:['main'],allowedSkills:[],removable:[],availableModels:[],allowedModels:[]}});
  mac();
  const spec={department:'market',rows:[{node:'aa',agent:'analysis',model:'',name:'数据顾问',duties:'调研',role:''}]};
  const {revision}=pool.staffing.preview(spec);
  pool.staff.handle(master,'provision',{spec,confirmed:true,revision},randomUUID());
  pool.staffing.tick();
  fleet.settings('aa',{department:'finance'});
  assert(!mac().command);
  const [plan]=pool.staffing.options().plans;
  assert.equal(plan.state,'stopped');
  assert.equal(plan.operationState,'cancelled');
});
