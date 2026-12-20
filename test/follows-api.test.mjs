// Real routes and account scopes on loopback. Only synthetic users and jobs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {request} from 'node:https';
import {checkServerIdentity} from 'node:tls';
import {createPoolServer,createWorkerListener} from '../lib/http.mjs';
import {createMobileListener} from '../lib/listeners.mjs';
import {createAppListener} from '../lib/app-http.mjs';
import {master} from '../lib/access.mjs';
import {trialVersion} from '../lib/trial-target.mjs';

const key=()=>randomBytes(32).toString('base64url');
const start=Date.UTC(2027,0,4,11,59,55),department='private-team',node='private-mac',agent='writer';
const task={agent,prompt:'private-instruction'};
const empty={now:start,limit:30,total:0,unread:0,items:[]};
const ref=({id,revision})=>({id,revision});
const watch=id=>({action:'follow',id});
const change=(action,...jobs)=>({action,items:jobs.map(ref)});
const receipt=(action,changed)=>({ok:true,action,changed});

async function setup(t,noticeTransport){
  t.mock.timers.enable({apis:['setInterval']});
  const admin=key(),worker=key(),integration={token:key(),agent,pin:node};
  let now=start;
  const {pool,server,fleet,schedules,workflows,jobInputs,notices}=createPoolServer({admin,noticeTransport,workers:{[node]:worker},integration,
    file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const issue=(id,role='employee')=>pool.access.issue({id,role,
    ...(role==='employee'?{department,agents:[agent],roles:['brief']}:{})},master).token;
  const alice=issue('Alice'),bob=issue('Bob'),ops=issue('Ops','operator'),viewer=issue('Viewer','viewer');
  async function api(path,body,token=alice,status=200,requestId){
    const response=await fetch(base+path,{method:body===undefined?'GET':'POST',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json',
        ...(requestId?{'Idempotency-Key':requestId}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
    const text=await response.text();
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.status,status,path+' '+response.status);
    if(path.startsWith('follows')){
      assert.doesNotMatch(text,/private-|prompt|output(?!Warning")|assignedAgent|department|fingerprint|lease|requestKey/);
      assert.ok(!text.includes(token));
    }
    return JSON.parse(text);
  }
  fleet.heartbeat({id:node,instance:'fixture',agents:[agent],tags:[],slots:3,cpu:6,memory:15,mock:false,running:[],
    machine:{fingerprint:'a'.repeat(64),gateway:true,managed:true,ready:true,checkedAt:now,skills:[],agents:[{id:agent}]}});
  fleet.settings(node,{department});
  fleet.agentSettings(node,agent,{roles:['brief'],limit:3,paused:false},master.id);
  return {pool,server,api,admin,worker,integration,notices,alice,bob,ops,viewer,workflows,jobInputs,
    follows:(body,who,status)=>api('follows',body,who,status),
    tick(){now+=5000;schedules.tick();}};
}

test('phone and desktop share only the current version, including transitions within one millisecond',async t=>{
  const {api,pool,follows}=await setup(t);
  assert.deepEqual(await follows(),empty);
  const title='排班草案 📋';
  const {id}=await api('jobs',{...task,agent:'brief',byRole:true,title},undefined,201,'private-request');
  assert.equal((await api('jobs/'+id)).canFollow,true);
  assert.deepEqual(await follows(watch(id)),receipt('follow',1));
  const {revision}=(await follows()).items[0];
  assert.match(revision,/^[a-f0-9]{64}$/);
  const row={id,agent:'brief',title,status:'queued',revision,unread:false,attempts:0,byRole:true,
    createdAt:start,updatedAt:start,followedAt:start,resolved:false,source:'manual'};
  assert.deepEqual(await follows(),{...empty,total:1,items:[row]});
  const {job}=pool.claim(node);
  assert.equal(job.id,id);
  const running=(await follows()).items[0];
  assert.notEqual(running.revision,revision);
  assert.deepEqual(running,{...row,status:'running',attempts:1,unread:true,revision:running.revision});
  assert.deepEqual(await follows(watch(id)),receipt('follow',0));
  const state=await api('state');
  assert.ok(!JSON.stringify(state).includes(title));
  assert.deepEqual(state.following,{...empty,total:1,unread:1,items:[{...ref(running),unread:true}]});
  assert.deepEqual(await follows(change('seen',running)),receipt('seen',1));
  assert.deepEqual(await follows(change('seen',running)),receipt('seen',0));
  pool.finish({id:node,jobId:id,lease:job.lease,uncertain:true,output:'private-output'});
  const review=(await follows()).items[0];
  assert.equal(review.status,'review');
  assert.ok(review.unread);
  assert.notEqual(review.revision,running.revision);
  pool.resolve(id,{expectedAttempt:1,note:'private-resolution'},master.id);
  for(const action of ['seen','unfollow'])await follows(change(action,review),undefined,409);
  const final=(await follows()).items[0];
  assert.deepEqual(final,{...review,status:'cancelled',resolved:true,revision:final.revision});
  assert.notEqual(final.revision,review.revision);
  assert.deepEqual(await follows(change('unfollow',final)),receipt('unfollow',1));
  assert.deepEqual((await api('state')).following,empty);
  await follows(watch(id));
  await follows(change('unfollow',final),undefined,409);
  assert.equal((await follows()).total,1);
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,1);
});

test('result warnings are bounded follow metadata for the owner only and stay out of the badge',async t=>{
  const {api,pool,follows,alice,bob,ops,admin}=await setup(t);
  for(const [output,warning] of [['private-response',null],['private-response\n[仅返回文本，附件未传输]','omitted'],
    ['private-response\0','invalid'],['\t \n','empty'],['private-response\n[结果过长，已截断]','truncated']]){
    const {id}=await api('jobs',task,alice,201);
    await follows(watch(id));
    const queued=(await follows()).items.find(item=>item.id===id);
    const {job}=pool.claim(node);
    assert.equal(job.id,id);
    pool.finish({id:node,jobId:id,lease:job.lease,ok:true,output});
    const row=(await follows()).items.find(item=>item.id===id);
    assert.deepEqual(row,{...queued,unread:true,revision:row.revision,attempts:1,status:'succeeded',
      ...(warning?{outputWarning:warning}:{})});
    assert.deepEqual((await api('state')).following.items.find(item=>item.id===id),{...ref(row),unread:true});
    assert.equal(row.outputWarning,(await api('jobs/'+id)).outputWarning);
  }
  for(const other of [bob,ops,admin])assert.deepEqual(await follows(undefined,other),empty);
});

test('user scope is checked on follow, details, lists and mutations even for staff and rotated accounts',async t=>{
  const {api,admin,pool,alice,bob,ops,viewer,worker,integration,follows}=await setup(t);
  const {id}=await api('jobs',{...task,title:'归属示例'},alice,201);
  await follows(watch(id));
  const mine=(await follows()).items[0];
  for(const actor of [admin,ops,bob]){
    assert.deepEqual(await follows(undefined,actor),empty);
    assert.deepEqual((await api('state',undefined,actor)).following,empty);
    if(actor===bob)await api('jobs/'+id,undefined,bob,404);
    else assert.equal((await api('jobs/'+id,undefined,actor)).canFollow,false);
    assert.deepEqual(await follows(watch(id),actor,404),await follows(watch('missing'),actor,404));
    for(const action of ['unfollow','seen'])await follows(change(action,mine),actor,404);
    const own=await api('jobs',task,actor,201);
    assert.equal((await api('jobs/'+own.id,undefined,actor)).canFollow,true);
    assert.deepEqual(await follows(watch(own.id),actor),receipt('follow',1));
  }
  assert.ok(!Object.hasOwn(await api('state',undefined,viewer),'following'));
  for(const body of [undefined,watch(id)]){
    await follows(body,viewer,403);
    for(const actor of [worker,integration.token,key()])await follows(body,actor,401);
  }
  const {token}=await api('users/Alice/rotate',{confirmId:'Alice',version:1},admin);
  await follows(undefined,alice,401);
  assert.deepEqual((await follows(undefined,token)).items,[mine]);
  pool.sql('UPDATE grants SET department=? WHERE job=?').run('private-other',id);
  assert.deepEqual(await follows(undefined,token),empty);
  assert.equal((await api('jobs/'+id,undefined,token)).canFollow,false);
  await follows(change('seen',mine),token,404);
  await api('users/Alice/revoke',{},admin);
  await follows(undefined,token,401);
});

test('a scheduled run is eligible, while a trial, workflow, app and integration are not',async t=>{
  const {api,admin,alice,pool,workflows,integration,tick,follows}=await setup(t);
  const plan={...task,name:'private-plan',zone:'UTC',time:'12:00',days:[1],limit:1};
  const {slots}=await api('schedules/preview',plan);
  await api('schedules',{...plan,confirm:true,expectedNextAt:slots[0]},alice,201,'private-daily');
  tick();
  const {jobId:scheduled}=pool.sql('SELECT jobId FROM schedule_runs').get();
  assert.equal((await api('jobs/'+scheduled)).canFollow,true);
  await follows(watch(scheduled));
  const [item]=(await follows()).items;
  assert.equal(item.source,'schedule');
  assert.equal(item.title,'');
  const version=trialVersion(pool.nodes()[0],agent);
  const trial=(await api('trials',{confirm:true,targets:[{node,agent,version}]},admin,201,'test')).items[0].jobId;
  const {id:workflow}=workflows.start({name:'示例',steps:[task,task]},'admin');
  const step=workflows.list().find(row=>row.id===workflow).jobId;
  const {token}=pool.apps.issue({id:'flow',name:'外部',capabilities:[
    {id:'brief',agent,nodes:[node],approval:false,description:'测试'}
  ]});
  const app=await api('v1/jobs',{capability:'brief',requestId:'one',prompt:task.prompt},token,201);
  const bridge=await api('integration/jobs',{prompt:task.prompt},integration.token,201,'one');
  for(const id of [scheduled,trial,step,app.id,bridge.id,pool.create(task).id]){
    assert.equal((await api('jobs/'+id,undefined,admin)).canFollow,false);
    await follows(watch(id),admin,404);
  }
  assert.equal((await follows(undefined,admin)).total,0);
});

test('reject malformed or stale batches atomically and leave all jobs untouched',async t=>{
  const {api,pool,alice,bob,follows}=await setup(t);
  const jobs=[];
  for(const who of [alice,alice,bob]){
    const {id}=await api('jobs',task,who,201);
    await follows(watch(id),who);
    pool.action(id,'cancel');
    jobs.push((await follows(undefined,who)).items.find(row=>row.id===id));
  }
  const [a,b,peer]=jobs,first=ref(a),second=ref(b);
  const before=await follows();
  assert.equal(before.unread,2);
  for(const body of [[],null,{},watch(''),watch('../job'),watch([]),watch('a'.repeat(65)),
    {...watch(a.id),owner:'Bob'},change('unknown',a),change('seen'),change('seen',a,a),change('unfollow',a,b),
    {action:'seen',items:[a]}, {action:'seen',items:[first,null]}, {action:'seen',items:first},
    {action:'seen',items:Array.from({length:31},(_,i)=>({...first,id:'id-'+i}))},
    ...['A'.repeat(64),'a'.repeat(63),null,12,[first.revision]].map(revision=>({action:'seen',items:[{...first,revision}]}))])
    await follows(body,alice,400);
  for(const body of [undefined,watch(a.id)])await api('follows?status=queued',body,alice,400);
  await follows({...watch(a.id),notes:'x'.repeat(32768)},alice,413);
  await follows(change('seen',a,peer),alice,404);
  await follows(change('seen',a,{...second,revision:first.revision}),alice,409);
  assert.deepEqual(await follows(),before);
  const updates=await Promise.all([follows(change('seen',a,b)),follows(change('seen',a,b))]);
  assert.deepEqual(updates.map(r=>r.changed).sort(),[0,2]);
  assert.equal((await follows()).unread,0);
  assert.deepEqual(pool.sql('SELECT status FROM jobs').all().map(r=>r.status),Array(3).fill('cancelled'));
});

test('only the management HTTPS listener serves the private follow list',async t=>{
  const {server,alice,api}=await setup(t,{binding:()=>('a'.repeat(64)),publish:async()=>'unknown'});
  const {id}=await api('jobs',task,alice,201);
  const qaRoot=join(import.meta.dirname,'../.local/tmp');
  const root=process.env.TMPDIR?.startsWith(qaRoot+'/')?process.env.TMPDIR:qaRoot;
  mkdirSync(root,{recursive:true,mode:0o700});
  const tmp=mkdtempSync(join(root,'tls-')),ip='192.168.1.50';
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  copyFileSync(join(import.meta.dirname,'../ops/lan.mjs'),join(tmp,'lan.mjs'));
  execFileSync(process.execPath,['lan.mjs',ip],{cwd:tmp,env:{HOME:tmp,TMPDIR:tmp,PATH:process.env.PATH}});
  const file=name=>readFileSync(join(tmp,'lan',name));
  const tls={cert:file('server.crt'),key:file('server.key')},ca=file('root.crt');
  for(const create of [createWorkerListener,createAppListener,createMobileListener]){
    const listener=create(server,tls);
    listener.listen(0,'127.0.0.1');
    await once(listener,'listening');
    const call=(body,path='/api/follows')=>new Promise((resolve,reject)=>{
      const q=request({host:'127.0.0.1',port:listener.address().port,path,agent:false,ca,
        method:body?'POST':'GET',checkServerIdentity:(_,cert)=>checkServerIdentity(ip,cert),
        headers:{authorization:'Bearer '+alice,'content-type':'application/json'}},res=>{
        let raw='';
        res.setEncoding('utf8');
        res.on('data',s=>raw+=s);
        res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(raw)}));
      });
      q.on('error',reject);
      q.end(body?JSON.stringify(body):undefined);
    });
    try{
      const path='/api/follows/notifications',read=await call(undefined,path);
      if(create===createMobileListener){
        assert.deepEqual(read,{status:200,body:await api('follows/notifications')});
        const change=await call({action:'set',mode:'attention',revision:read.body.revision},path);
        assert.equal(change.status,200);
        assert.equal(change.body.mode,'attention');
        assert.deepEqual(await call(watch(id)),{status:200,body:receipt('follow',1)});
        assert.deepEqual((await call()).body,await api('follows'));
      }else{
        assert.equal(read.status,404);
        assert.equal((await call({action:'test'},path)).status,404);
        assert.equal((await call(watch(id))).status,404);
        assert.equal((await call()).status,404);
      }
    }finally{await new Promise(resolve=>listener.close(resolve));}
  }
});

test('notification settings are personal, versioned, rate limited and cannot select recipients',async t=>{
  const calls=[],binding='c'.repeat(64),path='follows/notifications';
  const {api,notices,alice,bob,viewer,admin,worker,ops,integration}=await setup(t,{
    binding:id=>['Alice','Ops','Bob'].includes(id)?binding:null,
    publish:async(owner,kind)=>{calls.push([owner,kind]);return 'accepted';}
  });
  const off=await api(path,undefined,alice);
  const {revision}=off;
  assert.match(revision,/^[0-9a-f]{64}$/);
  assert.notEqual(revision,binding);
  assert.equal(off.mode,'off');
  assert.equal((await api(path,undefined,admin)).available,false);
  assert.equal((await api(path,undefined,ops)).available,true);
  for(const [token,status] of [[viewer,403],[worker,401],[integration.token,401]]){
    await api(path,undefined,token,status);
    await api(path,{action:'test',revision},token,status);
  }
  await api(path,{action:'test',revision},admin,403);
  await api(path,{action:'test',revision},bob,409);
  await api(path+'?user=Alice',undefined,alice,400);
  await api(path+'?topic=test',{action:'test',revision},alice,400);
  for(const body of [{action:'test',revision,url:'https://example.invalid/'},
    {action:'test',revision,topic:'different'},{action:'set',mode:'attention',revision,user:'Bob'},
    {action:'set',revision,mode:['finished']},null,[],{action:'test',revision:binding.toUpperCase()}])
    await api(path,body,alice,400);
  await api(path,{action:'test',revision,extra:'x'.repeat(1024)},alice,413);
  const start=await api(path,{action:'test',revision},alice);
  assert.equal(start.mode,'off');
  assert.equal(start.last.status,'queued');
  await api(path,{action:'test',revision},alice,409);
  await api(path,{action:'test',revision:start.revision},alice,429);
  await Promise.all([notices.tick(),notices.tick()]);
  assert.deepEqual(calls,[['Alice','test']]);
  assert.equal((await api(path)).last.status,'accepted');
  assert.equal((await api(path,undefined,bob)).last,null);
  assert.equal((await api(path,undefined,ops)).last,null);
  assert.doesNotMatch(JSON.stringify(await api('state')),/testAfter|ntfy|noticeTransport/);
});
