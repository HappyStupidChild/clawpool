import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {plan} from '../lib/studio-plan.mjs';

const key=()=>randomBytes(32).toString('base64url');
const node=(id,type,from=[],fields={})=>({id,type,from,name:id,x:40,y:20,...fields});
const bends=[{x:0,y:5000},{x:5000,y:0},...Array.from({length:6},(_,i)=>({x:i*150,y:120}))];
const config=file=>({file,admin:key(),workers:{east:key(),west:key()},accountingEnv:{},recoveryEnv:{}});
const studio=(p,op,data={},request=randomUUID())=>p.studio.handle(master,op,data,request);
const graph=edge=>[node('n1','approval'),node('n2','notify',[edge],{template:'通过 {{n1}}'})];
const start=(p,v,input)=>studio(p,'start',{version:v.id,input,confirmed:true}).id;

test('bend point validation leaves normal edge, node, duplicate and branch checks in force',()=>{
  for(const points of [[],bends])assert.deepEqual(plan(graph({id:'n1',points}))[1].from[0].points,points);
  for(const points of [null,false,{},'1,2',[null],[[5,8]],new Array(2),[{x:1}],[{y:1}],
    [{x:1,y:1,target:'n3'}],[{x:'2',y:3}],[{x:0,y:0.5}],[{x:-1,y:7}],[{x:1,y:5001}],
    [{x:NaN,y:0}],[{x:2,y:Infinity}],bends.concat(bends[0])])
    assert.throws(()=>plan(graph({id:'n1',points})),/拐点/);
  for(const edge of [{id:'n1',points:bends,when:'yes'},{id:'n1',points:[],foo:true},{id:'n9',points:[]}]){
    assert.throws(()=>plan(graph(edge)),/分支/);
  }
  const [first,second]=graph({id:'n1',points:bends});
  assert.throws(()=>plan([{...first,x:4001},second]),/画布位置/);
  assert.throws(()=>plan([first,{...second,from:second.from.concat({id:'n1'})}]),/连线/);
  assert.throws(()=>plan([{...first,type:'condition',mode:'missing'},second]),/分支/);
  assert.throws(()=>plan([{...first,from:[{id:'n2',points:[]}]},second]),/循环/);
});

test('saved routes survive reopen and active run recovery without changing old or later versions',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'studio-edges-'));
  const opts=config(join(dir,'fixture.db'));
  let instance=createPoolServer(opts);
  const close=()=>new Promise(resolve=>instance.server.close(resolve));
  t.after(async()=>{await close();rmSync(dir,{recursive:true,force:true});});
  const first=instance.pool;
  const old=studio(first,'save',{name:'原清单',nodes:graph({id:'n1'})});
  const change={base:old.id,name:'重新布线',nodes:graph({id:'n1',points:bends})};
  const request=randomUUID(),drawn=studio(first,'save',change,request);
  const id=start(first,drawn,'材料');
  first.studio.tick();
  const {revision}=studio(first,'detail',{id});
  const cleared=studio(first,'save',{base:drawn.id,name:'自动布线',nodes:graph({id:'n1',points:[]})});
  await close();
  instance=createPoolServer(opts);
  const p=instance.pool;
  assert.deepEqual(studio(p,'save',change,request),drawn);
  assert.throws(()=>studio(p,'save',{...change,nodes:graph({id:'n1'})},request),/请求/);
  for(const [v,edge] of [[old,{id:'n1'}],[drawn,{id:'n1',points:bends}],[cleared,{id:'n1',points:[]}]])
    assert.deepEqual(studio(p,'version',{id:v.id}).nodes,graph(edge));
  assert.deepEqual(studio(p,'detail',{id}).nodes,change.nodes);
  studio(p,'approve',{id,step:'n1',revision,accept:true});
  p.studio.tick();
  const result=studio(p,'detail',{id});
  assert.equal(result.status,'done');
  assert.equal(result.states.n2.output,'通过 材料');
  assert.equal(studio(p,'list').inbox.length,1);
});

function lab(t){
  const {server,pool:p,fleet}=createPoolServer(config(':memory:'));
  t.after(()=>server.close());
  for(const [id,marker] of [['east','a'],['west','b']]){
    fleet.heartbeat({id,instance:id,slots:2,agents:['main'],mock:false,running:[],tags:[],cpu:10,memory:15,
      machine:{managed:true,ready:true,gateway:true,hostname:id,fingerprint:marker.repeat(64),checkedAt:p.clock(),skills:[],
        agents:[{id:'main',name:'分析',skills:[]}]}});
    fleet.settings(id,{department:'研发'});
  }
  const agent=pin=>{
    const target=studio(p,'list').choices.agent.find(a=>a.id===pin+'/main');
    return {target:target.id,guard:target.guard};
  };
  const nodes=[
    node('n1','condition',[],{mode:'contains',value:'分发'}),
    node('n2','agent',[{id:'n1',when:'yes',points:bends}],agent('east')),
    node('n3','agent',[{id:'n1',when:'no',points:[]}],agent('west')),
    node('n4','join',[{id:'n3',points:bends},{id:'n2'}])];
  return {p,nodes,version:studio(p,'save',{name:'分发',nodes})};
}

test('visual bends never reroute same-name agents or change the payload, branch and join',t=>{
  const {p,nodes,version}=lab(t);
  const original=structuredClone(nodes);
  for(const n of original)for(const edge of n.from)delete edge.points;
  const plain=studio(p,'save',{name:'未布线',nodes:original});
  for(const v of [plain,version])for(const [input,pin,other] of [['分发','east','west'],['汇总','west','east']]){
    const id=start(p,v,input);
    p.studio.tick();
    assert.equal(p.claim(other).job,null);
    const {job}=p.claim(pin);
    assert.equal(job.prompt,input);
    p.finish({id:pin,jobId:job.id,lease:job.lease,ok:true,output:pin+' 完成'});
    p.studio.tick();
    const r=studio(p,'detail',{id});
    assert.equal(r.status,'done');
    assert.equal(r.states.n4.output,pin+' 完成');
    assert.equal(r.states[pin==='east'?'n3':'n2'].status,'skipped');
  }
});

test('internal marketplace can preview, publish, restore and run a canvas with bends',t=>{
  const {p,version}=lab(t);
  const market=(op,data,u=master)=>p.businessApps.handle(u,op,data,randomUUID());
  const config={name:'分流',description:'根据材料分流',category:'研发',instructions:'分析',
    target:'canvas:'+version.id,attachments:'optional',departments:['研发'],
    fields:[{label:'主题',type:'text',required:true,options:[]}]};
  const publish=spec=>market('publish',{...spec,confirmation:market('preview',spec).confirmation});
  const one=publish({id:'',revision:0,config});
  const two=publish({id:one.id,revision:one.revision,config:{...config,target:'device:west/main'}});
  const restored=market('restore',{id:one.id,revision:two.revision,version:one.version,confirmed:true});
  assert.deepEqual(p.businessApps.version(one.id,restored.version).graph[1].from[0].points,bends);
  p.access.issue({id:'user',role:'employee',department:'研发',agents:['main'],roles:[]},master);
  const u=p.access.identity('user');
  const {id}=market('launch',{...restored,answers:['分发'],files:[],upload:null,confirmed:true},u);
  assert.equal(p.claim('west').job,null);
  const {job}=p.claim('east');
  assert.match(job.prompt,/分发/);
  assert.doesNotMatch(job.prompt,/points|5000/);
  p.finish({id:'east',jobId:job.id,lease:job.lease,ok:true,output:'完成'});
  p.businessApps.tick();
  assert.deepEqual(market('detail',{id},u).results,['完成']);
});
