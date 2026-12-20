// Simulate employees sharing a department, request IDs, a role and an agent.
// Read every page over loopback. No local OpenClaw or persistent DB is used.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const node='private-mac',holder='private-holder',department='private-sales';
const start=Date.UTC(2027,0,4,9);
let now=start;
const {server,pool,fleet}=createPoolServer({admin:key(),workers:{[node]:key()},
  file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}});
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const employee=id=>{
    const {token}=pool.access.issue({id,role:'employee',agents:['Writer','Missing'],roles:['Writer'],department},master);
    return {token,user:pool.access.identity(id)};
  };
  const self=employee('Lin'),peer=employee('Lin-2');
  async function read(path,body,actor=self){
    const r=await fetch(base+path,{headers:{Authorization:'Bearer '+actor.token,'Content-Type':'application/json'},
      method:body===undefined?'GET':'POST',body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
    assert.ok(r.ok,path+' '+r.status);
    const text=await r.text();
    if(path==='jobs/progress')
      assert.doesNotMatch(text,/private-|prompt|output(?!Warning)|lease|agentLimit|assignedAgent|department|fingerprint|requestKey|totalRuns|"runs"/);
    return JSON.parse(text);
  }
  const list=(body,actor)=>read('jobs/progress',body,actor);
  const beat=()=>fleet.heartbeat({id:node,instance:'private-runtime',mock:false,agents:['Writer',holder],tags:[],slots:3,
    cpu:12,memory:20,running:[],machine:{agents:[{id:'Writer'},{id:holder}],checkedAt:now,skills:[],gateway:true,
      ready:true,managed:true,hostname:'private-host',fingerprint:'a'.repeat(64)}});
  const rows=[],others=[];
  const prompt='private-instruction';
  const add=(agent,byRole=false,status='queued')=>{
    const seq=rows.length,request='private-key-'+seq,body={agent,byRole,prompt};
    const {id}=pool.access.job(self.user,body,request);
    if(seq%8===0)others.push(pool.access.job(peer.user,{...body,agent:'Missing',byRole:false},request).id);
    const code=status==='queued'?agent==='Missing'?'unavailable':byRole?'busy':'ready':status;
    rows.push({id,agent,byRole,status,createdAt:now,updatedAt:now,seq,code});
    return id;
  };
  const fill=limit=>{
    while(rows.length<limit){
      const route=rows.length%3;
      add(route===2?'Missing':'Writer',route===1);
    }
  };
  const lock=pool.transaction(()=>{
    beat();
    fleet.settings(node,{department});
    fleet.agentSettings(node,holder,{roles:['Writer'],limit:1,paused:false},master.id);
    for(const status of ['succeeded','failed','review','resolved']){
      const jobId=add('Writer',true,status);
      const {job}=pool.claim(node);
      assert.equal(job.id,jobId);
      const outcome=['review','resolved'].includes(status)?{uncertain:true}:{ok:status==='succeeded'};
      const output=status==='succeeded'?'private-result\n[仅返回文本，附件未传输]':'private-result';
      pool.finish({id:node,jobId,lease:job.lease,...outcome,output});
      if(status==='resolved'){
        pool.resolve(jobId,{expectedAttempt:1,note:'private-operator-note'},master.id);
        rows.at(-1).status='cancelled';
      }
    }
    fill(1100);
    now+=300001;
    beat();
    // A single direct lock on the actual holder leaves the like-named direct
    // agent available, even when more than a thousand older requests exist.
    const locker=pool.create({agent:holder,priority:9,prompt});
    const {job}=pool.claim(node);
    assert.equal(job.id,locker.id);
    fill(2073);
    now++;
    for(let i=10;i<rows.length;i+=11){
      const r=rows[i];
      pool.action(r.id,'cancel');
      r.updatedAt=now;r.status=r.code='cancelled';
    }
    return {id:node,jobId:job.id,lease:job.lease};
  });
  for(const r of rows)r.attention=r===rows[0]||['unavailable','review','resolved','failed'].includes(r.code)||
    (r.status==='queued'&&now-r.updatedAt>300000);
  const order=[...rows].sort((a,b)=>b.updatedAt-a.updatedAt||b.seq-a.seq);
  const countsFor=items=>{
    const result={all:items.length,attention:0,queued:0,running:0,succeeded:0,failed:0,review:0,cancelled:0};
    for(const r of items){result[r.status]++;if(r.attention)result.attention++;}
    return result;
  };
  const counts=countsFor(rows),pages=Math.ceil(rows.length/20);
  const recent=(await read('state')).jobs;
  assert.equal(recent.length,200);
  assert.ok(recent.every(r=>!Object.hasOwn(r,'progress')&&r.id!==rows[2].id));
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes(),then=performance.now(),seen=new Set();
  let largestPageBytes=0;
  for(let page=1;page<=pages;page++){
    const result=await list({page});
    assert.equal(result.now,now);
    assert.equal(result.page,page);
    assert.equal(result.pageSize,20);
    assert.equal(result.total,rows.length);
    assert.deepEqual(result.counts,counts);
    assert.equal(result.items.length,Math.min(20,rows.length-(page-1)*20));
    largestPageBytes=Math.max(largestPageBytes,Buffer.byteLength(JSON.stringify(result)));
    for(const item of result.items){
      const {id,agent,byRole,status,createdAt,updatedAt,progress:{code,attention,source}}=item;
      const {seq,...expected}=order[seen.size];
      assert.deepEqual({id,agent,byRole,status,createdAt,updatedAt,code,attention},expected);
      assert.equal(item.outputWarning,id===rows[0].id?'omitted':undefined);
      assert.equal(source,'manual');
      seen.add(id);
    }
  }
  assert.equal(seen.size,rows.length);
  assert.deepEqual((await list({page:pages+1})).items,[]);
  assert.equal((await list({q:'private-instruction'})).total,0);
  assert.equal((await list({source:'schedule'})).total,0);
  const otherPage=await list({},peer);
  assert.equal(otherPage.total,others.length);
  assert.equal(otherPage.counts.attention,others.length);
  assert.equal((await list({q:others[0]})).total,0);
  const filtered=await list({source:'manual',q:'wRitEr',target:'role',filter:'attention'});
  const roles=order.filter(r=>r.byRole);
  assert.deepEqual(filtered.counts,countsFor(roles));
  assert.equal(filtered.total,filtered.counts.attention);
  assert.deepEqual(filtered.items.map(r=>r.id),roles.filter(r=>r.attention).slice(0,20).map(r=>r.id));
  const last=await list({target:'role',filter:'attention',page:Math.ceil(filtered.total/20)});
  assert.equal(last.items.at(-1).id,rows[0].id);
  assert.equal(last.items.at(-1).outputWarning,'omitted');
  assert.deepEqual((await list({filter:'review'})).items.map(r=>r.id),[rows[2].id]);
  const oldest=await read('jobs/'+rows[2].id);
  assert.equal(oldest.output,'');
  assert.equal(oldest.progress.runs[0].outcome,'uncertain');
  assert.doesNotMatch(JSON.stringify(oldest.progress),/private-/);
  assert.equal(changes(),before);
  const readMs=Math.round(performance.now()-then);
  const busy=roles.find(r=>r.code==='busy'&&!r.attention);
  const check=async()=>(await list({q:busy.id})).items[0].progress.code;
  assert.equal(await check(),'busy');
  pool.finish({...lock,ok:true,output:'private-result'});
  assert.equal(await check(),'ready');
  assert.equal((await read('jobs/'+busy.id)).progress.code,'ready');
  console.log(JSON.stringify({personal:seen.size,peer:others.length,pages,counts,largestPageBytes,readMs}));
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
