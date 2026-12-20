// Exercise the public application and admin paths with isolated loopback
// requests. The simulated clock moves independently of any expiry sweeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {deliveredText} from '../lib/protocol.mjs';

const endpoint='apps/orders',key=()=>randomBytes(32).toString('base64url');
const start=Date.UTC(2027,0,10),hour=3600000,day=24*hour;
const zero={all:0,pending:0,active:0,attention:0,done:0,cancelled:0};
const ids=page=>page.items.map(row=>row.id);

async function fixture(t){
  t.mock.timers.enable({apis:['setInterval']});
  let now=start;
  const admin=key(),worker=key();
  const {pool,server}=createPoolServer({file:':memory:',admin,workers:{mini:worker},clock:()=>now,
    accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(route,body,token=admin,status=200,type='application/json'){
    const headers={'Content-Type':type};
    if(token)headers.authorization='Bearer '+token;
    const r=await fetch(url+route,{method:body===undefined?'GET':'POST',headers,body:JSON.stringify(body),
      signal:AbortSignal.timeout(5000),redirect:'error'});
    assert.equal(r.headers.get('cache-control'),'no-store');
    const text=await r.text();
    if(route.startsWith(endpoint)){
      assert.doesNotMatch(text,/private-|prompt|lease|fingerprint|secret|token|credential|capabilities|"(output|note|node|agent|rule)"/);
      if(token)assert.ok(!text.includes(token));
    }
    assert.equal(r.status,status,route+' got '+r.status+' instead of '+status);
    return JSON.parse(text);
  }
  const read=(body={},token,status)=>api(endpoint,body,token,status);
  const work=(verb,body={})=>api('worker/'+verb,{id:'mini',instance:'private-instance',...body},worker);
  await work('heartbeat',{agents:['writer'],slots:4,tags:[],running:[],mock:false,cpu:7,memory:24,
    machine:{fingerprint:'a'.repeat(64),ready:true,gateway:true,checkedAt:now,hostname:'private-host',
      agents:[{id:'writer',skills:[]}],skills:[]}});
  const issue=(id='Desk',days=60)=>api('apps',{id,name:'private-app',days,maxActive:200,
    capabilities:['Report','Auto'].map(cap=>({id:cap,agent:'writer',approval:cap==='Report',
      description:'private-description',nodes:['mini']}))},admin,201);
  const member=async(role,id='user-'+role)=>(await api('users',
    {id,role,department:'Sales',agents:['writer']},admin,201)).token;
  const submit=async(app,requestId,capability='Report')=>{
    const {id}=await api('v1/jobs',{capability,requestId,prompt:'private-prompt'},app.token,201);
    return {id,appId:app.id,capability,requestId};
  };
  const review=(j,verb='review',body,auth)=>api('apps/'+j.appId+'/jobs/'+j.id+'/'+verb,body,auth);
  const decide=(j,verb,decisionId,token)=>review(j,verb,decisionId?{decisionId}:{},token);
  const finish=(job,answer)=>work('finish',{jobId:job.id,lease:job.lease,output:'private-output',...answer});
  const readOnly=async fn=>{
    const changes=()=>pool.sql('SELECT total_changes() n').get().n;
    const before=changes();
    pool.db.exec('PRAGMA query_only=ON');
    try{await fn();}finally{pool.db.exec('PRAGMA query_only=OFF');}
    assert.equal(changes(),before);
  };
  return {admin,worker,pool,api,read,work,issue,member,submit,review,decide,finish,readOnly,at:ms=>{now=ms;}};
}

test('application orders are an admin-only metadata read, separate from ordinary and pending jobs',async t=>{
  const {admin,worker,api,read,member,issue,submit,readOnly}=await fixture(t);
  const app=await issue();
  const other=await member('admin');
  for(const token of [null,worker,app.token])await read({},token,401);
  for(const role of ['employee','viewer','operator'])await read({},await member(role),403);
  await api('jobs',{agent:'writer',prompt:'private-local'},admin,201);
  assert.deepEqual(await read(),{now:start,page:1,pageSize:20,total:0,counts:zero,items:[]});
  const pending=await submit(app,'Pending');
  await readOnly(async()=>{
    const full=await read({},other);
    assert.deepEqual(full,{now:start,page:1,pageSize:20,total:1,counts:{...zero,all:1,pending:1},items:[
      {...pending,status:'pending',createdAt:start,updatedAt:start,needsReview:false,outputWarning:'',decision:null}
    ]});
    assert.deepEqual(await read({action:'none',filter:'pending'}),full);
    assert.equal((await read({mine:true})).total,0);
    assert.equal((await read({filter:'active'})).items.length,0);
  });
});

test('case-sensitive request scope, same UUID across apps, legacy approvals, and approval followed by cancellation',async t=>{
  const {api,read,issue,member,submit,review,decide,readOnly,at}=await fixture(t);
  const desk=await issue(),field=await issue('Field'),shift=await member('admin','Shift_A');
  const first=await submit(desk,'Req_A'),second=await submit(field,'Req_A'),auto=await submit(desk,'req_A','Auto');
  const legacy=await submit(desk,'Legacy'),pending=await submit(field,'Later');
  const decisionId='facedead-9000-abaa-4567-abcdf1234567';
  at(start+1);await decide(first,'approve',decisionId,shift);
  at(start+2);await decide(second,'reject',decisionId.toUpperCase());
  at(start+3);await decide(legacy,'approve');
  at(start+5);await api('v1/jobs/'+first.id+'/cancel',{},desk.token);
  await readOnly(async()=>{
    const page=await read();
    assert.deepEqual(ids(page),[pending.id,legacy.id,auto.id,second.id,first.id]);
    assert.deepEqual(page.counts,{...zero,all:5,pending:1,active:2,cancelled:2});
    const exact=await read({requestId:'Req_A',decisionId:decisionId.toUpperCase()});
    assert.deepEqual(ids(exact),[second.id,first.id]);
    assert.deepEqual(exact.items.map(row=>row.decision),[
      {action:'reject',actor:'admin',at:start+2,decisionId:decisionId.toUpperCase()},
      {action:'approve',actor:'Shift_A',at:start+1,decisionId}
    ]);
    assert.deepEqual(ids(await read({appId:desk.id,requestId:'req_A'})),[auto.id]);
    assert.deepEqual(ids(await read({capability:'Auto',action:'none'})),[auto.id]);
    assert.deepEqual(ids(await read({action:'approve',filter:'cancelled'})),[first.id]);
    assert.deepEqual(ids(await read({action:'reject',actor:'admin',mine:true})),[second.id]);
    assert.deepEqual(ids(await read({mine:true})),[legacy.id,second.id]);
    assert.deepEqual(ids(await read({mine:true,appId:'Desk',capability:'Report',requestId:'Req_A',
      decisionId,actor:'Shift_A',period:'24h',filter:'cancelled',action:'approve'},shift)),[first.id]);
    assert.deepEqual(page.items[1].decision,{action:'approve',actor:'admin',at:start+3,decisionId:null});
    for(const row of page.items)assert.deepEqual(row.decision,(await review(row)).decision);
    for(const body of [{appId:'desk'},{requestId:'REQ_A'},{actor:'shift_a'},{capability:'auto'},
      {mine:true,action:'none'},{actor:'Shift_A',mine:true},{action:'none',decisionId}])
      assert.equal((await read(body)).total,0);
  });
});

test('failed jobs, incomplete successes and uncertain results remain traceable after manual closure',async t=>{
  const {api,read,issue,submit,work,finish,readOnly}=await fixture(t);
  const app=await issue();
  for(const [request,answer] of [['Success',{ok:true}],['Failure',{ok:false}],
    ['Missing',{ok:true,output:deliveredText('private-text',true)}],['Resolved',{uncertain:true}],['Unknown',{uncertain:true}]]){
    const j=await submit(app,request,'Auto');
    const {job}=await work('claim');
    assert.equal(job.id,j.id);
    assert.deepEqual(ids(await read({filter:'active'})),[j.id]);
    await finish(job,answer);
    if(request==='Resolved')await api('jobs/'+j.id+'/resolve',{expectedAttempt:1,note:'private-note'});
  }
  await readOnly(async()=>{
    const {items,counts}=await read({filter:'attention'});
    assert.deepEqual(counts,{...zero,all:5,attention:4,done:2,cancelled:1});
    assert.deepEqual(items.map(j=>[j.requestId,j.status,j.needsReview,j.outputWarning]),[
      ['Unknown','review',true,''],['Resolved','cancelled',true,''],['Missing','succeeded',false,'omitted'],
      ['Failure','failed',false,'']
    ]);
    const done=await read({filter:'done'});
    assert.deepEqual(done.counts,counts);
    assert.deepEqual(done.items.map(j=>j.requestId),['Missing','Success']);
    assert.deepEqual((await read({filter:'cancelled'})).items,[items[1]]);
    const receipts=await api('apps/Desk/receipts',{requestIds:items.map(j=>j.requestId),includeOutputWarnings:true});
    assert.deepEqual(receipts.items,items.map(({appId,decision,outputWarning,...row})=>({
      ...row,found:true,...(row.status==='succeeded'?{outputWarning}:{})
    })));
  });
});

test('expiry matches approval detail through waiting, credential and revocation boundaries without running cleanup',async t=>{
  const {pool,read,issue,submit,review,decide,at,readOnly}=await fixture(t);
  const app=await issue(),brief=await issue('Brief',1);
  const queued=await submit(app,'Accepted'),automatic=await submit(app,'Immediate','Auto');
  const pending=await submit(app,'Waiting');
  const decisionId=randomUUID();
  await decide(queued,'approve',decisionId);
  const state=async(statuses,appId=app.id)=>{
    await readOnly(async()=>{
      const page=await read({appId});
      assert.deepEqual(page.items.map(j=>j.status),statuses);
      const reflected=pool.apps.receipts(appId,{requestIds:page.items.map(j=>j.requestId)},true);
      assert.deepEqual(reflected.items.map(j=>j.status),statuses);
      for(const row of page.items){
        const detail=await review(row);
        assert.equal(row.status,detail.status);
        assert.deepEqual(row.decision,detail.decision);
        assert.equal(row.needsReview,false);
      }
    });
  };
  at(start+hour-1);
  await state(['pending','queued','queued']);
  at(start+hour);
  await state(['cancelled','queued','queued']);
  assert.deepEqual(ids(await read({filter:'cancelled',action:'none'})),[pending.id]);
  at(start+day-1);
  await state(['cancelled','queued','queued']);
  const raw=id=>pool.sql('SELECT status FROM jobs WHERE id=?').get(id).status;
  assert.equal(raw(pending.id),'pending');
  // A new submission can sweep all expired jobs, independently of the reads above.
  await submit(brief,'Late');
  await submit(brief,'Fresh','Auto');
  await state(['queued','pending'],brief.id);
  at(start+day);
  await state(['cancelled','cancelled'],brief.id);
  await state(['cancelled','cancelled','cancelled']);
  assert.deepEqual(ids(await read({appId:'Desk',filter:'cancelled',action:'none'})),[pending.id,automatic.id]);
  assert.deepEqual(ids(await read({decisionId,filter:'cancelled'})),[queued.id]);
  assert.equal(raw(queued.id),'queued');
  at(start+day-1);
  for(const clause of ['revokedAt=1','revokedAt=NULL,secret=NULL']){
    pool.db.exec("UPDATE apps SET "+clause+" WHERE id='Brief'");
    await state(['cancelled','cancelled'],brief.id);
  }
});

test('order pagination breaks creation time ties by insertion and periods include both endpoints',async t=>{
  const {read,issue,submit,decide,at,readOnly}=await fixture(t);
  const app=await issue(),all=[];
  for(let i=0;i<47;i++)all.unshift(await submit(app,'Run_'+i));
  at(start+day);const fresh=await submit(app,'Today');all.unshift(fresh);
  at(start+day+1);const future=await submit(app,'Later');
  at(start+day);
  await decide(fresh,'reject',randomUUID());
  await readOnly(async()=>{
    const pages=[];
    for(let page=1;page<=4;page++){
      const response=await read({page,period:'24h'});
      assert.equal(response.total,48);
      assert.equal(response.page,page);
      assert.equal(response.pageSize,20);
      assert.deepEqual(response.counts,{...zero,all:48,cancelled:48});
      pages.push(...ids(response));
    }
    assert.deepEqual(pages,all.map(j=>j.id));
    assert.equal((await read()).items[0].id,future.id);
    assert.equal((await read({page:1000000})).items.length,0);
    for(const [period,days] of [['24h',1],['7d',7],['30d',30]]){
      at(start+days*day);
      assert.equal((await read({period})).total,days===1?48:49);
      at(start+days*day+1);
      assert.deepEqual(ids(await read({period})),[future.id,fresh.id]);
    }
  });
});

test('legacy app rows have no inferred decisions, hidden parameters, output text or resolution notes',async t=>{
  const {pool,read,issue,readOnly}=await fixture(t);
  await issue();
  const insert=pool.sql('INSERT INTO jobs(id,agent,status,prompt,output,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?)');
  const link=pool.sql('INSERT INTO app_jobs(job,appId,capability,requestId) VALUES(?,?,?,?)');
  const values=['   ',deliveredText('private-text',true),deliveredText('x'.repeat(64001)),deliveredText('private-\0')];
  const warnings=['empty','omitted','truncated','invalid'];
  for(let i=0;i<values.length;i++){
    insert.run('old-'+i,'writer','succeeded','private-prompt',values[i],start,start+1);
    link.run('old-'+i,'Desk','Previous',i===3?'sk-'+('x'.repeat(48)):'request-'+i);
  }
  pool.db.exec("UPDATE apps SET capabilities='[]',secret=NULL,revokedAt=1");
  await readOnly(async()=>{
    const page=await read({appId:'Desk',capability:'Previous',filter:'attention',action:'none'});
    assert.deepEqual(page.counts,{...zero,all:4,attention:4,done:4});
    assert.deepEqual(page.items.map(j=>j.outputWarning),warnings.toReversed());
    assert.ok(page.items.every(j=>j.decision===null&&!j.needsReview));
    assert.equal((await read({action:'approve'})).total,0);
  });
});

test('reject invalid query shape, stale or unknown mode names, malformed IDs and pasted credentials',async t=>{
  const {api,read,admin}=await fixture(t);
  await api(endpoint,undefined,admin,405);
  await api(endpoint+'?appId=Desk',{},admin,400);
  await api(endpoint,{},admin,415,'text/plain');
  await read({requestId:'x'.repeat(32*1024)},admin,413);
  for(const body of [null,[],false,{page:-1},{page:0},{page:0.5},{page:'1'},{page:1000001},
    {mine:1},{mine:'false'},{period:1},{period:'1d'},{period:'toString'},{decisionId:[]},
    {filter:'all'},{filter:'review'},{filter:'constructor'},{filter:['active']},
    {action:'approved'},{action:null},{actor:false},{decisionId:'abc'},{decisionId:randomUUID()+'x'},
    {appId:'Desk\n'},{capability:'tool.'},{requestId:'x'.repeat(65)},{status:'pending'},{limit:20},
    {includeOutput:true},{confirm:true},{pageSize:50},{['__proto__']:{mine:true}}])await read(body,admin,400);
  for(const field of ['appId','capability','requestId','actor']){
    for(const value of [admin,'cp_'+'x'.repeat(43),'tk_'+'x'.repeat(29),'ghp_'+'x'.repeat(36),
      'sk-'+'a'.repeat(32),'Bearer abc',' id','-id','%','a/b',null,[],{}])
      await read({[field]:value},admin,400);
    assert.equal((await read({[field]:'x'.repeat(64)})).total,0);
  }
});
