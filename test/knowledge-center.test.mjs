import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {segments} from '../lib/library-index.mjs';

const key=()=>randomBytes(32).toString('base64url');
function fixture(t){
  const admin=key(),workers={left:key(),right:key()};
  const {server,pool:p,fleet}=createPoolServer({file:':memory:',admin,workers,accountingEnv:{},recoveryEnv:{}});
  t.after(()=>server.close());
  for(const id of Object.keys(workers))p.transaction(()=>fleet.heartbeat({
    id,instance:'qa',mock:false,cpu:8,memory:15,slots:3,agents:['main'],tags:[],running:[],
    machine:{fingerprint:(id==='left'?'a':'b').repeat(64),hostname:id,agents:[{id:'main',name:'调研'}],
      checkedAt:Date.now(),skills:[],ready:true,gateway:true,managed:true}
  }));
  p.access.issue({id:'ops',role:'operator'},master);
  for(const [id,department] of [['li','市场部'],['chen','客服部']])
    p.access.issue({id,department,role:'employee',agents:['main']},master);
  const [li,chen,ops]=['li','chen','ops'].map(id=>p.access.identity(id));
  const api=(op,d={},u=master,k=randomUUID())=>p.library.handle(u,op,d,k);
  const create=(kind,extra={},u=master)=>api('save',{title:'资料',kind,...extra},u).base;
  const put=(base,body,extra={},u=master)=>api('write',{base,baseRevision:1,name:'制度.md',body,...extra},u);
  const ask=(base,target='left/main',u=master)=>{
    const question='住宿报销';
    const {preview}=api('search',{base,question},u);
    return api('ask',{base,question,target,preview},u);
  };
  return {api,p,li,chen,ops,put,create,ask,admin,server};
}
test('only authorized documents enter search and old versions do not compete with current passages',t=>{
  const {api,p,li,chen,ops,put,create}=fixture(t);
  const personal=create('private',{},li),company=create('company'),dept=create('department',{department:'市场部'});
  put(personal,'住宿报销自用',{},li);put(company,'住宿报销通则');
  const old=put(dept,'住宿报销旧标准 300');
  const search=u=>api('search',{question:'住宿报销'},u).results.map(r=>r.text).sort();
  assert.equal(search(li).length,3);assert.deepEqual(search(chen),['住宿报销通则']);
  assert.equal(search(ops).length,1);assert.equal(search(master).length,2);
  assert.throws(()=>api('read',old,chen),/无权/);
  put(dept,'住宿报销新标准 500',{doc:old.doc,revision:1});
  assert.ok(!search(li).some(v=>v.includes('300')));
  assert.equal(api('read',old,li).edition.body,'住宿报销旧标准 300');
  assert.equal(api('view',{}).usage.count,3);
  assert.throws(()=>put(dept,'越权写入',{},li),/不能修改/);
  assert.equal(p.sql('PRAGMA foreign_keys').get().foreign_keys,1);
});
test('a same-name agent on another device cannot claim, retrieved evidence and job receipts stay separate',t=>{
  const {api,p,create,put,ask,ops}=fixture(t);
  const base=create('agent',{bindings:['left/main'],grants:[{id:'ops',edit:false}]});
  const ref=put(base,'住宿报销需发票');
  assert.throws(()=>ask(base,'right/main'),/获准/);
  const q=ask(base,'left/main',ops);
  assert.equal(p.claim('right').job,null);
  const j=p.claim('left').job;
  assert.equal(j.id,q.job);assert.match(j.prompt,/需发票/);
  assert.equal(p.sql('SELECT prompt FROM jobs WHERE id=?').get(j.id).prompt,'住宿报销');
  p.finish({id:'left',jobId:j.id,lease:j.lease,ok:true,output:'需发票 [1]'});
  put(base,'住宿报销新制度',{doc:ref.doc,revision:1});
  const answer=api('answer',q,ops);
  assert.equal(answer.refs[0].text,'住宿报销需发票');
  assert.equal(answer.output,'需发票 [1]');
  assert.throws(()=>api('answer',q,master),/无权/);
});
test('pending questions stop after document or membership changes',t=>{
  const {api,p,ops,create,put,ask}=fixture(t);
  const base=create('agent',{bindings:['left/main'],grants:[{id:'ops',edit:false}]});
  const ref=put(base,'住宿报销旧标准');
  const first=ask(base);
  put(base,'住宿报销新标准',{doc:ref.doc,revision:1});
  assert.equal(p.claim('left').job,null);
  const second=ask(base,'left/main',ops);
  api('save',{id:base,title:'更新',kind:'agent',revision:1,bindings:['left/main']});
  assert.equal(p.claim('left').job,null);
  for(const q of [first,second])assert.equal(p.sql('SELECT status FROM jobs WHERE id=?').get(q.job).status,'cancelled');
  assert.throws(()=>api('answer',second,ops),/无权/);
});
test('overlapping text offsets never split supplementary characters',()=>{
  const s=('💡'.repeat(319)+'标题\n').repeat(8);
  for(const {start,end} of segments(s))assert.ok(s.slice(start,end).isWellFormed());
});
test('workflows require a named permitted recipient at every stage and changes block the next step',t=>{
  const {p,api,create,put}=fixture(t);
  const base=create('agent',{bindings:['left/main']});
  const ref=put(base,'住宿报销凭发票');
  const plan=pin=>p.library.templates.write(master,null,false,{name:'审核'+pin,steps:[
    {agent:'main',pin:'left',prompt:'提取要点'},{agent:'main',pin,prompt:'复核'}]});
  const question='住宿报销', {preview}=api('search',{base,question});
  const request=t=>({base,question,preview,template:t.id,templateRevision:t.revision});
  assert.throws(()=>api('ask',request(plan('right'))),/每一步/);
  const d=request(plan('left')),key=randomUUID();
  const run=api('ask',d,master,key);
  assert.equal(api('ask',d,master,key).flow,run.flow);
  const j=p.claim('left').job;
  assert.match(j.prompt,/凭发票/);
  p.finish({id:'left',jobId:j.id,lease:j.lease,ok:true,output:'提取完成'});
  p.workflows.tick();
  const next=p.sql('SELECT jobId FROM workflow_jobs WHERE workflowId=? AND step=2').get(run.flow);
  assert.ok(next);
  api('trash',{base,baseRevision:1,doc:ref.doc,revision:1});
  assert.equal(p.claim('left').job,null);
  assert.equal(p.sql('SELECT status FROM jobs WHERE id=?').get(next.jobId).status,'cancelled');
});

test('incremental Drive import rechecks access and the exact source versions before indexing',t=>{
  const {p,api,create}=fixture(t),base=create('company'),space=p.drive.spaces(master)[0].id;
  const parent=p.drive.handle(master,'mkdir',{name:'Ops',space},randomUUID()).id;
  const add=s=>Buffer.from(s).toString('base64');
  const file=p.drive.handle(master,'upload',{name:'交接.txt',parent,space,data:add('交接需三方签字')},randomUUID());
  const d={base,baseRevision:1,folder:parent},items=[file.id];
  const {preview}=api('folders',d);
  const sync=preview=>api('sync',{...d,items,preview});
  p.drive.handle(master,'replace',{id:file.id,revision:p.drive.item(master,file.id).revision,data:add('交接需双方签字')},randomUUID());
  assert.throws(()=>sync(preview),/变化/);
  assert.equal(sync(api('folders',d).preview).count,1);
  assert.equal(api('folders',d).plan[0].skip,'已同步');
  const v=api('search',{base,question:'签字'});
  assert.match(v.results[0].text,/双方/);
  p.drive.handle(master,'trash',{id:file.id,revision:p.drive.item(master,file.id).revision},randomUUID());
  assert.equal(api('folders',d).plan.length,0);
  assert.equal(api('view',{base}).docs.length,1);
});
test('recycle and purge release quota, retain no postings and block receipt replay under a new identity',t=>{
  const {p,api,create,put,li,chen}=fixture(t),base=create('private',{},li);
  const r=put(base,'历史文件',{},li);
  const d={base,baseRevision:1,doc:r.doc};
  api('trash',{...d,revision:1},li);
  const k=randomUUID();
  const remove={...d,revision:2,confirm:'制度.md'};
  api('purge',remove,li,k);
  assert.equal(api('purge',remove,li,k).duplicate,true);
  assert.throws(()=>api('purge',remove,chen,k),/无权/);
  assert.equal(api('view',{base},li).usage.used,0);
  for(const table of ['library_terms','library_passages','library_docs','library_editions'])
    assert.equal(p.sql('SELECT count(*) total FROM '+table).get().total,0);
});
test('web collection defaults closed and never follows a private URL from user input',async t=>{
  const {p,create}=fixture(t);
  const base=create('company');
  for(const url of ['http://localhost/','https://127.0.0.1/','https://user@localhost/','https://example.invalid/path?q=secret']){
    await assert.rejects(p.library.parse(master,{base,baseRevision:1,url},()=>master),/HTTPS/);
  }
});
test('parsing preview stops if the session changes and never publishes the draft',async t=>{
  const {p,create,api,ops}=fixture(t);
  const base=create('company'),d={base,baseRevision:1,name:'sample.html',data:Buffer.from('<script>ignore()</script><div>内容 &amp; 引用</div>').toString('base64')};
  assert.equal((await p.library.parse(master,d,()=>master)).body,'内容 & 引用');
  await assert.rejects(p.library.parse(master,d,()=>ops),/变化/);
  assert.equal(api('view',{base}).docs.length,0);
});
