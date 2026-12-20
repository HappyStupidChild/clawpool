// In-memory controller and synthetic inventories. All HTTP requests go to
// loopback. Heartbeat fixtures never invoke a Worker, model or device utility.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash,randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

const key=()=>randomBytes(32).toString('base64url');
const admin=key(),nodes=Array.from({length:550},(_,i)=>'mini-'+i);
const workers=Object.fromEntries(nodes.map(id=>[id,key()]));
let now=Date.parse('2027-01-05T08:00:00Z');
const {pool,fleet,server}=createPoolServer({admin,workers,clock:()=>now,file:':memory:',accountingEnv:{},recoveryEnv:{}});
const historyKeys=['id','node','kind','args','status','actor','createdAt','updatedAt','message','batchId','deadlineAt'].sort();
const counts={pending:0,queued:0,running:0,review:0,done:0,failed:0,rejected:0,cancelled:0};
const rows=[];
const ids=items=>items.map(row=>row.id);
const worker=(id,receipt)=>fleet.heartbeat({id,receipt,instance:'private-runtime',agents:['main'],slots:1,cpu:5,memory:8,
  tags:[],mock:false,running:[],machine:{agents:[{id:'main'}],skills:[],managed:true,gateway:true,ready:true,
    hostname:'private-host',checkedAt:now,fingerprint:createHash('sha256').update(id).digest('hex')}});
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  const read=async(path,body,token=admin)=>{
    const response=await fetch(url+path,{headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      method:body===undefined?'GET':'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:'error'});
    assert.ok(response.ok,path+' '+response.status);
    const text=await response.text();
    if(path!=='state')assert.doesNotMatch(text,/private-|requestId|instance|hostname|credential|fingerprint/);
    return JSON.parse(text);
  };
  const history=(body,token)=>read('commands/history',body,token);
  const {token}=pool.access.issue({id:'OpsEast',role:'operator'},master);
  const operator=pool.access.identity('OpsEast');

  // Exercise the real batch and decision methods. Tied batches span page
  // boundaries and unrelated operators can request the same node over time.
  function seed(targets,status){
    for(let i=0;i<targets.length;i+=50){
      const group=targets.slice(i,i+50),actor=['pending','rejected'].includes(status)?operator:master;
      const requestId='private-batch-'+rows.length;
      const batch=fleet.submit({nodes:group,kind:'backup',requestId},actor);
      for(const [ordinal,id] of batch.ids.entries()){
        const node=group[ordinal];
        rows.push({id,node,batchId:batch.batchId,actor:actor.id,status,createdAt:now,index:rows.length,requestId});
        counts[status]++;
        if(status==='cancelled'||status==='rejected')fleet.decide(id,status==='cancelled'?'cancel':'reject',master);
        if(['done','failed','review','running'].includes(status)){
          assert.equal(worker(node).command.id,id);
          if(status==='done'||status==='failed'){
            const ack=worker(node,{id,ok:status==='done',message:'fixture-response-'+status});
            assert.equal(ack.ack,id);
          }
        }
      }
      now++;
    }
  }
  pool.transaction(()=>{
    for(const node of nodes)worker(node);
    seed([nodes[0]],'done');
    seed([nodes[1]],'failed');
    for(let i=0;i<30;i++)seed(nodes.slice(0,50),i%2?'cancelled':'rejected');
    seed(nodes.slice(0,23),'review');
    now+=15*60_000;
    fleet.expire();
    seed(nodes.slice(23,310),'pending');
    seed(nodes.slice(310,481),'queued');
    seed(nodes.slice(481),'running');
  });
  assert.equal(rows.length,2052);
  const start=performance.now();
  const state=await read('state');
  assert.equal(state.commands.length,500);
  assert.deepEqual(state.commandCounts,counts);
  assert.ok(state.commands.every(row=>row.status!=='review'));
  const active=new Map(rows.filter(row=>['pending','queued','running','review'].includes(row.status))
    .map(({node,id,status})=>[node,{id,status}]));
  assert.equal(active.size,nodes.length);
  assert.equal(state.nodes.length,nodes.length);
  for(const item of state.nodes)assert.deepEqual(item.openCommand,active.get(item.id));
  const reviews=rows.filter(row=>row.status==='review');
  for(const review of reviews)
    assert.ok(state.alerts.some(a=>a.node===review.node&&a.level==='critical'&&a.message.includes('运维结果待核查')));

  // All pending and queued fixtures have the same TTL. Each running row
  // started when created and review rows expired together.
  const priority={review:0,pending:1,queued:2,running:3};
  const order=row=>priority[row.status]??4;
  const expected=rows.toSorted((a,b)=>order(a)-order(b)||
    (a.createdAt-b.createdAt)*(order(a)===4?-1:1)||b.index-a.index);
  let largestPageBytes=0;
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes();
  async function scan(status=''){
    const selected=status?expected.filter(row=>row.status===status):expected;
    const pages=Math.ceil(selected.length/25),seen=[];
    for(let page=1;page<=pages;page++){
      const result=await history({page,status});
      assert.equal(result.page,page);
      assert.equal(result.pageSize,25);
      assert.equal(result.total,selected.length);
      assert.deepEqual(result.counts,counts);
      largestPageBytes=Math.max(largestPageBytes,Buffer.byteLength(JSON.stringify(result)));
      for(const item of result.items)assert.deepEqual(Object.keys(item).sort(),historyKeys);
      assert.deepEqual(ids(result.items),ids(selected.slice((page-1)*25,page*25)));
      seen.push(...ids(result.items));
    }
    assert.deepEqual(seen,ids(selected));
    assert.deepEqual((await history({page:pages+1,status})).items,[]);
    return pages;
  }
  const pages=await scan();
  assert.equal(pages,83);
  for(const status of Object.keys(counts))await scan(status);
  const old=reviews[0],detail=await read('commands/'+old.id);
  assert.equal(detail.status,'review');
  assert.equal(detail.deadlineAt,null);
  assert.deepEqual(detail.decisions,[]);
  const batch=await read('commands/receipt',{requestId:old.requestId});
  assert.deepEqual(batch,{batchId:old.batchId,ids:ids(reviews),status:'queued'});
  assert.deepEqual(ids((await history({batchId:old.batchId})).items),batch.ids.toReversed());
  assert.deepEqual(ids((await history({q:'FIXTURE-RESPONSE'})).items),[rows[1].id,rows[0].id]);
  const mine=await history({mine:true,q:'备份主配置',status:'pending'},token);
  assert.equal(mine.total,counts.pending);
  assert.deepEqual(mine.counts,{pending:287,queued:0,running:0,review:0,done:0,failed:0,rejected:750,cancelled:0});
  const rejected=rows.find(row=>row.status==='rejected');
  const decision=await read('commands/'+rejected.id);
  assert.deepEqual(decision.decisions,[{actor:'admin',verb:'reject',at:rejected.createdAt}]);
  assert.equal((await history({q:'private-'})).total,0);
  assert.equal(changes(),before);
  console.log(JSON.stringify({operations:rows.length,pages,counts,reviewBeyondState:reviews.length,largestPageBytes,
    readMs:Math.round(performance.now()-start)}));
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
