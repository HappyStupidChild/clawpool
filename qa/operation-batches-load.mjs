// Isolated synthetic history with equal timestamps, 50 members per batch,
// and a mixture of operator requests and administrator submissions.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {saveBatch,recentOperations} from '../lib/operation-history.mjs';

const key=()=>randomBytes(32).toString('base64url');
const now=Date.UTC(2027,0,1),admin=key(),batches=[];
const {pool,server}=createPoolServer({file:':memory:',admin,workers:{},clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const filters={
  active:b=>b.members.some(m=>['pending','queued','running'].includes(m.status)),
  pending:b=>b.members.some(m=>m.status==='pending'),
  attention:b=>b.members.some(m=>['review','failed','cancelled','rejected'].includes(m.status)),
  done:b=>b.members.every(m=>m.status==='done')
};

try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/commands/batches';
  const {token}=pool.access.issue({id:'Ops',role:'operator'},master);
  const viewer=pool.access.issue({id:'ReadOnly',role:'viewer'},master).token;
  let largestPageBytes=0,queries=0;
  async function request(body,auth=admin,status=200){
    const r=await fetch(url,{method:'POST',body:JSON.stringify(body),redirect:'error',
      headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},signal:AbortSignal.timeout(10_000)});
    assert.equal(r.status,status);
    const text=await r.text();
    assert.doesNotMatch(text,/private-|args|message|requestId|credential|instance|fingerprint/);
    largestPageBytes=Math.max(largestPageBytes,Buffer.byteLength(text));
    queries++;
    return JSON.parse(text);
  }

  const add=pool.sql(`INSERT INTO operations(id,node,kind,status,actor,createdAt,updatedAt,args,message,instance)
    VALUES(?,?,?,?,?,?,?,'{"model":"vendor/private-model"}','private-reply','private-runtime')`);
  function batch(states,firstNode=0){
    const i=batches.length,actor=i%2?'admin':'Ops',kind='model.set',batchId=randomUUID();
    const createdAt=now-5000+Math.floor(i/23);
    const members=Array.from({length:50},(_,j)=>{
      const id=randomUUID(),node='mini-'+(firstNode+(j*17)%50),status=states[j%states.length];
      const updatedAt=createdAt+50-j;
      const ttl={running:900000,pending:1800000,queued:1800000}[status];
      add.run(id,node,kind,status,actor,createdAt,updatedAt);
      return {id,node,status,updatedAt,deadlineAt:ttl?updatedAt+ttl:null};
    });
    saveBatch(pool,{key:'private-key-'+i,fingerprint:'private-id'},actor,batchId,
      actor==='admin'?'queued':'pending',members.map(r=>r.id));
    batches.push({batchId,actor,kind,createdAt,updatedAt:createdAt+50,members});
  }
  pool.transaction(()=>{
    add.run('legacy','mini-0','model.set','done','admin',now,now);
    for(let i=0;i<210;i++)batch([['failed','done'],['done'],['rejected','cancelled']][i%3]);
    batch(['pending','queued','running','review','done','failed','rejected','cancelled']);
    batch(['running'],50);
    batch(['pending'],100);
  });
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes(),start=performance.now();
  const expected=batches.toReversed();
  function counts(rows){
    return {all:rows.length,...Object.fromEntries(Object.entries(filters).map(([k,fn])=>[k,rows.filter(fn).length]))};
  }
  const summary=counts(expected);
  assert.deepEqual(summary,{all:213,active:3,attention:141,pending:2,done:70});
  async function scan(scope,rows,auth=admin){
    const selected=scope.filter?rows.filter(filters[scope.filter]):rows;
    const totals=counts(rows);
    for(let page=1;page<=Math.ceil(selected.length/10)+1;page++){
      const data=await request({...scope,page},auth);
      assert.deepEqual(data,{now,page,pageSize:10,total:selected.length,counts:totals,
        items:selected.slice((page-1)*10,page*10)});
    }
  }
  await scan({},expected);
  for(const filter of Object.keys(filters))await scan({filter},expected);
  await scan({mine:true},expected.filter(b=>b.actor==='Ops'),token);
  const old=expected.at(-1);
  assert.ok(recentOperations(pool).every(item=>item.batchId!==old.batchId));
  await scan({q:old.members[49].id.toUpperCase(),node:old.members[0].node},[old],token);
  await scan({q:'private'},[]);
  await request({},viewer,403);
  const exact=await Promise.all(expected.slice(0,24).map(b=>request({batchId:b.batchId})));
  for(const [i,result] of exact.entries())assert.deepEqual(result.items,[expected[i]]);
  assert.equal(changes(),before);
  console.log('PASS operation batches',JSON.stringify({batches:batches.length,members:batches.length*50,summary,
    queries,largestPageBytes,readMs:Math.round(performance.now()-start)}));
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
