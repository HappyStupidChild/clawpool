// Loopback controller and synthetic Workers only. Submit through the public
// application API so the pending queue is populated by the normal grant path.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const start=Date.UTC(2027,1,1),minute=60000,hour=60*minute,day=24*hour;
const token=()=>randomBytes(32).toString('base64url');
const report={id:'Report',description:'Private service description',nodes:['alpha'],agent:'main',approval:true,
  byRole:false,tag:'',skill:'',desktop:false,timeoutSec:300};
const desk={...report,id:'Desktop',agent:'editor',byRole:true,tag:'office',skill:'export.doc',desktop:true,timeoutSec:240};
const automatic={...report,id:'Auto',approval:false};
const approvalList='apps/approvals';
const path=(job,action='review')=>'apps/'+job.appId+'/jobs/'+job.id+'/'+action;
const ids=items=>items.map(item=>item.id);
const counts=({total,urgent,desktop})=>({total,urgent,desktop});
const name=id=>'部门 '+id;

async function fixture(t){
  let now=start;
  const admin=token(),workers={alpha:token(),beta:token()};
  const {server,pool}=createPoolServer({file:':memory:',admin,workers,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(route,body,key=admin,status=200){
    const headers={'Content-Type':'application/json'};
    if(key)headers.authorization='Bearer '+key;
    const r=await fetch(url+route,{method:body===undefined?'GET':'POST',headers,body:JSON.stringify(body),
      signal:AbortSignal.timeout(5000),redirect:'error'});
    assert.equal(r.headers.get('cache-control'),'no-store');
    const value=await r.json();
    assert.ok([status].flat().includes(r.status),route+' expected '+status+' got '+r.status+' '+(value.error??''));
    return value;
  }
  const worker=(id,verb,extra={})=>api('worker/'+verb,{id,instance:'instance-'+id,...extra},workers[id]);
  const beat=(id='alpha')=>worker(id,'heartbeat',{agents:['main','writer'],tags:['office'],slots:4,cpu:3,memory:10,
    mock:false,running:[],machine:{fingerprint:(id==='alpha'?'a':'b').repeat(64),checkedAt:now,ready:true,gateway:true,
      hostname:'private-host',skills:[],agents:[{id:'main',skills:[]},{id:'writer',skills:[{name:'export.doc',enabled:true,eligible:true}]}]}});
  for(const id of Object.keys(workers)){
    await beat(id);
    for(const agent of ['main','writer'])await api('nodes/'+id+'/agents/'+agent,{paused:false,roles:['editor'],limit:null});
  }
  const claim=async(id='alpha')=>(await worker(id,'claim')).job;
  const finish=job=>worker('alpha','finish',{jobId:job.id,lease:job.lease,ok:true,output:'private-output'});
  const member=async role=>(await api('users',{id:'person-'+role,role,department:'sales',agents:['main']},admin,201)).token;
  const issue=(id='Desk',days=3)=>api('apps',{id,name:name(id),days,maxActive:400,dailyLimit:1000,
    capabilities:[report,desk,automatic]},admin,201);
  const submit=async(app,requestId,cap=report,prompt='private-command '+requestId)=>{
    const body={requestId,capability:cap.id,prompt};
    const result=await api('v1/jobs',body,app.token,201);
    assert.equal(result.status,cap.approval?'pending':'queued');
    return {id:result.id,appId:app.id,name:name(app.id),capability:cap.id,requestId,createdAt:now,
      expiresAt:Math.min(now+hour,app.expiresAt),desktop:cap.desktop,agent:cap.agent,byRole:cap.byRole};
  };
  const page=(params={},key=admin,status=200)=>api(approvalList+'?'+new URLSearchParams(params),undefined,key,status);
  const review=(job,key,status)=>api(path(job),undefined,key,status);
  const decide=(job,verb='approve',decisionId=randomUUID(),key,status)=>api(path(job,verb),decisionId===null?{}:{decisionId},key,status);
  const cancel=(app,j)=>api('v1/jobs/'+j.id+'/cancel',{},app.token);
  const read=(app,j,status)=>api('v1/jobs/'+j.id,undefined,app.token,status);
  async function readOnly(fn){
    const writes=()=>pool.sql('SELECT total_changes() n').get().n;
    const before=writes();
    pool.db.exec('PRAGMA query_only=ON');
    try{await fn();}finally{pool.db.exec('PRAGMA query_only=OFF');}
    assert.equal(writes(),before);
  }
  return {admin,workers,api,member,issue,submit,page,review,decide,cancel,read,readOnly,beat,claim,finish,
    advance:ms=>{now+=ms;}};
}

test('stable cursor through more than 100 simultaneous requests survives disappearance of the cursor row and other changes',async t=>{
  const {api,issue,submit,page,cancel,decide}=await fixture(t);
  const app=await issue(),jobs=[];
  for(let i=0;i<137;i++)jobs.push(await submit(app,'r-'+i,i%2?desk:report));
  const state=await api('state');
  assert.equal(state.appApprovals.length,100);
  assert.equal(state.appApprovalCount,137);
  const first=await page();
  assert.equal(first.now,start);
  assert.deepEqual(counts(first),{total:137,urgent:0,desktop:68});
  assert.deepEqual(first.items,jobs.slice(0,25));
  assert.ok(first.nextAfter);
  assert.doesNotMatch(JSON.stringify(first),/prompt|private-command|private-host|description|approval|writer|office|lease/);
  await decide(jobs[0]);
  await cancel(app,jobs[24]);
  await decide(jobs[104],'reject');
  jobs.push(await submit(app,'later',desk));
  const remaining=jobs.filter((_,i)=>![0,24,104].includes(i));
  const tail=[];
  let cursor=first.nextAfter;
  for(let i=0;cursor;i++){
    assert.ok(i<6,'cursor must progress');
    const next=await page({after:cursor});
    assert.deepEqual(counts(next),{total:135,urgent:0,desktop:69});
    assert.ok(next.items.length>0 && next.items.length<=25);
    tail.push(...next.items);
    cursor=next.nextAfter;
  }
  assert.equal(cursor,null);
  assert.deepEqual(tail,jobs.slice(25).filter(j=>j!==jobs[104]));
  assert.equal(new Set(ids([...first.items,...tail])).size,first.items.length+tail.length);
  const filter={appId:app.id,desktop:1,capability:desk.id};
  const filtered=await page(filter);
  assert.deepEqual(counts(filtered),{total:69,urgent:0,desktop:69});
  const later=await page({after:filtered.nextAfter,capability:desk.id,desktop:1,appId:app.id});
  assert.deepEqual(later.items,remaining.filter(j=>j.desktop).slice(25,50));
  await page({...filter,after:first.nextAfter},undefined,400);
  await page({after:filtered.nextAfter,desktop:1},undefined,400);
});

test('earliest effective deadline wins and case-sensitive filters intersect down to an exact request in one app',async t=>{
  const {issue,submit,page,advance,review}=await fixture(t);
  const standard=await issue('Desk'),expiring=await issue('Soon',1);
  advance(day-12*minute);
  const oldest=await submit(standard,'Match',desk);
  advance(minute);
  const first=await submit(expiring,'Match',desk);
  const second=await submit(expiring,'match');
  advance(minute-1);
  assert.deepEqual(counts(await page()),{total:3,urgent:0,desktop:2});
  advance(1);
  const last=await submit(standard,'match',report);
  const list=await page();
  assert.deepEqual(counts(list),{total:4,urgent:2,desktop:2});
  assert.deepEqual(list.items,[first,second,oldest,last]);
  assert.equal((await review(first)).expiresAt,expiring.expiresAt);
  assert.equal((await review(oldest)).expiresAt,oldest.createdAt+hour);
  assert.deepEqual((await page({requestId:'Match'})).items,[first,oldest]);
  assert.deepEqual((await page({requestId:'match'})).items,[second,last]);
  assert.deepEqual((await page({urgent:1})).items,[first,second]);
  assert.deepEqual((await page({appId:'Desk',desktop:1})).items,[oldest]);
  const all={appId:'Soon',capability:'Desktop',requestId:'Match',urgent:1,desktop:1};
  const exact=await page(all);
  assert.deepEqual(counts(exact),{total:1,urgent:1,desktop:1});
  assert.deepEqual(exact.items,[first]);
  for(const patch of [{appId:'soon'},{appId:'Desk'},{capability:'desktop'},{capability:'Report'},{requestId:'match'}]){
    const empty=await page({...all,...patch});
    assert.deepEqual(counts(empty),{total:0,urgent:0,desktop:0});
    assert.deepEqual(empty.items,[]);
    assert.equal(empty.nextAfter,null);
  }
});

test('only a pending detail includes the full instruction and current capability, never in the list, decision or app API',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const {api,issue,submit,page,review,readOnly,claim,finish,read,decide,member,advance}=await fixture(t);
  const app=await issue(),authority=await member('admin');
  const suffix='🙂 private-command',prompt='文'.repeat(16000-suffix.length)+suffix;
  const task=await submit(app,'LongText',desk,prompt);
  const other=await submit(app,'Other',desk);
  await readOnly(async()=>{
    assert.deepEqual((await page()).items,[task,other]);
    assert.deepEqual(await review(task,authority),{...task,now:start,status:'pending',prompt,
      rule:{...desk,availability:'ready'},decision:null});
  });
  const state=await api('state');
  assert.ok(state.appApprovals[0].prompt.length<=81);
  assert.ok(!state.appApprovals[0].prompt.includes('private-command'));
  assert.equal(await claim(),null);
  advance(1000);
  const decisionId=randomUUID();
  const decision={actor:'person-admin',action:'approve',decisionId,at:start+1000};
  assert.deepEqual(await decide(task,'approve',decisionId,authority),{id:task.id,status:'queued',decision});
  const inspect=async status=>{
    const info=await review(task);
    assert.deepEqual(info,{...task,now:start+1000,status,prompt:'',rule:null,decision});
    const visible=await read(app,task);
    assert.equal(visible.status,status);
    assert.doesNotMatch(JSON.stringify(visible),/person-admin|decision|private-command|office|export\.doc|writer/);
  };
  await inspect('queued');
  assert.equal(await claim('beta'),null);
  const lease=await claim();
  assert.equal(lease.id,task.id);
  assert.equal(lease.prompt,prompt);
  assert.equal(lease.agent,'writer');
  assert.equal(lease.skill,desk.skill);
  await inspect('running');
  assert.equal((await review(other)).rule.availability,'busy');
  await finish(lease);
  await inspect('succeeded');
  assert.equal((await read(app,task)).output,'private-output');
  assert.equal((await review(other)).rule.availability,'ready');
  assert.deepEqual((await page()).items,[other]);
  await decide(task,'reject',randomUUID(),authority,409);
  assert.deepEqual((await review(task)).decision,decision);
});

test('requests expire at the exact approval, credential or queue boundary even without a cleanup tick',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const {api,issue,submit,page,review,readOnly,read,decide,advance}=await fixture(t);
  const app=await issue('Long'),short=await issue('Short',1);
  const pending=await submit(app,'pending');
  const approved=await submit(app,'approved');
  const {decision}=await decide(approved);
  const rawStatus=async job=>(await api('jobs/'+job.id)).status;
  advance(50*minute-1);
  assert.equal((await page()).urgent,0);
  advance(1);
  assert.deepEqual((await page({urgent:1})).items,[pending]);
  advance(10*minute-1);
  assert.equal((await review(pending)).status,'pending');
  advance(1);
  await readOnly(async()=>{
    assert.deepEqual((await page()).items,[]);
    assert.deepEqual(await review(pending),{...pending,now:start+hour,status:'cancelled',prompt:'',rule:null,decision:null});
    assert.equal((await review(approved)).status,'queued');
    assert.equal(await rawStatus(pending),'pending');
  });
  await decide(pending,'approve',randomUUID(),undefined,409);
  assert.equal((await review(pending)).decision,null);
  advance(day-hour-5*minute);
  const expiring=await submit(short,'before-end',desk);
  const later=await submit(app,'before-end',desk);
  advance(5*minute-1);
  assert.equal((await review(approved)).status,'queued');
  assert.equal((await review(expiring)).status,'pending');
  advance(1);
  await readOnly(async()=>{
    assert.deepEqual((await page()).items,[later]);
    assert.deepEqual(await review(expiring),{...expiring,now:start+day,status:'cancelled',prompt:'',rule:null,decision:null});
    assert.deepEqual(await review(approved),{...approved,now:start+day,status:'cancelled',prompt:'',rule:null,decision});
    assert.equal(await rawStatus(approved),'queued');
    assert.equal(await rawStatus(expiring),'pending');
  });
  await decide(expiring,'reject',randomUUID(),undefined,409);
  await read(short,expiring,401);
  assert.equal((await read(app,approved)).status,'cancelled');
  assert.deepEqual((await review(approved)).decision,decision);
  assert.equal((await review(later)).status,'pending');
});

test('legacy approvals and rejections stay distinct from app cancellations, grant edits, revocation and automatic jobs',async t=>{
  const {api,issue,submit,decide,review,cancel,read,page}=await fixture(t);
  const app=await issue();
  const accepted=await submit(app,'A',desk),rejected=await submit(app,'B',desk);
  const withdrawn=await submit(app,'C'),automaticJob=await submit(app,'D',automatic);
  const affected=await submit(app,'E',desk),kept=await submit(app,'F');
  assert.deepEqual(await decide(accepted,'approve',null),{id:accepted.id,status:'queued'});
  assert.deepEqual(await decide(rejected,'reject',null),{id:rejected.id,status:'cancelled'});
  const oldApproval={actor:'admin',action:'approve',at:start,decisionId:null};
  const oldRejection={...oldApproval,action:'reject'};
  assert.deepEqual((await review(accepted)).decision,oldApproval);
  assert.deepEqual((await review(rejected)).decision,oldRejection);
  await cancel(app,withdrawn);
  assert.deepEqual(await review(automaticJob),{...automaticJob,now:start,status:'queued',prompt:'',rule:null,decision:null});
  await decide(automaticJob,'approve',randomUUID(),undefined,409);
  const body={revision:0,dailyLimit:1000,maxActive:400,capabilities:[report,automatic]};
  const {confirmation}=await api('apps/Desk/grants/preview',body);
  await api('apps/Desk/grants/apply',{...body,confirmation,confirm:true,confirmId:app.id,changeId:randomUUID()});
  assert.deepEqual((await page()).items,[kept]);
  assert.equal((await read(app,accepted)).status,'cancelled');
  assert.deepEqual((await review(accepted)).decision,oldApproval);
  assert.equal((await review(affected)).decision,null);
  await api('apps/Desk/revoke',{});
  await read(app,accepted,401);
  assert.deepEqual((await page()).items,[]);
  for(const task of [accepted,rejected,withdrawn,automaticJob,affected,kept]){
    const receipt=task===accepted?oldApproval:task===rejected?oldRejection:null;
    assert.deepEqual(await review(task),{...task,now:start,status:'cancelled',prompt:'',rule:null,decision:receipt});
  }
  await decide(kept,'approve',randomUUID(),undefined,409);
  assert.equal((await review(kept)).decision,null);
});

test('racing administrators produce one decision and the receipt key is unique within its application',async t=>{
  const {api,admin,issue,submit,member,decide,review,read}=await fixture(t);
  const app=await issue(),other=await issue('Other'),second=await member('admin');
  const job=await submit(app,'shared'),peer=await submit(other,'shared');
  const variants=[
    {actor:'admin',action:'approve',at:start,decisionId:randomUUID()},
    {actor:'person-admin',action:'reject',at:start,decisionId:randomUUID()}
  ];
  const responses=await Promise.all(variants.map((v,i)=>decide(job,v.action,v.decisionId,i?second:admin,[200,409])));
  assert.equal(responses.filter(x=>x.error).length,1);
  const winner=responses.findIndex(x=>x.decision);
  const decision=variants[winner],status=winner===0?'queued':'cancelled';
  assert.deepEqual(responses[winner],{id:job.id,status,decision});
  // Recover a lost reply by looking up this exact job. Do not infer
  // whether an approval happened from its current execution status.
  assert.deepEqual((await review(job)).decision,decision);
  await decide(job,decision.action,decision.decisionId,winner?second:admin,409);
  const another=await submit(app,'different');
  await decide(another,'reject',decision.decisionId.toUpperCase(),undefined,409);
  assert.equal((await review(another)).status,'pending');
  assert.equal((await review(another)).decision,null);
  const accepted=await decide(peer,'approve',decision.decisionId);
  assert.equal(accepted.decision.decisionId,decision.decisionId);
  assert.equal((await read(other,peer)).status,'queued');
  assert.equal((await read(app,job)).status,status);
  const last=await submit(app,'last');
  const sameId=randomUUID();
  const two=await Promise.all([another,last].map(task=>decide(task,'approve',sameId,admin,[200,409])));
  assert.equal(two.filter(x=>x.error).length,1);
  for(const task of [another,last]){
    const info=await review(task);
    if(two.some(x=>x.id===task.id))assert.equal(info.decision.decisionId,sameId);
    else assert.equal(info.status,'pending');
  }
  await api('v1/jobs/'+job.id,undefined,other.token,404);
});

test('approval reads and decisions require a current administrator and the exact application owning the task',async t=>{
  const {admin,workers,api,issue,member,submit,page,review,decide}=await fixture(t);
  const app=await issue(),other=await issue('Other');
  const row=await submit(app,'personal');
  for(const [key,status] of [[null,401],[app.token,401],[other.token,401],[workers.alpha,401],
      [await member('operator'),403],[await member('employee'),403],[await member('viewer'),403]]){
    await page({},key,status);
    await review(row,key,status);
    for(const action of ['approve','reject'])await decide(row,action,randomUUID(),key,status);
  }
  for(const appId of ['desk',other.id,'missing']){
    const wrong={...row,appId};
    await review(wrong,admin,404);
    await decide(wrong,'approve',randomUUID(),admin,409);
  }
  await review({...row,id:randomUUID()},admin,404);
  const internal=await api('jobs',{agent:'main',prompt:'private internal work'},admin,201);
  await review({...row,id:internal.id},admin,404);
  assert.deepEqual((await page()).items,[row]);
  assert.equal((await review(row)).decision,null);
});

test('unknown or duplicate filters, incorrect methods, invalid decision IDs and extra fields are rejected without deciding',async t=>{
  const {admin,api,submit,issue,review,page}=await fixture(t);
  const row=await submit(await issue(),'malformed');
  for(const query of ['appId=','capability=x.y','requestId=a/b','requestId='+'x'.repeat(65),'desktop=0','desktop=true',
      'urgent=','urgent=2','urgent=01','after=','after=bad','limit=25','offset=0','approval=1','appId=Desk&appId=Desk',
      'requestId=r&requestId=r','desktop=1&desktop=1','capability=a&capability=a','urgent=1&urgent=1','after=a&after=b'])
    await api(approvalList+'?'+query,undefined,admin,400);
  await api(approvalList,{},admin,405);
  await api(path(row),{},admin,405);
  await api(path(row)+'?x=y',undefined,admin,400);
  for(const verb of ['approve','reject']){
    const route=path(row,verb);
    await api(route+'?requestId=1',{},admin,400);
    for(const body of [{decisionId:null},{decisionId:1},{decisionId:[]},{decisionId:''},{decisionId:'x'.repeat(36)},
      {actor:'admin'},{action:'reject'},{decisionId:randomUUID(),prompt:'changed'}])
      await api(route,body,admin,400);
  }
  assert.deepEqual((await page()).items,[row]);
  assert.equal((await review(row)).decision,null);
});

test('a rotation that changes pending deadlines invalidates the old cursor, avoiding duplicate pages',async t=>{
  const {api,issue,advance,submit,cancel,page,review}=await fixture(t);
  const app=await issue('Soon',1);
  advance(day-30*minute);
  const requests=[];
  for(let i=0;i<30;i++)requests.push(await submit(app,'entry-'+i));
  const first=await page();
  assert.deepEqual(first.items,requests.slice(0,25));
  assert.ok(first.nextAfter);
  await cancel(app,requests[24]);
  await api('apps/Soon/rotate',{days:2});
  await page({after:first.nextAfter},undefined,409);
  const fresh=await page();
  assert.equal(fresh.total,29);
  assert.ok(fresh.items.every(x=>x.expiresAt===x.createdAt+hour));
  assert.equal((await review(requests[0])).expiresAt,requests[0].createdAt+hour);
  // This rotation leaves every remaining submission deadline unchanged.
  await api('apps/Soon/rotate',{days:3});
  const last=await page({after:fresh.nextAfter});
  assert.equal(last.nextAfter,null);
  assert.deepEqual(ids([...fresh.items,...last.items]),ids(requests.filter((_,i)=>i!==24)));
});
