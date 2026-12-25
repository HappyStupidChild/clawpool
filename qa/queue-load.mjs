// Real routing, synthetic inventory and leases. No Worker or model is started.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash,randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

const key=()=>randomBytes(32).toString('base64url');
const admin=key(),nodes=Array.from({length:30},(_,i)=>'mini-'+i);
const workers=Object.fromEntries(nodes.map(id=>[id,key()]));
const agents=Array.from({length:20},(_,i)=>'writer-'+i);
const start=Date.UTC(2027,0,4,8,59);
let now=start;
const {server,pool,fleet}=createPoolServer({admin,workers,clock:()=>now,file:':memory:',accountingEnv:{},recoveryEnv:{}});
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/queue/';
  async function read(path,body){
    const response=await fetch(url+path,{headers:{Authorization:'Bearer '+admin,'Content-Type':'application/json'},
      method:body===undefined?'GET':'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:'error'});
    assert.ok(response.ok,path+' '+response.status);
    const text=await response.text();
    assert.doesNotMatch(text,/private-|prompt|output|lease|hostname|fingerprint|requestKey|requestId/);
    return JSON.parse(text);
  }
  const list=body=>read('analysis',body);
  const rows=[],leases=[];
  const role={agent:'brief',byRole:true},prompt='private-instruction';
  const cases=[
    [role,'ready',120],
    [{...role,desktop:true},'desktop',0],
    [{agent:agents[0]},'capacity',0],
    [{...role,skill:'missing'},'skill',0],
    [{agent:'absent'},'agent',0],
    [{...role,tag:'absent'},'tag',0],
    [{...role,pin:'retired'},'scope',0],
    [{agent:agents[1],skill:'docs'},'ready',30],
    [{...role,pin:nodes[0],skill:'docs',tag:'office'},'ready',4],
    [{...role,pin:nodes[0],desktop:true},'desktop',0]
  ];
  const add=limit=>{
    while(rows.length<limit){
      const i=rows.length,[route,cause,freeSlots]=cases[i%cases.length];
      const availability=cause==='ready'?'ready':cause==='desktop'||cause==='capacity'?'busy':'unavailable';
      const {id}=pool.create({...route,prompt,priority:i%9});
      rows.push({id,availability,cause,freeSlots,since:now,pin:route.pin??'',desktop:!!route.desktop});
    }
  };
  pool.transaction(()=>{
    add(1400);
    now+=300001;
    for(const id of nodes){
      fleet.heartbeat({id,instance:'private-instance',mock:false,agents,tags:['office'],slots:5,cpu:10,memory:20,running:[],
        machine:{gateway:true,ready:true,checkedAt:now,hostname:'private-host',fingerprint:createHash('sha256').update(id).digest('hex'),
          agents:agents.map(id=>({id,skills:[{name:'docs',enabled:true,eligible:true}]})),skills:[]}});
      for(const agent of agents)fleet.agentSettings(id,agent,{paused:false,roles:['brief'],limit:1},'admin');
      const locker=pool.create({agent:agents[0],pin:id,priority:9,desktop:true,prompt});
      const {job}=pool.claim(id);
      assert.equal(job.id,locker.id);
      leases.push({id,jobId:job.id,lease:job.lease});
    }
    add(2075);
  });
  const counts={ready:0,busy:0,unavailable:0};
  const causes={ready:0,desktop:0,capacity:0,quota:0,skill:0,agent:0,health:0,delivery:0,tag:0,paused:0,offline:0,scope:0,authority:0,expired:0};
  for(const row of rows){counts[row.availability]++;causes[row.cause]++;}
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes(),readStart=performance.now(),seen=[];
  const pages=rows.length/25;
  let largestPageBytes=0;
  for(let page=1;page<=pages;page++){
    const result=await list({page});
    assert.equal(result.page,page);
    assert.equal(result.pageSize,25);
    assert.equal(result.total,rows.length);
    assert.equal(result.oldestAt,start);
    assert.equal(result.longCount,1400);
    assert.deepEqual(result.counts,counts);
    assert.deepEqual(result.causes,causes);
    assert.equal(result.items.length,25);
    largestPageBytes=Math.max(largestPageBytes,Buffer.byteLength(JSON.stringify(result)));
    for(const item of result.items){
      assert.ok(!Object.hasOwn(item,'options'));
      const {id,availability,cause,since,pin,desktop,summary:{freeSlots}}=item;
      assert.deepEqual({id,availability,cause,since,pin,desktop,freeSlots},rows[seen.length]);
      seen.push(id);
    }
  }
  assert.equal(new Set(seen).size,rows.length);
  assert.deepEqual((await list({page:pages+1})).items,[]);
  const selected=await list({availability:'busy',cause:'desktop',byRole:true,desktop:true,pin:nodes[0],longWait:true});
  assert.equal(selected.total,140);
  assert.equal(selected.longCount,140);
  assert.deepEqual(selected.items.map(j=>j.id),rows.filter(j=>j.pin===nodes[0]&&j.desktop).slice(0,25).map(j=>j.id));
  assert.deepEqual((await list({cause:'capacity'})).counts,counts);
  assert.equal((await list({q:'private-instruction'})).total,0);
  const inspect=()=>read(rows[1].id+'/inspection');
  const locked=await inspect();
  assert.equal(locked.cause,'desktop');
  assert.equal(locked.options.length,nodes.length);
  assert.ok(locked.options.every(o=>o.agents.length===agents.length&&o.freeSlots===0&&o.candidate===null));
  assert.equal(changes(),before);
  const readMs=Math.round(performance.now()-readStart);
  // A fresh request must not reuse a stale route after the lock disappears.
  pool.finish({...leases[0],ok:true,output:'private-result'});
  const available=await inspect();
  assert.equal(available.cause,'ready');
  assert.deepEqual(available.summary,{total:30,ready:1,busy:29,unavailable:0,freeSlots:1});
  const current=await list({q:rows[1].id});
  assert.deepEqual(current.items[0].summary,available.summary);
  assert.equal(current.items[0].cause,'ready');
  // The finished desktop lease consumed one monthly run. An agent limit is
  // independent of live concurrency, and includes the device in its scope.
  const subject=nodes[0]+'/'+agents[0];
  pool.modelLimits.change(master,{type:'agent',subject,revision:'initial',runs:1,tokens:null,usd:null});
  const [limit]=pool.modelLimits.view().items;
  assert.equal(limit.used.runs,1);
  assert.deepEqual(limit.reached,['runs']);
  const enqueue=(pin,agent)=>pool.create({pin,agent,priority:9,prompt}).id;
  const limited=enqueue(nodes[0],agents[0]);
  const alternate=enqueue(nodes[0],agents[2]);
  const sameName=enqueue(nodes[1],agents[0]);
  const capped=await list({cause:'quota',availability:'busy',pin:nodes[0]});
  assert.equal(capped.causes.quota,1);
  assert.deepEqual(capped.items.map(r=>r.id),[limited]);
  const blocked=await read(limited+'/inspection');
  assert.equal(blocked.cause,'quota');
  assert.equal(blocked.summary.freeSlots,0);
  assert.equal(blocked.options[0].candidate,null);
  assert.equal(pool.claim(nodes[0]).job.id,alternate);
  assert.equal(pool.get(limited).status,'queued');
  assert.equal((await read(sameName+'/inspection')).cause,'capacity');
  pool.finish({...leases[1],ok:true,output:'private-result'});
  assert.equal((await read(sameName+'/inspection')).cause,'ready');
  assert.equal(pool.claim(nodes[1]).job.id,sameName);
  pool.modelLimits.change(master,{type:'agent',subject,revision:limit.revision,remove:true});
  assert.equal((await list({cause:'quota'})).total,0);
  assert.equal((await read(limited+'/inspection')).cause,'ready');
  assert.equal(pool.claim(nodes[0]).job.id,limited);
  console.log(JSON.stringify({nodes:nodes.length,agents:nodes.length*agents.length,queued:seen.length,pages,
    counts,longWait:1400,largestPageBytes,readMs}));
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
