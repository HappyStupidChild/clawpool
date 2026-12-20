// Synthetic identities and jobs, using loopback and isolated temporary data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createPoolServer} from '../lib/http.mjs';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {Access,master} from '../lib/access.mjs';
import {Pool} from '../lib/pool.mjs';
import {sentJobs} from '../lib/job-sent.mjs';
import {recover,snapshot} from '../lib/snapshot.mjs';
import {trialVersion} from '../lib/trial-target.mjs';

const key=()=>randomBytes(32).toString('base64url');
const start=Date.UTC(2027,0,4,11,59,55),department='财务',node='mini-A',agent='writer';
const task={agent,prompt:'私有指令'},role={...task,agent:'brief',byRole:true};
const empty={all:0,queued:0,running:0,review:0,succeeded:0,failed:0,cancelled:0};

async function fixture(t){
  t.mock.timers.enable({apis:['setInterval']});
  const admin=key().slice(0,32),worker=key(),integration={token:key(),agent,pin:node};
  let now=start;
  const {pool:p,server,fleet,schedules,workflows,jobInputs}=createPoolServer({admin,workers:{[node]:worker},integration,
    file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,body,token=admin,status=200,requestId){
    const response=await fetch(base+path,{method:body===undefined?'GET':'POST',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json',...(requestId?{'Idempotency-Key':requestId}:{})},
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
    const data=await response.json();
    assert.equal(response.status,status,path+' '+(data.error??''));
    assert.equal(response.headers.get('cache-control'),'no-store');
    return data;
  }
  const issue=(id,role='employee')=>p.access.issue({id,role,department,agents:[agent],
    roles:role==='employee'?['brief']:[]},master).token;
  const alice=issue('Alice'),bob=issue('Bob'),ops=issue('Ops','operator'),viewer=issue('Viewer','viewer');
  const second=issue('Second','admin');
  fleet.heartbeat({id:node,instance:'synthetic',agents:[agent],tags:['local'],slots:3,cpu:5,memory:10,mock:false,running:[],
    machine:{fingerprint:'a'.repeat(64),gateway:true,managed:true,ready:true,checkedAt:now,skills:[],agents:[{id:agent}]}});
  fleet.settings(node,{department});
  await api('nodes/'+node+'/agents/'+agent,{roles:['brief'],limit:2,paused:false});
  const post=(body,who=alice,status=201,id)=>api('jobs',body,who,status,id);
  const sent=(body={},who=alice,status=200)=>api('jobs/sent',body,who,status);
  return {p,api,admin,second,worker,integration,workflows,alice,bob,ops,viewer,post,sent,jobInputs,
    at(time){now=time;},tick(){now+=5000;schedules.tick();}};
}

test('private titles are immutable, absent from dispatch, copies, public history and receipts',async t=>{
  const {p,api,admin,alice,bob,ops,second,post,sent}=await fixture(t);
  const title='财务 一部 Note_A%';
  assert.deepEqual(await sent(),{now:start,page:1,pageSize:20,anchor:'',total:0,counts:empty,items:[]});
  const receipt=await post({...role,title:'  '+title+'  '},alice,201,'my-key');
  const {id}=receipt;
  assert.deepEqual(receipt,{id});
  assert.deepEqual(await post({...role,title},alice,200,'my-key'),{id,duplicate:true});
  await post({...role,title:'另一份'},alice,409,'my-key');
  await post(role,alice,409,'my-key');
  const assignment=p.claim(node).job;
  assert.equal(assignment.id,id);
  assert.equal(assignment.agent,agent);
  assert.equal(assignment.prompt,task.prompt);
  assert.equal((await sent()).items[0].status,'running');
  p.finish({id:node,jobId:id,lease:assignment.lease,ok:true,output:'私有结果'});
  const draft=await api('jobs/'+id+'/draft',undefined,alice);
  const outside=[assignment,p.get(id),draft,await api('jobs/receipt',undefined,alice,200,'my-key'),
    p.sql('SELECT * FROM events').all(),p.sql('SELECT * FROM audits').all(),
    p.sql('SELECT * FROM grants').all(),p.sql('SELECT * FROM job_inputs').all()];
  for(const who of [alice,admin,ops,second]){
    outside.push(await api('jobs/'+id,undefined,who),await api('jobs',undefined,who),await api('state',undefined,who));
  }
  assert.equal(JSON.stringify(outside).includes(title),false);
  const writes=()=>p.sql('SELECT total_changes() n').get().n;
  const before=writes();
  assert.deepEqual(await sent(),{now:start,page:1,pageSize:20,anchor:id,total:1,counts:{...empty,all:1,succeeded:1},
    items:[{id,agent:'brief',title,status:'succeeded',byRole:true,createdAt:start,updatedAt:start,
      attempts:1,maxAttempts:1,resolved:false}]});
  for(const q of ['   ','   财务 一部  ','nOtE_a%','BRIEF',id.toUpperCase()])assert.equal((await sent({q})).total,1);
  for(const q of [agent,node,'私有','my-key','%A','_%','note%','n_te'])assert.equal((await sent({q})).total,0);
  for(const who of [bob,admin,ops,second]){
    assert.equal((await sent({},who)).anchor,'');
    assert.deepEqual(await sent({anchor:id},who,409),await sent({anchor:'not-found'},who,409));
  }
  assert.equal(writes(),before);
  const copy=await post({...task,copyOf:{id,attempts:1,updatedAt:start}});
  assert.deepEqual((await sent()).items.map(j=>[j.id,j.title]),[[copy.id,''],[id,title]]);
  for(const [index,who] of [bob,admin,ops,second].entries()){
    const label='不同账号'+index;
    const own=await post({...task,title:label},who,201,'my-key');
    assert.deepEqual((await sent({},who)).items.map(j=>[j.id,j.title]),[[own.id,label]]);
    assert.equal((await sent({q:label})).total,0);
  }
});

test('same-time pagination keeps a private insertion anchor even when the clock moves backwards',async t=>{
  const {p,sent,jobInputs,at}=await fixture(t);
  const actor=p.access.identity('Alice'),peer=p.access.identity('Bob');
  const ids=[];
  for(let i=0;i<45;i++){
    ids.unshift(jobInputs.submit(actor,{...task,title:'分页 '+i}).id);
    jobInputs.submit(peer,task);
  }
  const first=await sent();
  const anchor=first.anchor;
  assert.equal(anchor,ids[0]);
  assert.equal(first.total,45);
  assert.equal(first.items.length,20);
  const later=jobInputs.submit(actor,task).id;
  at(start-1);
  const backdated=jobInputs.submit(actor,task).id;
  at(start);
  for(const body of [{},{q:'不存在'},{status:'failed'}])assert.equal((await sent(body)).anchor,backdated);
  assert.equal((await sent()).items[0].id,later);
  const second=await sent({page:2,anchor}),third=await sent({page:3,anchor});
  assert.equal(second.anchor,anchor);
  assert.equal(third.total,45);
  assert.deepEqual([...first.items,...second.items,...third.items].map(j=>j.id),ids);
  assert.deepEqual((await sent({page:4,anchor})).items,[]);
  assert.equal((await sent({page:1_000_000,anchor})).total,45);
  assert.deepEqual((await sent({q:'分页 1',anchor})).items.map(j=>j.id),ids.filter((id,i)=>String(44-i).startsWith('1')));
  p.action(ids[0],'cancel');
  const current=await sent({anchor,status:'cancelled'});
  assert.deepEqual(current.counts,{...empty,all:45,queued:44,cancelled:1});
  assert.deepEqual(current.items.map(j=>j.id),[ids[0]]);
});

test('period uses inclusive creation times and counts all matching outcomes before the status filter',async t=>{
  const {p,post,sent,at}=await fixture(t);
  const day=86400000;
  const cases=[['queued',day],['running',day+1],['review',7*day],['succeeded',7*day+1],
    ['failed',30*day],['cancelled',30*day+1]];
  const ids={};
  for(const [status,age] of cases){
    at(start-age);
    const {id}=await post({...task,title:'月报'});
    ids[status]=id;
    p.sql('UPDATE jobs SET status=?,updatedAt=? WHERE id=?').run(status,start,id);
  }
  p.sql('INSERT INTO resolutions VALUES(?,?,?,?)').run(ids.cancelled,'admin','私有核对备注',start);
  at(start);
  await post({...task,title:'其他'});
  for(const [period,n] of [['24h',1],['7d',3],['30d',5],['',6]]){
    const list=await sent({period,q:'月报'});
    assert.equal(list.total,n);
    assert.deepEqual(list.items.map(j=>j.id),Object.values(ids).slice(0,n));
    const counts={...empty,all:n};
    for(const [status] of cases.slice(0,n))counts[status]=1;
    assert.deepEqual(list.counts,counts);
    for(const [status] of cases){
      const filtered=await sent({period,status,q:'月报',anchor:list.anchor});
      assert.deepEqual(filtered.counts,counts);
      assert.equal(filtered.total,counts[status]);
      assert.deepEqual(filtered.items,list.items.filter(j=>j.status===status));
    }
  }
  const list=await sent({status:'cancelled'});
  assert.equal(list.items[0].resolved,true);
  assert.equal(JSON.stringify(list).includes('私有核对备注'),false);
});

test('only individual manual user grants count, including eligible old rows without request metadata',async t=>{
  const {api,p,admin,integration,workflows,sent,post,tick,alice,bob}=await fixture(t);
  const plan={...task,name:'每日计划',zone:'UTC',time:'12:00',days:[1],limit:1};
  const {slots}=await api('schedules/preview',plan);
  await api('schedules',{...plan,confirm:true,expectedNextAt:slots[0]},admin,201,'daily');
  tick();
  const {jobId:scheduled}=p.sql('SELECT jobId FROM schedule_runs').get();
  const version=trialVersion(p.nodes()[0],agent);
  const trial=(await api('trials',{confirm:true,targets:[{node,agent,version}]},admin,201,'accept')).items[0].jobId;
  const {id:workflow}=workflows.start({name:'汇总',steps:[task,task]},'admin');
  const step=workflows.list().find(row=>row.id===workflow).jobId;
  const {token}=p.apps.issue({id:'flow',name:'外部',capabilities:[
    {id:'brief',agent,nodes:[node],approval:false,description:'测试'}
  ]});
  const ext=await api('v1/jobs',{capability:'brief',requestId:'one',prompt:task.prompt},token,201);
  const bridge=await api('integration/jobs',{prompt:task.prompt},integration.token,201,'one');
  assert.equal((await sent({},admin)).total,0);
  for(const anchor of [scheduled,trial,step,ext.id,bridge.id,p.create(task).id]){
    await sent({anchor},admin,409);
  }
  const actor=p.access.identity('Alice');
  const old=p.access.job(actor,task,'old').id,unkeyed=p.access.job(actor,task).id;
  p.sql('INSERT INTO job_input_holds VALUES(?)').run(unkeyed);
  assert.deepEqual((await sent()).items.map(j=>[j.id,j.title]),[[unkeyed,''],[old,'']]);
  assert.deepEqual(await post(task,alice,200,'old'),{id:old,duplicate:true});
  await post({...task,title:'不能补写'},alice,409,'old');
  const staff=p.access.job(master,task).id;
  assert.deepEqual((await sent({},admin)).items.map(j=>j.id),[staff]);
  for(const [id,who] of [[old,alice],[staff,admin]]){
    p.sql('UPDATE grants SET department=? WHERE job=?').run('不符部门',id);
    assert.ok(!(await sent({},who)).items.some(j=>j.id===id));
    await sent({anchor:id},who,409);
  }
  const mine=await post({...task,title:'个人标签'});
  p.sql('UPDATE grants SET owner=? WHERE job=?').run('user:Bob',mine.id);
  await sent({anchor:mine.id},alice,409);
  assert.equal((await sent({},bob)).items[0].title,'');
});

test('strict POST, current credentials and bounded single-line input with no accidental secret echoes',async t=>{
  const {api,p,admin,alice,worker,viewer,integration,sent,post}=await fixture(t);
  for(const token of [worker,key(),integration.token])await sent({},token,401);
  await sent({},viewer,403);
  await sent({q:admin},admin,400);
  await post({...task,title:admin},admin,400);
  await api('jobs/sent',undefined,alice,405);
  await api('jobs/sent?agent=writer',{},alice,400);
  await sent({q:'x'.repeat(32768)},alice,413);
  for(const body of [[],null,{owner:'Alice'},{department},{agent},{pageSize:200},{page:'2'},{page:0},
    {page:1.5},{page:1_000_001},{status:'all'},{status:['queued']},{status:'pending'},{period:'today'},
    {period:'toString'},{period:null},{period:['30d']},{anchor:null},{anchor:'../x'},{anchor:'a'.repeat(65)},
    {q:'😀'.repeat(33)},{q:alice},{q:'x'.repeat(43)},{q:'A'.repeat(64)}])await sent(body,alice,400);
  for(const value of [null,1,true,[],{},'\n单行','tab\t','\u0000','\u2028','\u2029','\u2066','\ud800',
    'tOKEn = HiddenValue','令牌：秘密','Bearer abc123456','ｐａｓｓｗｏｒｄ＝秘密','a@example.com',
    'sk-'+'k'.repeat(16),'-----BEGIN PRIVATE KEY-----','http://user:pass@host']){
    for(const result of [await sent({q:value},alice,400),await post({...task,title:value},alice,400)]){
      if(typeof value==='string')assert.ok(!result.error.includes(value));
    }
  }
  await post({...task,title:'😀'.repeat(20)+' '},alice,400);
  assert.equal((await sent()).total,0);
  const title='😀'.repeat(20);
  await post({...task,title});
  assert.equal((await sent({q:'😀'.repeat(32)})).total,0);
  assert.equal((await sent({q:title})).items[0].title,title);
  const {id}=await post({...task,title:'   '},alice,201,'blank');
  assert.deepEqual(await post(task,alice,200,'blank'),{id,duplicate:true});
  assert.equal(p.sql('SELECT count(*) n FROM job_titles').get().n,1);
  const {token}=await api('users/Alice/rotate',{confirmId:'Alice',version:1});
  await sent({},alice,401);
  assert.deepEqual((await sent({},token)).items.map(j=>j.title),['',title]);
  await api('users/Alice/revoke',{});
  await sent({},token,401);
});

test('upgrades, transaction rollback and encrypted restore keep titles tied to their original author',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(tmp,'sent-'));
  const file=join(dir,'old.db');
  const old=new Pool({file});
  let legacy;
  try{
    legacy=new Access(old).job(master,task,'earlier').id;
  }finally{old.close();}
  const open=async file=>{
    const app=createPoolServer({admin:key(),workers:{},accountingEnv:{},recoveryEnv:{},file});
    app.server.listen(0,'127.0.0.1');
    await once(app.server,'listening');
    return app;
  };
  const close=app=>new Promise(resolve=>app.server.close(resolve));
  try{
    const app=await open(file);
    const title='升级后的个人标题';
    let restored,former,id;
    try{
      const {pool,jobInputs}=app;
      assert.deepEqual(sentJobs(pool,master,{}).items.map(j=>[j.id,j.title]),[[legacy,'']]);
      assert.throws(()=>pool.transaction(()=>{
        jobInputs.submit(master,{...task,title},'once');
        throw new Error('rollback');
      }),/rollback/);
      assert.equal(sentJobs(pool,master,{}).total,1);
      assert.equal(pool.sql('SELECT count(*) n FROM job_titles').get().n,0);
      id=jobInputs.submit(master,{...task,title},'once').id;
      pool.access.issue({id:'Former',role:'operator'},master);
      former=pool.access.identity('Former');
      jobInputs.submit(former,{...task,title:'他人标题'});
      const env={SNAPSHOT_DIR:join(dir,'backups'),SNAPSHOT_KEY:randomBytes(32).toString('hex')};
      const archive=await snapshot(pool.db,env);
      restored=(await recover(archive,join(dir,'restore'),env)).output;
    }finally{await close(app);}
    const after=await open(restored);
    try{
      assert.throws(()=>sentJobs(after.pool,former,{}),{status:403});
      assert.deepEqual(sentJobs(after.pool,master,{}).items.map(j=>[j.id,j.title]),[[id,title],[legacy,'']]);
    }finally{await close(after);}
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a partial success remains completed in personal dispatch and history, with no output returned or viewer hint',async t=>{
  const {p,api,post,sent,alice,bob,ops,viewer}=await fixture(t);
  const {id}=await post(task);
  const {job}=p.claim(node);
  p.finish({id:node,jobId:id,lease:job.lease,ok:true,output:'private text\n[仅返回文本，附件未传输]'});
  const read=async who=>(await api('state',undefined,who)).jobs;
  for(const item of [(await sent()).items[0],(await read(alice))[0],(await read(ops))[0],
    (await api('jobs?status=succeeded',undefined,alice)).jobs[0]]){
    assert.equal(item.status,'succeeded');
    assert.equal(item.outputWarning,'omitted');
    assert.ok(!Object.hasOwn(item,'output'));
  }
  assert.deepEqual(await read(bob),[]);
  assert.ok(!Object.hasOwn((await read(viewer))[0],'outputWarning'));
});
