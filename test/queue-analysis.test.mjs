// Synthetic Worker reports, authenticated loopback HTTP and an in-memory queue.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash,randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {Pool} from '../lib/pool.mjs';
import {Access} from '../lib/access.mjs';
import {Applications} from '../lib/apps.mjs';
import {diagnose} from '../lib/queue.mjs';
import {queueAnalysis,queueInspection} from '../lib/queue-analysis.mjs';
import {trialVersion} from '../lib/trial-target.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

const token=()=>randomBytes(32).toString('base64url');
const start=Date.UTC(2027,0,4,8,59),minute=60_000,day=24*60*minute;
const path='queue/analysis';
const ids=page=>page.items.map(j=>j.id);
const options=detail=>detail.options.map(o=>o.id).sort();
const counts={ready:0,busy:0,unavailable:0};
const causes={ready:0,desktop:0,capacity:0,quota:0,skill:0,agent:0,health:0,delivery:0,tag:0,paused:0,offline:0,scope:0,authority:0,expired:0};
const summary={total:0,...counts,freeSlots:0};
const prompt='private-instruction',main={agent:'main'},editor={agent:'Editor',byRole:true};
const usable={name:'Export.v2',enabled:true,eligible:true};
const roster=[{id:'main',skills:[usable]},{id:'writer',skills:[usable]},{id:'reader',skills:[]}];
const hidden=/private-|CLAWPOOL_OK|requestId|requestKey|fingerprint|hostname|prompt|output|lease|department|employeeId|owner|credential/;

async function fixture(t,nodes=['MacA','MacB','MacC']){
  t.mock.timers.enable({apis:['setInterval']});
  let now=start;
  const admin=token(),workers=Object.fromEntries(nodes.map(id=>[id,token()]));
  const integration={id:'private-bridge',token:token(),agent:'main',nodes:[nodes.at(-1)],tag:'Blue'};
  const {server,pool,schedules,workflows}=createPoolServer({admin,workers,integrations:[integration],
    file:':memory:',accountingEnv:{},recoveryEnv:{},clock:()=>now});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(route,body,key=admin,status=200,requestId){
    const headers={'Content-Type':'application/json'};
    if(key)headers.Authorization='Bearer '+key;
    if(requestId!==undefined)headers['Idempotency-Key']=requestId;
    const r=await fetch(base+route,{method:body===undefined?'GET':'POST',headers,body:JSON.stringify(body),
      signal:AbortSignal.timeout(5000),redirect:'error'});
    const data=await r.json();
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.equal(r.status,status,route+' '+(data.error??''));
    return data;
  }
  const member=async(role,id='private-'+role)=>(await api('users',{
    id,role,department:'Sales',agents:['main'],...(role==='employee'?{roles:['Editor']}:{})
  },admin,201)).token;
  const application=(rule={},days=7)=>api('apps',{id:'Partner',name:'private-company',days,capabilities:[
    {id:'MakeReport',description:'private-description',agent:'main',nodes:[nodes[0]],approval:false,...rule}
  ]},admin,201);
  const appJob=async(key,requestId='private-reference')=>
    (await api('v1/jobs',{prompt,requestId,capability:'MakeReport'},key,201)).id;
  const bridge=async(requestId='private-source')=>
    (await api('integration/jobs',{prompt},integration.token,201,requestId)).id;
  const worker=(id,verb,body={})=>api('worker/'+verb,{id,instance:'private-instance-'+id,...body},workers[id]);
  const beat=(id=nodes[0],{machine,...patch}={})=>worker(id,'heartbeat',{
    workerVersion:releaseVersion,agents:roster.map(r=>r.id),slots:4,delivery:undefined,running:[],cpu:8,memory:20,
    tags:['Blue'],mock:false,...patch,machine:{agents:roster,skills:[usable],ready:true,gateway:true,checkedAt:now,
      fingerprint:createHash('sha256').update(id).digest('hex'),managed:true,hostname:'private-host',error:'private-log',
      model:'vendor/local',version:'2027.1.4',...machine}
  });
  const claim=async(id=nodes[0])=>(await worker(id,'claim')).job;
  const finish=(id,job,ok=true)=>worker(id,'finish',{jobId:job.id,lease:job.lease,ok,output:'private-result'});
  const submit=async(input={},key)=>(await api('jobs',{...main,prompt,...input},key,201)).id;
  const node=(id,action,data={})=>api('nodes/'+id+'/'+action,data);
  const policy=(id,agent,patch={})=>node(id,'agents/'+agent,{limit:2,roles:['Editor'],paused:false,...patch});
  const list=(body={},key,status)=>api(path,body,key,status);
  const detail=(id,key,status)=>api('queue/'+id+'/inspection',undefined,key,status);
  async function compare(id,query){
    const preview=await api('dispatch/preview',query);
    const {preferred,...expected}=preview.summary;
    const actual=await detail(id);
    assert.deepEqual(actual.summary,expected);
    assert.equal(actual.availability,preview.availability);
    assert.deepEqual(options(actual),preview.options.map(n=>n.id).sort());
    for(const item of actual.options){
      const match=preview.options.find(n=>n.id===item.id);
      for(const field of ['id','name','availability','reason','action','active','slots','freeSlots','candidate','agents'])
        assert.deepEqual(item[field],match[field],item.id+' '+field);
    }
    return actual;
  }
  return {admin,workers,integration,pool,schedules,workflows,api,member,application,appJob,bridge,beat,claim,
    finish,submit,node,policy,list,detail,compare,advance:ms=>{now+=ms;}};
}

async function readOnly(pool,fn){
  const writes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=writes();
  pool.db.exec('PRAGMA query_only=ON');
  try{await fn();assert.equal(writes(),before);}
  finally{pool.db.exec('PRAGMA query_only=OFF');}
}

test('a standalone pool can diagnose before and after attaching only the application module',async t=>{
  const p=new Pool({file:':memory:'});
  t.after(()=>p.db.close());
  const {id}=p.create({...main,prompt});
  function verify(){
    assert.equal(diagnose(p,id).availability,'unavailable');
    assert.equal(queueInspection(p,id).source,'manual');
    assert.deepEqual(ids(queueAnalysis(p,{})),[id]);
  }
  await readOnly(p,verify);
  const apps=new Applications(p,new Access(p));
  await readOnly(p,()=>{
    verify();
    const job=p.get(id);
    apps.annotate([job],p.nodes());
    assert.equal(job.waitReason,diagnose(p,id).reason);
  });
});

test('only staff inspect the queue; reads do not expire a lease and never expose instructions, results, identities or credentials',async t=>{
  const {api,pool,admin,workers,integration,member,application,appJob,bridge,beat,node,claim,finish,submit,
    list,detail,advance}=await fixture(t);
  assert.deepEqual(await list(),{now:start,page:1,pageSize:25,total:0,thresholdSeconds:300,counts,causes,
    oldestAt:null,longCount:0,items:[]});
  await beat();
  await node('MacA','settings',{department:'Sales'});
  const op=await member('operator'),employee=await member('employee'),viewer=await member('viewer');
  const {token:app}=await application();
  const done=await submit();
  await finish('MacA',await claim());
  const live=await submit();
  const running=await claim();
  const own=await submit({},employee);
  const appId=await appJob(app),external=await bridge();
  for(const key of [null,workers.MacA,integration.token,app,employee,viewer]){
    const status=key===employee||key===viewer?403:401;
    await list({},key,status);
    await detail(own,key,status);
    await detail(appId,key,status);
  }
  await detail('unknown',op,404);
  await detail(done,op,409);
  await detail(live,op,409);
  advance(46_000);
  await readOnly(pool,async()=>{
    const page=await list(),personal=await detail(own),application=await detail(appId),linked=await detail(external);
    assert.deepEqual(page,await list({},op));
    assert.deepEqual(personal,await detail(own,op));
    assert.deepEqual(application,await detail(appId,op));
    assert.deepEqual(ids(page),[own,appId,external]);
    assert.deepEqual(page.items.map(j=>j.source),['employee','app','integration']);
    assert.deepEqual(page.causes,{...causes,offline:3});
    assert.equal(personal.options[0].active,1);
    assert.equal(personal.options[0].candidate,null);
    assert.equal((await api('jobs/'+live)).status,'running');
    const text=JSON.stringify([page,personal,application,linked]);
    assert.doesNotMatch(text,hidden);
    for(const secret of [admin,op,employee,app,workers.MacA,integration.token,running.lease,live,done])
      assert.ok(!text.includes(secret));
  });
});

test('department, role, approved app nodes and integration constraints agree with real claims; pending jobs have no queue entry',async t=>{
  const {api,member,application,appJob,bridge,beat,node,policy,submit,claim,finish,list,detail,compare,advance}=await fixture(t);
  for(const id of ['MacA','MacB','MacC']){
    await beat(id);
    await policy(id,'writer');
    await node(id,'settings',{department:id==='MacA'?'Sales':'Operations',name:'Room '+id});
  }
  const employee=await member('employee');
  const target=await submit(editor,employee);
  const personal=await compare(target,{...editor,employeeId:'private-employee'});
  assert.deepEqual(options(personal),['MacA']);
  assert.equal(personal.source,'employee');
  assert.equal(personal.options[0].candidate,'writer');
  assert.equal(await claim('MacB'),null);
  const first=await claim('MacA');
  assert.equal(first.id,target);
  assert.equal(first.agent,'writer');
  await detail(target,undefined,409);
  await finish('MacA',first);
  const {token:app}=await application({...editor,approval:true,desktop:true,nodes:['MacB','MacC'],tag:'Blue',skill:'Export.v2'});
  const job=await appJob(app);
  assert.equal((await list()).total,0);
  await detail(job,undefined,409);
  advance(minute);
  await api('apps/Partner/jobs/'+job+'/approve',{});
  await beat();
  await beat('MacB',{machine:{agents:roster.map(a=>a.id==='writer'?{...a,skills:[]}:a)}});
  await beat('MacC',{tags:[]});
  const query={appId:'Partner',capability:'MakeReport'};
  const blocked=await compare(job,query);
  assert.deepEqual(options(blocked),['MacB','MacC']);
  assert.equal(blocked.cause,'skill');
  assert.equal(blocked.availability,'unavailable');
  assert.equal(blocked.since,start+minute);
  assert.deepEqual(blocked.summary,{...summary,total:2,unavailable:2});
  for(const node of ['MacA','MacB','MacC'])assert.equal(await claim(node),null);
  await beat('MacC');
  const ready=await compare(job,query);
  assert.equal(ready.cause,'ready');
  assert.deepEqual(ready.summary,{...summary,total:2,ready:1,unavailable:1,freeSlots:1});
  for(const q of ['PartNeR','Makereport','Blue',' EDITOR ','export.V2',job.toUpperCase()])
    assert.deepEqual(ids(await list({q,source:'app',desktop:true,byRole:true})),[job]);
  assert.equal((await list({q:'MacC'})).total,0);
  assert.equal((await list({q:'private-reference'})).total,0);
  const second=await claim('MacC');
  assert.equal(second.id,job);
  assert.equal(second.agent,'writer');
  await finish('MacC',second);
  const external=await bridge();
  const linked=await detail(external);
  assert.deepEqual(options(linked),['MacC']);
  assert.equal(linked.source,'integration');
  assert.equal(linked.tag,'Blue');
  assert.equal(linked.pin,'');
  assert.equal(await claim('MacA'),null);
  assert.equal(await claim('MacB'),null);
  assert.equal((await claim('MacC')).id,external);
});

test('direct and role routes share agent limits, physical concurrency and exactly one desktop lock',async t=>{
  const {api,beat,policy,submit,claim,finish,list,detail,compare}=await fixture(t,['MacA']);
  await beat('MacA',{slots:3});
  await policy('MacA','main');
  await policy('MacA','writer');
  const query={...editor,skill:'Export.v2',tag:'Blue',pin:'MacA'};
  const roleId=await submit({...query,priority:4});
  const initial=await compare(roleId,query);
  assert.equal(initial.summary.freeSlots,3);
  const row=(await list()).items[0];
  assert.deepEqual(row,{id:roleId,...query,desktop:false,priority:4,attempts:0,since:start,source:'manual',
    appId:'',capability:'',availability:'ready',cause:'ready',reason:initial.reason,action:initial.action,
    summary:{...summary,total:1,ready:1,freeSlots:3}});
  const first=await claim();
  assert.equal(first.id,roleId);
  assert.equal(first.agent,initial.options[0].candidate);
  const desk=await submit({...query,desktop:true});
  const desktop=await detail(desk);
  assert.equal(desktop.summary.freeSlots,1);
  const second=await claim();
  assert.equal(second.id,desk);
  assert.notEqual(first.agent,second.agent);
  assert.equal(second.agent,desktop.options[0].candidate);
  const locked=await submit({...query,desktop:true});
  const free=await submit(query);
  assert.equal((await compare(locked,{...query,desktop:true})).cause,'desktop');
  assert.equal((await compare(free,query)).summary.freeSlots,1);
  const third=await claim();
  assert.equal(third.id,free);
  const full=await submit(query);
  assert.equal((await detail(full)).cause,'capacity');
  const occupants=(await detail(locked)).options[0].occupants;
  assert.equal(occupants.length,3);
  assert.deepEqual(occupants[0],{agent:second.agent,desktop:true,startedAt:start});
  assert.deepEqual(occupants.slice(1).map(x=>x.agent).sort(),[first.agent,third.agent].sort());
  assert.equal((await detail(locked)).cause,'desktop');
  const running=await api('executions/history',{node:'MacA',filter:'running'});
  assert.deepEqual(running.items.filter(run=>run.desktop).map(run=>run.id),[second.id]);
  assert.equal(await claim(),null);
  assert.deepEqual((await list()).causes,{...causes,desktop:1,capacity:1});
  await finish('MacA',second);
  assert.equal((await detail(locked)).options[0].occupants.some(run=>run.desktop),false);
  await policy('MacA','main',{limit:1});
  await policy('MacA','writer',{limit:1});
  const occupied=new Set([first.agent,third.agent]).size;
  assert.equal((await detail(full)).summary.freeSlots,2-occupied);
  await api('jobs/'+locked+'/cancel',{expectedAttempt:0});
  await detail(locked,undefined,409);
  await finish('MacA',third);
  await finish('MacA',first);
  assert.equal((await detail(full)).summary.freeSlots,2);
  assert.equal((await claim()).id,full);
});

test('mixed routes show the closest candidate and allow registered, unreachable and unregistered pins to be distinguished',async t=>{
  const {api,beat,node,submit,list,claim,detail,compare}=await fixture(t);
  const route={...main,tag:'Blue',skill:'Export.v2'};
  const target=await submit(route);
  const unknown={...route,pin:'unregistered'};
  const missing=await submit(unknown);
  const waiting=await submit({...route,pin:'MacC'});
  const scope=await compare(missing,unknown);
  assert.equal(scope.cause,'scope');
  assert.deepEqual(options(scope),['unregistered']);
  assert.equal((await detail(waiting)).cause,'offline');
  const check=async cause=>{
    const result=await compare(target,route);
    assert.equal(result.cause,cause);
    assert.ok(result.action.length>0&&result.reason.length>0);
    const row=(await list({q:target})).items[0];
    const {now,options:machines,...current}=result;
    assert.deepEqual(row,current);
    assert.equal(machines[0].cause,cause);
    assert.equal(now,start);
    assert.equal((await list({cause})).items.some(j=>j.id===target),true);
  };
  await check('offline');
  await beat('MacA');
  await node('MacA','pause');
  await check('paused');
  await beat('MacB',{tags:[]});
  await check('tag');
  await beat('MacA');
  await node('MacA','resume');
  await beat('MacA',{delivery:{pending:1,expired:0,oldestAt:start,fault:false,blocked:true}});
  await check('delivery');
  await beat('MacB',{machine:{gateway:false}});
  await check('health');
  await beat('MacB',{machine:{checkedAt:start-90_000}});
  await check('health');
  await beat('MacA',{agents:['writer']});
  await check('agent');
  await beat('MacB',{machine:{agents:[{id:'main',skills:[{...usable,eligible:false}]},...roster.slice(1)]}});
  await check('skill');
  assert.equal(await claim('MacA'),null);
  assert.equal(await claim('MacB'),null);
  await beat('MacB');
  await check('ready');
  assert.equal((await claim('MacB')).id,target);
  await api('commands',{kind:'probe',nodes:['MacB']},undefined,201);
  const maintenance=await submit({...route,pin:'MacB'});
  assert.equal((await detail(maintenance)).cause,'paused');
  assert.equal(await claim('MacB'),null);
});

test('a requeued role uses the current roster, not its previous assignee; a stale actor cannot inherit a matching cached route',async t=>{
  const {pool,api,member,beat,policy,submit,claim,finish,advance,list,detail}=await fixture(t,['MacA']);
  const op=await member('operator');
  await beat();
  await policy('MacA','writer');
  const id=await submit({...editor,maxAttempts:2},op);
  const job=await claim();
  assert.equal(job.agent,'writer');
  advance(2500);
  await finish('MacA',job,false);
  await policy('MacA','writer',{paused:true});
  await policy('MacA','main');
  const retried=await detail(id);
  assert.equal(retried.agent,'Editor');
  assert.equal(retried.attempts,1);
  assert.equal(retried.since,start+2500);
  assert.equal(retried.options[0].candidate,'main');
  assert.deepEqual((await list()).causes,{...causes,ready:1});
  assert.doesNotMatch(JSON.stringify(retried),hidden);
  const actual=await claim();
  assert.equal(actual.id,id);
  assert.equal(actual.agent,'main');
  await finish('MacA',actual,false);
  await api('jobs/'+id+'/retry',{expectedAttempt:2},op);
  const abandoned=await submit(editor,op);
  const fresh=await submit(editor);
  await api('users/private-operator/revoke',{});
  // Reconstruct two queued rows stranded under an older controller.
  pool.sql("UPDATE jobs SET status='queued' WHERE id IN (?,?)").run(id,abandoned);
  await readOnly(pool,async()=>{
    const page=await list();
    assert.deepEqual(page.causes,{...causes,authority:2,ready:1});
    for(const target of [id,abandoned]){
      const lost=await detail(target);
      assert.equal(lost.cause,'authority');
      assert.deepEqual(lost.options,[]);
      assert.deepEqual(lost.summary,summary);
    }
    assert.equal((await detail(fresh)).availability,'ready');
  });
  assert.equal((await claim()).id,fresh);
  assert.equal((await api('jobs/'+id)).status,'review');
  assert.equal((await api('jobs/'+abandoned)).status,'cancelled');
});

test('same target cannot share routes across grants; empty departments and changing device assignments use the original scope',async t=>{
  const {api,member,node,application,appJob,bridge,beat,submit,claim,detail,list}=await fixture(t);
  for(const mac of ['MacA','MacB','MacC'])await beat(mac);
  const employee=await member('employee');
  const job=await submit({},employee);
  const manual=await submit();
  const app=await application({nodes:['MacB']});
  const appId=await appJob(app.token),integration=await bridge();
  const check=async total=>{
    const page=await list();
    assert.deepEqual(page.items.map(j=>j.summary.total),[total,3,1,1]);
    assert.deepEqual(options(await detail(manual)),['MacA','MacB','MacC']);
    assert.deepEqual(options(await detail(appId)),['MacB']);
    assert.deepEqual(options(await detail(integration)),['MacC']);
    assert.deepEqual(ids(await list({source:'manual'})),[manual]);
    assert.deepEqual(ids(await list({source:'employee'})),[job]);
    assert.deepEqual(ids(await list({source:'integration'})),[integration]);
    assert.deepEqual(ids(await list({source:'app'})),[appId]);
  };
  await check(0);
  assert.equal((await detail(job)).cause,'scope');
  assert.deepEqual(options(await detail(job)),[]);
  await node('MacA','settings',{department:'Sales'});
  await check(1);
  await node('MacB','settings',{department:'Sales'});
  await check(2);
  await node('MacA','settings',{department:'Operations'});
  await check(1);
  assert.deepEqual(options(await detail(job)),['MacB']);
  await api('jobs/'+manual+'/cancel',{});
  assert.equal(await claim('MacA'),null);
  assert.equal((await claim('MacB')).id,job);
});

test('real trials, staff and employee schedules and workflow steps use their own source even with other grants',async t=>{
  const {pool,schedules,workflows,admin,api,member,beat,node,list,detail,claim,finish,advance}=await fixture(t,['MacA']);
  const employee=await member('employee');
  await beat();
  await node('MacA','settings',{department:'Sales'});
  const workflow=await api('workflows',{name:'private-sequence',steps:[{...main,prompt},{...main,prompt}]},admin,201);
  const initial=(await api('workflows/'+workflow.id)).jobId;
  assert.deepEqual(ids(await list({source:'workflow'})),[initial]);
  await finish('MacA',await claim());
  workflows.tick();
  const followup=(await api('workflows/'+workflow.id)).jobId;
  assert.notEqual(initial,followup);
  assert.deepEqual(ids(await list({source:'workflow'})),[followup]);
  const next=await claim();
  assert.equal(next.id,followup);
  await finish('MacA',next);
  workflows.tick();
  const plan={name:'private-schedule',prompt,agent:'main',time:'09:00',zone:'UTC',days:[1],limit:1};
  const plans=[];
  for(const actor of [admin,employee]){
    const slots=(await api('schedules/preview',plan,actor)).slots;
    const {id}=await api('schedules',{...plan,confirm:true,expectedNextAt:slots[0]},actor,201,'private-calendar');
    plans.push([id,actor]);
  }
  advance(minute);
  schedules.tick();
  const triggered=[];
  for(const [id,actor] of plans)triggered.push((await api('schedules/'+id,undefined,actor)).runs[0].jobId);
  await beat();
  const version=trialVersion(pool.nodes()[0],'main');
  const trial=await api('trials',{targets:[{node:'MacA',agent:'main',version}],confirm:true},admin,201,'private-trial');
  const testId=trial.items[0].jobId;
  assert.deepEqual(ids(await list({source:'trial'})),[testId]);
  assert.deepEqual(ids(await list({source:'schedule'})).sort(),triggered.sort());
  for(const source of ['employee','manual'])assert.equal((await list({source})).total,0);
  assert.doesNotMatch(JSON.stringify(await list()),hidden);
  const expires=async(jobIds,delay)=>{
    advance(delay-1);await beat();
    for(const id of jobIds)assert.equal((await detail(id)).cause,'ready');
    advance(1);
    await readOnly(pool,async()=>{
      const page=await list({cause:'expired'});
      assert.deepEqual(ids(page).sort(),jobIds.toSorted());
      for(const id of jobIds){
        const result=await detail(id);
        assert.equal(result.cause,'expired');
        assert.equal(result.availability,'unavailable');
        assert.deepEqual(result.options,[]);
        assert.equal((await api('jobs/'+id)).waitReason,result.reason);
      }
    });
    // Legacy endpoints also run application cleanup (an UPDATE even if
    // nothing matches). It must leave these schedule and trial rows alone.
    for(const id of jobIds){
      const {reason}=await detail(id);
      assert.equal((await api('jobs/'+id+'/diagnostics')).reason,reason);
      assert.equal((await api('queue')).jobs.find(j=>j.id===id).waitReason,reason);
      assert.equal(pool.get(id).status,'queued');
    }
    await beat();
    for(const id of jobIds){
      assert.equal(pool.get(id).status,'cancelled');
      await detail(id,admin,409);
    }
  };
  await expires([testId],10*minute);
  await expires(triggered,20*minute);
  assert.equal(await claim(),null);
});

for(const days of [1,7]){
  test('application '+(days===1?'credential':'queue')+' expiry is diagnosed before cleanup without changing the queue or dispatch',async t=>{
    const {pool,api,application,appJob,advance,beat,claim,list,detail}=await fixture(t,['MacA']);
    await beat();
    const app=await application({approval:true},days);
    advance(minute);
    const job=await appJob(app.token);
    advance(minute);
    await api('apps/Partner/jobs/'+job+'/approve',{});
    const deadline=days===1?app.expiresAt:start+minute+day;
    advance(deadline-pool.clock()-1);
    await beat();
    assert.equal((await detail(job)).cause,'ready');
    advance(1);
    await readOnly(pool,async()=>{
      const row=await detail(job);
      assert.equal(row.cause,'expired');
      assert.deepEqual(row.options,[]);
      assert.equal((await api('jobs/'+job)).waitReason,row.reason);
      assert.equal((await api('jobs')).jobs.find(j=>j.id===job).waitReason,row.reason);
      assert.deepEqual((await list()).causes,{...causes,expired:1});
      assert.deepEqual(ids(await list({source:'app',longWait:true,availability:'unavailable',cause:'expired'})),[job]);
      assert.equal(pool.get(job).status,'queued');
    });
    assert.equal(await claim(),null);
    await detail(job,undefined,409);
    assert.equal(pool.get(job).status,'cancelled');
  });
}

for(const days of [1,7]){
  test('a claim crossing the application '+(days===1?'token':'24-hour queue')+' deadline consumes no attempt',async t=>{
    const {pool,application,appJob,advance,beat,detail}=await fixture(t,['MacA']);
    await beat();
    const app=await application({},days);
    advance(minute);
    const job=await appJob(app.token);
    const deadline=days===1?app.expiresAt:start+minute+day;
    advance(deadline-pool.clock()-1);
    await beat();
    assert.equal((await detail(job)).cause,'ready');
    const clock=pool.clock;
    let reads=0;
    // The initial expiry sweep is on time. The atomic claim is one millisecond later.
    pool.clock=()=>deadline-(reads++===0?1:0);
    try{assert.equal(pool.claim('MacA').job,null);}
    finally{pool.clock=clock;advance(1);}
    await detail(job,undefined,409);
    const row=pool.get(job);
    assert.equal(row.status,'cancelled');
    assert.equal(row.updatedAt,deadline);
    assert.equal(row.attempts,0);
  });
}

test('a mixed role selects the closest eligible agent without borrowing an unavailable sibling’s slots or skills',async t=>{
  const {beat,policy,submit,claim,finish,compare,list}=await fixture(t,['MacA','MacB']);
  await beat();
  await policy('MacA','writer',{paused:true,limit:4});
  await policy('MacA','reader',{limit:4});
  await policy('MacA','main',{limit:1});
  const occupant=await submit({pin:'MacA',desktop:true});
  const active=await claim();
  assert.equal(active.id,occupant);
  const route={...editor,skill:'Export.v2'};
  const normal=await submit(route),desktop=await submit({...route,desktop:true});
  const check=async(cause,exclusive,freeSlots)=>{
    const current=await compare(normal,route);
    const desk=await compare(desktop,{...route,desktop:true});
    assert.equal(current.cause,cause);
    assert.equal(desk.cause,exclusive);
    assert.equal(current.summary.freeSlots,freeSlots);
    assert.equal(desk.summary.freeSlots,exclusive==='ready'?1:0);
    assert.deepEqual((await list()).items.map(r=>r.cause),[cause,exclusive]);
    assert.deepEqual((await list({desktop:true})).items.map(r=>r.id),[desktop]);
    return current.options.find(o=>o.id==='MacA');
  };
  const busy=await check('capacity','desktop',0);
  assert.deepEqual(busy.agents.map(a=>a.availability),['busy','unavailable','unavailable']);
  assert.equal(await claim(),null);
  await policy('MacA','main',{paused:true});
  await check('skill','skill',0);
  await policy('MacA','reader',{roles:[]});
  await check('agent','agent',0);
  await policy('MacA','writer',{limit:4});
  const free=await check('ready','desktop',3);
  assert.equal(free.candidate,'writer');
  await finish('MacA',active);
  await check('ready','ready',4);
  assert.equal((await claim()).agent,'writer');
});

test('pagination measures this wait, applies the strict 300-second cutoff and retains all cause counts across status filters',async t=>{
  const {pool,beat,submit,advance,claim,list,api}=await fixture(t,['MacA']);
  await beat();
  const initial=await submit({pin:'MacA',desktop:true});
  const early=Array.from({length:53},(_,i)=>pool.create({agent:i%2?'main':'absent',prompt,priority:i===45?9:1,
    desktop:i%4===1,pin:'MacA'}).id);
  advance(300_000);
  assert.equal((await list({longWait:true})).total,0);
  const later=await submit({pin:'MacA',priority:9});
  advance(1);
  await beat();
  const expected=[initial,...early,later];
  for(let page=1;page<=4;page++){
    const result=await list({page});
    assert.equal(result.total,55);
    assert.equal(result.page,page);
    assert.equal(result.pageSize,25);
    assert.equal(result.oldestAt,start);
    assert.equal(result.longCount,54);
    assert.equal(result.thresholdSeconds,300);
    assert.deepEqual(ids(result),expected.slice((page-1)*25,page*25));
    assert.deepEqual(result.counts,{...counts,ready:28,unavailable:27});
  }
  assert.deepEqual(ids(await list({q:'MACA'})),expected.slice(0,25));
  assert.equal((await list({pin:'maca'})).total,0);
  assert.equal((await list({pin:'MacA',source:'manual',desktop:true,longWait:true})).total,14);
  const hit=await list({pin:'MacA',availability:'unavailable',cause:'agent',longWait:true,page:2});
  assert.deepEqual(ids(hit),[early[50],early[52]]);
  assert.deepEqual(hit.causes,{...causes,agent:27,ready:27});
  assert.equal(hit.total,27);
  assert.equal(hit.longCount,54);
  const mismatch=await list({availability:'ready',cause:'agent'});
  assert.equal(mismatch.total,0);
  assert.equal(mismatch.oldestAt,start);
  assert.equal(mismatch.longCount,54);
  assert.deepEqual(mismatch.counts,{...counts,ready:28,unavailable:27});
  for(const q of ['private-instruction','%','_','*','x'.repeat(120)]){
    const empty=await list({q});
    assert.equal(empty.oldestAt,null);
    assert.deepEqual(empty.causes,causes);
  }
  const job=await claim();
  assert.equal(job.id,early[45]); // Priority affects claims, not inspection order.
  assert.deepEqual((await list()).counts,{ready:14,busy:13,unavailable:27});
  const old=await api('queue');
  assert.deepEqual(old.jobs.map(j=>j.id),ids(await list({longWait:true})));
  assert.equal((await list({page:1_000_000})).items.length,0);
});

test('invalid queue searches, token-like values, URL parameters and unsupported methods fail without side effects',async t=>{
  const {api,admin,member,pool,submit,list}=await fixture(t);
  const op=await member('operator');
  const id=await submit();
  await readOnly(pool,async()=>{
    for(const body of [
      null,[],false,{source:'user'},{source:['app']},{source:null},{availability:'running'},{availability:[]},
      {cause:'active'},{cause:null},{pin:'Mac A'},{pin:['MacA']},{page:0},{page:1.3},{page:1_000_001},{page:'2'},
      {q:null},{q:3},{q:'x'.repeat(121)},{q:'\ud800'},{q:'\x7f'},{q:'broken\ntext'},
      {agent:'main'},{desktop:1},{byRole:'true'},{longWait:null},{prompt},{node:'MacA'},{limit:1},{appId:'Partner'}
    ])await list(body,admin,400);
    for(const [secret,key] of [[admin,admin],[op,op],['cp_'+token(),admin]]){
      const denied=await list({q:secret},key,400);
      assert.ok(!JSON.stringify(denied).includes(secret));
    }
    await list({q:'x'.repeat(32768)},admin,413);
    const inspect='queue/'+id+'/inspection';
    await api(path,undefined,admin,405);
    await api(path+'?page=1',{},admin,400);
    await api(inspect,{},op,405);
    await api(inspect+'?q=one',undefined,op,400);
    assert.deepEqual(ids(await list()),[id]);
  });
});
