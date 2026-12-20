// Real HTTP, isolated in-memory controller. Lookups must remain read-only and
// return only the metadata needed to select a result, even for staff.
import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const endpoint='jobs/lookup',start=Date.UTC(2027,0,4,8,59);
const key=()=>randomBytes(32).toString('base64url');
const mac='private-host',member='private-writer',dept='private-sales',agent='Brief_Monthly';
const direct={agent,prompt:'private-instruction'},role={...direct,byRole:true};
const ids=page=>page.items.map(r=>r.id);
const item=(id,byRole,status='queued',createdAt=start)=>({id,agent,byRole,status,createdAt});

async function setup(t,demo=false){
  t.mock.timers.enable({apis:['setInterval']});
  const admin=key(),worker=key();
  let now=start;
  const {server,pool,apps,schedules}=createPoolServer({file:':memory:',admin,workers:{[mac]:worker},demo,
    clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  const secrets=new Set([admin,worker]);
  async function api(path,body,token=admin,status=200,requestId){
    const headers={'Content-Type':'application/json'};
    if(token)headers.authorization='Bearer '+token;
    if(requestId)headers['Idempotency-Key']=requestId;
    const r=await fetch(url+path,{method:body===undefined?'GET':'POST',body:JSON.stringify(body),
      headers,signal:AbortSignal.timeout(5000),redirect:'error'});
    const text=await r.text();
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.equal(r.status,status,path);
    if(path.startsWith(endpoint)){
      assert.doesNotMatch(text,/private-|prompt|output|node|lease|token|owner|assignedAgent|requestId|requestKey|approval|updatedAt/);
      for(const secret of secrets)assert.ok(!text.includes(secret));
    }
    const data=JSON.parse(text);
    if(data.token)secrets.add(data.token);
    return data;
  }
  const find=(body,token,status)=>api(endpoint,body,token,status);
  const issue=async(id,role='employee',department=dept)=>(await api('users',{id,role,
    ...(role==='employee'?{agents:[agent],roles:[agent],department}:{})},admin,201)).token;
  const submit=async(input,token,requestId)=>(await api('jobs',input,token,201,requestId)).id;
  const report=(path,extra={})=>api('worker/'+path,{id:mac,instance:'private-runtime',...extra},worker);
  async function join(){
    await report('heartbeat',{mock:false,agents:[member,agent],tags:['private-tag'],cpu:1,memory:5,slots:2,running:[],
      machine:{agents:[{id:member},{id:agent}],hostname:mac,gateway:true,ready:true,fingerprint:'f'.repeat(64),
        checkedAt:now,skills:[]}});
    await api('nodes/'+mac+'/settings',{department:dept});
    await api('nodes/'+mac+'/agents/'+member,{roles:[agent],limit:1,paused:false});
  }
  const application=async(id,capability='Weekly',byRole=true)=>(await api('apps',{
    id,name:'private-title',capabilities:[{id:capability,agent,byRole,description:'private-description',
      nodes:[mac],approval:true}]
  },admin,201)).token;
  const external=async(token,requestId,capability='Weekly')=>(await api('v1/jobs',{
    capability,requestId,prompt:'private-app'
  },token,201)).id;
  async function readOnly(fn){
    const changes=()=>pool.sql('SELECT total_changes() n').get().n;
    const before=changes(),meters=structuredClone(apps.rates);
    pool.db.exec('PRAGMA query_only=ON');
    try{
      await fn();
      assert.equal(changes(),before);
      assert.deepEqual(apps.rates,meters);
    }finally{pool.db.exec('PRAGMA query_only=OFF');}
  }
  return {admin,worker,pool,schedules,api,find,issue,submit,report,join,application,external,readOnly,
    advance:ms=>{now+=ms;}};
}

test('lookup accepts only a bounded, literal ID query and reports an empty page without echoing the search',async t=>{
  const {admin,api,find,submit}=await setup(t);
  const empty={now:start,demo:false,mode:'job',page:1,pageSize:20,total:0,items:[]};
  assert.deepEqual(await find({q:'  Report-1  '}),empty);
  assert.deepEqual(await find({q:'a'.repeat(64),mode:'request',page:1e6}),{...empty,mode:'request',page:1e6});
  await api(endpoint,undefined,admin,405);
  await api(endpoint+'?q=team',{q:'team'},admin,400);
  await find({q:'Z'.repeat(32768)},admin,413);
  for(const q of ['',null,false,1,{},[],' ','a b','\nA','A\t','Q\0','Q\x7f','%','a.b','a/b','@','任务',
    '\ud800','b'.repeat(65),' '+'b'.repeat(64),admin,'cp_'+'o'.repeat(43)])await find({q},admin,400);
  for(const body of [null,[],true,{},'report',{q:'-x',mode:'request'},{q:'_A',mode:'request'}])
    await find(body,admin,400);
  for(const fields of [{page:0},{page:1.1},{page:1e6+1},{page:'1'},{page:true},{mode:'all'},{mode:null},
    {mode:['job']},{owner:'user:Lin'},{appId:'crm'},{employeeId:'Lin'},{filter:'ready'},{limit:1},{prompt:'extra'}])
    await find({q:'team',...fields},admin,400);
  const first=await submit(direct),second=await submit({...direct,agent:'BriefXMonthly'});
  assert.deepEqual(ids(await find({q:'_'})),[first]);
  assert.deepEqual(ids(await find({q:'   _MoNtH   '})),[first]);
  assert.deepEqual(ids(await find({q:'-'})),[second,first]); // UUID separators are literal too.
  const max='x'.repeat(64);
  const third=await submit({...direct,agent:max});
  assert.deepEqual(ids(await find({q:max.toUpperCase()})),[third]);
});

test('permissions follow ownership across matching employee and app IDs, shared keys, scope changes and rotation',async t=>{
  const {admin,worker,api,find,issue,submit,join,application,external,readOnly}=await setup(t);
  await join();
  const lin=await issue('Lin'),peer=await issue('Lin-2'),other=await issue('Kim','employee','private-marketing');
  const op=await issue('OPS','operator'),lead=await issue('Lead','admin'),viewer=await issue('View','viewer');
  const app=await application('Lin'),ref='private-ticket';
  const mine=await submit(role,lin,ref),same=await submit(role,peer,ref),foreign=await submit(direct,other,ref);
  const hosted=await external(app,ref),manual=await submit(direct,admin,ref);
  const query={q:agent},request={mode:'request',q:ref};
  for(const token of [null,worker,app]){
    await find(query,token,401);
    await find(request,token,401);
  }
  await find(query,viewer,403);
  for(const token of [viewer,lin,op])await find(request,token,403);
  await readOnly(async()=>{
    const global=[item(manual,false),item(hosted,true,'pending'),item(foreign,false),item(same,true),item(mine,true)];
    for(const token of [admin,lead,op]){
      const result=await find(query,token);
      assert.deepEqual(result,{now:start,demo:false,mode:'job',page:1,pageSize:20,total:5,items:global});
    }
    for(const [token,id] of [[lin,mine],[peer,same],[other,foreign]]){
      const page=await find(query,token);
      assert.equal(page.total,1);
      assert.deepEqual(ids(page),[id]);
      assert.equal((await api('jobs/'+id,undefined,token)).id,id);
    }
    const none=await find({q:'NonExistent'},lin);
    for(const id of [foreign,same,hosted,manual]){
      assert.deepEqual(await find({q:id},lin),none);
      await api('jobs/'+id,undefined,lin,404);
    }
    assert.equal((await find(request,lead)).items[0].id,hosted);
  });
  const revised={agents:[agent],roles:[],revision:1};
  const {confirmation}=await api('users/Lin/scope/preview',revised);
  await api('users/Lin/scope',{...revised,confirmation});
  assert.deepEqual((await find(query,lin)).items,[item(mine,true,'cancelled')]);
  const {token:newKey}=await api('users/Lin/rotate',{confirmId:'Lin',version:1});
  await find(query,lin,401);
  assert.deepEqual(ids(await find(query,newKey)),[mine]);
  await api('users/Lin/revoke',{});
  await find(query,newKey,401);
  assert.deepEqual(ids(await find(query,peer)),[same]);
  assert.deepEqual(ids(await find({q:mine},op)),[mine]);
});

test('job lookup uses the original role, never the assigned member, private details or secondary routing fields',async t=>{
  const {find,issue,submit,join,api,report,readOnly}=await setup(t);
  await join();
  const user=await issue('Author');
  const id=await submit(role,user,'private-key');
  const {job}=await report('claim');
  assert.equal(job.agent,member);
  assert.equal(job.id,id);
  const query={q:'mOnThLy'};
  await readOnly(async()=>{
    assert.deepEqual((await find(query,user)).items,[item(id,true,'running')]);
    assert.deepEqual((await find({q:id.toUpperCase()})).items,[item(id,true,'running')]);
    assert.equal((await find({q:member})).total,0);
  });
  await report('finish',{jobId:id,lease:job.lease,ok:true,output:'private-output'});
  await submit({...direct,pin:mac,tag:'private-tag',skill:'private-skill'});
  await readOnly(async()=>{
    assert.deepEqual((await find(query,user)).items,[item(id,true,'succeeded')]);
    for(const q of [member,mac,'private-output','private-tag','private-skill','private-key',direct.prompt,dept]){
      assert.equal((await find({q})).total,0);
      assert.equal((await find({q},user)).total,0);
    }
    // The longer history search still intentionally searches the prompt excerpt.
    const history=await api('jobs?q='+direct.prompt,undefined,user);
    assert.deepEqual(history.jobs.map(r=>r.id),[id]);
  });
});

test('exact case-sensitive application request numbers separate same-named targets and remain visible after revocation',async t=>{
  const {admin,api,find,join,application,external,submit,readOnly,advance}=await setup(t);
  await join();
  const a=await application('One'),b=await application('Two','Card',false);
  const ref='Invoice-Order_1';
  const first=await external(a,ref),second=await external(b,ref,'Card');
  const lower=await external(a,ref.toLowerCase());
  const own=await submit({...direct,agent:ref},admin,ref);
  const rows=[
    {...item(second,false,'pending'),appId:'Two',capability:'Card'},
    {...item(first,true,'pending'),appId:'One',capability:'Weekly'}
  ];
  const requests=(q=ref)=>find({mode:'request',q});
  await readOnly(async()=>{
    assert.deepEqual(await requests(' '+ref+' '),{now:start,demo:false,mode:'request',page:1,pageSize:20,total:2,items:rows});
    assert.deepEqual(ids(await requests(ref.toLowerCase())),[lower]);
    for(const q of [ref.slice(0,-1),ref.toUpperCase(),ref+'1',first,'Weekly',agent])assert.equal((await requests(q)).total,0);
    assert.deepEqual(ids(await find({q:ref})),[own]);
    for(const q of ['One','Two','Weekly','Card'])assert.equal((await find({q})).total,0);
    for(const {id,appId,capability} of rows){
      const history=await api('jobs?appId='+appId+'&appRequestId='+ref);
      assert.deepEqual(history.jobs.map(j=>[j.id,j.capability]),[[id,capability]]);
    }
  });
  await api('apps/One/revoke',{});
  rows[1].status='cancelled';
  advance(31*86400000);
  // Lookups between scheduler ticks must not silently cancel an overdue request.
  await readOnly(async()=>assert.deepEqual((await requests()).items,rows));
  await api('state');
  rows[0].status='cancelled';
  assert.deepEqual((await requests()).items,rows);
});

test('exact job ID beats newer matching targets, then creation time and reverse insertion order span pages',async t=>{
  const {pool,issue,submit,find,advance,readOnly}=await setup(t);
  const user=await issue('Reader');
  const first=await submit(direct,user);
  const q=first.toUpperCase();
  const {token:other}=pool.access.issue({id:'Author',role:'employee',department:dept,agents:[q],roles:[q]},
    pool.access.identity('admin'));
  const actor=pool.access.identity('Author'),rows=[];
  for(const delta of [10,-2,2]){
    advance(delta);
    pool.transaction(()=>{
      for(let i=0;i<15;i++){
        const byRole=i%2===1;
        const {id}=pool.access.job(actor,{agent:q,byRole,prompt:direct.prompt});
        rows.push({id,agent:q,byRole,status:'queued',createdAt:pool.clock()});
      }
    });
  }
  const ordered=rows.toReversed().sort((a,b)=>b.createdAt-a.createdAt);
  await readOnly(async()=>{
    const all=[item(first,false),...ordered];
    for(const [token,expected] of [[undefined,all],[other,ordered],[user,[all[0]]]]){
      for(const page of [1,2,3,4,1e6,1]){
        const result=await find({q,page},token);
        assert.deepEqual(result,{now:start+10,demo:false,mode:'job',page,pageSize:20,total:expected.length,
          items:expected.slice((page-1)*20,page*20)});
      }
    }
    assert.deepEqual((await find({q:q.slice(1)})).items,ordered.slice(0,20));
    assert.deepEqual(ids(await find({q:q.slice(1)},user)),[first]);
  });
});

test('scheduled tasks belong only to their submitter and retain their original role across matching schedules',async t=>{
  const {api,issue,join,submit,advance,schedules,find,readOnly}=await setup(t);
  await join();
  const schedule={...role,name:'private-plan',time:'09:00',zone:'UTC',days:[1],limit:2};
  const plan=async token=>{
    const {slots}=await api('schedules/preview',schedule,token);
    return api('schedules',{...schedule,confirm:true,expectedNextAt:slots[0]},token,201,'private-schedule');
  };
  const alice=await issue('Alice'),bob=await issue('Bob');
  const manual=await submit(direct,alice,'private-schedule');
  const first=await plan(alice),second=await plan(bob);
  advance(60_000);
  schedules.tick();
  const job=async(schedule,token)=>(await api('schedules/'+schedule.id,undefined,token)).runs[0].jobId;
  const own=await job(first,alice),peer=await job(second,bob);
  await readOnly(async()=>{
    assert.deepEqual((await find({q:agent},alice)).items,[item(own,true,'queued',start+60_000),item(manual,false)]);
    assert.deepEqual(ids(await find({q:agent},bob)),[peer]);
    assert.equal((await find({q:peer},alice)).total,0);
    assert.equal((await find({q:own},bob)).total,0);
    assert.equal((await find({q:schedule.name})).total,0);
  });
});

test('the loopback demo has its own metadata and includes historical jobs without a grant row',async t=>{
  const {pool,find}=await setup(t,true);
  const {id}=pool.create(role);
  assert.deepEqual(await find({q:agent},null),{
    now:start,demo:true,mode:'job',page:1,pageSize:20,total:1,items:[item(id,true)]
  });
});

test('retries and operator resolutions update the same result without reordering it by the last attempt',async t=>{
  const {admin,api,find,issue,join,report,submit,advance,readOnly}=await setup(t);
  await join();
  const owner=await issue('Lin'),id=await submit(role,owner);
  const run=async outcome=>{
    const {job}=await report('claim');
    assert.equal(job.id,id);
    await report('finish',{jobId:id,lease:job.lease,output:'private-detail',...outcome});
  };
  const newer=item(await submit({...direct,pin:'spare'}),false);
  const check=status=>readOnly(async()=>{
    const rows=await find({q:agent},admin);
    assert.deepEqual(rows.items,[newer,item(id,true,status)]);
    assert.deepEqual((await find({q:id},owner)).items,[item(id,true,status)]);
  });
  advance(1000);
  await run({ok:false});
  await check('failed');
  await api('jobs/'+id+'/retry',{expectedAttempt:1});
  await check('queued');
  advance(1000);
  await run({uncertain:true});
  await check('review');
  await api('jobs/'+id+'/resolve',{expectedAttempt:2,note:'private-resolution'});
  await check('cancelled');
});
