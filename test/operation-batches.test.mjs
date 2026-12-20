// Authenticated loopback requests. All Macs and operation receipts are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,createHash} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {Pool} from '../lib/pool.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {operationBatches} from '../lib/operation-batches.mjs';

const key=()=>randomBytes(32).toString('base64url');
const start=Date.UTC(2027,0,1),minute=60_000;
const zero={all:0,active:0,attention:0,pending:0,done:0};
const endpoint='commands/batches';
const ids=result=>result.items.map(b=>b.batchId);

async function fixture(t){
  t.mock.timers.enable({apis:['setInterval']});
  let now=start;
  const nodes=['East_B','mac2','mac3','mac4','mac5','mac6','West_A','mac8','mac9'];
  const admin=key(),workers=Object.fromEntries(nodes.map(id=>[id,key()]));
  const {pool,fleet,server}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,body,token=admin,status=200,type='application/json'){
    const headers={'Content-Type':type};
    if(token)headers.authorization='Bearer '+token;
    const result=await fetch(url+path,{method:body===undefined?'GET':'POST',headers,body:JSON.stringify(body),
      signal:AbortSignal.timeout(5000),redirect:'error'});
    assert.equal(result.headers.get('cache-control'),'no-store');
    const text=await result.text();
    if(path===endpoint){
      assert.doesNotMatch(text,/private-|message|args|fingerprint|instance|requestId|credential|token|initialStatus/);
      if(token)assert.ok(!text.includes(token));
    }
    assert.equal(result.status,status,path+' '+text.slice(0,120));
    return JSON.parse(text);
  }
  const read=(body={},token,status)=>api(endpoint,body,token,status);
  const issue=(role,id)=>pool.access.issue({role,id,department:'East',agents:['writer']},master).token;
  const op=issue('operator','EastOps');
  const beat=(id,receipt)=>pool.transaction(()=>fleet.heartbeat({id,instance:'private-instance',receipt,
    agents:['writer'],slots:1,running:[],mock:false,tags:[],cpu:0,memory:0,machine:{ready:true,managed:true,
      hostname:'private-host',agents:[{id:'writer'}],skills:[],gateway:true,checkedAt:now,
      fingerprint:createHash('sha256').update(id).digest('hex')}}));
  for(const id of nodes)beat(id);
  return {pool,fleet,admin,op,workers,nodes,api,read,issue,beat,tick:ms=>{now+=ms;}};
}

test('operation batch reads require staff, reveal no hidden arguments and never expire work or write audits',async t=>{
  const {pool,admin,op,workers,issue,nodes,api,read,tick}=await fixture(t);
  const app=await api('apps',{id:'external',name:'Client',capabilities:[
    {id:'brief',agent:'writer',description:'fixture',nodes:[nodes[0]]}]},admin,201);
  for(const token of [undefined,workers.mac3,app.token])await read({},token??null,401);
  for(const role of ['employee','viewer'])await read({},issue(role,'user-'+role),403);
  assert.deepEqual(await read(),{now:start,page:1,pageSize:10,total:0,counts:zero,items:[]});
  const {batchId,ids}=await api('commands',{nodes:['mac3','East_B'],kind:'model.set',
    args:{model:'vendor/private-model'},requestId:'private-request'},op,201);
  tick(31*minute);
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes();
  pool.db.exec('PRAGMA query_only=ON');
  try{
    const result=await read();
    assert.deepEqual(result,{now:start+31*minute,page:1,pageSize:10,total:1,counts:{...zero,all:1,active:1,pending:1},
      items:[{batchId,actor:'EastOps',kind:'model.set',createdAt:start,updatedAt:start,
        members:['mac3','East_B'].map((node,i)=>({node,id:ids[i],status:'pending',updatedAt:start,deadlineAt:start+30*minute}))}]});
    assert.deepEqual(await read({mine:true,filter:'pending'},op),result);
    assert.equal((await read({mine:true},admin)).total,0);
    for(const q of ['private','private-request','private-model','model.set','%','设置模型'])assert.equal((await read({q})).total,0);
    assert.equal(changes(),before);
  }finally{pool.db.exec('PRAGMA query_only=OFF');}
});

test('mixed outcomes count once per matching facet, preserve original order and search the entire batch',async t=>{
  const {op,nodes,api,read,beat,tick,fleet}=await fixture(t);
  const targets=nodes.slice(0,8);
  const {batchId,ids:ops}=await api('commands',{nodes:targets,kind:'backup'},op,201);
  tick(3);
  for(const id of ops.slice(1,6))fleet.decide(id,'approve',master);
  tick(7);
  for(const i of [3,4,5]){
    assert.equal(beat(targets[i]).command.id,ops[i]);
    if(i!==3)assert.equal(beat(targets[i],{id:ops[i],ok:i===4,message:'private-message'}).ack,ops[i]);
  }
  tick(15*minute);
  fleet.expire();
  assert.equal(beat(targets[2]).command.id,ops[2]);
  fleet.decide(ops[6],'reject',master);
  fleet.decide(ops[7],'cancel',master);
  const latest=start+10+15*minute;
  const baseline=await read();
  const counts={all:1,active:1,attention:1,pending:1,done:0};
  assert.deepEqual(baseline.counts,counts);
  const states=['pending','queued','running','review','done','failed','rejected','cancelled'];
  const times=[start,start+3,latest,latest,start+10,start+10,latest,latest];
  assert.deepEqual(baseline.items,[{batchId,kind:'backup',actor:'EastOps',createdAt:start,updatedAt:latest,
    members:targets.map((node,i)=>({node,id:ops[i],status:states[i],updatedAt:times[i],
      deadlineAt:i<2?times[i]+30*minute:i===2?latest+15*minute:null}))}]);
  for(const scope of [{q:' eastops '},{q:'EAST_b'},{q:ops[6].toUpperCase(),node:'mac5'},{q:'west_',node:'East_B'},
    {q:batchId.toUpperCase()},{batchId},{mine:true},{filter:'attention'},{filter:'active'},{filter:'pending'}])
    assert.deepEqual(await read(scope,op),baseline);
  for(const scope of [{q:'eastXb'},{q:'%_'},{batchId:batchId.slice(1)},{node:'east_b'},{node:nodes[8]}])
    assert.deepEqual((await read(scope)).counts,zero);
  assert.deepEqual(await read({filter:'done'}),{...baseline,items:[],total:0});
  fleet.decide(ops[0],'reject',master);
  assert.deepEqual((await read()).counts,{...counts,pending:0});
  tick(31*minute);
  fleet.expire();
  assert.deepEqual((await read()).counts,{...zero,all:1,attention:1});
});

test('order is stable across equal timestamps and clock rollback, old unbatched operations stay separate',async t=>{
  const {pool,read,api,fleet,tick}=await fixture(t);
  const batches=[];
  for(let i=0;i<24;i++){
    const batch=fleet.submit({nodes:['mac2'],kind:'backup'},master);
    fleet.decide(batch.ids[0],'cancel',master);
    batches.unshift(batch.batchId);
  }
  tick(-5);
  const last=fleet.submit({nodes:['mac3'],kind:'backup'},master);
  batches.push(last.batchId);
  pool.sql(`INSERT INTO operations(id,node,kind,args,status,actor,createdAt,updatedAt)
    VALUES('legacy','mac2','backup','{}','done','admin',?,?)`).run(start,start);
  assert.equal((await api('commands/history',{q:'legacy'})).total,1);
  assert.equal((await read({q:'legacy'})).total,0);
  for(const page of [1,2,3,4,1_000_000]){
    const result=await read({page});
    assert.deepEqual(result.counts,{...zero,all:25,active:1,attention:24});
    assert.deepEqual(ids(result),batches.slice(10*page-10,10*page));
  }
  assert.deepEqual(ids(await read({filter:'active'})),[last.batchId]);
  assert.deepEqual(ids(await read({filter:'attention',page:3})),batches.slice(20,24));
  tick(-1);
  fleet.decide(last.ids[0],'cancel',master);
  const {items:[latest]}=await read({batchId:last.batchId});
  assert.equal(latest.updatedAt,start-6);
  assert.equal(latest.createdAt,start-5);
});

test('reject malformed or sensitive filters, method and URL mismatches before returning batch data',async t=>{
  const {read,api,admin,pool}=await fixture(t);
  for(const body of [null,[],false,{page:0},{page:1.5},{page:'1'},{page:1_000_001},{mine:0},{mine:'true'},
    {node:'bad id'},{node:null},{node:'x'.repeat(65)},{node:'cp_'+key()},{batchId:3},{batchId:'../a'},
    {q:'bad\nline'},{q:'\ud800'},{q:'x'.repeat(121)},{q:3},{q:admin},{q:'prefixCP_'+key()},{q:'Bearer word'},
    {node:admin},{batchId:admin},{q:'tk_'+'a'.repeat(29)},
    {q:'api_key=private-key'},{filter:'all'},{filter:'failed'},{filter:'constructor'},{filter:['pending']},
    {actor:'admin'},{status:'queued'},{limit:20},{approve:true},{requestId:'test'}])await read(body,admin,400);
  await read({q:'x'.repeat(32768)},admin,413);
  await api(endpoint+'?node=a',{},admin,400);
  await api(endpoint,undefined,admin,405);
  await api(endpoint,{},admin,415,'text/plain');
  assert.equal((await read({q:'a'.repeat(120)})).total,0);
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,0);
});

test('power operation deadlines use the shorter approval window and normal receipt window',t=>{
  const pool=new Pool({clock:()=>start});
  t.after(()=>pool.close());
  new Fleet(pool);
  pool.db.exec(`INSERT INTO operation_batches(batchId,actor,initialStatus,memberCount) VALUES('power','admin','pending',3);
    INSERT INTO operation_members VALUES('a','power',0),('b','power',1),('c','power',2);
    INSERT INTO operations(id,node,kind,args,status,actor,createdAt,updatedAt)
    VALUES('a','n1','power.schedule','{}','pending','admin',1,2),
      ('b','n2','power.schedule','{}','queued','admin',1,3),
      ('c','n3','power.schedule','{}','running','admin',1,4)`);
  const [batch]=operationBatches(pool,'admin',{batchId:'power',filter:'active',mine:true,q:'N1',node:'n2'}).items;
  assert.deepEqual(batch.members.map(m=>m.deadlineAt),[30_002,30_003,900_004]);
});

test('pre-upgrade batches remain readable; damaged links, ordinals and metadata never turn partial work into success',t=>{
  const pool=new Pool({clock:()=>start});
  t.after(()=>pool.close());
  pool.db.exec(`CREATE TABLE operation_batches(batchId TEXT PRIMARY KEY,actor TEXT NOT NULL,
    requestId TEXT,initialStatus TEXT NOT NULL,fingerprint TEXT,UNIQUE(actor,requestId));
    INSERT INTO operation_batches VALUES('old','admin',null,'queued',null);`);
  new Fleet(pool);
  pool.db.exec(`INSERT INTO operation_members VALUES('a','old',0),('b','old',1);
    INSERT INTO operations(id,node,kind,args,status,actor,createdAt,updatedAt)
    VALUES('a','n1','backup','{}','done','admin',1,2),('b','n2','backup','{}','done','admin',1,3)`);
  const list=()=>operationBatches(pool,'admin',{});
  assert.deepEqual(list().counts,{...zero,all:1,done:1});
  assert.equal(pool.sql('SELECT memberCount FROM operation_batches').get().memberCount,null);
  pool.db.exec('UPDATE operation_batches SET memberCount=2');
  for(const change of [
    "DELETE FROM operation_members WHERE ordinal=1","DELETE FROM operations WHERE id='b'",
    "UPDATE operation_members SET ordinal=4 WHERE ordinal=1","UPDATE operations SET actor='other' WHERE id='b'",
    "UPDATE operations SET node='n1'","UPDATE operations SET createdAt=2 WHERE id='b'",
    "UPDATE operations SET kind='upgrade' WHERE id='b'","UPDATE operations SET status='mystery' WHERE id='b'",
    "UPDATE operations SET kind='unknown'","DELETE FROM operation_members",
    "UPDATE operation_batches SET initialStatus='unknown'","UPDATE operations SET updatedAt=9007199254740992",
    "UPDATE operations SET updatedAt='unknown'","UPDATE operations SET createdAt=-1",
    "UPDATE operations SET updatedAt=8640000000000000,status='queued'"
  ]){
    pool.db.exec('SAVEPOINT damage');
    try{
      pool.db.exec(change);
      assert.throws(list,{status:409});
    }finally{pool.db.exec('ROLLBACK TO damage; RELEASE damage');}
  }
  assert.equal(list().counts.done,1);
});
