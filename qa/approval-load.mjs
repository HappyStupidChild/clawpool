// Synthetic approval backlog. In-memory database, loopback reads and no model calls.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workers={mini:key()};
let now=Date.parse('2027-01-05T08:00:00Z');
const {apps,fleet,pool,server}=createPoolServer({admin,workers,clock:()=>now,file:':memory:',accountingEnv:{},recoveryEnv:{}});
const beat=()=>fleet.heartbeat({id:'mini',instance:'fixture',agents:['writer'],tags:[],slots:1,cpu:5,memory:10,
  mock:false,running:[],machine:{fingerprint:'e'.repeat(64),ready:true,gateway:true,checkedAt:now,agents:[{id:'writer'}],skills:[]}});
const hours=3600000;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  const read=async path=>{
    const r=await fetch(url+path,{headers:{Authorization:'Bearer '+admin},redirect:'error',signal:AbortSignal.timeout(10000)});
    assert.ok(r.ok,path+' '+r.status);
    return r.json();
  };
  beat();
  const issue=(id,desktop)=>{
    const {token}=apps.issue({id,name:id,days:1,dailyLimit:1000,maxActive:1000,capabilities:[
      {id:'report',description:'合成压力测试',nodes:['mini'],agent:'writer',desktop,approval:true}
    ]});
    return apps.authenticate('Bearer '+token);
  };
  const urgent=issue('early',true);
  now+=24*hours-5*60_000;
  beat();
  const regular=issue('later',false);
  const text='内'.repeat(15988)+'private-tail';
  const expected={later:[],early:[]};
  pool.transaction(()=>{
    for(let i=0;i<1000;i++)for(const app of [regular,urgent]){
      const {id}=apps.submit(app,{requestId:'trial-'+i,capability:'report',prompt:text});
      expected[app.id].push(id);
    }
  });
  const before=pool.sql('SELECT count(*) n FROM audits').get().n;
  const start=performance.now();
  const info=await read('state');
  assert.equal(info.appApprovalCount,2000);
  assert.deepEqual(info.appApprovals.map(j=>j.id),expected.early.slice(0,100));
  assert.ok(!JSON.stringify(info).includes('private-tail'));
  const actual=[];
  let cursor=null,pages=0,largestPage=0;
  do{
    const page=await read('apps/approvals'+(cursor?'?after='+cursor:''));
    assert.equal(page.total,2000);
    assert.equal(page.urgent,1000);
    assert.equal(page.desktop,1000);
    assert.equal(page.items.length,25);
    assert.ok(page.items.every(j=>!Object.hasOwn(j,'prompt')));
    largestPage=Math.max(largestPage,Buffer.byteLength(JSON.stringify(page)));
    actual.push(...page.items.map(item=>item.id));
    cursor=page.nextAfter;
    assert.ok(++pages<=80);
  }while(cursor);
  assert.deepEqual(actual,[...expected.early,...expected.later]);
  const exact=await read('apps/approvals?requestId=trial-999');
  assert.deepEqual(exact.items.map(j=>j.id),[expected.early.at(-1),expected.later.at(-1)]);
  const detail=await read('apps/later/jobs/'+expected.later.at(-1)+'/review');
  assert.equal(detail.prompt,text);
  assert.equal(detail.decision,null);
  assert.equal(pool.sql('SELECT count(*) n FROM audits').get().n,before);
  assert.equal(pool.sql("SELECT count(*) n FROM jobs WHERE status='pending'").get().n,2000);
  console.log(JSON.stringify({pending:actual.length,pages,urgent:1000,desktop:1000,largestPageBytes:largestPage,
    promptLength:text.length,readMs:Math.round(performance.now()-start)}));
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
