// In-memory controller and synthetic Worker. HTTP reads stay on loopback.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workers={mini:key()};
let now=Date.parse('2027-01-05T08:00:00Z');
const {pool,fleet,workflows,server}=createPoolServer({admin,workers,clock:()=>now,file:':memory:',accountingEnv:{},recoveryEnv:{}});
const summaryKeys=['id','name','actor','status','step','total','createdAt','updatedAt','jobId','jobStatus','attempts','jobUpdatedAt'].sort();
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/workflows/';
  const read=async(path,body)=>{
    const r=await fetch(url+path,{headers:{Authorization:'Bearer '+admin,'Content-Type':'application/json'},
      method:body===undefined?'GET':'POST',body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
    assert.ok(r.ok,path+' '+r.status);
    const text=await r.text();
    assert.doesNotMatch(text,/private-|prompt|definition|output|requestId|lease/);
    return JSON.parse(text);
  };
  const history=body=>read('history',body);
  const agents=['writer','editor','reviewer'];
  fleet.heartbeat({id:'mini',instance:'fixture',mock:false,running:[],slots:3,cpu:5,memory:8,tags:[],agents,
    machine:{agents:agents.map(id=>({id})),skills:[],ready:true,gateway:true,checkedAt:now,fingerprint:'b'.repeat(64)}});
  const steps=agents.map(agent=>({agent,prompt:'private-instruction-'+agent}));
  const rows=[],counts={running:0,review:0,succeeded:0,failed:0,cancelled:0};
  function add(status){
    const i=rows.length;
    // Groups of 37 equal timestamps deliberately straddle 25-item page boundaries.
    if(i%37===0)now++;
    const name=(i<5?'首批':'例行')+'-'+i;
    const {id}=workflows.start({name,steps,requestId:'private-request-'+i},'admin');
    const row={id,status,name,createdAt:now};
    rows.push(row);counts[status]++;
    if(status==='cancelled')workflows.cancel(id);
    return row;
  }
  function execute(status,outcomes){
    const flow=add(status),jobs=[];
    for(const [index,outcome] of outcomes.entries()){
      const {job}=pool.claim('mini');
      assert.equal(job.agent,agents[index]);
      if(index)assert.ok(job.prompt.includes('private-result'));
      jobs.push(job.id);
      if(outcome==='running')break;
      pool.finish({id:'mini',jobId:job.id,lease:job.lease,output:'private-result',
        ...(outcome==='review'?{uncertain:true}:{ok:outcome==='succeeded'})});
      workflows.tick();
    }
    return {...flow,jobs};
  }
  const earliest=[
    execute('running',['succeeded','succeeded','running']),
    execute('review',['succeeded','review']),
    execute('succeeded',['succeeded','succeeded','succeeded']),
    execute('failed',['succeeded','failed'])
  ];
  add('cancelled');
  pool.transaction(()=>{
    while(rows.length<2000)add(rows.length%3===0?'cancelled':'running');
  });
  const expected=rows.reverse();
  const ids=list=>list.map(w=>w.id);
  assert.deepEqual(ids(workflows.list()),ids(expected.slice(0,200)));
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes(),start=performance.now();
  let largestPageBytes=0;
  async function scan(status=''){
    const selected=status?expected.filter(w=>w.status===status):expected;
    const pages=Math.ceil(selected.length/25);
    const seen=[];
    for(let page=1;page<=pages;page++){
      const result=await history({status,page});
      assert.equal(result.page,page);
      assert.equal(result.pageSize,25);
      assert.equal(result.total,selected.length);
      assert.deepEqual(result.counts,counts);
      largestPageBytes=Math.max(largestPageBytes,Buffer.byteLength(JSON.stringify(result)));
      for(const item of result.items)assert.deepEqual(Object.keys(item).sort(),summaryKeys);
      assert.deepEqual(result.items.map(({id,status,name,createdAt})=>({id,status,name,createdAt})),
        selected.slice((page-1)*25,page*25));
      seen.push(...ids(result.items));
    }
    assert.deepEqual(seen,ids(selected));
    assert.deepEqual((await history({page:pages+1,status})).items,[]);
    return pages;
  }
  const pages=await scan();
  assert.equal(pages,80);
  for(const status of Object.keys(counts))await scan(status);
  let taskLookups=0;
  for(const row of earliest){
    const detail=await read(row.id);
    assert.equal(detail.status,row.status);
    assert.equal(detail.jobStatus,row.status);
    assert.equal(detail.jobId,row.jobs.at(-1));
    assert.deepEqual(detail.steps.map(s=>s.jobId).filter(Boolean),row.jobs);
    for(const q of row.jobs){
      const result=await history({q});
      assert.deepEqual(ids(result.items),[row.id]);
      assert.equal(result.total,1);
      assert.equal(result.counts[row.status],1);
      assert.equal(result.items[0].jobId,detail.jobId);
      taskLookups++;
    }
  }
  const review=await history({q:'首批',status:'review'});
  assert.deepEqual(review.counts,{running:1,review:1,succeeded:1,failed:1,cancelled:1});
  assert.deepEqual(ids(review.items),[earliest[1].id]);
  assert.equal((await history({q:'private-'})).total,0);
  assert.equal(changes(),before);
  console.log(JSON.stringify({workflows:expected.length,pages,counts,taskLookups,largestPageBytes,
    readMs:Math.round(performance.now()-start)}));
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
