// Loopback HTTP over a disposable in-memory database. Each request number
// and each decision ID occurs in several applications. Job bodies are private.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {deliveredText} from '../lib/protocol.mjs';

const now=Date.UTC(2027,3,1),day=86400000,admin=randomBytes(32).toString('base64url');
const {pool,server}=createPoolServer({admin,workers:{},file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const filters={
  pending:j=>j.status==='pending',
  active:j=>['queued','running'].includes(j.status),
  attention:j=>j.status==='failed'||j.needsReview||!!j.outputWarning,
  done:j=>j.status==='succeeded',
  cancelled:j=>j.status==='cancelled'
};
const counts=rows=>({all:rows.length,...Object.fromEntries(Object.entries(filters).map(([k,test])=>[k,rows.filter(test).length]))});
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/apps/orders';
  const shift=pool.access.issue({id:'Lead',role:'admin'},master).token;
  const createApp=pool.sql(`INSERT INTO apps(id,name,capabilities,secret,dailyLimit,maxActive,createdAt,expiresAt)
    VALUES(?,'private-name','[]',?,10000,1000,?,?)`);
  const add=pool.sql(`INSERT INTO jobs(id,agent,status,prompt,output,createdAt,updatedAt,lease,expires)
    VALUES(?,'writer',?,'private-prompt',?,?,?,'private-lease',?)`);
  const source=pool.sql('INSERT INTO app_jobs(job,appId,capability,requestId) VALUES(?,?,?,?)');
  const decide=pool.sql('INSERT INTO app_decisions(job,appId,actor,action,at,decisionId) VALUES(?,?,?,?,?,?)');
  const resolve=pool.sql("INSERT INTO resolutions(job,actor,note,at) VALUES(?,'Lead','private-resolution',?)");
  const applications=64,perApp=157,records=[],decisions=Array.from({length:perApp},()=>randomUUID());
  const phases=['succeeded','failed','review','cancelled','cancelled','succeeded','pending','queued','running','succeeded'];
  pool.transaction(()=>{
    for(let i=0;i<applications;i++){
      const appId='Platform_'+i;
      createApp.run(appId,randomBytes(32),now-60*day,now+day);
      for(let n=0;n<perApp;n++){
        const id=randomUUID(),requestId='Run_'+n,capability=n%2?'Daily':'Digest';
        const phase=(n+i)%(n<20?6:phases.length),status=phases[phase];
        const createdAt=now-(n<20?(35-n)*day:600000),updatedAt=createdAt+10000;
        const needsReview=status==='review'||phase===3,outputWarning=phase===5?'omitted':'';
        const decision=[0,1,3,5,7].includes(phase)||phase===4?
          {actor:n%2?'Lead':'admin',action:phase===4?'reject':'approve',at:createdAt+1,
            decisionId:n%11?decisions[n]:null}:null;
        add.run(id,status,deliveredText('private-output',!!outputWarning),createdAt,updatedAt,now+day);
        source.run(id,appId,capability,requestId);
        if(decision)decide.run(id,appId,decision.actor,decision.action,decision.at,decision.decisionId);
        if(phase===3)resolve.run(id,updatedAt);
        records.push({id,appId,capability,requestId,status,createdAt,updatedAt,needsReview,outputWarning,decision});
        // Identical capability targets and timestamps on non-application work must not affect totals.
        add.run(randomUUID(),'failed','private-manual',createdAt,updatedAt,null);
      }
    }
  });
  const all=records.toReversed().sort((a,b)=>b.createdAt-a.createdAt);
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes(),start=performance.now();
  let queries=0,largestPageBytes=0;
  async function check(scope,rows,page=1,token=admin){
    const response=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({...scope,page}),redirect:'error',signal:AbortSignal.timeout(10000)});
    assert.equal(response.status,200);
    const text=await response.text();
    assert.doesNotMatch(text,/private-|"prompt"|"output"|"lease"|credential|secret|capabilities/);
    largestPageBytes=Math.max(largestPageBytes,Buffer.byteLength(text));
    const selected=scope.filter?rows.filter(filters[scope.filter]):rows;
    assert.deepEqual(JSON.parse(text),{now,page,pageSize:20,total:selected.length,counts:counts(rows),
      items:selected.slice(page*20-20,page*20)});
    queries++;
  }
  for(const filter of ['',...Object.keys(filters)]){
    const total=filter?all.filter(filters[filter]).length:all.length;
    for(const page of [1,2,Math.ceil(total/20),Math.ceil(total/20)+1])await check({filter},all,page);
  }
  const inApp=all.filter(j=>j.appId==='Platform_1');
  for(let page=1;page<=Math.ceil(perApp/20)+1;page++)await check({appId:'Platform_1'},inApp,page);
  await check({action:'none'},all.filter(j=>!j.decision));
  await check({action:'reject',actor:'Lead'},all.filter(j=>j.decision?.action==='reject'&&j.decision.actor==='Lead'));
  await check({mine:true,filter:'attention'},all.filter(j=>j.decision?.actor==='Lead'),1,shift);
  await check({period:'30d',capability:'Daily'},all.filter(j=>j.createdAt>=now-30*day&&j.capability==='Daily'));
  await check({requestId:'Run_1'},all.filter(j=>j.requestId==='Run_1'));
  await check({decisionId:decisions[1].toUpperCase()},all.filter(j=>j.decision?.decisionId===decisions[1]));
  const exact=all.filter(j=>j.decision?.decisionId&&j.createdAt<now-30*day).slice(-24);
  assert.equal(exact.length,24);
  await Promise.all(exact.map(j=>check({appId:j.appId,requestId:j.requestId,decisionId:j.decision.decisionId,
    capability:j.capability,actor:j.decision.actor,action:j.decision.action},[j])));
  assert.equal(changes(),before);
  console.log('PASS application orders',JSON.stringify({applications,orders:all.length,unrelated:all.length,queries,
    simultaneous:exact.length,counts:counts(all),largestPageBytes,readMs:Math.round(performance.now()-start)}));
}finally{
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
