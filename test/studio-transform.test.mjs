import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {choose,plan,transform,variables} from '../lib/studio-plan.mjs';

const node=(i,type,from=[],opts={})=>({id:'n'+i,type,name:'步骤'+i,x:90*i,y:30,
  from:from.map(k=>typeof k==='number'?{id:'n'+k}:k),...opts});
const step=(i,mode,from=[],options={})=>node(i,'transform',from,{mode,...options});
const key=()=>randomBytes(32).toString('base64url');

function fixture(t){
  const {server,pool:p,fleet}=createPoolServer({file:':memory:',admin:key(),workers:{east:key(),west:key()},
    accountingEnv:{},recoveryEnv:{}});
  t.after(()=>server.close());
  for(const [id,marker] of [['east','a'],['west','b']]){
    fleet.heartbeat({id,instance:id,slots:3,agents:['main'],mock:false,running:[],tags:[],cpu:10,memory:15,
      machine:{managed:true,ready:true,gateway:true,hostname:id,fingerprint:marker.repeat(64),checkedAt:p.clock(),skills:[],
        agents:[{id:'main',name:'助理',skills:[]}]}});
    fleet.settings(id,{department:'研发'});
  }
  const studio=(op,d={})=>p.studio.handle(master,op,d,randomUUID());
  const save=nodes=>studio('save',{name:'文字处理',nodes});
  const run=(v,input,single='')=>{
    const {id}=studio('start',{version:v.id,input,single,confirmed:true});
    p.studio.tick();
    return studio('detail',{id});
  };
  const agent=id=>{
    const a=studio('list').choices.agent.find(c=>c.id===id+'/main');
    return {target:a.id,guard:a.guard};
  };
  return {p,studio,save,run,agent};
}

test('literal replacements and template expansion stay bounded',()=>{
  const replace=(data,value,replacement)=>transform({mode:'replace',value,replacement},data);
  assert.equal(replace('a.b.c','.','$&'),'a$&b$&c');
  assert.equal(replace(' x y ',' ',''),'xy');
  assert.equal(replace('aa去除aa','aa'),'去除');
  assert.equal(replace('.*.*','.*','{{data}}'),'{{data}}{{data}}');
  assert.equal(replace('a'.repeat(8000),'a','aa').length,16000);
  assert.throws(()=>replace('a'.repeat(16000),'a','b'.repeat(512)),/16000/);
  for(const bad of [{mode:'not-a-mode'},{mode:'replace',value:''},{mode:'replace',value:3},
    {mode:'replace',value:'x',replacement:'y'.repeat(513)},{mode:'replace',value:'x',replacement:'\0'},
    {mode:'replace',value:'x',replacement:4},{mode:'template',template:'{{n2}}'}])
    assert.throws(()=>plan([node(1,'transform',[],bad)]));
  assert.throws(()=>plan([node(1,'notify',[],{replacement:'invalid'})]));
  const n=step(1,'template',[],{template:'{{ input }}'.repeat(300)});
  assert.throws(()=>variables(plan([n])[0],{},'a'.repeat(16000)),/16000/);
  assert.equal(variables({...n,template:'{{ input }}'}, {},'a'.repeat(16000)).value.length,16000);
});

test('JSON paths select own keys and indices, preserve long IDs and do not evaluate expressions',()=>{
  const input='{"列表":[{"名称":"甲","编号":900719925474099312,"数据":[null,true,1.25,3e5]}],"空":null,"count":0}';
  const get=(value,data=input)=>transform({mode:'json',value},data);
  assert.equal(get('列表.0.名称'),'甲');
  assert.equal(get('列表.0.编号'),'900719925474099312');
  assert.equal(get('列表.0.数据'),'[null,true,1.25,3e5]');
  assert.equal(get('列表.0.数据.1'),'true');
  assert.equal(get('空'),'null');
  assert.equal(get('count'),'0');
  assert.equal(get('0.name','[{"name":"文件"}]'),'文件');
  assert.equal(get('a','{"a":{"id":900719925474099312}}'),'{"id":900719925474099312}');
  assert.equal(get('a','{"a":"{{input}}"}'),'{{input}}');
  for(const value of ['','.','a.','a..b','a[0]','a.\n',undefined])
    assert.throws(()=>plan([step(1,'json',[],{value})]),/JSON/);
  for(const path of ['列表.1','列表.00','列表.length','constructor','__proto__','空.id','count.rawJSON','列表.0.名称.length'])
    assert.throws(()=>get(path),/未找到/);
  assert.throws(()=>get('a','{"a":"\\u0000"}'),/编码/);
  assert.throws(()=>get('a','{"a":"\\ud800"}'),/编码/);
  assert.throws(()=>get('a','private fragments'),e=>e.status===400&&!e.message.includes('private'));
});

test('legacy and additional conditions choose both branches and check numeric equality boundaries',()=>{
  for(const [mode,value,yes,no] of [
    ['contains','甲','甲乙','乙'],['notContains','甲','乙','甲乙'],['equals','甲','甲','甲乙'],
    ['startsWith','甲','甲乙','乙甲'],['endsWith','乙','甲乙','乙甲'],['missing',undefined,'  ','0'],
    ['above','3','3.1','3'],['below','3','2.9','3'],['atLeast','3','3','2.9'],['atMost','3','3','3.1']
  ]){
    const [n]=plan([node(1,'condition',[],{mode,value})]);
    assert.equal(choose(n,yes),'yes',mode);
    assert.equal(choose(n,no),'no',mode);
    if(value==='3'){
      for(const bad of ['','NaN','Infinity','300元','1e999']){
        assert.throws(()=>plan([{...n,value:bad}]),/条件/);
        assert.throws(()=>choose(n,bad),/数字/);
      }
    }
  }
  for(const mode of ['notContains','startsWith','endsWith','unknown'])
    assert.throws(()=>plan([node(1,'condition',[],{mode,value:' '})]),/条件/);
});

test('studio transforms run without a Worker, support debug, and stop on invalid input',t=>{
  const {p,save,run}=fixture(t);
  const v=save([step(1,'json',[],{value:'items.0.name'}),step(2,'trim',[1]),
    step(3,'replace',[2],{value:'草稿',replacement:'正式'}),
    step(4,'template',[3],{template:'归档 {{ n3 }}'}),
    node(5,'condition',[4],{mode:'endsWith',value:'正式'}),
    node(6,'notify',[{id:'n5',when:'yes'}]),node(7,'approval',[{id:'n5',when:'no'}])]);
  const row=run(v,'{"items":[{"name":"  草稿 \\n"}]}');
  assert.equal(row.status,'done');
  assert.equal(row.states.n6.output,'归档 正式');
  assert.equal(row.states.n7.status,'skipped');
  assert.equal(run(v,' 草稿 ','n2').states.n2.output,'草稿');
  const invalid=run(v,'{"items":[]}');
  assert.equal(invalid.status,'failed');
  assert.match(invalid.states.n1.error,/JSON/);
  assert.equal(invalid.states.n2.status,'pending');
  assert.equal(p.sql('SELECT count(*) n FROM jobs').get().n,0);
  assert.equal(p.sql('SELECT count(*) n FROM studio_messages').get().n,1);
});

test('transform retains restricted knowledge sources and rechecks them on claim and detail',t=>{
  const {p,studio,save,run,agent}=fixture(t);
  const kb=(op,d)=>p.library.handle(master,op,d,randomUUID());
  const {base}=kb('save',{title:'制度',kind:'agent',bindings:['east/main']});
  const old=kb('write',{base,baseRevision:1,name:'住宿.md',body:'住宿报销需要发票'});
  const {id:target,guard}=studio('list').choices.knowledge[0];
  const flow=id=>save([node(1,'knowledge',[],{target,guard}),step(2,'replace',[1],{value:'发票',replacement:'票据'}),
    node(3,'agent',[2],agent(id))]);
  const denied=run(flow('west'),'住宿报销');
  assert.equal(denied.status,'failed');
  assert.match(denied.states.n3.error,/知识库授权/);
  const ok=run(flow('east'),'住宿报销');
  assert.match(ok.states.n2.output,/票据/);
  assert.equal(ok.states.n3.status,'job');
  assert.equal(ok.states.n2.sources[0].base,base);
  assert.equal(p.claim('west').job,null);
  kb('write',{base,baseRevision:1,doc:old.doc,revision:1,name:'住宿.md',body:'住宿报销更新'});
  assert.equal(p.claim('east').job,null);
  const redacted=studio('detail',{id:ok.id});
  assert.equal(redacted.redacted,true);
  assert.equal(redacted.states.n2.output,undefined);
});

test('internal marketplace runs the same plain-text transform and condition under employee grants',t=>{
  const {p,save,agent}=fixture(t);
  const flow=save([node(1,'agent',[],agent('east')),step(2,'json',[1],{value:'amount'}),
    node(3,'condition',[2],{mode:'atLeast',value:'2'}),
    step(4,'template',[{id:'n3',when:'yes'}],{template:'数量 {{data}}'}),
    node(5,'notify',[{id:'n3',when:'no'}])]);
  const market=(op,d,who=master)=>p.businessApps.handle(who,op,d,randomUUID());
  const spec={id:'',revision:0,config:{name:'文档',description:'统计数量',category:'研发',instructions:'计算',
    attachments:'optional',departments:['研发'],target:'canvas:'+flow.id,
    fields:[{label:'主题',type:'text',required:true,options:[]}]}};
  const app=market('publish',{...spec,confirmation:market('preview',spec).confirmation});
  p.access.issue({id:'reader',role:'employee',department:'研发',agents:['main'],roles:[]},master);
  const user=p.access.identity('reader');
  const {id}=market('launch',{...app,answers:['明细'],files:[],upload:null,confirmed:true},user);
  const {job}=p.claim('east');
  assert.ok(job);
  p.finish({id:'east',jobId:job.id,lease:job.lease,ok:true,output:'{"amount":2}'});
  p.businessApps.tick();
  assert.deepEqual(market('detail',{id},user).results,['数量 2']);
  const other=save([node(1,'agent',[],agent('east')),step(2,'trim',[1]),node(3,'file',[2],{
    mode:'save',filename:'输出.txt',space:p.drive.spaces(master)[0].id})]);
  assert.throws(()=>market('preview',{...spec,config:{...spec.config,target:'canvas:'+other.id}}),/节点类型/);
});
