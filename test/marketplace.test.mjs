import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {employeeScope} from '../lib/employee-scopes.mjs';
import {Automation} from '../lib/automation.mjs';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {quarantine} from '../lib/snapshot.mjs';
import {offboardingPreview} from '../lib/offboarding.mjs';

const base={name:'市场调研',description:'提交产品生成调研报告',target:'device:mini/main',category:'市场',instructions:'基于材料分析。',
  attachments:'optional',departments:['市场部'],fields:[{label:'产品',type:'text',required:true,options:[]}]};
const key=()=>randomBytes(32).toString('base64url');
function lab(t){
  let now=Date.now();
  const {server,pool:p,fleet}=createPoolServer({file:':memory:',clock:()=>now,admin:key(),workers:{mini:key(),other:key()},recoveryEnv:{},accountingEnv:{}});
  t.after(()=>server.close());
  const beat=(id='mini',fp='a')=>fleet.heartbeat({id,instance:id,slots:4,agents:['main'],mock:false,running:[],tags:[],cpu:22,memory:37,
    machine:{managed:true,ready:true,gateway:true,hostname:id,fingerprint:fp.repeat(64),checkedAt:now,skills:[],
      agents:[{id:'main',name:'分析师',skills:[]}]}});
  beat();beat('other','b');
  for(const id of ['mini','other'])fleet.settings(id,{department:'市场部'});
  const emp=(id,department='市场部',agents=['main'])=>{
    p.access.issue({id,role:'employee',department,agents,roles:[]},master);
    return p.access.identity(id);
  };
  const u=emp('alex'),m=p.businessApps;
  const api=(op,d={},who=master,k=randomUUID())=>m.handle(who,op,d,k);
  const publish=(changes={},id='',revision=0)=>{
    const d={id,revision,config:{...base,...changes}};
    return api('publish',{...d,confirmation:api('preview',d).confirmation});
  };
  const launch=(app,d={},k,who=u)=>api('launch',{...app,answers:['耳机'],files:[],upload:null,confirmed:true,...d},who,k);
  const detail=id=>api('detail',{id},u);
  const finish=(output='分析完成')=>{
    const {job}=p.claim('mini');assert.ok(job);
    p.finish({id:'mini',jobId:job.id,lease:job.lease,ok:true,output});m.tick();return job;
  };
  return {api,u,p,m,fleet,publish,launch,detail,finish,beat,emp,advance:x=>now+=x};
}
test('employee form, immutable version and idempotent launch, scoped inbox, same-name agent pin',t=>{
  const {api,u,p,publish,launch,detail,finish,emp}=lab(t);
  const a=publish(),k=randomUUID();
  assert.equal(api('list',{},emp('outsider','研发部')).items.length,0);
  assert.throws(()=>api('editor',{},u),/管理员/);
  assert.throws(()=>launch(a,{},k,emp('denied','市场部',['writer'])),/授权/);
  assert.equal(api('form',{id:a.id},u).form.instructions,undefined);
  api('star',{id:a.id,star:true},u);
  assert.equal(api('list',{},u).items[0].star,true);
  const r=launch(a,{},k);
  assert.deepEqual(launch(a,{},k),r);
  assert.throws(()=>launch(a,{answers:['平板']},k),/请求号/);
  assert.throws(()=>api('detail',{id:r.id},emp('peer')),/无权/);
  assert.ok(!p.claim('other').job);
  const b=publish({instructions:'新品分析'},a.id,1);
  assert.throws(()=>launch(a),/变化/);
  const job=finish();
  assert.match(job.prompt,/耳机/);
  assert.match(job.prompt,/基于材料/);
  assert.deepEqual(detail(r.id).results,['分析完成']);
  assert.ok(p.messages.handle(u,'list',{}).items.some(x=>x.route?.id===r.id));
  const c=api('restore',{id:a.id,revision:b.revision,version:1,confirmed:true});
  assert.equal(c.version,3);
  assert.equal(api('manage',{id:a.id}).config.instructions,base.instructions);
});
test('private uploads, rollback on failure, exact field types and user scope',t=>{
  const {api,u,p,publish,launch,detail,finish,emp}=lab(t);
  const a=publish({attachments:'required',fields:['date','number','select'].map(type=>({type,label:type,required:true,options:type==='select'?['报告','表格']:[]}))});
  const upload={name:'参考.txt',data:Buffer.from('资料内容').toString('base64')},answers=['2027-01-02','5','报告'];
  for(const bad of [['2027-02-29','4','报告'],[answers[0],'NaN','表格'],[answers[0],'4','非法']])
    assert.throws(()=>launch(a,{upload,answers:bad}));
  assert.throws(()=>launch(a,{answers}),/附件/);
  const r=launch(a,{upload,answers});
  const id=api('form',{id:a.id},u).items[0].id;
  assert.throws(()=>launch(a,{answers,files:[id]},undefined,emp('peer')));
  assert.deepEqual(detail(r.id).files,['参考.txt']);
  assert.match(finish().prompt,/资料内容/);
  assert.equal(detail(r.id).status,'done');
  assert.equal(p.sql('SELECT count(*) n FROM drive_versions').get().n,1);
});
test('draft, approval, canvas condition, timer and notification run with employee grant',t=>{
  const {api,u,p,m,publish,launch,detail,finish,advance}=lab(t);
  const node=(i,type,from,more={})=>({id:'n'+i,type,name:'节点'+i,x:i*50,y:70,from,...more});
  const agent=p.conversations.roster(master).find(x=>x.pin==='mini');
  const flow=p.studio.handle(master,'save',{name:'新品调研',nodes:[
    node(1,'agent',[],{target:agent.key,guard:agent.device}),node(2,'condition',[{id:'n1'}],{mode:'contains',value:'好'}),
    node(3,'approval',[{id:'n2',when:'yes'}]),node(4,'timer',[{id:'n3'}],{mode:'delay',value:'2'}),
    node(5,'notify',[{id:'n4'}]),node(6,'agent',[{id:'n2',when:'no'}],{target:agent.key,guard:agent.device})]},randomUUID());
  const config={...base,target:'canvas:'+flow.id};
  const d=api('draft',{id:'',revision:0,config});
  assert.equal(api('list',{},u).items.length,0);
  const a=publish(config,d.id,d.revision),r=launch(a);
  finish('很好');
  const state=detail(r.id);
  assert.equal(state.status,'approval');
  assert.equal(state.steps[2].review,undefined);
  const decision={id:r.id,revision:state.revision,step:'n3',accept:true};
  assert.throws(()=>api('decide',decision,u),/管理员/);
  assert.equal(api('history',{approval:true}).total,1);
  api('decide',decision);m.tick();
  assert.equal(detail(r.id).steps.find(x=>x.id==='n4').status,'timer');
  advance(2100);m.tick();
  assert.deepEqual(detail(r.id).results,['很好']);
  assert.equal(p.sql('SELECT owner FROM market_notes').get().owner,u.id);
});
test('workflow template with previous result, version pinned across template edits',t=>{
  const {m,p,u,publish,launch,finish,detail}=lab(t);
  const steps=['调研','复核'].map(prompt=>({agent:'main',prompt}));
  const template=m.templates.write(master,null,false,{name:'调研',steps});
  const a=publish({target:'template:'+template.id});
  m.templates.write(master,template.id,true,{revision:1});
  const r=launch(a);
  finish('调研结论');
  const job=finish('复核完毕');
  assert.match(job.prompt,/调研结论/);
  assert.deepEqual(detail(r.id).results,['复核完毕']);
  assert.equal(p.sql('SELECT owner FROM grants WHERE job=?').get(job.id).owner,'user:'+u.id);
});
test('withdraw, stop, device change and recovery never dispatch stale work',t=>{
  const {api,m,p,u,publish,launch,detail,beat}=lab(t);
  const a=publish(),r=launch(a);
  assert.ok(offboardingPreview(p,u.id).impact.market);
  api('stop',{id:r.id,revision:detail(r.id).revision},u);
  assert.ok(!p.claim('mini').job);
  const r2=launch(a);
  api('withdraw',{id:a.id,revision:a.revision});
  assert.equal(detail(r2.id).status,'stopped');
  const b=publish({},a.id,2),r3=launch(b);
  const swap=fp=>p.sql("UPDATE inventory SET fingerprint=?,machine=json_set(machine,'$.fingerprint',?) WHERE node='mini'").run(fp.repeat(64),fp.repeat(64));
  swap('c');
  assert.ok(!p.claim('mini').job);m.tick();
  assert.equal(detail(r3.id).status,'failed');
  swap('a');beat();
  const r4=launch(b);
  quarantine(p.db);
  assert.equal(m.run(r4.id).status,'stopped');
  assert.equal(api('list').items.length,0);
});
test('employee role permission revoked after launch cancels queued work, missing department fails closed',t=>{
  const {p,api,fleet,publish,launch,m,detail}=lab(t);
  assert.throws(()=>publish({departments:['未创建']}),/可见部门/);
  fleet.agentSettings('mini','main',{paused:false,limit:4,roles:['marketing']},master.id);
  p.access.issue({id:'research',role:'employee',department:'市场部',agents:[],roles:['marketing']},master);
  const user=p.access.identity('research');
  const a=publish({target:'role:marketing'}),r=launch(a,{},randomUUID(),user);
  assert.equal(api('detail',{id:r.id},user).steps[0].status,'job');
  const body={revision:user.revision,agents:['main'],roles:[]};
  const {confirmation}=employeeScope(p.access,master,user.id,body,true);
  employeeScope(p.access,master,user.id,{...body,confirmation},false);
  assert.ok(!p.claim('mini').job);m.tick();
  assert.equal(m.run(r.id).status,'failed');
  assert.throws(()=>detail(r.id),/无权/);
});
test('migration refreshes legacy automation trigger exactly once, no extra event on task completion',t=>{
  const {p,publish,launch,finish}=lab(t);
  const sql=p.sql("SELECT sql FROM sqlite_schema WHERE name='automation_job'").get().sql;
  p.db.exec('DROP TRIGGER automation_job;'+sql.replace(/AND NOT EXISTS\(SELECT 1 FROM market_jobs WHERE jobId=NEW.id\)/,''));
  new Automation(p);
  assert.equal(p.sql("SELECT sql FROM sqlite_schema WHERE name='automation_job'").get().sql,sql);
  const v=p.studio.handle(master,'save',{name:'任务通知',nodes:[{id:'n1',type:'notify',name:'通知',x:10,y:10,from:[]}]},randomUUID());
  const draft={id:'',revision:0,config:{name:'仅普通任务',kind:'job.succeeded',source:'agent:main',threshold:0,hold:0,
    calendar:null,limit:5,cooldown:0,version:v.id,body:'任务已完成'}};
  const {confirmation}=p.automation.handle(master,'preview',draft);
  p.automation.handle(master,'save',{...draft,confirmation,enable:true},randomUUID());
  launch(publish(),{},randomUUID(),master);finish();
  assert.equal(p.sql('SELECT count(*) n FROM automation_events').get().n,0);
});
test('parallel workflow gate requires a fresh administrator decision and passes both outputs to final summary',t=>{
  const {m,api,publish,launch,finish,detail}=lab(t);
  const steps=['调研','分析','复核','汇总'].map((prompt,i)=>({agent:'main',prompt,...(i===1?{approval:true}:i===2?{parallel:true}:{})}));
  const template=m.templates.write(master,null,false,{name:'分工',steps});
  const a=publish({target:'template:'+template.id}),r=launch(a);
  finish('调研结果');
  const state=detail(r.id);assert.equal(state.status,'approval');
  const decide={id:r.id,revision:state.revision,step:'n2',accept:true};
  api('decide',decide);m.tick();
  assert.throws(()=>api('decide',decide),/变化/);
  finish('分析意见');finish('复核意见');
  const job=finish('最终报告');
  assert.match(job.prompt,/分析意见/);assert.match(job.prompt,/复核意见/);
  assert.deepEqual(detail(r.id).results,['最终报告']);
});
test('after-hours jobs remain queued, start on the authorized shift and cannot bypass a denied roster',t=>{
  const {p,publish,launch,detail,finish,m}=lab(t);
  const a=publish();
  const shift=on=>{
    const item=p.staff.list(master).items.find(x=>x.key==='mini/main');
    const {version,...profile}=item.profile;
    p.staff.handle(master,'save',{identity:item.identity,revision:item.revision,roles:[],
      profile:{...profile,shift:on?null:{zone:'UTC',days:[1,2,3,4,5,6,7],
        start:new Date(p.clock()+120000).toISOString().slice(11,16),end:new Date(p.clock()+300000).toISOString().slice(11,16)}}},randomUUID());
  };
  shift(false);
  const r=launch(a);
  assert.ok(!p.claim('mini').job);m.tick();
  assert.equal(detail(r.id).status,'active');
  shift(true);finish();assert.equal(detail(r.id).status,'done');
  shift(false);
  p.fleet.settings('mini',{department:'市场部',allowedAgents:[]});
  assert.throws(()=>launch(a),/授权范围/);
});
