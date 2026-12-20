// Isolated loopback controller. The oracle follows each user's submissions in
// insertion order, independently of SQL and the returned order of the pages.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const admin=key(),mac='private-mac',department='private-team',prompt='private-instruction';
const start=Date.UTC(2027,3,4,8),day=86400000;
const title40='报'.repeat(38)+'📄';
let now=start-32*day,reads=0,largest=0,writes=0;
const {pool,server,jobInputs,fleet}=createPoolServer({admin,workers:{[mac]:key()},file:':memory:',
  clock:()=>now,accountingEnv:{},recoveryEnv:{}});
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  function issue(id,role){
    const scope=role==='employee'?{agents:['Writer_One','WriterXOne'],roles:['Writer_One'],department}:{};
    const {token}=pool.access.issue({id,role,...scope},master);
    return {actor:pool.access.identity(id),token,rows:[]};
  }
  const users=[{actor:master,token:admin,rows:[]},issue('Shift','operator'),
    ...Array.from({length:8},(_,i)=>issue('Editor-'+i,'employee'))];
  const viewer=issue('Observer','viewer');
  async function request(user,path,body,code=200,idempotency){
    const headers={Authorization:'Bearer '+user.token,'Content-Type':'application/json'};
    if(idempotency)headers['Idempotency-Key']=idempotency;
    const r=await fetch(base+path,{headers,method:body===undefined?'GET':'POST',body:JSON.stringify(body),
      redirect:'error',signal:AbortSignal.timeout(10000)});
    const text=await r.text();
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.doesNotMatch(text,/private-|prompt|output|owner|requestKey|requestId|assignedAgent|department|fingerprint|lease/);
    assert.ok([].concat(code).includes(r.status),path+' '+r.status+' '+text.slice(0,100));
    if(path==='jobs/sent'&&r.ok){
      reads++;
      largest=Math.max(largest,Buffer.byteLength(text));
    }
    return {status:r.status,data:JSON.parse(text)};
  }
  function remember(user,id,body){
    const row={id,agent:body.agent,byRole:!!body.byRole,title:body.title?.trim()||'',status:'queued',
      createdAt:now,updatedAt:now,attempts:0,maxAttempts:body.maxAttempts??1,resolved:false};
    user.rows.push(row);
    return row;
  }
  function add(user,body,idempotency){
    const {id}=jobInputs.submit(user.actor,body,idempotency);
    return remember(user,id,body);
  }
  async function check(user,options={}){
    const {page=1,q='',period='',status='',anchor=user.rows.at(-1)?.id??''}=options;
    const cut=anchor?user.rows.findIndex(r=>r.id===anchor)+1:0;
    assert.ok(!anchor||cut);
    const since=period?now-({'24h':1,'7d':7,'30d':30})[period]*day:0;
    const term=q.trim().toLowerCase();
    const all=user.rows.slice(0,cut).reverse().filter(r=>r.createdAt>=since&&
      [r.agent,r.id,r.title].some(s=>s.toLowerCase().includes(term)));
    const counts={all:all.length,queued:0,running:0,review:0,succeeded:0,failed:0,cancelled:0};
    for(const row of all)counts[row.status]++;
    const selected=all.filter(r=>!status||r.status===status).sort((a,b)=>b.createdAt-a.createdAt);
    const items=selected.slice((page-1)*20,page*20);
    const {data}=await request(user,'jobs/sent',options);
    assert.deepEqual(data,{now,page,pageSize:20,total:selected.length,counts,items,anchor});
    return data;
  }
  await Promise.all(users.map(user=>check(user)));
  const beat=()=>fleet.heartbeat({id:mac,instance:'private-runtime',mock:false,agents:['Writer_One','WriterXOne'],
    tags:[],slots:4,cpu:12,memory:20,running:[],machine:{agents:[{id:'Writer_One'},{id:'WriterXOne'}],
      checkedAt:now,skills:[],gateway:true,ready:true,managed:true,hostname:'private-host',fingerprint:'a'.repeat(64)}});
  beat();fleet.settings(mac,{department});
  fleet.agentSettings(mac,'WriterXOne',{roles:['Writer_One'],limit:4,paused:false},master.id);
  // Exercise real state changes behind the same anchor, including a review
  // closed by an operator. The private operator note must stay out of the feed.
  for(const user of users){
    for(const outcome of ['succeeded','failed','review','resolved']){
      const row=add(user,{agent:'Writer_One',byRole:true,prompt,title:'初稿 '+outcome});
      const filter={anchor:row.id,q:row.id.toUpperCase()};
      await check(user,filter);
      row.updatedAt=++now;
      const {job}=pool.claim(mac);
      assert.equal(job?.id,row.id);
      row.status='running';row.attempts++;
      await check(user,{...filter,status:'running'});
      const review=['review','resolved'].includes(outcome);
      row.updatedAt=++now;
      pool.finish({id:mac,jobId:row.id,lease:job.lease,output:'private-result',
        ...(review?{uncertain:true}:{ok:outcome==='succeeded'})});
      row.status=review?'review':outcome;
      await check(user,filter);
      if(outcome==='resolved'){
        row.updatedAt=++now;
        pool.resolve(row.id,{expectedAttempt:1,note:'private-note'},master.id);
        row.status='cancelled';row.resolved=true;
        await check(user,filter);
      }
    }
  }
  // Seed legacy, unkeyed and keyed jobs at rolling cutoffs, then deliberately
  // insert one backdated row so the correct anchor is not the first page's top ID.
  const ages=[30*day+1,30*day,7*day+1,7*day,day+1,day],last=1000;
  pool.transaction(()=>{
    for(let i=0;i<=last;i++){
      now=start-(ages[i]??(i===last?6*day:0));
      for(const user of users){
        const body={agent:i%4?'Writer_One':'WriterXOne',byRole:i%4===1,prompt};
        if(i===0){
          const {id}=pool.access.job(user.actor,body);
          remember(user,id,body);
          // A stale title for a different owner must not even match a search.
          pool.sql('INSERT INTO job_titles(job,owner,title) VALUES(?,?,?)').run(id,'user:Observer','private-title');
          continue;
        }
        if(i%4===0&&user.actor.role!=='employee')body.maxAttempts=3;
        if(i%3)body.title=(i%5?'North_A 100% ':'NorthXA 100x ')+user.actor.id+' '+i;
        const row=add(user,body,i%2?'shared-'+i:undefined);
        if(i%11===0){pool.action(row.id,'cancel');row.status='cancelled';}
      }
    }
    now=start;
    // Even matching grants cannot turn automated work or a former department's
    // history into a manual submission, a search result or an eligible anchor.
    for(const [i,user] of users.entries()){
      user.excluded=[];
      const excluded=()=>{
        const {id}=pool.access.job(user.actor,{agent:'Writer_One',prompt});
        user.excluded.push(id);
        return id;
      };
      const owner='user:'+user.actor.id;
      const old=excluded();
      pool.sql('UPDATE grants SET department=? WHERE job=?').run('private-old',old);
      pool.sql("INSERT INTO schedules(id,owner,requestId,name,prompt,agent,byRole,pin,zone,time,days,runLimit,initialAt,status,createdAt) "+
        "VALUES(?,?,'private-request','private-plan',?,'Writer_One',0,'','Asia/Shanghai','09:00','[1,2]',100,?,'completed',?)")
        .run(owner,user.actor.id,prompt,now,now);
      pool.sql('INSERT INTO schedule_runs(scheduleId,dueAt,jobId) VALUES(?,?,?)').run(owner,now,excluded());
      pool.sql('INSERT INTO workflow_jobs(workflowId,step,jobId) VALUES(?,1,?)').run(owner,excluded());
      pool.sql('INSERT INTO trial_batches(seq,owner,id,createdAt) VALUES(?,?,?,?)').run(i+1,user.actor.id,'batch-'+i,now);
      pool.sql('INSERT INTO trial_items(jobId,batch,position,version) VALUES(?,?,1,?)').run(excluded(),i+1,'a'.repeat(64));
      pool.sql('INSERT INTO app_jobs(job,appId,capability,requestId) VALUES(?,?,?,?)').run(excluded(),'News','Digest','private-'+i);
    }
  });
  async function submit(user,page){
    const body={agent:'Writer_One',prompt};
    if(page!==3)body.title=page===2?title40:'  North_A 100% '+user.actor.id+' 新单 '+page+'  ';
    const idempotency=page%3?'wave-'+page:undefined;
    const calls=idempotency?2:1;
    const responses=await Promise.all(Array.from({length:calls},()=>request(user,'jobs',body,[200,201],idempotency)));
    writes+=calls;
    const {id}=responses[0].data;
    assert.deepEqual(responses.map(r=>r.status).sort(),calls===2?[200,201]:[201]);
    for(const {data,status} of responses)assert.deepEqual(data,status===201?{id}:{id,duplicate:true});
    remember(user,id,body);
  }
  // While every reader pages forward, all users share the same submission
  // keys and timestamps. New matching jobs must not shift old page boundaries.
  await Promise.all(users.map(async user=>{
    const filter={q:'nOrTh_A 100%',status:'queued',period:'7d'};
    const {anchor,total,items}=await check(user,filter);
    const seen=new Set(items.map(r=>r.id));
    for(let page=2;page<=Math.ceil(total/20)+1;page++){
      const [data]=await Promise.all([check(user,{...filter,page,anchor}),submit(user,page)]);
      for(const {id} of data.items){assert.ok(!seen.has(id));seen.add(id);}
    }
    assert.equal(seen.size,total);
    assert.ok((await check(user,filter)).total>total);
  }));
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes();
  await Promise.all(users.map(async (user,i)=>{
    const peer=users[(i+1)%users.length];
    for(const anchor of [...user.excluded,peer.rows.at(-1).id])await request(user,'jobs/sent',{anchor},409);
    for(const q of ['writer_one','WRITERXONE','%','North_A','NorthXA',title40,'  初稿  ','private-',peer.actor.id,'界'.repeat(64)])
      await check(user,{q});
    for(const period of ['24h','7d','30d'])await check(user,{period});
    for(const status of ['queued','running','review','succeeded','failed','cancelled'])await check(user,{status});
    const seen=new Set();
    for(let page=1;page<=Math.ceil(user.rows.length/20)+1;page++){
      for(const {id} of (await check(user,{page})).items){assert.ok(!seen.has(id));seen.add(id);}
    }
    assert.equal(seen.size,user.rows.length);
  }));
  await request(viewer,'jobs/sent',{},403);
  const self=users.at(-1);
  await request(self,'jobs/sent',undefined,405);
  await request(self,'jobs/sent?page=1',{},400);
  await request(self,'jobs/sent',{q:'界'.repeat(65)},400);
  await request(self,'jobs',{agent:'Writer_One',prompt,title:title40+'界'},400);
  await request(self,'jobs',{agent:'Writer_One',prompt,title:'改标题'},409,'wave-2');
  assert.equal(changes(),before);
  const rows=users.reduce((n,u)=>n+u.rows.length,0);
  console.log('PASS sent history · '+users.length+' owners · '+rows+' manual jobs · '+writes+
    ' concurrent POST attempts · '+reads+' exact pages · max '+largest+' bytes');
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
