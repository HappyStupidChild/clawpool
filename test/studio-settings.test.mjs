import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {plan} from '../lib/studio-plan.mjs';

const node=(i,type,from=[],opts={})=>({id:'n'+i,type,name:'步骤'+i,x:90*i,y:30,
  from:from.map(k=>typeof k==='number'?{id:'n'+k}:k),...opts});
const step=(i,mode,from=[],options={})=>node(i,'transform',from,{mode,...options});
const key=()=>randomBytes(32).toString('base64url');

function fixture(t){
  const {server,pool:p,fleet}=createPoolServer({file:':memory:',admin:key(),workers:{east:key(),west:key()},
    accountingEnv:{},recoveryEnv:{}});
  t.after(()=>server.close());
  for(const [id,marker] of [['east','a'],['west','b']]){
    fleet.heartbeat({id,instance:id,chatProtocol:1,slots:3,agents:['main'],mock:false,running:[],tags:[],cpu:10,memory:15,
      machine:{managed:true,ready:true,gateway:true,hostname:id,fingerprint:marker.repeat(64),checkedAt:p.clock(),skills:[],
        agents:[{id:'main',name:'助理',skills:[{name:'browser',enabled:true,eligible:true}]}]}});
    fleet.settings(id,{department:'研发'});
  }
  const studio=(op,d={})=>p.studio.handle(master,op,d,randomUUID());
  const save=nodes=>studio('save',{name:'节点配置',nodes});
  const run=(v,input,single='')=>{
    const {id}=studio('start',{version:v.id,input,single,confirmed:true});
    p.studio.tick();
    return studio('detail',{id});
  };
  const target=type=>{
    const {id,guard}=studio('list').choices[type][0];
    return {target:id,guard};
  };
  return {p,studio,save,run,target};
}

test('node settings are typed, restricted to the right nodes and bounded before saving',()=>{
  for(const [type,key,min,max] of [['knowledge','topK',1,5],['loop','limit',1,10],
    ...['agent','browser'].flatMap(type=>[[type,'priority',0,9],[type,'timeoutSec',30,3600]])]){
    for(const v of [min,max])assert.equal(plan([node(1,type,[],{[key]:v})])[0][key],v);
    for(const v of [min-1,max+1,null,false,String(min),min+.2,NaN,Infinity])
      assert.throws(()=>plan([node(1,type,[],{[key]:v})]),/步骤1/);
    assert.throws(()=>plan([node(1,'notify',[],{[key]:min})]),/步骤1/);
  }
  for(const [type,key,max] of [['loop','separator',80],['join','separator',80],['model','system',4000]]){
    const candidate=v=>[node(1,'notify'),node(2,'notify'),node(3,type,[1,2],{[key]:v})];
    for(const v of ['', '\n'.repeat(max)])assert.equal(plan(candidate(v))[2][key],v);
    for(const v of [null,{},0,[],false,'x'.repeat(max+1),'\0','\ud800'])
      assert.throws(()=>plan(candidate(v)),/步骤3/);
    assert.throws(()=>plan([node(1,'notify',[],{[key]:'x'})]),/步骤1/);
  }
});

test('draft check uses save-time validation without a receipt, mutation, dispatch or outbound request',t=>{
  const {p,save,target}=fixture(t);
  const agent=target('agent');
  const check=(nodes,name='派单')=>p.studio.handle(master,'check',{nodes,name});
  const valid=[node(1,'agent',[],agent),node(2,'browser',[1],target('browser')),node(3,'notify',[2])];
  const changes=()=>p.sql('SELECT total_changes() n').get().n,initial=changes();
  assert.deepEqual(check(valid),{ok:true});
  assert.throws(()=>check(valid,' '),/流程名称/);
  assert.throws(()=>check([node(1,'notify',[1])]),/步骤1/);
  assert.throws(()=>check([node(1,'agent',[],{...agent,priority:-1})]),/步骤1.*优先级/);
  const stale=[valid[0],node(2,'agent',[1],{...agent,guard:'old'})];
  assert.throws(()=>check(stale),{status:409,message:/步骤2.*重新选择/});
  assert.equal(changes(),initial);
  assert.throws(()=>save(stale),{status:409,message:/步骤2.*重新选择/});
  assert.equal(p.sql('SELECT count(*) n FROM studio_versions').get().n,0);
  assert.equal(p.sql('SELECT count(*) n FROM jobs').get().n,0);
});

test('a child with a withdrawn resource blocks check, save and launch before an earlier parent node can run',t=>{
  const {p,studio,save,run}=fixture(t),space=p.drive.spaces(master)[0].id;
  const file=p.drive.create(master,{space,name:'child.txt'},'file',Buffer.from('value'));
  const child=save([node(1,'file',[],{name:'子流程文件',mode:'read',target:file.version,guard:file.id})]);
  const groups=['loop','subflow'].map(type=>{
    const nodes=[node(1,'notify'),node(2,type,[1],{name:'引用步骤',target:child.id,guard:child.flow})];
    return {v:save(nodes),nodes};
  });
  const item=p.drive.item(master,file.id);
  p.drive.handle(master,'trash',{id:item.id,revision:item.revision},randomUUID());
  for(const {v,nodes} of groups){
    assert.throws(()=>studio('check',{name:'检查',nodes}),/引用步骤.*子流程文件/);
    assert.throws(()=>save(nodes),/引用步骤.*子流程文件/);
    assert.throws(()=>run(v,'data'),/引用步骤.*子流程文件/);
  }
  assert.equal(p.sql('SELECT count(*) n FROM studio_runs').get().n,0);
  assert.equal(p.sql('SELECT count(*) n FROM studio_messages').get().n,0);
  assert.equal(run(groups[0].v,'data','n1').status,'done');
});

test('queue prioritizes configured agent and browser jobs and delivers timeouts while keeping defaults',t=>{
  const {p,save,run,target}=fixture(t);
  const agent=target('agent'),browser=target('browser'),pin=agent.target.split('/')[0];
  assert.equal(browser.target,agent.target+'/browser');
  const row=run(save([node(1,'agent',[],agent),node(2,'agent',[],{...agent,priority:4,timeoutSec:30}),
    node(3,'browser',[],{...browser,priority:9,timeoutSec:3600})]),'调研');
  for(const [step,priority,timeoutSec] of [['n3',9,3600],['n2',4,30],['n1',0,300]]){
    const {job}=p.claim(pin,[],false,true);
    assert.equal(job.id,row.states[step].job);
    assert.equal(job.timeoutSec,timeoutSec);
    assert.equal(p.sql('SELECT priority FROM jobs WHERE id=?').get(job.id).priority,priority);
    assert.equal(job.skill,step==='n3'?'browser':undefined);
    assert.ok(job.prompt.endsWith('调研'));
    p.finish({id:pin,jobId:job.id,lease:job.lease,ok:true,output:'ok',tools:['browser']});
  }
});

test('join separators preserve input order and template references, including empty and legacy defaults',t=>{
  const {save,run}=fixture(t);
  const row=run(save([step(1,'template',[],{template:'甲'}),step(2,'template',[],{template:'乙'}),
    node(3,'join',[2,1],{separator:'\n---\n',template:'{{data}} / {{n1}}'}),
    node(4,'join',[1,2],{separator:''}),node(5,'join',[1,2])]),'input');
  assert.equal(row.states.n3.output,'乙\n---\n甲 / 甲');
  assert.equal(row.states.n4.output,'甲乙');
  assert.equal(row.states.n5.output,'甲\n\n乙');
});

test('loop validates all nonblank lines before dispatch and applies its separator only to child results',t=>{
  const {p,save,run}=fixture(t);
  const v=save([step(1,'template',[],{template:'[{{data}}]'})]),target={target:v.id,guard:v.flow};
  const limited=save([node(1,'loop',[],{...target,limit:2,separator:'\n|\n'})]);
  const legacy=save([node(1,'loop',[],target)]);
  for(const [flow,input,max] of [[limited,'a\nb\nc',2],[limited,'  \r\n  ',2],[legacy,'a\n'.repeat(11),10]]){
    const r=run(flow,input);
    assert.equal(r.status,'failed');
    assert.match(r.states.n1.error,new RegExp('1 至 '+max+' 行'));
    assert.equal(p.sql('SELECT count(*) n FROM studio_runs WHERE parent=?').get(r.id).n,0);
  }
  const pair=save([step(1,'template',[],{template:'a'}),step(2,'template',[],{template:'b'}),
    node(3,'loop',[1,2],{...target,limit:2,separator:''})]);
  for(const [flow,id,expected] of [[limited,'n1','[a]\n|\n[b]'],[legacy,'n1','[a]\n\n[b]'],[pair,'n3','[a][b]']]){
    const r=run(flow,'a\r\n  \nb\n');
    assert.equal(r.states[id].children.length,2);
    for(let i=0;i<4;i++)p.studio.tick();
    assert.equal(p.studio.row(r.id).states[id].output,expected);
  }
});

test('knowledge topK limits citations and lineage together, without relaxing access or revocation',t=>{
  const {p,save,run,studio,target}=fixture(t);
  const kb=(op,d)=>p.library.handle(master,op,d,randomUUID());
  const {base}=kb('save',{title:'差旅',kind:'agent',bindings:['east/main']});
  const write=(i,version={})=>kb('write',{base,baseRevision:1,name:'差旅'+i+'.md',body:'住宿报销凭证 第'+i+'条',...version});
  for(let i=1;i<=6;i++)write(i);
  const question='住宿报销',source=target('knowledge'),ranked=p.library.search(master,{base,question}).results;
  assert.equal(ranked.length,5);
  const top=node(1,'knowledge',[],{...source,topK:2});
  const r=run(save([top]),question),s=r.states.n1;
  assert.deepEqual(s.sources[0].refs.map(x=>x.doc),ranked.slice(0,2).map(x=>x.doc));
  assert.match(s.output,/\[2\]/);
  assert.doesNotMatch(s.output,/\[3\]/);
  const old=run(save([node(1,'knowledge',[],source)]),question);
  assert.equal(old.states.n1.sources[0].refs.length,5);
  const west=studio('list').choices.agent.find(x=>x.id==='west/main');
  const denied=run(save([top,node(2,'agent',[1],{target:west.id,guard:west.guard})]),question);
  assert.equal(denied.status,'failed');
  assert.equal(p.sql('SELECT count(*) n FROM jobs').get().n,0);
  const revise=x=>kb('write',{base,baseRevision:1,doc:x.doc,revision:1,name:x.title,body:'住宿报销凭证已更新'});
  revise(ranked[2]);
  assert.equal(studio('detail',{id:old.id}).redacted,true);
  assert.equal(studio('detail',{id:r.id}).states.n1.output,s.output);
  revise(ranked[0]);
  assert.equal(studio('detail',{id:r.id}).redacted,true);
});

test('system instructions are static per model node and preserve admin checks, metering and user-only payloads',async t=>{
  const {p,run,save,target}=fixture(t),requests=[];
  const local=createServer(async(req,res)=>{
    const chunks=[];for await(const b of req)chunks.push(b);
    requests.push(JSON.parse(Buffer.concat(chunks)));
    res.end(JSON.stringify({choices:[{message:{content:'ok'}}],
      usage:{total_tokens:15,prompt_tokens:10,completion_tokens:5}}));
  });
  await new Promise(resolve=>local.listen(0,'127.0.0.1',resolve));
  t.after(()=>local.close());
  const base='http://127.0.0.1:'+local.address().port+'/v1';
  p.modelCenter.save(master,{label:'隔离',provider:'local',base,devices:[],enabled:true,models:['unit']});
  p.modelLimits.change(master,{type:'user',subject:'admin',runs:3,tokens:null,usd:null,revision:'initial'});
  const model=target('model'),system=' 固定指令\n{{input}} ',input='用户内容';
  const nodes=[node(1,'model',[],{...model,system}),node(2,'model',[1],{...model,system:' \n'}),
    node(3,'model',[2],model)];
  p.access.issue({id:'ops',role:'operator'},master);
  const draft={name:'模型',nodes};
  assert.throws(()=>p.studio.handle(p.access.identity('ops'),'check',draft),{status:403,message:/步骤1.*管理员/});
  assert.deepEqual(p.studio.handle(master,'check',draft),{ok:true});
  assert.equal(requests.length,0);
  const v=save(nodes),r=run(v,input);
  for(let i=0;i<100&&p.studio.row(r.id).status==='active';i++){await delay(10);p.studio.tick();}
  assert.equal(p.studio.row(r.id).status,'done');
  assert.deepEqual(requests.map(r=>r.messages),[
    [{role:'system',content:system},{role:'user',content:input}],
    [{role:'user',content:'ok'}],[{role:'user',content:'ok'}]]);
  assert.equal(p.modelLimits.view().items[0].used.tokens,45);
  assert.equal(p.modelCenter.view().usage[0].calls,3);
  assert.equal(run(v,input).status,'failed');
  assert.equal(requests.length,3);
});

test('internal marketplace rejects custom queue settings and uses saved join separators under employee grants',t=>{
  const {p,save,target}=fixture(t),agent=target('agent'),pin=agent.target.split('/')[0];
  const market=(op,d,who=master)=>p.businessApps.handle(who,op,d,randomUUID());
  const spec=opts=>{
    const v=save([node(1,'agent',[],{...agent,...opts}),step(2,'template',[1],{template:'甲{{data}}'}),
      step(3,'template',[1],{template:'乙{{data}}'}),node(4,'join',[3,2],{separator:' → '})]);
    return {id:'',revision:0,config:{name:'文档',description:'汇合',category:'研发',instructions:'计算',
      attachments:'optional',departments:['研发'],target:'canvas:'+v.id,
      fields:[{label:'主题',type:'text',required:true,options:[]}]}};
  };
  for(const opts of [{priority:1},{timeoutSec:301}]){
    const d=spec(opts);
    assert.throws(()=>market('preview',d),/默认优先级.*步骤1/);
    assert.throws(()=>market('publish',{...d,confirmation:'x'}),/默认优先级.*步骤1/);
  }
  const d=spec({priority:0,timeoutSec:300});
  const app=market('publish',{...d,confirmation:market('preview',d).confirmation});
  p.access.issue({id:'reader',role:'employee',department:'研发',agents:['main'],roles:[]},master);
  const user=p.access.identity('reader');
  const {id}=market('launch',{...app,answers:['明细'],files:[],upload:null,confirmed:true},user);
  const {job}=p.claim(pin);
  assert.equal(job.timeoutSec,300);
  p.finish({id:pin,jobId:job.id,lease:job.lease,ok:true,output:'1'});
  p.businessApps.tick();
  assert.deepEqual(market('detail',{id},user).results,['乙1 → 甲1']);
});

test('file choices show live paths and pinned version metadata without disclosing unauthorized spaces',t=>{
  const {p,studio,save,run}=fixture(t);
  const drive=p.drive,space=drive.spaces(master)[0].id;
  const folder=(space,name,parent='')=>drive.create(master,{space,name,parent},'folder').id;
  const create=(space,parent,text)=>drive.create(master,{space,parent,name:'计划.txt'},'file',Buffer.from(text));
  const a=folder(space,'本月'),b=folder(space,'上月'),first=folder(space,'资料',a),second=folder(space,'资料',b);
  const old=create(space,first,'报告🐾'),other=create(space,second,'另一份');
  const trash=folder(space,'已删除');
  create(space,trash,'不可见');
  drive.change(master,'trash',{id:trash,revision:drive.item(master,trash).revision});
  const {file,folders}=studio('list').choices;
  assert.equal(file.length,2);
  assert.equal(folders.length,4);
  assert.equal(folders.find(x=>x.id===first).label,'个人文件 / 本月 / 资料 · '+first.slice(-6));
  const choice=file.find(x=>x.guard===old.id);
  assert.deepEqual(choice,{id:old.version,guard:old.id,size:Buffer.byteLength('报告🐾'),
    label:'个人文件 / 本月 / 资料 / 计划.txt · 版本 '+old.version.slice(-6)});
  assert.equal(file.find(x=>x.guard===other.id).label,'个人文件 / 上月 / 资料 / 计划.txt · 版本 '+other.version.slice(-6));
  const v=save([node(1,'file',[],{mode:'read',target:choice.id,guard:choice.guard})]);
  const changed=drive.change(master,'replace',{id:old.id,revision:2,data:Buffer.from('new').toString('base64')});
  const latest=studio('list').choices.file.find(x=>x.guard===old.id);
  assert.equal(latest.id,changed.version);
  assert.equal(latest.size,3);
  assert.ok(latest.label.endsWith(changed.version.slice(-6)));
  assert.equal(run(v,'').states.n1.output,'报告🐾');

  p.access.issue({id:'reader',role:'operator'},master);
  const user=p.access.identity('reader'),choices=()=>p.studio.handle(user,'list',{}).choices;
  const project=drive.project(master,{name:'只读项目',grants:[{id:'reader',department:null,role:'read'}]});
  const shared=folder(project.id,'分组'),visible=create(project.id,shared,'共享');
  const readOnly=choices();
  assert.deepEqual(readOnly.file.map(f=>f.id),[visible.version]);
  assert.equal(readOnly.folders.length,0);
  assert.ok(!readOnly.spaces.some(s=>s.id===project.id));
  drive.project(master,{id:project.id,revision:1,name:'只读项目',grants:[]});
  assert.deepEqual(choices().file,[]);
});

test('file labels resolve the full 32-level path even when parents are outside the candidate limit',t=>{
  const {p,studio}=fixture(t),drive=p.drive,space=drive.spaces(master)[0].id;
  let parent='';
  const names=Array.from({length:32},(_,i)=>'层'+(i+1));
  for(const name of names)parent=drive.create(master,{space,parent,name},'folder').id;
  for(let i=0;i<500;i++)drive.create(master,{space,name:'其它'+i},'folder');
  const f=drive.create(master,{space,parent,name:'目标.txt'},'file',Buffer.from('input'));
  p.sql('UPDATE drive_items SET updated=0 WHERE id=?').run(parent);
  p.sql('UPDATE drive_items SET updated=updated+1000 WHERE id=?').run(f.id);
  const {file,folders}=studio('list').choices;
  assert.equal(folders.length,499);
  assert.ok(!folders.some(x=>x.id===parent));
  assert.equal(file[0].label,['个人文件',...names,'目标.txt'].join(' / ')+' · 版本 '+f.version.slice(-6));
});

test('file writes reject invalid names early and reserve the expanded length for every run marker',t=>{
  const {p,save,run}=fixture(t),space=p.drive.spaces(master)[0].id;
  const src=p.drive.create(master,{space,name:'源.txt'},'file',Buffer.from('source'));
  for(const mode of ['save','copy']){
    const n=filename=>node(1,'file',[],{mode,filename,space,...(mode==='copy'?{target:src.version,guard:src.id}:{})});
    for(const bad of ['', ' ','.','..',' x','x ','x/y','x:y','x\\y','a\nb','a\u200bb','a\u2028b','a\u2029b',
      'x'.repeat(161),'字'.repeat(89)+'{{run}}{{run}}','{{run}}'.repeat(5)])
      assert.throws(()=>save([n(bad)]),/步骤1.*文件名/);
    assert.doesNotThrow(()=>plan([n('字'.repeat(160))]));
    const filename='字'.repeat(88)+'{{run}}{{run}}',r=run(save([n(filename)]),'body');
    assert.equal(r.status,'done');
    const output=p.drive.version(master,r.states.n1.file,true);
    assert.equal(output.name,filename.replaceAll('{{run}}',r.id));
    assert.equal(output.name.length,160);
    assert.equal(Buffer.from(output.data,'base64').toString(),mode==='copy'?'source':'body');
  }
});

test('incomplete model outputs never reach downstream steps, even when usage is billable',async t=>{
  const {p,save,run,target}=fixture(t);
  const {analyze}=await import('../lib/oncall-bridge.mjs');
  let calls=0,reply;
  const usage={total_tokens:15,prompt_tokens:10,completion_tokens:5};
  const local=createServer(async(req,res)=>{
    for await(const _ of req){}
    calls++;
    res.end(JSON.stringify({...reply,usage}));
  });
  await new Promise(resolve=>local.listen(0,'127.0.0.1',resolve));
  t.after(()=>local.close());
  const base='http://127.0.0.1:'+local.address().port+'/v1',content='{"answer":"partial-text","intent":{"kind":"pause","node":"east"}}';
  const c=p.modelCenter.save(master,{label:'隔离',provider:'local',base,devices:[],enabled:true,models:['unit']});
  const model=target('model'),v=save([node(1,'model',[],model),node(2,'model',[1],model)]);
  const cases=[
    {finish_reason:'length',message:{content}},
    {finish_reason:'content_filter',message:{content}},
    {finish_reason:'stop',message:{content,refusal:'partial-text'}},
    {finish_reason:null,message:{content}},
    {message:{content,tool_calls:[{id:'call'}]}},
    {message:{content,function_call:{name:'unfinished'}}},
    {message:{content},error:{message:'partial-text'}},
    {finish_reason:'stop',message:{content:'x'.repeat(16001)}}
  ];
  p.modelLimits.change(master,{type:'user',subject:'admin',runs:null,tokens:cases.length*15,usd:null,revision:'initial'});
  for(const [i,{error,...choice}] of cases.entries()){
    reply={choices:[choice],error};
    const before=calls,r=run(v,'start');
    for(let n=0;n<100&&p.studio.row(r.id).status==='active';n++){await delay(10);p.studio.tick();}
    const row=p.studio.row(r.id);
    assert.equal(row.status,'failed');
    assert.equal(calls,before+1);
    assert.doesNotMatch(JSON.stringify(row.states),/partial-text|xxxx/);
    assert.match(row.states.n1.error,/模型|16000/);
    assert.equal(p.modelLimits.view().items[0].used.tokens,15*(i+1));
    if(i===cases.length-1)continue;
    assert.equal((await p.modelCenter.probe(master,{...c,model:'unit'},()=>master,false)).health.ok,false);
    await assert.rejects(analyze({base,timeout:3,kind:'compatible'},'unit',{}),/模型/);
  }
  assert.equal(p.sql('SELECT COUNT(*) AS n FROM studio_calls WHERE ok=0 AND tokens=15').get().n,cases.length);
  const before=calls;
  assert.equal(run(v,'again').status,'failed');
  assert.equal(calls,before);
});
