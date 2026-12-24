import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {transfer} from '../lib/agent-transfer.mjs';

const token=()=>randomBytes(32).toString('base64url');
function lab(t){
  const now=Date.UTC(2027,0,5,0);
  const {pool:p,server,fleet}=createPoolServer({file:':memory:',workers:{east:token(),west:token()},admin:token(),clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  t.after(()=>server.close());
  function beat(id,added=false,receipt){
    const names=['main',...(added?['junior']:[])];
    return p.transaction(()=>fleet.heartbeat({id,receipt,instance:'qa',mock:false,slots:3,cpu:5,memory:20,running:[],tags:[],agents:names,
      machine:{fingerprint:(id==='west'?'a':'b').repeat(64),ready:true,checkedAt:now,managed:true,gateway:true,skills:[],
        agents:names.map(id=>({id,model:'work/one',name:'调研经理',skills:[]})),
        delegation:{create:true,models:false,skills:true,agents:false,slots:false,upgrades:false,
          allowedAgents:names,allowedModels:['work/one'],availableModels:['work/one'],allowedSkills:[],removable:[]}}}));
  }
  for(const id of ['east','west']){beat(id);fleet.settings(id,{department:'market'});}
  fleet.agentSettings('east','main',{paused:false,limit:2,roles:['lead']},master.id);
  const api=(op,d={})=>transfer(p,master,op,d);
  const employee=(node='east',id='main')=>p.staff.list(master).items.find(x=>x.key===node+'/'+id);
  function save(x,changes){
    const {version,...profile}=x.profile;
    p.staff.handle(master,'save',{identity:x.identity,revision:x.revision,roles:x.roles,profile:{...profile,...changes}},randomUUID());
  }
  save(employee(),{name:'调研经理',duties:'研究和复核',avatar:'chart'});
  save(employee('west'),{supervisor:employee().identity});
  const spec=(move=true,target='west')=>{
    const {revision,identity}=employee();
    return {source:'east',agent:'main',member:'junior',target,move,skills:false,staff:{name:'市场分析',identity,revision}};
  };
  function begin(s=spec()){
    const view=api('preview',s),request={spec:s,revision:view.revision,requestId:randomUUID()};
    const {id}=api('start',request);
    const command=beat(s.target).command;
    assert.equal(command.kind,'agent.add');
    beat(s.target,true,{id:command.id,ok:true});
    return {request,id,view,advance:(action='complete')=>api('advance',{id,action,operation:command.id})};
  }
  return {p,api,fleet,employee,save,spec,begin};
}
test('staff movement transfers profile, leadership and schedule but not historical work or duplicate charges',t=>{
  const {p,api,employee,save,begin}=lab(t);
  p.create({agent:'main',pin:'east',prompt:'研究事项'});
  const job=p.claim('east').job;
  p.finish({id:'east',jobId:job.id,lease:job.lease,ok:true,output:'样例结论'});
  const old=employee(),shift={zone:'Asia/Shanghai',days:[1,2,3,4,5],start:'09:00',end:'18:00'};
  save(old,{shift});
  assert.equal(employee().status,'非工作时间');
  const {advance,view,request}=begin();
  assert.equal(view.plan.profile.reports,1);
  assert.equal(api('start',request).duplicate,true);
  assert.throws(()=>api('start',{...request,spec:{...request.spec,staff:{...request.spec.staff,name:'替换'}}}),/请求号/);
  assert.equal(api('list').items[0].next,'complete');
  assert.ok(!p.nodes().find(n=>n.id==='west').agents.includes('junior'));
  assert.throws(()=>save(employee('west','junior'),{avatar:'book'}),/正在交接/);
  advance();
  const target=employee('west','junior');
  assert.equal(target.profile.name,'市场分析');
  assert.equal(target.profile.avatar,'chart');
  assert.equal(target.profile.duties,'研究和复核');
  assert.deepEqual(target.roles,['lead']);assert.deepEqual(target.profile.shift,shift);
  assert.equal(target.status,'非工作时间');assert.equal(employee().profile.state,'inactive');
  assert.equal(employee('west').profile.supervisor,target.identity);
  assert.equal(target.stats,null);
  assert.equal(employee().stats.done,1);
  assert.equal(p.staff.work(master,target).links[0].origin,old.identity);
  assert.throws(()=>advance(),/已.*变化/);
});
test('copy on the same device keeps both identities, original reports and leave state',t=>{
  const {p,employee,save,spec,begin}=lab(t);
  save(employee(),{state:'leave'});
  const {advance}=begin(spec(false,'east'));
  advance();
  const dst=employee('east','junior');
  assert.equal(dst.profile.state,'leave');
  assert.equal(employee().profile.state,'leave');
  assert.equal(employee('west').profile.supervisor,employee().identity);
  assert.notEqual(dst.identity,employee().identity);
  assert.ok(!p.nodes().find(n=>n.id==='east').agents.includes('junior'));
});
test('stale title or changed reporting graph blocks transfer, stop does not rewrite staff',t=>{
  const {api,employee,save,spec,begin}=lab(t);
  const stale=spec();
  save(employee(),{name:'变更姓名'});
  assert.throws(()=>api('preview',stale),/来源档案/);
  const {advance}=begin();
  save(employee('west'),{supervisor:''});
  assert.throws(()=>advance(),/汇报关系/);
  advance('stop');
  assert.equal(employee().profile.state,'active');
  assert.equal(employee('west','junior').profile.version,'initial');
  assert.equal(employee('west','junior').status,'已暂停');
});
test('target restrictions prevent partial profile writes and preserve origin on failure',t=>{
  const {p,api,employee,spec,begin,fleet}=lab(t);
  assert.throws(()=>transfer(p,{role:'operator'},'preview',spec()),/管理员/);
  assert.throws(()=>api('preview',spec(true,'east')),/不同的 Mac/);
  assert.throws(()=>api('preview',{...spec(),staff:{...spec().staff,roles:['extra']}}),/来源档案/);
  const {advance}=begin();
  fleet.settings('west',{department:'market',allowedAgents:['main']});
  assert.throws(()=>advance(),/目标被集群/);
  assert.equal(p.sql('SELECT count(*) n FROM staff_links').get().n,0);
  assert.equal(employee('west','junior').profile.version,'initial');
  assert.equal(employee().profile.state,'active');
  assert.equal(employee('west').profile.supervisor,employee().identity);
  assert.equal(api('list').items[0].stage,'creating');
});
