// Exercise the real loopback API with a fixed clock. The only database and
// worker identities used by this check are created in memory for this run.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion,trialPrompt} from '../lib/protocol.mjs';
import {trialVersion} from '../lib/trial-target.mjs';

const key=()=>randomBytes(32).toString('hex');
const now=Date.UTC(2027,0,10,9),at=new Date(now).toISOString();
const ids=(name,count)=>Array.from({length:count},(_,i)=>name+String(i+1).padStart(2,'0'));
const macs=ids('mac-',30),members=ids('member-',20),rounds=20;
const history=macs.length*members.length*rounds;
const admin=key(),workers=Object.fromEntries(macs.map(id=>[id,key()]));
const {pool,fleet,server}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,
  accountingEnv:{},recoveryEnv:{}});
const expected=(node,agent,age=0)=>['passed','mismatch','failed','cancelled'][
  (macs.indexOf(node)+members.indexOf(agent)+age)%4];
const changes=()=>pool.sql('SELECT total_changes() AS n').get().n;

function seed(){
  for(const id of macs){
    fleet.heartbeat({id,instance:'private-instance',mock:false,workerVersion:releaseVersion,agents:members,
      slots:4,cpu:1,memory:4,tags:[],running:[],delivery:{pending:0,expired:0,oldestAt:null,blocked:false,fault:false},
      machine:{ready:true,gateway:true,checkedAt:now,version:'2026.12.14',fingerprint:key(),hostname:'private-host',
        skills:[],model:'fixture/default',agents:[...members,'local-only'].map(id=>({id}))}});
  }
  pool.event('备份完成','private-event');
  const batch=pool.sql('INSERT INTO trial_batches(owner,id,createdAt) VALUES(?,?,?)');
  const job=pool.sql(`INSERT INTO jobs(id,agent,pin,tag,prompt,priority,maxAttempts,timeoutSec,
    status,node,attempts,output,createdAt,updatedAt) VALUES(?,?,?,'',?,0,1,120,?,?,?,?,?,?)`);
  const item=pool.sql('INSERT INTO trial_items(jobId,batch,position,version,matched) VALUES(?,?,?,?,?)');
  const head=pool.sql('INSERT OR REPLACE INTO trial_heads(node,agent,jobId) VALUES(?,?,?)');
  const attempt=pool.sql('INSERT INTO job_attempts(jobId,attempt,node,agent,startedAt,endedAt,outcome) VALUES(?,1,?,?,?,?,?)');
  const nodes=pool.nodes();
  // Every batch has ten identically named members on different Macs. All
  // timestamps tie and job IDs run backwards, so only batch order is correct.
  let left=history;
  for(let age=rounds-1;age>=0;age--)for(const agent of members){
    for(let start=0;start<nodes.length;start+=10){
      const seq=batch.run('private-owner','private-batch-'+left,now).lastInsertRowid;
      for(const [position,n] of nodes.slice(start,start+10).entries()){
        const id='private-job-'+String(left--).padStart(5,'0');
        const state=expected(n.id,agent,age);
        const matched=state==='passed'?1:state==='mismatch'?0:null;
        const status=matched===null?state:'succeeded',ran=status!=='cancelled';
        job.run(id,agent,n.id,'private-input-'+id,status,ran?n.id:'',+ran,matched?'CLAWPOOL_OK':'private-output-'+id,now,now);
        item.run(id,seq,position,trialVersion(n,agent),matched);
        head.run(n.id,agent,id);
        if(ran)attempt.run(id,n.id,agent,now,now,status);
      }
    }
  }
  assert.equal(left,0);
}

try{
  pool.transaction(seed);
  const operator=pool.access.issue({id:'private-operator',role:'operator'},master).token;
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  const timings=[];
  let maxBytes=0;
  async function request(path,{targets,id,token=operator,status=200}={}){
    const before=changes(),start=performance.now();
    const response=await fetch(url+path,{method:targets?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json',...(id?{'idempotency-key':id}:{})},
      body:targets?JSON.stringify({confirm:true,targets}):undefined});
    const raw=await response.text();
    const ms=(performance.now()-start).toFixed(1);
    assert.equal(response.status,status,path+' '+response.status);
    assert.equal(response.headers.get('cache-control'),'no-store');
    if(!targets){
      assert.equal(changes(),before,'readiness wrote to the database');
      assert.ok(!/private-|CLAWPOOL_OK|jobId|requestKey|fingerprint|prompt|output|lease|hostname/.test(raw));
      assert.ok(![admin,operator,...Object.values(workers)].some(secret=>raw.includes(secret)));
      maxBytes=Math.max(maxBytes,Buffer.byteLength(raw));
    }
    return {data:JSON.parse(raw),ms};
  }
  const report=async(suffix='')=>(await request('readiness?trialDetails=1&requireTrials=1'+suffix)).data;
  const submit=(targets,id,status=201,token=operator)=>request('trials',{targets,id,status,token});
  const target=(node,agent)=>({node:node.id,agent,version:node.agents.find(a=>a.id===agent).version});
  const records=()=>pool.sql(`SELECT (SELECT count(*) FROM trial_items) items,(SELECT count(*) FROM trial_batches) batches,
    (SELECT count(*) FROM jobs) jobs,(SELECT count(*) FROM audits) audits`).get();
  assert.equal(records().items,history);
  const full=await request('readiness?trialDetails=1');
  timings.push('GET fleet '+full.ms+' ms');
  const strict=await report();
  assert.deepEqual(strict.nodes.map(n=>n.id),macs);
  assert.deepEqual(full.data.nodes.map(n=>n.coverage),strict.nodes.map(n=>n.coverage));
  for(const n of strict.nodes){
    assert.equal(n.agentsRequired,members.length);
    assert.equal(n.agentsPassed,5);
    assert.deepEqual(n.agents.map(a=>a.id),members);
    const byId=new Map(n.coverage.map(c=>[c.id,c]));
    assert.equal(n.coverage.length,members.length+1);
    const local=byId.get('local-only');
    assert.ok(!local.eligible&&local.availability==='unavailable'&&local.state==='missing'&&local.at===null);
    for(const a of n.agents){
      const c=byId.get(a.id);
      assert.ok(c.eligible&&c.availability==='ready');
      assert.equal(c.state,expected(n.id,a.id));
      assert.equal(c.at,at);
      assert.equal(a.latestSuccess,c.state==='passed'?at:null);
    }
  }
  const one=await request('readiness?trialDetails=1&requireTrials=1&nodes='+macs.at(-1));
  timings.push('GET one Mac '+one.ms+' ms');
  assert.deepEqual(one.data.nodes,[strict.nodes.at(-1)]);
  const member=members[0],filtered=await request('readiness?trialDetails=1&requireTrials=1&agent='+member);
  timings.push('GET one member '+filtered.ms+' ms');
  assert.equal(filtered.data.nodes.length,macs.length);
  for(const [i,n] of filtered.data.nodes.entries()){
    assert.equal(n.id,macs[i]);
    for(const k of ['coverage','agents'])assert.deepEqual(n[k],strict.nodes[i][k].filter(a=>a.id===member));
  }
  // A different operator completes one more matching trial in the same
  // millisecond. Even the last stale target must veto the entire batch.
  const selected=strict.nodes.slice(0,10).reverse().map(n=>target(n,member));
  const last=selected.at(-1);
  const race=await submit([last],'private-race',201,admin);
  const {job}=pool.claim(last.node);
  assert.equal(job.id,race.data.items[0].jobId);
  assert.equal(job.prompt,trialPrompt);
  pool.finish({id:last.node,jobId:job.id,lease:job.lease,ok:true,output:'CLAWPOOL_OK'});
  const before=records();
  assert.equal(before.items,history+1);
  const rejected=await submit(selected,'private-submit',409);
  assert.match(rejected.data.error,/变化/);
  assert.deepEqual(records(),before);
  const fresh=await report('&agent='+member);
  const next=fresh.nodes.slice(0,10).reverse().map(n=>target(n,member));
  assert.deepEqual(next.slice(0,-1),selected.slice(0,-1));
  assert.notEqual(next.at(-1).version,last.version);
  const accepted=await submit(next,'private-submit');
  timings.push('POST ten targets '+accepted.ms+' ms');
  assert.deepEqual(accepted.data.items.map(({node,agent})=>({node,agent})),next.map(({node,agent})=>({node,agent})));
  const replay=await submit(next,'private-submit',200);
  assert.equal(replay.data.duplicate,true);
  assert.deepEqual(replay.data.items,accepted.data.items);
  assert.equal(records().items,history+11);
  const queued=await report('&agent='+member);
  for(const [i,n] of queued.nodes.entries()){
    assert.equal(n.coverage[0].state,i<10?'queued':expected(n.id,member));
    if(i<10)assert.equal(n.agents[0].latestSuccess,null);
  }
  console.log('PASS trial coverage · '+macs.length+' Macs · '+members.length+' eligible members each · '+
    history+' tied trials · '+timings.join(' · ')+' · max '+maxBytes+' bytes');
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
