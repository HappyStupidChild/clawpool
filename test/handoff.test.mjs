// Real controller routes and SQLite, isolated identities and synthetic Worker reports.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {quarantine} from '../lib/snapshot.mjs';

const key=()=>randomBytes(32).toString('base64url');
const a={agent:'main',pin:'a',prompt:'起草指令'};
const b={agent:'review',pin:'b',prompt:'校对指令'};
const doc={name:'报告.xlsx',data:'YQ=='};
const file={publish:doc.name};
const first={...a,handoff:file};
const flow={name:'交接测试',steps:[first,b]};
const close=server=>server.listening?new Promise(resolve=>server.close(resolve)):undefined;
async function fixture(t,file=':memory:',admin=key()){
  const workers={a:key(),b:key()};let now=Date.now();
  const {pool,fleet,server,workflows}=createPoolServer({file,admin,workers,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>close(server));
  async function api(path,body,status=200,as=admin,request=randomUUID()){
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      method:body?'POST':'GET',headers:{authorization:'Bearer '+as,'content-type':'application/json','idempotency-key':request},
      body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(6000)});
    const data=await r.json();
    assert.equal(r.status,status,path+' '+(data.error||''));
    return data;
  }
  const send=(id,action,body,status)=>api('worker/'+action,{id,instance:'proc-'+id,...body},status,workers[id]);
  async function mac(id,acceptsAttachments=true){
    const agent=id==='a'?a.agent:b.agent;
    await send(id,'heartbeat',{agents:[agent],cpu:5,memory:20,tags:[],slots:2,running:[],mock:false,acceptsAttachments,
      machine:{fingerprint:id.repeat(64),agents:[{id:agent}],skills:[],gateway:true,ready:true,checkedAt:now}});
    fleet.settings(id,{department:'sales'});
  }
  await mac('a');await mac('b');
  const claim=async(id,acceptsAttachments=true)=>(await send(id,'claim',{acceptsAttachments})).job;
  const finish=(id,j,output,artifact,status=200,extra={})=>send(id,'finish',{jobId:j.id,lease:j.lease,ok:true,output,artifact,...extra},status);
  const upload=(name,data='示例原文',department='sales')=>pool.access.upload(master,{name,kind:'file',department,data:Buffer.from(data).toString('base64')}).id;
  const job=id=>pool.sql('SELECT status,prompt,output FROM jobs WHERE id=?').get(id);
  const user=(id,role='employee')=>pool.access.issue({id,role,department:'sales',agents:['main','review']},master).token;
  return {pool,admin,server,api,claim,finish,mac,upload,job,user,advance:ms=>{now+=ms;},tick:()=>workflows.tick()};
}

test('handoff follows the author and department, including at claim and replay; no implicit history',async t=>{
  const {pool,api,admin,user,claim,finish,upload,job}=await fixture(t);
  const em=user('writer'),peer=user('peer'),operator=user('operator','operator');
  const text=upload('私有.md'),other=upload('其他.txt','other','design');
  const {id}=await api('jobs',{agent:'main',prompt:'不应转发的指令'},201,em);
  const source=await claim('a');
  assert.equal(source.id,id);
  await finish('a',source,'仅本人可转交的长文');
  const plan={context:'本次背景',jobs:[id],files:[text]};
  const body={agent:'review',prompt:'汇总',handoff:plan};
  for(const as of [peer,operator,admin]){
    assert.equal((await api('handoff/catalog',{kind:'jobs'},200,as)).total,0);
    await api('jobs',body,422,as);
  }
  await api('jobs',{...body,handoff:{files:[other]}},422,em);
  const catalog=await api('handoff/catalog',{kind:'jobs'},200,em);
  assert.equal(catalog.items[0].id,id);
  assert.doesNotMatch(JSON.stringify(catalog),/仅本人|指令/);
  const r=await api('jobs',body,201,em,'receipt');
  await api('jobs',{...body,handoff:{...plan,jobs:[]}},409,em,'receipt');
  assert.equal(job(r.id).prompt,'汇总');
  const target=await claim('b',false);
  assert.equal(target.id,r.id);
  for(const marker of ['本次背景','示例原文','仅本人可转交的长文'])assert.ok(target.prompt.includes(marker));
  assert.doesNotMatch(target.prompt,/不应转发/);
  await finish('b',target,'已汇总');
  const waiting=await api('jobs',body,201,em);
  pool.access.remove(master,text);
  assert.equal(job(waiting.id).status,'cancelled');
  assert.ok(!(await claim('b')));
  assert.equal((await api('jobs',body,200,em,'receipt')).id,r.id);
  await api('jobs',body,422,em);
  assert.doesNotMatch(JSON.stringify(pool.sql('SELECT * FROM events').all()),/仅本人|示例原文|本次背景/);
});

test('three steps survive controller restart, can skip shared input and explicitly join distant results',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const dir=mkdtempSync(join(tmpdir(),'handoff-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'controller.db'),old=await fixture(t,file);
  const text=old.upload('清单.md');
  const input={name:'编审',shared:{context:'内参背景',files:[text]},steps:[first,
    {...b,handoff:{steps:[],includeShared:false}},{...b,handoff:{steps:[2,1],files:[text]}}]};
  const {id}=await old.api('workflows',input,201,old.admin,'flow-id');
  const head=await old.claim('a');
  assert.ok(head.prompt.includes('内参背景'));
  await old.finish('a',head,'甲'.repeat(30000)+'长文末尾',doc);
  await close(old.server);
  const {api,admin,user,claim,finish,tick}=await fixture(t,file,old.admin);
  assert.deepEqual(await api('workflows',input,200,admin,'flow-id'),{id,duplicate:true});
  await api('workflows',{...input,shared:{}},409,admin,'flow-id');
  tick();
  const middle=await claim('b');
  assert.equal(middle.prompt,b.prompt);
  assert.equal(middle.attachments,undefined);
  await finish('b',middle,'独立复核');tick();
  const last=await claim('b');
  assert.equal(last.prompt.match(/示例原文/g).length,1);
  assert.match(last.prompt,/内参背景[\s\S]*独立复核[\s\S]*长文末尾/);
  assert.deepEqual(last.attachments,[{id:head.id,...doc}]);
  await finish('b',last,'终稿');tick();
  const details=await api('workflows/'+id);
  assert.equal(details.status,'succeeded');
  assert.deepEqual(details.steps[2].handoff.steps,[2,1]);
  const other=await api('workflows/'+id,undefined,200,user('staff','operator'));
  assert.ok(other.steps.every(s=>!s.handoff));
  assert.doesNotMatch(JSON.stringify([details,other,await api('workflows/history',{})]),/内参背景|示例原文|长文末尾|独立复核|YQ==/);
});

test('old workers may take plain text only and cannot obtain files during a rolling downgrade',async t=>{
  const {api,mac,claim,finish,pool,job,upload}=await fixture(t);
  await mac('b',false);
  await api('workflows',flow,422);
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,0);
  const id=upload('表格.xls','bytes');
  const request={...b,handoff:{files:[id]}};
  await api('jobs',request,422);
  await mac('b');
  const target=await api('jobs',request,201);
  assert.ok(!(await claim('b',false)));
  await mac('b',false);
  assert.ok(!(await claim('b')));
  await api('jobs',{...b,handoff:{context:'仍可用'}},201);
  const plain=await claim('b',false);
  assert.match(plain.prompt,/仍可用/);
  await finish('b',plain,'完成');
  await mac('b');
  pool.sql('UPDATE documents SET content=? WHERE id=?').run(Buffer.from('other'),id);
  assert.ok(!(await claim('b')));
  assert.equal(job(target.id).status,'cancelled');
  assert.match(job(target.id).output,/来源/);
});

test('only exact authorized output is committed with text; durable retries do not revive a withdrawn file',async t=>{
  const {api,claim,finish,user,job}=await fixture(t);
  const {id}=await api('jobs',first,201);
  const source=await claim('a');
  for(const item of [undefined,{...doc,name:'别的.pdf'},{...doc,data:''},{...doc,data:Buffer.alloc(1048577).toString('base64')}]){
    await finish('a',source,'说明',item,422);
    assert.equal(job(id).status,'running');
  }
  const report=()=>finish('a',source,'说明',doc,200,{durable:true});
  await report();
  assert.equal((await report()).duplicate,true);
  await finish('a',source,'说明',{...doc,data:'Yg=='},409,{durable:true});
  const path='jobs/'+id+'/artifact';
  assert.deepEqual(await api(path),{...doc,size:1});
  const staff=user('staff','operator');
  for(const as of [staff,user('viewer','viewer')]){
    const result=await api('handoff/files',{},as===staff?200:403,as);
    if(as===staff)assert.equal(result.total,0);
  }
  const list=await api('handoff/files',{q:'报告',order:'size'});
  assert.deepEqual(list.items.map(x=>x.artifact),[{name:doc.name,size:1}]);
  assert.equal(list.usage.used,1);
  assert.equal(list.usage.reserved,0);
  assert.doesNotMatch(JSON.stringify(list),/YQ==|说明|起草指令/);
  await api('handoff/files',{order:'name'},400);
  await api(path,undefined,404,staff);
  await api(path+'/delete',{confirmId:id},404,staff);
  await api(path+'/delete',{confirmId:'other'},400);
  const body={...b,handoff:{jobs:[id]}};
  const queued=await api('jobs',body,201);
  const active=await claim('b');
  assert.equal(active.id,queued.id);
  const waiting=await api('jobs',body,201);
  await api(path+'/delete',{confirmId:id});
  assert.equal(job(waiting.id).status,'cancelled');
  assert.equal((await report()).duplicate,true);
  await api(path,undefined,404);
  assert.equal(job(id).output,'说明');
  assert.equal((await api('handoff/files',{})).usage.used,0);
  await api('jobs',body,422);
  await finish('b',active,'失败',undefined,200,{ok:false});
  assert.equal(job(active.id).status,'failed');
  await api('jobs/'+active.id+'/retry',{},409);
});

test('source integrity, ordering and aggregate limits are enforced before release to a new Agent',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const {api,pool,upload,claim,finish,tick}=await fixture(t);
  const bad=upload('bad.txt',Buffer.from([255]));
  for(const handoff of [{context:'0'.repeat(4001)},{files:[bad]},{publish:'../报告.pdf'},
    {publish:'script.js'},{jobs:['x','x']},{path:'report.pdf'},{files:Array(7).fill('id')}]){
    await api('jobs',{...a,handoff},400);
  }
  for(const steps of [[1,1],[2],[0],['1']])await api('workflows',{...flow,steps:[a,{...b,handoff:{steps}}]},400);
  const max=upload('full.pdf',Buffer.alloc(5242880));
  await api('workflows',{...flow,steps:[first,{...b,handoff:{files:[max]}}]},422);
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,0);
  for(const incomplete of [true,false]){
    const input={...flow,shared:{},steps:incomplete?[a,b]:[a,b,{...a,handoff:{steps:[1,2]}}]};
    const {id}=await api('workflows',input,201);
    await finish('a',await claim('a'),incomplete?'消息\n[结果过长，已截断]':'甲'.repeat(64000));
    tick();
    if(!incomplete){
      await finish('b',await claim('b'),'乙'.repeat(64000));
      tick();
    }
    const detail=await api('workflows/'+id);
    assert.equal(detail.status,'failed');
    assert.match(detail.handoffError,incomplete?/不完整/:/128000/);
    assert.equal(detail.steps.at(-1).jobId,null);
    assert.equal(detail.steps.at(-1).status,'skipped');
  }
});

test('retries reserve storage and archived workflow files remain removable but cannot be redistributed',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const {api,pool,claim,finish,tick}=await fixture(t);
  const {id}=await api('workflows',flow,201);
  const source=await claim('a');
  await finish('a',source,'表格交付',doc);tick();
  await finish('b',await claim('b'),'终稿');tick();
  assert.equal((await api('workflows/'+id)).status,'succeeded');
  const pending=await api('jobs',first,201);
  await finish('a',await claim('a'),'需核对',undefined,200,{ok:false});
  // Use synthetic storage accounting rather than a half-gigabyte fixture.
  const setSize=pool.sql('UPDATE handoff_artifacts SET size=? WHERE job=?');
  setSize.run(512*1048576,source.id);
  await api('jobs/'+pending.id+'/retry',{},422);
  setSize.run(1,source.id);
  await api('jobs/'+pending.id+'/retry',{});
  assert.equal((await api('handoff/catalog',{kind:'jobs'})).total,2);
  quarantine(pool.db);
  assert.equal((await api('handoff/catalog',{kind:'jobs'})).total,0);
  const path='jobs/'+source.id+'/artifact';
  const archived=await api('handoff/files',{});
  assert.equal(archived.total,1);
  assert.equal(archived.items[0].canHandoff,false);
  assert.equal((await api(path)).data,doc.data);
  await api(path+'/delete',{confirmId:source.id});
  await api(path,undefined,404);
});

test('late file reports are evidence only and never create a downloadable or reusable result',async t=>{
  const {pool,api,claim,finish,advance,mac,job}=await fixture(t);
  const {id}=await api('jobs',first,201);
  const source=await claim('a');
  advance(46000);
  pool.expire();
  await mac('a');
  assert.equal(job(id).status,'review');
  const late=()=>finish('a',source,'离线结果',doc,200,{durable:true});
  assert.deepEqual(await late(),{ok:true,late:true});
  assert.equal((await late()).duplicate,true);
  assert.equal(job(id).status,'review');
  assert.match(pool.sql('SELECT output FROM late_reports WHERE jobId=?').get(id).output,/文件未采纳/);
  assert.equal(pool.sql('SELECT count(*) n FROM handoff_artifacts').get().n,0);
  await api('jobs/'+id+'/artifact',undefined,404);
  await api('jobs',{...b,handoff:{jobs:[id]}},422);
});

test('administrator can lower the attachment total without reducing the file transfer limit',async t=>{
  const {api,upload,user}=await fixture(t);
  const {defaults,revision}=await api('drive/transfer-policy',{});
  const values={...defaults,attachmentBytes:1048576};
  const actor=user('reviewer');
  await api('drive/transfer-policy',{revision,values},403,actor);
  const next=await api('drive/transfer-policy',{revision,values});
  assert.equal(next.maxBytes,10*2**30);
  assert.equal((await api('state',undefined,200,actor)).attachmentLimit,1048576);
  const job={agent:'review',prompt:'检查',handoff:{files:[
    upload('报价.pdf',Buffer.alloc(700000)),upload('明细.xlsx',Buffer.alloc(350000))
  ]}};
  assert.match((await api('jobs',job,400,actor)).error,/1 MiB/);
  await api('drive/transfer-policy',{revision:next.revision,values:defaults});
  await api('jobs',job,201,actor);
});
