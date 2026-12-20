// Synthetic applications and a loopback-only in-memory controller.
// Seed through the same application service as HTTP without spending rate limits.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const admin=key(),node='private-machine',agent='private-agent';
const perApp=750,batchSize=50;
const now=Date.UTC(2027,0,4,12);
const {server,pool,apps,fleet}=createPoolServer({admin,workers:{[node]:key()},clock:()=>now,
  file:':memory:',accountingEnv:{},recoveryEnv:{}});
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  let largestBatchBytes=0;
  async function read(path,body,token=admin){
    const r=await fetch(base+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(r.status,200,path);
    const text=await r.text();
    if(body){
      assert.doesNotMatch(text,/private-|prompt|output|appId|lease|agent|hostname|node|token|fingerprint|actor|decisionId/);
      largestBatchBytes=Math.max(largestBatchBytes,Buffer.byteLength(text));
    }
    return JSON.parse(text);
  }
  fleet.heartbeat({id:node,instance:'private-runtime',agents:[agent],tags:[],mock:false,running:[],slots:1,cpu:5,memory:8,
    machine:{gateway:true,ready:true,checkedAt:now,fingerprint:'a'.repeat(64),hostname:'private-host',agents:[{id:agent}],skills:[]}});
  const accounts=['Desk','Desk-2','Desk2'].map(id=>{
    const {token}=apps.issue({id,name:'private-company',dailyLimit:perApp,maxActive:perApp,
      capabilities:['draft','review'].map((cap,index)=>({id:cap,description:'private-description',agent,nodes:[node],approval:!!index}))});
    return {id,token,identity:apps.authenticate('Bearer '+token),items:[]};
  });
  // Every application uses the same request IDs and creation timestamp.
  // Intentionally vary status and capability for each adjacent application.
  const prompt='private-start'+'文'.repeat(510)+'private-tail';
  pool.transaction(()=>{
    for(let i=0;i<perApp;i++){
      const requestId='Reference-'+i;
      for(const [index,account] of accounts.entries()){
        const capability=(index+i)%2?'draft':'review';
        const {id}=apps.submit(account.identity,{requestId,prompt,capability});
        account.items.push({requestId,found:true,id,capability,status:capability==='draft'?'queued':'pending',
          createdAt:now,updatedAt:now,needsReview:false});
      }
    }
  });
  const jobs=perApp*accounts.length;
  const count=table=>pool.sql('SELECT count(*) n FROM '+table).get().n;
  const totals=()=>['jobs','app_jobs','app_decisions','job_attempts','audits'].map(count);
  const before=totals();
  assert.deepEqual(before.slice(0,4),[jobs,jobs,0,0]);
  const allIds=new Set();
  let batches=0,pages=0;
  const start=performance.now();
  for(const {id,token,items,identity} of accounts){
    const limits=apps.limits(identity);
    assert.equal(limits.today,perApp);
    assert.equal(limits.active,perApp);
    // This coprime stride crosses page boundaries and visits each ID exactly once.
    const order=items.map((_,i)=>items[i*37%items.length]);
    const path='apps/'+id+'/receipts';
    for(let i=0;i<items.length;i+=batchSize){
      const rows=order.slice(i,i+batchSize);
      const query={requestIds:rows.map(r=>r.requestId)};
      const reply=await read('v1/receipts',query,token);
      assert.deepEqual(reply,{items:rows});
      assert.deepEqual(await read(path,query),reply);
      for(const item of reply.items)allIds.add(item.id);
      batches++;
    }
    const query={requestIds:['reference-0',items.at(-1).requestId,'missing',items[0].requestId]};
    const mixed=await read('v1/receipts',query,token);
    assert.deepEqual(mixed.items,[{requestId:'reference-0',found:false},items.at(-1),{requestId:'missing',found:false},items[0]]);
    assert.deepEqual(await read(path,query),mixed);
    const seen=[];
    let cursor=null;
    do{
      const page=await read('jobs?appId='+id+'&limit=100'+(cursor?'&before='+cursor:''));
      assert.ok(page.jobs.length>0);
      assert.ok(page.jobs.every(j=>j.appId===id&&!Object.hasOwn(j,'appRequestId')));
      seen.push(...page.jobs.map(j=>j.id));
      cursor=page.nextBefore;
      assert.ok(seen.length<=items.length);
      pages++;
    }while(cursor);
    assert.deepEqual(seen,items.map(r=>r.id).reverse());
    const exact=await read('jobs?appId='+id+'&appRequestId=Reference-0');
    assert.deepEqual(exact.jobs.map(j=>j.id),[items[0].id]);
    assert.deepEqual(apps.limits(identity),limits);
  }
  assert.equal(allIds.size,jobs);
  assert.deepEqual(totals(),before);
  console.log(JSON.stringify({applications:accounts.length,jobs,batchSize,batchesPerRoute:batches,
    historyPages:pages,largestBatchBytes,readMs:Math.round(performance.now()-start)}));
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
