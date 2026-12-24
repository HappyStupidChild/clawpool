import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {once} from 'node:events';
import {offboardingPreview,offboard} from '../lib/offboarding.mjs';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {endpoints,plan} from '../lib/studio-plan.mjs';

const token=()=>randomBytes(32).toString('base64url');
const node=(id,type,from=[],opts={})=>({id:'n'+id,type,name:type,x:30,y:30,
  from:from.map(i=>typeof i==='number'?{id:'n'+i}:i),...opts});
const choice=x=>({guard:x.guard,target:x.id});
const listen=async(t,s)=>{
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
  t.after(()=>s.close());
  return 'http://127.0.0.1:'+s.address().port;
};
function lab(t){
  const admin=token(),workers={left:token(),right:token()};
  let now=Date.now();
  const {server,pool:p,fleet}=createPoolServer({file:':memory:',admin,workers,accountingEnv:{},recoveryEnv:{},clock:()=>now});
  t.after(()=>{if(!server.listening&&p.db.isOpen)server.close();});
  const beat=(id,f=id==='left'?'a':'b')=>p.transaction(()=>fleet.heartbeat({
    id,instance:'qa',mock:false,cpu:8,memory:15,slots:3,agents:['main'],tags:[],running:[],chatProtocol:1,
    machine:{fingerprint:f.repeat(64),hostname:id,agents:[{id:'main',name:'调研',skills:[{name:'browser',enabled:true,eligible:true}]}],
      checkedAt:now,skills:[],ready:true,gateway:true,managed:true}
  }));
  beat('left');beat('right');
  const a=p.studio,api=(op,d={},u=master,key=randomUUID())=>a.handle(u,op,d,key);
  const save=(nodes,base)=>api('save',{nodes,name:'测试',base});
  const start=(v,input='input',single='')=>api('start',{version:v.id,input,single,confirmed:true}).id;
  const tick=(id,dt=0)=>{now+=dt;a.tick();return api('detail',{id});};
  const agent=pin=>choice(api('list').choices.agent.find(a=>a.id===pin+'/main'));
  return {p,a,api,save,start,tick,beat,agent,workers,admin,server};
}
test('plan refuses cycles, hidden variables, duplicate edges and unsafe destinations',()=>{
  assert.throws(()=>plan([node(1,'notify',[2]),node(2,'notify',[1])]),/循环/);
  assert.throws(()=>plan([node(1,'notify',[],{template:'{{n7}}'})]),/上游/);
  assert.throws(()=>plan([node(1,'notify',[2,2]),node(2,'notify')]),/连线/);
  assert.throws(()=>plan([node(1,'parallel')]),/并行/);
  assert.throws(()=>plan([node(1,'condition',[],{mode:'equals',value:'x'}),node(2,'notify',[1])]),/分支/);
  for(const url of ['file:///local','http://public.example','https://a.test/?secret=1','https://a:b@a.test'])
    assert.throws(()=>endpoints(JSON.stringify([{id:'a',name:'接口',url}])),/接口/);
});
test('immutable version, deduplicated start, branch join, approvals, delayed notifications and single-step debug',t=>{
  const {a,p,api,save,tick,start}=lab(t);
  const nodes=[node(1,'condition',[],{mode:'contains',value:'a'}),
    node(2,'approval',[{id:'n1',when:'yes'}],{template:'确认 {{n1}}'}),
    node(3,'notify',[{id:'n1',when:'no'}]),node(4,'join',[2,3]),node(5,'timer',[4],{mode:'delay',value:'60'}),node(6,'notify',[5])];
  const v=save(nodes),v2=save(nodes,v.id);
  assert.equal(v2.version,2);assert.throws(()=>save(nodes,v.id),/变化/);
  assert.equal(api('version',{id:v.id}).history.length,2);
  const key=randomUUID(),d={version:v.id,input:'abc',confirmed:true},r=api('start',d,master,key);
  assert.equal(api('start',d,master,key).id,r.id);
  assert.throws(()=>api('start',{...d,input:'other'},master,key),/重复/);
  const row=tick(r.id);assert.equal(row.states.n2.status,'approval');assert.equal(row.states.n3.status,'skipped');
  const req={id:r.id,revision:row.revision,step:'n2',accept:true};
  api('approve',req);assert.throws(()=>api('approve',req),/变化/);
  assert.equal(tick(r.id).states.n5.status,'timer');
  assert.equal(tick(r.id,60001).states.n6.output,'确认 abc');
  const msg=api('list').inbox[0];api('seen',msg);assert.equal(api('list').inbox[0].seen,1);
  const single=start(v2,'only','n6');assert.equal(tick(single).states.n6.output,'only');
  const other=start(v,'xx');assert.equal(tick(other).states.n2.status,'skipped');
  const ops=p.access.issue({id:'ops',role:'operator'},master);
  assert.throws(()=>api('detail',r,p.access.identity('ops')),/无权/);
  assert.ok(ops);assert.equal(a.row(r.id).version,1);
});
test('parallel pinned agents claim real jobs and join in wire order, stale machines cannot collect inputs',t=>{
  const {p,save,start,tick,agent,beat,api}=lab(t);
  const v=save([node(1,'parallel'),node(2,'agent',[1],agent('left')),node(3,'agent',[1],agent('right')),node(4,'join',[2,3])]);
  const id=start(v,'insight'),r=tick(id);
  assert.equal(r.states.n3.status,'job');
  for(const pin of ['right','left']){
    const j=p.claim(pin).job;
    assert.equal(j.prompt,'insight');
    p.finish({id:pin,jobId:j.id,lease:j.lease,ok:true,output:pin});
  }
  assert.equal(tick(id).states.n4.output,'left\n\nright');
  const next=start(v);tick(next);assert.throws(()=>beat('left','c'),/指纹/);
  p.sql("UPDATE inventory SET department='研发' WHERE node='left'").run();
  assert.equal(p.claim('left').job,null);assert.equal(tick(next).status,'failed');
  api('stop',{id:next,revision:p.studio.row(next).revision});
  assert.equal(p.claim('right').job,null);
});
test('knowledge lineage fences restricted recipients and revoked documents through approvals and queued jobs',t=>{
  const {p,api,agent,save,start,tick}=lab(t);
  const kb=(op,d)=>p.library.handle(master,op,d,randomUUID());
  const {base}=kb('save',{title:'资料',kind:'agent',bindings:['left/main']});
  const old=kb('write',{base,baseRevision:1,name:'住宿.md',body:'住宿报销需发票'});
  const source=node(1,'knowledge',[],choice(api('list').choices.knowledge[0]));
  const v=save([source,node(2,'agent',[1],agent('right'))]);
  assert.equal(tick(start(v,'住宿报销')).status,'failed');
  const id=start(save([source,node(2,'agent',[1],agent('left'))]),'住宿报销');
  const row=tick(id);
  assert.match(row.states.n1.output,/发票/);
  assert.doesNotMatch(p.sql('SELECT prompt FROM jobs WHERE id=?').get(row.states.n2.job).prompt,/发票/);
  kb('write',{base,baseRevision:1,doc:old.doc,revision:1,name:'住宿.md',body:'住宿报销新规定'});
  assert.equal(p.claim('left').job,null);
  assert.ok(tick(id).redacted);
});
test('file reads, binary transfer, save with run suffix, collision rollback and retry',t=>{
  const {p,api,save,start,tick}=lab(t),space=p.drive.spaces(master)[0].id;
  const file=p.drive.create(master,{space,name:'文档.md'},'file',Buffer.from('文档'));
  const src=choice(api('list').choices.file[0]);
  const v=save([node(1,'file',[],{mode:'read',...src}),
    node(2,'file',[1],{mode:'save',space,filename:'结果-{{run}}.txt',template:'分析 {{data}}'}),
    node(3,'file',[2],{mode:'copy',space,filename:'备份.md',...src})]);
  const id=start(v),r=tick(id);
  assert.equal(r.status,'done');
  const read=id=>Buffer.from(p.drive.version(master,id,true).data,'base64').toString();
  assert.equal(read(r.states.n2.file),'分析 文档');assert.equal(read(r.states.n3.file),read(file.version));
  const next=start(v),old=tick(next);assert.equal(old.status,'failed');
  p.drive.change(master,'trash',{id:p.drive.version(master,r.states.n3.file).item,revision:2});
  api('retry',{id:next,step:'n3',revision:old.revision,confirmed:true});
  const result=tick(next);
  assert.equal(result.status,'done');assert.equal(result.states.n2.file,old.states.n2.file);
});
test('subflows and batch map lock revision, limit depth and propagate cancellation',t=>{
  const {api,save,start,tick,a}=lab(t);
  const v=save([node(1,'notify',[],{template:'[{{data}}]'})]);
  const target=choice(api('list').choices.subflow[0]);
  const loop=save([node(1,'loop',[],target),node(2,'subflow',[1],target)]);
  assert.throws(()=>save([node(1,'loop',[],{target:loop.id,guard:loop.flow})]),/循环/);
  save([node(1,'approval')],v.id);
  const id=start(loop,'a\nb');
  for(let i=0;i<5;i++)tick(id);
  assert.equal(a.row(id).states.n2.output,'[[a]\n\n[b]]');
  assert.equal(tick(start(loop,'a\n'.repeat(11))).status,'failed');
  const other=start(loop,'a\nb'),row=tick(other);
  api('stop',{id:other,revision:row.revision});
  assert.ok(row.states.n1.children.every(id=>a.row(id).status==='stopped'));
});
test('HTTP and compatible model use fixed destinations, authenticated model call limits and no replay on a lost receipt',async t=>{
  const {a,p,api,save,start,tick}=lab(t),requests=[];
  const url=await listen(t,createServer(async(req,res)=>{
    const chunks=[];for await(const b of req)chunks.push(b);
    requests.push({path:req.url,key:req.headers['idempotency-key'],value:JSON.parse(Buffer.concat(chunks))});
    res.end(req.url==='/hook'?'sent':JSON.stringify({choices:[{message:{content:'summary'}}],
      usage:{total_tokens:15,prompt_tokens:10,completion_tokens:5}}));
  }));
  a.endpoints=endpoints(JSON.stringify([{id:'push',name:'test',url:url+'/hook'}]));
  p.modelCenter.save(master,{label:'隔离服务',provider:'local',base:url+'/v1',devices:[],enabled:true,models:['unit']});
  p.modelLimits.change(master,{type:'user',subject:'admin',runs:1,tokens:null,usd:null,revision:'initial'});
  const {model,http}=api('list').choices;
  const v=save([node(1,'model',[],choice(model[0])),node(2,'http',[1],choice(http[0]))]);
  const id=start(v);
  for(let i=0;i<50&&tick(id).status==='active';i++)await delay(10);
  assert.equal(a.row(id).status,'done');assert.equal(requests[1].value.input,'summary');
  assert.equal(requests[1].key,requests[1].value.requestId);
  assert.equal(p.modelLimits.view().items[0].used.tokens,15);
  assert.equal(p.modelCenter.view().usage[0].calls,1);
  assert.equal(tick(start(v)).status,'failed');
  const run=start(v,'manual','n2');
  p.transaction(()=>a.advance(run,'n2'));
  assert.equal(tick(run).status,'failed');assert.equal(requests.length,2);
  const old=a.row(run);
  api('retry',{id:run,revision:old.revision,step:'n2',confirmed:true});tick(run);
  for(let i=0;i<50&&a.inflight.size;i++)await delay(10);
  assert.equal(requests[2].key,old.states.n2.request);
  assert.equal(a.row(run).status,'done');
});
test('browser requires an authorized skill, desktop lease and tool evidence via Worker HTTP',async t=>{
  const {server,admin,workers,api,save,start,tick}=lab(t),url=await listen(t,server);
  const invoke=async(verb,body,user=workers.left)=>{
    const r=await fetch(url+'/api/'+verb,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+user},body:JSON.stringify(body)});
    const result=await r.json();assert.equal(r.status,200,JSON.stringify(result).slice(0,160));return result;
  };
  const {choices}=await invoke('studio/list',{},admin);
  const target=choices.browser.find(x=>x.id==='left/main/browser');
  const v=save([node(1,'browser',[],choice(target))]);
  for(const tools of [['read'],['browser']]){
    const id=start(v);tick(id);
    const {job}=await invoke('worker/claim',{id:'left',instance:'qa',chatProtocol:1});
    assert.equal(job.skill,'browser');assert.ok(job.chat.session);
    await invoke('worker/finish',{id:'left',instance:'qa',lease:job.lease,jobId:job.id,ok:true,output:'done',tools});
    assert.equal(tick(id).status,tools[0]==='browser'?'done':'failed');
  }
  assert.equal(api('list').runs.length,2);
});
test('offboarding counts waiting approvals, cancels the whole family and preserves history',t=>{
  const {p,a,api}=lab(t);
  p.access.issue({id:'author',role:'operator'},master);
  const ops=p.access.identity('author');
  const v=api('save',{name:'审批',nodes:[node(1,'approval')]},ops);
  const parent=api('save',{name:'分派',nodes:[node(1,'subflow',[],{target:v.id,guard:v.flow})]},ops);
  const {id}=api('start',{version:parent.id,input:'正文',confirmed:true},ops);
  a.tick();a.tick();
  assert.equal(offboardingPreview(p,'author').impact.workflows,1);
  const child=a.row(id).states.n1.children[0];
  assert.equal(a.row(child).states.n1.status,'approval');
  offboard(p,'author');
  assert.equal(a.row(child).status,'stopped');assert.equal(a.row(id).status,'stopped');
  assert.equal(offboardingPreview(p,'author').impact.workflows,0);
});
test('SQLite restart resumes an approval exactly once and retains the immutable execution version',async t=>{
  const dir=mkdtempSync(join(import.meta.dirname,'../.local/tmp/studio-restart-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const cfg={file:join(dir,'studio.db'),admin:token(),workers:{left:token()},accountingEnv:{},recoveryEnv:{}};
  let instance;
  async function reopen(){
    if(instance)await new Promise(resolve=>instance.server.close(resolve));
    instance=createPoolServer(cfg);
    instance.server.listen(0,'127.0.0.1');await once(instance.server,'listening');
    return instance.pool.studio;
  }
  try{
    const a=await reopen();
    const v=a.handle(master,'save',{name:'校验',nodes:[node(1,'approval'),node(2,'notify',[1])]},randomUUID());
    const {id}=a.handle(master,'start',{version:v.id,input:'正文',confirmed:true},randomUUID());
    a.tick();const revision=a.row(id).revision;
    const b=await reopen();b.tick();assert.equal(b.row(id).revision,revision);
    b.handle(master,'approve',{id,step:'n1',revision,accept:true},randomUUID());b.tick();
    const c=await reopen();c.tick();assert.equal(c.row(id).status,'done');
    assert.equal(c.list(master,{}).inbox.length,1);
  }finally{if(instance?.server.listening)await new Promise(resolve=>instance.server.close(resolve));}
});
