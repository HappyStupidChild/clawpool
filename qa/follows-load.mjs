// A full private watch list per account, across mobile and desktop. Exercise
// the HTTP projections over loopback and check them against the fixture,
// independently of the storage schema, including jobs outside recent history.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const admin=key(),limit=30,history=1000,department='private-sales';
let now=Date.UTC(2027,1,15,10),reads=0,maxBytes=0;
const {pool,server,jobInputs}=createPoolServer({admin,workers:{},file:':memory:',
  clock:()=>now,accountingEnv:{},recoveryEnv:{}});
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  const users=Array.from({length:12},(_,i)=>{
    const id=i?'Editor-'+i:master.id,role=i===1?'operator':'employee';
    const scope=role==='employee'?{agents:['Brief'],roles:['Brief'],department}:{};
    const token=i?pool.access.issue({id,role,...scope},master).token:admin;
    return {token,actor:pool.access.identity(id),candidates:[],watched:[]};
  });
  const all=callback=>Promise.all(users.map(callback));
  const ref=({id,revision})=>({id,revision});
  const compact=({id,revision,unread})=>({id,revision,unread});
  const expected=user=>[...user.watched].sort((a,b)=>Number(b.unread)-Number(a.unread)||b.updatedAt-a.updatedAt);
  async function api(user,path,body,status=200){
    const r=await fetch(url+path,{method:body===undefined?'GET':'POST',redirect:'error',
      headers:{authorization:'Bearer '+user.token,'content-type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
    const raw=await r.text();
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.ok([].concat(status).includes(r.status),path+' '+r.status);
    if(path==='follows'){
      assert.doesNotMatch(raw,/private-|prompt|output|assignedAgent|department|fingerprint|requestKey|lease/);
      if(body===undefined){reads++;maxBytes=Math.max(maxBytes,Buffer.byteLength(raw));}
    }else assert.ok(!raw.includes('个人标题'));
    return {data:JSON.parse(raw),status:r.status};
  }
  async function check(user,initial=false){
    const {data}=await api(user,'follows');
    const items=expected(user);
    if(initial){
      assert.equal(data.items.length,items.length);
      for(const [i,row] of items.entries()){
        assert.equal(data.items[i].id,row.id);
        assert.match(data.items[i].revision,/^[a-f0-9]{64}$/);
        row.revision=data.items[i].revision;
      }
    }
    assert.deepEqual(data,{now,limit,total:items.length,unread:items.filter(row=>row.unread).length,items});
    return data;
  }
  const add=(user,row,status)=>api(user,'follows',{action:'follow',id:row.id},status);
  const seen=(user,items,status)=>api(user,'follows',{action:'seen',items:items.map(ref)},status);

  // Everyone uses identical request numbers, roles and agent IDs. The oldest
  // rows deliberately carry long instructions to detect accidental projection.
  pool.transaction(()=>{
    for(let i=0;i<history;i++){
      now++;
      for(const user of users){
        const agent='Brief',byRole=i%2===0;
        const title=i%3?'个人标题 '+user.actor.id+' '+i:'';
        const prompt='private-instruction'+(i<31?'文'.repeat(4096):'');
        const {id}=jobInputs.submit(user.actor,{agent,byRole,prompt,title},'private-key-'+i);
        if(i<31)user.candidates.push({id,agent,byRole,title,status:'queued',attempts:0,
          createdAt:now,updatedAt:now,unread:false,resolved:false,source:'manual'});
      }
    }
  });
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,users.length*history);
  await all(async(user,i)=>{
    const peer=users[(i+1)%users.length];
    await add(user,peer.candidates[0],404);
    for(const row of user.candidates.slice(0,limit-1)){
      assert.deepEqual((await add(user,row)).data,{ok:true,action:'follow',changed:1});
      user.watched.push({...row,followedAt:now});
    }
    // Two devices request the last slot concurrently. Either may win.
    const last=user.candidates.slice(-2);
    const results=await Promise.all(last.map(row=>add(user,row,[200,409])));
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    user.watched.push({...last[results.findIndex(r=>r.status===200)],followedAt:now});
    const snapshot=await check(user,true);
    const {data}=await api(user,'state');
    assert.ok(data.jobs.every(job=>!snapshot.items.some(row=>row.id===job.id)));
    assert.deepEqual(data.following,{...snapshot,items:snapshot.items.map(compact)});
  });
  assert.equal(new Set(users.flatMap(user=>user.watched.map(r=>r.revision))).size,users.length*limit);
  for(const user of users){
    // Disjoint updates for each device. Older jobs with unread changes move
    // ahead of newer ones. A stale acknowledgement cannot consume a new change.
    user.stale=user.watched.map(ref);
    for(const [i,row] of user.watched.entries()){
      if(i%2)continue;
      row.updatedAt=++now;
      pool.action(row.id,'cancel');
      row.status='cancelled';
      row.unread=true;
    }
  }
  await all(async user=>{
    assert.equal((await add(user,user.watched[0])).data.changed,0);
    const snapshot=await check(user,true);
    assert.equal(snapshot.unread,15);
    user.watched.forEach((row,i)=>assert.equal(row.revision===user.stale[i].revision,!row.unread));
    const mixed=[snapshot.items[0],user.stale[0]];
    assert.notEqual(mixed[0].id,mixed[1].id);
    await seen(user,mixed,409);
  });
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes(),started=performance.now(),initialReads=reads;
  for(let cycle=0;cycle<8;cycle++)await all(user=>check(user));
  const queryMs=Math.round(performance.now()-started);
  const timedReads=reads-initialReads;
  assert.equal(changes(),before);
  await all(async user=>{
    const list=await check(user);
    const {data}=await api(user,'state');
    assert.deepEqual(data.following,{...list,items:list.items.map(compact)});
    const answers=await Promise.all([seen(user,list.items),seen(user,list.items)]);
    assert.deepEqual(answers.map(r=>r.data.changed).sort((a,b)=>a-b),[0,15]);
    for(const row of user.watched)row.unread=false;
    assert.equal((await check(user)).unread,0);
  });
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,users.length*history);
  assert.equal(pool.sql('SELECT count(*) n FROM job_attempts').get().n,0);
  console.log('PASS follows · '+users.length+' accounts · '+users.length*history+' jobs · '+
    users.length*limit+' follows · '+timedReads+' concurrent HTTP reads in '+queryMs+' ms · max '+maxBytes+' bytes');
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
