// Local historical records only. Repeated capability IDs, request IDs and
// timestamps are intentional. Compute each expected charge in microdollars.
import assert from 'node:assert/strict';
import {Pool} from '../lib/pool.mjs';
import {Access} from '../lib/access.mjs';
import {Accounting} from '../lib/accounting.mjs';
import {Applications} from '../lib/apps.mjs';
import {Ledger} from '../lib/ledger.mjs';

const now=Date.UTC(2027,0,31,12),month='2027-01',zone='UTC';
const pool=new Pool({file:':memory:',clock:()=>now});
const accounting=new Accounting(pool,{}),ledger=new Ledger(pool,accounting);
new Applications(pool,new Access(pool),accounting);
const appIds=Array.from({length:43},(_,i)=>'platform-'+(i+1));
const capabilities=['Brief','translate','Code_review','daily-02','reports'];
const query=params=>new URLSearchParams({month,zone,...params});
const expected=[];
function seed(){
  const route=pool.sql('INSERT INTO app_jobs(job,appId,capability,requestId) VALUES(?,?,?,?)');
  const attempt=pool.sql('INSERT INTO job_attempts(jobId,attempt,node,agent,startedAt,endedAt,outcome) VALUES(?,?,?,?,?,?,?)');
  const usage=pool.sql(`INSERT INTO usage_runs(jobId,attempt,agent,ok,recordedAt,provider,model,
     input,output,cacheRead,cacheWrite,tokens) VALUES(?,?,?,?,?,'fixture','writer',?,?,?,?,?)`);
  const record=pool.sql(`INSERT INTO ledger_entries(jobId,attempt,node,agent,department,source,
    claimedAt,rateVersion,recordedAt,costUsd,priceState) VALUES(?,?,?,?,?,?,?,'base',?,?,?)`);
  pool.sql('INSERT INTO ledger_rates(version,prices) VALUES(?,?)')
    .run('base',JSON.stringify([['fixture/writer',{input:2,output:5,cacheRead:1,cacheWrite:3}]]));
  let serial=0;
  function job(app,capability,request){
    const jobId='job-'+String(++serial).padStart(5,'0');
    if(app)route.run(jobId,app,capability,'private-order-'+request);
    for(let n=1;n<=(serial%6===0?2:1);n++){
      const i=serial*2+n;
      const at=now-(serial%23)*1000;
      const node='mini-'+(i%30+1),agent='member-'+(i%20+1);
      const absent=i%17===0,legacy=!absent&&i%29===0;
      const outcome=absent?'unreported':i%19===0?'uncertain':i%11===0?'failed':'succeeded';
      const pricing=absent?'unreported':legacy?'legacy':i%13===0?'missing_rate':'priced';
      const source=legacy?null:app?'app':'manual',department=legacy?null:'dept-'+i%7;
      const input=i%300,output=i%80,read=i%50,write=i%10,total=input+output+read+write;
      const costUsd=pricing==='priced'?(2*input+5*output+read+3*write)/1e6:null;
      attempt.run(jobId,n,node,agent,at-100,at,absent?'uncertain':outcome);
      if(!legacy)record.run(jobId,n,node,agent,department,source,at-100,absent?null:at,costUsd,absent?null:pricing);
      if(!absent)usage.run(jobId,n,agent,outcome==='uncertain'?null:Number(outcome==='succeeded'),
        at,input,output,read,write,total);
      expected.push({jobId,attempt:n,at,node:legacy?null:node,agent,source,department,
        app,capability:app?app+'/'+capability:null,outcome,pricing,costUsd,model:absent?null:'fixture/writer',
        tokens:absent?null:total,inputTokens:absent?null:input,outputTokens:absent?null:output,
        cacheReadTokens:absent?null:read,cacheWriteTokens:absent?null:write});
    }
  }
  for(const app of appIds)for(const cap of capabilities)for(let r=0;r<19;r++)job(app,cap,cap+'-'+r);
  for(let i=0;i<123;i++)job(null);
  expected.sort((a,b)=>b.at-a.at||(a.jobId===b.jobId?b.attempt-a.attempt:a.jobId>b.jobId?-1:1));
  return serial;
}

function verifySummary(result,rows){
  const {key,costUsd,knownCostUsd,...counts}=result;
  const count=outcome=>rows.filter(x=>x.outcome===outcome).length;
  const unreported=count('unreported'),reported=rows.length-unreported;
  const priced=rows.filter(x=>x.pricing==='priced').length;
  const legacy=rows.filter(x=>x.pricing==='legacy').length;
  const knownTokens=rows.reduce((sum,x)=>sum+(x.tokens??0),0);
  assert.deepEqual(counts,{reported,unreported,priced,legacy,succeeded:count('succeeded'),failed:count('failed'),
    uncertain:count('uncertain'),unpriced:reported-priced,knownTokens,tokens:unreported?null:knownTokens});
  const micros=rows.reduce((sum,x)=>sum+Math.round((x.costUsd??0)*1e6),0);
  assert.ok(Number.isFinite(knownCostUsd));
  assert.equal(Math.round(knownCostUsd*1e6),micros);
  assert.equal(costUsd,priced===rows.length?knownCostUsd:null);
}

function verifyGroups(group){
  const byKey=new Map();
  for(const row of expected){
    if(!byKey.has(row[group]))byKey.set(row[group],[]);
    byKey.get(row[group]).push(row);
  }
  const seen=new Set();
  for(let page=1;page<=Math.ceil(byKey.size/20);page++){
    const result=ledger.report(query({group,page}));
    assert.equal(result.total,byKey.size);
    verifySummary(result.summary,expected);
    for(const row of result.items){
      assert.ok(byKey.has(row.key)&&!seen.has(row.key));
      seen.add(row.key);
      verifySummary(row,byKey.get(row.key));
    }
  }
  assert.equal(seen.size,byKey.size);
  return seen.size;
}

function verifyPages(scope,rows){
  const seen=new Set();
  for(let page=1;page<=Math.ceil(rows.length/20)+1;page++){
    const result=ledger.entries(query({...scope,page}));
    assert.equal(result.total,rows.length);
    assert.equal(result.page,page);
    const items=result.items.map(item=>({...item}));
    assert.deepEqual(items,rows.slice((page-1)*20,page*20));
    assert.ok(!JSON.stringify(result).includes('private-'));
    for(const row of items)seen.add(row.jobId+'/'+row.attempt);
  }
  assert.equal(seen.size,rows.length);
  verifySummary(ledger.report(query(scope)).summary,rows);
}

try{
  const jobs=pool.transaction(seed);
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes(),start=performance.now();
  pool.db.exec('PRAGMA query_only=ON');
  const apps=verifyGroups('app'),pairs=verifyGroups('capability');
  assert.equal(apps,appIds.length+1);
  assert.equal(pairs,appIds.length*capabilities.length+1);
  verifyPages({group:'capability'},expected);
  verifyPages({app:'',capability:''},expected.filter(r=>r.app===null));
  const app=appIds.at(-1),capability=app+'/'+capabilities[0];
  verifyPages({app,group:'capability'},expected.filter(r=>r.app===app));
  verifyPages({app,capability},expected.filter(r=>r.capability===capability));
  verifyPages({app:appIds[0],capability},[]);
  for(const quality of ['unreported','legacy','unpriced']){
    const counts=r=>quality==='unpriced'?r.pricing!=='unreported'&&r.costUsd===null:r.pricing===quality;
    verifyPages({group:'app',quality},expected.filter(counts));
  }
  assert.equal(changes(),before);
  console.log(JSON.stringify({apps:apps-1,capabilityPairs:pairs-1,jobs,attempts:expected.length,
    pages:Math.ceil(expected.length/20),writes:changes()-before,queryMs:Math.round(performance.now()-start)}));
}finally{pool.close();}
