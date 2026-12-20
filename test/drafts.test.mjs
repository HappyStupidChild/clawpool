// Drafts, identities and data stay on an isolated loopback controller.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {request} from 'node:http';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {Pool} from '../lib/pool.mjs';
import {snapshot,recover} from '../lib/snapshot.mjs';

const key=()=>randomBytes(32).toString('base64url');
const time=Date.UTC(2027,0,4),department='运营',node='mini-A';
const draft={title:'个人草稿',prompt:'保留原文 🍏\r\n分三段输出。 ',agent:'brief',byRole:true,knowledge:[],revision:0,missing:0};
const route={pin:node,tag:'reports',skill:'draft.check',desktop:true,priority:3,timeoutSec:120};
const path=id=>'drafts/'+id;
const submit=(id,revision=1,missing=0)=>({title:'一月报告',prompt:'编辑后的指令',agent:'brief',byRole:true,
  fromDraft:{id,revision,missing}});

async function fixture(t){
  const admin=key().slice(0,32),worker=key();
  const {pool,server,fleet}=createPoolServer({admin,workers:{[node]:worker},clock:()=>time,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const issue=(id,role='employee')=>pool.access.issue({id,role,department,agents:['writer'],
    roles:role==='employee'?['brief']:[]},master).token;
  const alice=issue('Alice'),bob=issue('Bob'),ops=issue('Ops','operator'),viewer=issue('Reader','viewer');
  async function api(part,body,who=alice,status=200,requestId){
    const reply=await fetch(base+part,{method:body===undefined?'GET':'POST',body:JSON.stringify(body),redirect:'error',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+who,...(requestId?{'Idempotency-Key':requestId}:{})},
      signal:AbortSignal.timeout(5000)});
    assert.equal(reply.headers.get('cache-control'),'no-store');
    const data=await reply.json();
    if(status===null)return {status:reply.status,data};
    assert.equal(reply.status,status,part+' '+(data.error??''));
    return data;
  }
  const save=(id,body=draft,who=alice,status=body.revision?200:201)=>api(path(id)+'/save',body,who,status);
  const get=(id,who=alice,status=200)=>api(path(id),undefined,who,status);
  const remove=(id,revision=1,who=alice,status=200)=>api(path(id)+'/delete',{revision},who,status);
  const job=(body,who=alice,status=201,requestId=randomUUID())=>api('jobs',body,who,status,requestId);
  const upload=async (text='首🍎尾',name='重名.txt')=>(await api('files',{
    name,kind:'knowledge',data:Buffer.from(text).toString('base64')},alice,201)).id;
  fleet.heartbeat({id:node,instance:'test',agents:['writer'],tags:['reports'],slots:3,cpu:5,memory:10,mock:false,running:[],
    machine:{fingerprint:'a'.repeat(64),gateway:true,managed:true,ready:true,checkedAt:time,skills:[],agents:[{id:'writer'}]}});
  fleet.settings(node,{department});
  await api('nodes/'+node+'/agents/writer',{roles:['brief'],limit:2,paused:false},admin);
  return {pool,server,base,admin,worker,alice,bob,viewer,ops,api,save,get,remove,job,upload};
}

test('draft list is metadata only, belongs to one account and never queues work or exposes private fields',async t=>{
  const {pool,admin,bob,ops,viewer,worker,api,get,save,remove,job}=await fixture(t);
  const id=randomUUID();
  const meta={id,revision:1,updatedAt:time,title:draft.title,agent:draft.agent,byRole:true,referenceCount:0};
  assert.deepEqual(await save(id),meta);
  assert.deepEqual(await api('drafts'),{items:[meta],limit:20});
  assert.deepEqual(await get(id),{...draft,id,revision:1,updatedAt:time,targetAllowed:true});
  for(const other of [admin,bob,ops]){
    assert.deepEqual(await api('drafts',undefined,other),{items:[],limit:20});
    await get(id,other,404);
    await save(id,{...draft,revision:1},other,404);
    await remove(id,1,other,404);
    await job(submit(id),other,404);
  }
  for(const [token,status] of [[viewer,403],[worker,401]]){
    await api('drafts',undefined,token,status);
    await get(id,token,status);
    await save(id,draft,token,status);
    await remove(id,1,token,status);
  }
  const audit=await api('audit/history?action=drafts',undefined,admin);
  assert.deepEqual(audit.rows.map(a=>[a.actor,a.action,a.target]),[['Alice','drafts/create','']]);
  const exposed=JSON.stringify([audit,await api('state'),await api('state',undefined,admin),await api('jobs/sent',{}),
    await api('templates'),await api('users/Alice/lifecycle',undefined,admin)]);
  for(const text of [draft.title,'保留原文',id])assert.ok(!exposed.includes(text));
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,0);
});

test('draft writes accept only explicit role-appropriate fields, valid text and ordered references',async t=>{
  const {api,save,get,job,admin,alice,ops,upload}=await fixture(t);
  const id=randomUUID(),file=await upload();
  await api('drafts?x=y',undefined,alice,400);
  await api(path(id)+'/save',undefined,alice,405);
  await api(path(id),{},alice,405);
  await api(path(id)+'/save?q=x',draft,alice,400);
  await save('not-a-uuid',draft,alice,400);
  for(const extra of [{owner:'Bob'},{pin:node},{tag:''},{skill:'main'},{priority:2},{desktop:true},{timeoutSec:600},
    {safeToReplay:true},{maxAttempts:2},{copyOf:{}},{fromDraft:{}},{requestId:randomUUID()},{revision:-1},
    {revision:'0'},{missing:1},{prompt:'\0'},{prompt:'\ud800'},{prompt:'\u200b'},{prompt:' '.repeat(12)},
    {prompt:'长'.repeat(16001)},{title:'A'.repeat(41)},{title:'x\ny'},{byRole:1},{agent:'a/b'},
    {knowledge:[file,file]},{knowledge:[{id:file,start:1,end:2}]},{knowledge:[{id:file,start:1,end:3,text:'🍎'}]}])
    await save(id,{...draft,...extra},alice,400);
  for(const extra of [{priority:99},{skill:'a..b'},{desktop:'true'},{timeoutSec:2},{maxAttempts:3}]){
    await save(id,{...draft,...route,...extra},ops,400);
  }
  for(const prompt of ['密码：fixture','Bearer abcdefghijkl','cp_'+key(),'alice@example.invalid','请保存'+admin+'备忘']){
    const error=await save(id,{...draft,...route,prompt},admin,400);
    assert.ok(!JSON.stringify(error).includes(prompt));
  }
  await save(id,{...draft,agent:'writer'},alice,403);
  await save(id,{...draft,agent:'',prompt:'长'.repeat(16000)});
  assert.equal((await get(id)).targetAllowed,false);
  assert.equal((await get(id)).prompt.length,16000);
  const body=submit(id);
  for(const extra of [{pin:node},{skill:'x'},{maxAttempts:2},{copyOf:{id,attempts:1,updatedAt:time}},
    {acknowledgeMissing:1},{fromDraft:null},{fromDraft:{id,missing:0,revision:0}},{fromDraft:{...body.fromDraft,extra:''}}])
    await job({...body,...extra},alice,400);
  await api('jobs',body,alice,400);
  assert.equal((await get(id)).revision,1);
});

test('optimistic edits, duplicate requests and deletions remain unambiguous even with a frozen clock',async t=>{
  const {pool,save,get,remove,alice,job}=await fixture(t);
  const id=randomUUID();
  const count=()=>pool.sql("SELECT count(*) n FROM audits WHERE action LIKE 'drafts/%'").get().n;
  const initial=await save(id);
  assert.deepEqual(await save(id,draft,alice,200),initial);
  assert.equal(count(),1);
  await save(id,{...draft,prompt:'过期的首次保存'},alice,409);
  const a={...draft,prompt:'电脑编辑',revision:1},b={...draft,prompt:'手机编辑',revision:1};
  const [first,second]=await Promise.all([a,b].map(item=>save(id,item,alice,null)));
  assert.deepEqual([first.status,second.status].sort(),[200,409]);
  const winner=first.status===200?a:b;
  assert.equal((await get(id)).prompt,winner.prompt);
  assert.equal((await save(id,winner)).revision,2);
  assert.equal(count(),2);
  await job(submit(id),alice,409);
  await remove(id,1,alice,409);
  await remove(id,2);
  await get(id,alice,404);
  await save(id,draft,alice,409);
  await save(id,winner,alice,409);
  await job(submit(id,2),alice,409);
  assert.equal(count(),3);
  assert.equal(pool.sql('SELECT content FROM job_drafts WHERE id=?').get(id).content,null);
});

test('quota is per owner, releasing a slot does not allow old draft IDs to return',async t=>{
  const {alice,bob,api,save,remove,job}=await fixture(t);
  const ids=Array.from({length:21},()=>randomUUID());
  for(const id of ids.slice(0,20))await save(id);
  assert.equal((await api('drafts')).items.length,20);
  await save(ids[20],draft,alice,409);
  await save(randomUUID(),draft,bob);
  await save(ids[0],{...draft,revision:1,prompt:'满额仍可更新'});
  await remove(ids[0],2);
  await save(ids[20]);
  await job(submit(ids[1]));
  assert.equal((await api('drafts')).items.length,19);
  for(const id of ids.slice(0,2))await save(id,draft,alice,409);
});

test('ordered citations are recovered by coordinates only and missing counts are rechecked at save and dispatch',async t=>{
  const {api,save,get,job,alice,pool,upload}=await fixture(t);
  const id=randomUUID(),a=await upload(),b=await upload('保留正文'),c=await upload('已失效','消失.txt');
  const range={id:a,start:1,end:3},knowledge=[b,range,c],first={...draft,knowledge};
  assert.equal((await save(id,first)).referenceCount,3);
  const content=pool.sql('SELECT content FROM job_drafts WHERE id=?').get(id).content;
  assert.doesNotMatch(content,/重名|保留正文|🍎|消失\.txt/);
  const file={department,name:'重名.txt'};
  assert.deepEqual((await get(id)).knowledge,[{id:b,...file},{...range,...file},{id:c,department,name:'消失.txt'}]);
  await api('files/'+c+'/delete',{});
  const next=await get(id);
  assert.equal(next.missing,1);
  assert.ok(!JSON.stringify(next).includes(c));
  assert.deepEqual(next.knowledge,[{id:b,...file},{...range,...file}]);
  await save(id,{...draft,revision:1},alice,409);
  await save(id,{...draft,revision:1,missing:1,knowledge:[c]},alice,404);
  const update={...draft,revision:1,missing:1,knowledge:[range,b]};
  assert.equal((await save(id,update)).revision,2);
  assert.equal((await save(id,update)).revision,2);
  await save(id,{...update,missing:0},alice,409);
  assert.equal((await get(id)).missing,0);
  pool.sql("UPDATE documents SET department='异地' WHERE id=?").run(b);
  const current=await get(id);
  assert.equal(current.missing,1);
  assert.deepEqual(current.knowledge,[{...range,...file}]);
  await job(submit(id,2),alice,409);
  const final=submit(id,2,1);
  await job({...final,knowledge:[b]},alice,404);
  const receipt=await job({...final,knowledge:[range]});
  const actual=pool.get(receipt.id);
  assert.match(actual.prompt,/指定片段 2–3 \/ 4\]\n🍎$/u);
  assert.doesNotMatch(actual.prompt,/保留正文|已失效/);
});

test('scope changes and retired pins require a new choice, without guessing a same-name target',async t=>{
  const {api,pool,save,get,job,alice,admin,ops}=await fixture(t);
  const id=randomUUID(),staff=randomUUID();
  await save(id);
  const body={agents:['brief'],roles:[],revision:1};
  const {confirmation}=await api('users/Alice/scope/preview',body,admin);
  await api('users/Alice/scope',{...body,confirmation},admin);
  const current=await get(id);
  assert.deepEqual([current.agent,current.byRole,current.targetAllowed],['brief',true,false]);
  await job(submit(id),alice,403);
  await save(id,{...draft,revision:1},alice,403);
  await save(id,{...draft,revision:1,byRole:false});
  await job({...submit(id,2),byRole:false});
  const item={...draft,...route};
  await save(staff,item,ops);
  assert.deepEqual(await get(staff,ops),{...item,id:staff,revision:1,updatedAt:time,targetAllowed:true,pinAvailable:true});
  pool.enabled.delete(node);
  assert.equal((await get(staff,ops)).pinAvailable,false);
  await save(staff,{...item,revision:1},ops,409);
  await job({...submit(staff),...route},ops,409);
  assert.equal((await get(staff,ops)).revision,1);
  const receipt=await job({...submit(staff),...route,pin:''},ops);
  const actual=pool.get(receipt.id);
  assert.deepEqual([actual.pin,actual.tag,actual.skill,actual.desktop,actual.priority,actual.timeoutSec],
    ['',route.tag,route.skill,true,route.priority,route.timeoutSec]);
});

test('simultaneous submissions from two devices consume a draft once, including an interrupted response',async t=>{
  const {pool,api,save,get,job,alice,bob,upload}=await fixture(t);
  const id=randomUUID(),file=await upload(),other=randomUUID();
  await save(id,{...draft,knowledge:[file]});
  await save(other,draft);
  const body={...submit(id),knowledge:[file]},keys=[randomUUID(),randomUUID()];
  const answers=await Promise.all(keys.map(k=>job(body,alice,null,k)));
  assert.deepEqual(answers.map(r=>r.status).sort(),[201,409]);
  const index=answers.findIndex(r=>r.status===201);
  const first=answers[index].data,requestId=keys[index];
  assert.equal((await api('jobs/receipt',undefined,alice,200,requestId)).id,first.id);
  await api('jobs/receipt',undefined,bob,404,requestId);
  await api('jobs/receipt',undefined,alice,404,keys[1-index]);
  await get(id,alice,404);
  await save(id,{...draft,knowledge:[file]},alice,409);
  await api('files/'+file+'/delete',{});
  assert.deepEqual(await job(body,alice,200,requestId),{...first,duplicate:true});
  for(const source of [undefined,{id:other,revision:1,missing:0},{id,revision:2,missing:0},{id,revision:1,missing:1}])
    await job({...body,fromDraft:source},alice,409,requestId);
  for(const delta of [{prompt:'内容变化'},{title:'标题变化'},{agent:'writer',byRole:false},{knowledge:[]}]){
    await job({...body,...delta},alice,409,requestId);
  }
  assert.equal((await get(other)).id,other);
  assert.equal(pool.sql("SELECT count(*) n FROM audits WHERE action='jobs'").get().n,1);
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,1);
  const claim=pool.claim(node).job;
  assert.equal(claim.id,first.id);
  assert.doesNotMatch(JSON.stringify(claim),new RegExp(id+'|fromDraft|'+body.title));
  pool.finish({id:node,jobId:first.id,lease:claim.lease,ok:true,output:'ok'});
  const reusable=await api('jobs/'+first.id+'/draft');
  assert.equal(reusable.prompt,body.prompt);
  assert.equal(reusable.missing,1);
  assert.ok(!JSON.stringify(reusable).includes(id));
});

test('job, receipt and draft roll back together if validation or audit fails',async t=>{
  const {pool,alice,save,get,job,api}=await fixture(t);
  const id=randomUUID(),requestId=randomUUID();
  await save(id);
  const initial=await get(id),body=submit(id);
  await job({...body,prompt:' '},alice,400,requestId);
  assert.deepEqual(await get(id),initial);
  pool.db.exec(`CREATE TRIGGER fail_audit BEFORE INSERT ON audits
    WHEN NEW.action IN ('jobs','drafts/delete','drafts/update')
    BEGIN SELECT RAISE(ABORT,'fixture'); END;`);
  await job(body,alice,500,requestId);
  await api('jobs/receipt',undefined,alice,404,requestId);
  await save(id,{...draft,revision:1,prompt:'不会保存'},alice,500);
  await api(path(id)+'/delete',{revision:1},alice,500);
  assert.deepEqual(await get(id),initial);
  for(const table of ['jobs','grants','job_titles','job_inputs'])
    assert.equal(pool.sql('SELECT count(*) n FROM '+table).get().n,0);
  pool.db.exec('DROP TRIGGER fail_audit');
  await job(body,alice,201,requestId);
  await get(id,alice,404);
});

test('offboarding previews include live versions only, rotations preserve drafts and revocation clears content',async t=>{
  const {pool,admin,alice,api,get,save,remove}=await fixture(t);
  const id=randomUUID(),deleted=randomUUID();
  await save(id);
  await save(deleted);
  await remove(deleted);
  const intent={confirmId:'Alice',version:1};
  const view=()=>api('users/Alice/lifecycle',undefined,admin);
  const {token}=await api('users/Alice/rotate',intent,admin);
  await get(id,alice,401);
  assert.equal((await get(id,token)).prompt,draft.prompt);
  const before=await view();
  assert.equal(before.impact.drafts,1);
  assert.ok(!JSON.stringify(before).includes(id));
  const revoke=(confirmation,status=200)=>api('users/Alice/revoke',{...intent,version:2,confirmation},admin,status);
  await save(id,{...draft,revision:1,prompt:'账号更新后继续编辑'},token);
  const after=await view();
  assert.deepEqual(before.impact,after.impact);
  assert.notEqual(before.confirmation,after.confirmation);
  await revoke(before.confirmation,409);
  assert.equal((await get(id,token)).revision,2);
  await revoke(after.confirmation);
  await get(id,token,401);
  assert.equal(pool.sql('SELECT count(*) n FROM job_drafts WHERE content IS NOT NULL').get().n,0);
});

test('a pending body cannot save using old permissions or a rotated credential',async t=>{
  const {api,admin,server,base,alice}=await fixture(t);
  async function interrupted(change,status){
    const signal=AbortSignal.timeout(5000);
    const waiting=once(server,'request',{signal});
    const req=request(base+path(randomUUID())+'/save',{method:'POST',signal,
      headers:{Authorization:'Bearer '+alice,'Content-Type':'application/json'}});
    const response=once(req,'response',{signal});
    req.write(JSON.stringify(draft).slice(0,-1));
    await waiting;
    await change();
    req.end('}');
    const [res]=await response;
    res.resume();
    assert.equal(res.statusCode,status);
  }
  const body={agents:['writer'],roles:['brief','other'],revision:1};
  const {confirmation}=await api('users/Alice/scope/preview',body,admin);
  await interrupted(()=>api('users/Alice/scope',{...body,confirmation},admin),409);
  let replacement;
  await interrupted(async()=>{
    replacement=(await api('users/Alice/rotate',{confirmId:'Alice',version:1},admin)).token;
  },401);
  assert.deepEqual((await api('drafts',undefined,replacement)).items,[]);
});

test('normal upgrade and restart keep drafts, disaster recovery cannot revive a later submitted item',async t=>{
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(tmp,'drafts-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'state.db'),admin=key(),id=randomUUID(),original={...draft,...route,pin:''};
  const legacy=new Pool({file});
  try{legacy.event('旧版本','升级检查');}finally{legacy.close();}
  const start=location=>createPoolServer({file:location,admin,workers:{},accountingEnv:{},recoveryEnv:{}});
  const initial=start(file);
  try{
    initial.jobInputs.drafts.save(master,id,original);
  }finally{initial.server.close();await once(initial.server,'close');}
  const next=start(file);
  const env={SNAPSHOT_DIR:join(dir,'archive'),SNAPSHOT_KEY:randomBytes(32).toString('hex')};
  let archive;
  try{
    assert.equal(next.jobInputs.drafts.get(master,id).prompt,original.prompt);
    archive=await snapshot(next.pool.db,env);
    next.jobInputs.submit(master,submit(id),'restart');
    assert.equal(next.jobInputs.drafts.list(master).items.length,0);
  }finally{next.server.close();await once(next.server,'close');}
  const {output}=await recover(archive,join(dir,'restore'),env);
  const restored=start(output);
  try{
    assert.deepEqual(restored.jobInputs.drafts.list(master),{items:[],limit:20});
    assert.throws(()=>restored.jobInputs.drafts.save(master,id,original),{status:409});
    assert.throws(()=>restored.jobInputs.submit(master,submit(id),'retry'),{status:409});
    assert.equal(restored.pool.sql('SELECT count(*) n FROM jobs').get().n,0);
    assert.ok(restored.pool.sql("SELECT 1 FROM events WHERE kind='旧版本'").get());
    assert.equal(restored.jobInputs.drafts.save(master,randomUUID(),original).created,true);
  }finally{restored.server.close();await once(restored.server,'close');}
});
