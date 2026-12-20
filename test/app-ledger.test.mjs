// All identities, application requests and Worker deliveries are local fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createPoolServer} from '../lib/http.mjs';
import {Pool} from '../lib/pool.mjs';
import {Accounting} from '../lib/accounting.mjs';
import {Ledger} from '../lib/ledger.mjs';

const key=()=>randomBytes(32).toString('base64url');
const start=Date.UTC(2027,0,31,23,58),jan={month:'2027-01',zone:'UTC'};
const model='fixture/assistant',original={input:2,output:5,cacheRead:1,cacheWrite:3};
const usage={provider:'fixture',model:'assistant',input:3,output:2,cacheRead:2,cacheWrite:1,total:8};
const capability={id:'Brief_1',agent:'office',byRole:true,description:'private-description',nodes:['mini'],approval:false};
const complete=(jobId,app,at=start)=>({
  jobId,attempt:1,at,department:'运营部',node:'mini',agent:'writer',model,source:app?'app':'manual',
  app,capability:app?app+'/Brief_1':null,outcome:'succeeded',tokens:8,inputTokens:3,outputTokens:2,
  cacheReadTokens:2,cacheWriteTokens:1,costUsd:21/1e6,pricing:'priced'
});
const missing={tokens:null,inputTokens:null,outputTokens:null,cacheReadTokens:null,cacheWriteTokens:null,costUsd:null};
const query=params=>new URLSearchParams({...jan,...params});
const compare=(a,b)=>b.at-a.at||(a.jobId===b.jobId?b.attempt-a.attempt:a.jobId>b.jobId?-1:1);

async function setup(t){
  t.mock.timers.enable({apis:['setInterval']});
  const admin=key(),worker=key(),secrets=new Set([admin,worker]);
  let now=start;
  const accountingEnv={MODEL_RATES:JSON.stringify({[model]:original,
    'fixture/free':{input:0,output:0},'fixture/overflow':{input:Number.MAX_VALUE,output:0}})};
  const {pool,server,ledger,apps}=createPoolServer({admin,workers:{mini:worker},clock:()=>now,
    file:':memory:',accountingEnv,recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,body,token=admin,status=200){
    const headers={'Content-Type':'application/json'};
    if(token)headers.Authorization='Bearer '+token;
    const response=await fetch(base+path,{method:body===undefined?'GET':'POST',body:JSON.stringify(body),headers,
      signal:AbortSignal.timeout(5000),redirect:'error'});
    const text=await response.text();
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.status,status,path.split('?')[0]+' expected '+status+' got '+response.status);
    if(path.startsWith('ledger')){
      assert.doesNotMatch(text,/private-|requestId|requestKey|rateVersion|fingerprint|prompt|lease|owner|approval/);
      for(const secret of secrets)assert.ok(!text.includes(secret));
    }
    const data=JSON.parse(text);
    if(data.token)secrets.add(data.token);
    return data;
  }
  const member=async role=>(await api('users',{role,id:'person-'+role,department:'运营部',agents:['writer']},admin,201)).token;
  const issue=async id=>(await api('apps',{id,name:'private-name',capabilities:[capability]},admin,201)).token;
  const report=(path,data={})=>api('worker/'+path,{id:'mini',instance:'private-instance',...data},worker);
  await report('heartbeat',{mock:false,agents:['writer'],slots:4,cpu:10,memory:20,tags:[],running:[],
    machine:{ready:true,gateway:true,checkedAt:now,fingerprint:'a'.repeat(64),hostname:'private-host',
      agents:[{id:'writer',skills:[]}],skills:[]}});
  await api('nodes/mini/settings',{department:'运营部'});
  await api('nodes/mini/agents/writer',{roles:['office'],limit:4,paused:false});
  async function claim(token,requestId='private-same'){
    const {id}=token?await api('v1/jobs',{capability:capability.id,prompt:'private-instructions',requestId},token,201):
      await api('jobs',{agent:'writer',prompt:'private-manual'},admin,201);
    const {job}=await report('claim');
    assert.equal(job?.id,id);
    assert.equal(job.agent,'writer');
    secrets.add(job.lease);
    return job;
  }
  const finish=(job,patch={})=>report('finish',{jobId:job.id,lease:job.lease,durable:true,output:'private-output',
    ...(patch.uncertain?{}:{ok:true}),usage,...patch});
  const entries=(params,token,status)=>api('ledger/entries?'+query(params),undefined,token,status);
  const groups=(params,token,status)=>api('ledger?'+query(params),undefined,token,status);
  const download=(params,format='json',token,status)=>api('ledger/export?'+query(params),{format},token,status);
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
  return {api,admin,worker,member,claim,issue,finish,entries,groups,download,readOnly,pool,ledger,set:at=>{now=at;}};
}

test('same request and capability in two apps stay distinct after repricing, grant replacement and revocation',async t=>{
  const {api,claim,issue,finish,groups,entries,readOnly}=await setup(t);
  const a=await issue('Desk_A'),b=await issue('Desk_B');
  const first=await claim(a),second=await claim(b);
  assert.equal((await entries()).total,0,'running jobs have no billable evidence yet');
  await api('pricing',{model,action:'set',rate:{input:0,output:0,cacheRead:0,cacheWrite:0},
    revision:(await api('pricing')).revision,confirm:true});
  await finish(first);await finish(second,{ok:false});
  assert.equal((await finish(first)).duplicate,true);
  const manual=await claim();
  await finish(manual);
  const expected=[complete(first.id,'Desk_A'),{...complete(second.id,'Desk_B'),outcome:'failed'},
    {...complete(manual.id,null),costUsd:0}].sort(compare);
  const before=await entries({group:'app'});
  assert.deepEqual(before,{...jan,from:Date.UTC(2027,0,1),until:Date.UTC(2027,1,1),
    generatedAt:start,group:'app',page:1,total:3,items:expected});
  const revised={revision:0,dailyLimit:50,maxActive:4,capabilities:[{...capability,id:'Replacement'}]};
  const {confirmation}=await api('apps/Desk_A/grants/preview',revised);
  await api('apps/Desk_A/grants/apply',{...revised,confirmId:'Desk_A',confirmation,changeId:randomUUID(),confirm:true});
  await api('apps/Desk_B/revoke',{});
  await api('nodes/mini/settings',{department:'新部门'});
  await readOnly(async()=>{
    assert.deepEqual(await entries({group:'app'}),before);
    const report=await groups({group:'app'});
    assert.deepEqual(report.items.map(r=>[r.key,r.succeeded,r.failed,r.costUsd]),
      [['Desk_A',1,0,21/1e6],['Desk_B',0,1,21/1e6],[null,1,0,0]]);
    const byCapability=await groups({group:'capability'});
    assert.deepEqual(byCapability.items.map(r=>r.key),['Desk_A/Brief_1','Desk_B/Brief_1',null]);
    assert.deepEqual(report.summary,byCapability.summary);
    assert.equal(report.summary.tokens,24);
    assert.equal(report.summary.costUsd,42/1e6);
    for(const item of expected){
      const scope={group:'capability',app:item.app??'',capability:item.capability??'',department:'运营部',
        node:'mini',agent:'writer',model,source:item.source};
      assert.deepEqual((await entries(scope)).items,[item]);
      assert.deepEqual((await groups(scope)).items.map(r=>r.key),[item.capability]);
    }
    for(const scope of [{app:'Desk_A',capability:'Desk_B/Brief_1'},{app:'Desk_A',capability:''},
      {app:'Desk_B',source:'manual'},{capability:'Desk_A/Replacement'},{app:'Desk_A',agent:'office'}]){
      assert.equal((await entries(scope)).total,0);
      assert.equal((await groups(scope)).total,0);
    }
  });
});

test('attempt metadata, summary and filtered group exports have independent role gates',async t=>{
  const {api,issue,worker,member,claim,finish,entries,groups,download,admin,readOnly}=await setup(t);
  const app=await issue('Desk_A'),operator=await member('operator'),employee=await member('employee');
  const viewer=await member('viewer'),otherAdmin=await member('admin');
  const job=await claim(app);
  await finish(job);
  const scope={group:'capability',app:'Desk_A',capability:'Desk_A/Brief_1'};
  await readOnly(async()=>{
    for(const [token,status] of [[null,401],[app,401],[worker,401],[employee,403],[viewer,403],[operator,200],[otherAdmin,200]]){
      const detail=await entries(scope,token,status),report=await groups(scope,token,status);
      if(status===200){
        assert.deepEqual(detail.items,[complete(job.id,'Desk_A')]);
        assert.equal(report.summary.priced,1);
      }else assert.ok(!JSON.stringify([detail,report]).includes(job.id));
      if(token!==otherAdmin)await download(scope,'json',token,token===operator?403:status);
    }
  });
  const summary=await groups(scope);
  const json=await download(scope,'json',otherAdmin),csv=await download(scope,'csv',admin);
  assert.equal(json.filename,'ClawPool-2027-01-capability.json');
  assert.equal(csv.filename,'ClawPool-2027-01-capability.csv');
  const {filters,items}=JSON.parse(json.content);
  assert.deepEqual(filters,{app:'Desk_A',capability:'Desk_A/Brief_1'});
  assert.deepEqual(items,summary.items);
  assert.ok(csv.content.startsWith('\uFEFF'));
  const rows=csv.content.trim().split('\r\n');
  assert.equal(rows.length,3);
  assert.ok(rows[2].includes('"Desk_A/Brief_1"'));
  for(const [key,value] of Object.entries(filters))assert.ok(rows[2].includes('""'+key+'"":""'+value+'""'));
  for(const text of [csv.content,json.content])assert.ok(!text.includes(job.id));
  assert.equal((await api('audit')).filter(a=>a.action==='导出用量月报').length,2);
});

test('both ledger projections and group export validate app filters before reading or recording exports',async t=>{
  const {api,readOnly}=await setup(t);
  const secretLike='cp_'+'z'.repeat(43);
  await readOnly(async()=>{
    for(const params of ['group=app&group=agent','app=X&app=Y','capability=app/A&capability=app/B','app=X/Y',
      'capability=brief','capability=/brief','capability=app/','capability=app/A/B','capability=a/has%20space',
      'app='+('x'.repeat(65)),'capability=X/'+('x'.repeat(65)),'app='+secretLike,'capability=a/'+secretLike,
      'capability='+secretLike+'/A','quality=priced','jobId=x','appId=x']){
      for(const path of ['ledger','ledger/entries','ledger/export']){
        await api(path+'?'+params,path==='ledger/export'?{format:'csv'}:undefined,undefined,400);
      }
    }
    for(const page of ['0','-2','01','1.5','1&page=2'])await api('ledger/entries?page='+page,undefined,undefined,400);
    const max='X'.repeat(64);
    for(const path of ['ledger','ledger/entries'])assert.equal((await api(path+'?capability='+max+'/'+max)).total,0);
  });
});

test('pricing quality distinguishes absent counts, incomplete buckets, absent rates, overflow and free usage',async t=>{
  const {issue,claim,finish,entries,groups}=await setup(t);
  const token=await issue('Accounting');
  const base={provider:'fixture',input:3,output:1};
  const examples=[
    [null,'incomplete_usage',null,null],
    [{total:27},'incomplete_usage',27,null],
    [{...base,model:'assistant',total:40},'incomplete_usage',40,null],
    [{...base,model:'unknown'},'missing_rate',4,3],
    [{...base,model:'overflow'},'overflow',4,3],
    [{...base,model:'free'},'priced',4,3]
  ];
  const expected=[];
  for(const [i,[usage,pricing,tokens,input]] of examples.entries()){
    const job=await claim(token,'private-price-'+i);
    await finish(job,{usage,...(i===3?{uncertain:true}:{})});
    expected.push({...complete(job.id,'Accounting'),model:usage?.model?'fixture/'+usage.model:null,
      outcome:i===3?'uncertain':'succeeded',pricing,tokens,inputTokens:input,outputTokens:input?1:null,
      cacheReadTokens:input?0:null,cacheWriteTokens:input?0:null,costUsd:pricing==='priced'?0:null});
  }
  const scope={app:'Accounting',capability:'Accounting/Brief_1'};
  assert.deepEqual((await entries(scope)).items,expected.sort(compare));
  const filter={...scope,quality:'unpriced'};
  assert.deepEqual((await entries(filter)).items,expected.filter(i=>i.costUsd===null));
  const {summary}=await groups(filter);
  assert.equal(summary.reported,5);
  assert.equal(summary.uncertain,1);
  assert.equal(summary.knownCostUsd,null);
  assert.equal(summary.knownTokens,75);
  assert.equal(summary.tokens,null);
  for(const quality of ['unreported','legacy'])assert.equal((await entries({...scope,quality})).total,0);
});

test('an expired app lease moves from missing to uncertain exactly once in the month of late delivery',async t=>{
  const {api,claim,issue,finish,entries,groups,pool,set}=await setup(t);
  const job=await claim(await issue('Desk_A'));
  const scope={group:'capability',app:'Desk_A',capability:'Desk_A/Brief_1'};
  const expired=start+45000;
  set(expired);pool.expire();
  const missingRow={...complete(job.id,'Desk_A',expired),...missing,model:null,pricing:'unreported',outcome:'unreported'};
  assert.deepEqual((await entries({...scope,quality:'unreported'})).items,[missingRow]);
  assert.equal((await groups(scope)).items[0].unreported,1);
  assert.equal((await entries({...scope,quality:'unpriced'})).total,0);
  const feb={...scope,month:'2027-02'};
  assert.equal((await entries(feb)).total,0);
  assert.deepEqual((await entries({...feb,zone:'Asia/Shanghai'})).items,[missingRow]);
  const at=Date.UTC(2027,1,1);
  set(at);
  await api('apps/Desk_A/revoke',{});
  assert.deepEqual(await finish(job),{ok:true,late:true});
  assert.deepEqual(await finish(job),{ok:true,duplicate:true});
  assert.equal((await entries(scope)).total,0);
  assert.equal((await groups(scope)).total,0);
  assert.deepEqual((await entries(feb)).items,[{...complete(job.id,'Desk_A',at),outcome:'uncertain'}]);
  const {summary}=await groups(feb);
  assert.equal(summary.unreported,0);
  assert.equal(summary.uncertain,1);
  assert.equal(summary.costUsd,21/1e6);
});

test('older usage retains app identity from app_jobs without inferring allocation from ownership or current grants',async t=>{
  const {issue,claim,finish,pool,entries,groups}=await setup(t);
  const job=await claim(await issue('Retired'));
  await finish(job);
  // Reconstruct a pre-ledger receipt whose device association was never recorded.
  pool.sql('DELETE FROM ledger_entries WHERE jobId=?').run(job.id);
  pool.sql('DELETE FROM usage_nodes WHERE jobId=?').run(job.id);
  const scope={group:'capability',app:'Retired',quality:'legacy',source:'',department:'',node:''};
  const row={...complete(job.id,'Retired'),node:null,source:null,department:null,costUsd:null,pricing:'legacy'};
  assert.deepEqual((await entries(scope)).items,[row]);
  assert.equal((await entries({...scope,source:'app'})).total,0);
  assert.deepEqual((await entries({...scope,quality:'unpriced'})).items,[row]);
  assert.equal((await entries({app:''})).total,0);
  const report=await groups(scope);
  assert.deepEqual(report.items.map(r=>[r.key,r.legacy,r.priced,r.knownTokens,r.costUsd]),[['Retired/Brief_1',1,0,8,null]]);
});

test('standalone usage and ended attempts stay visible without the optional apps subsystem',t=>{
  const p=new Pool({file:':memory:',clock:()=>start});
  t.after(()=>p.close());
  const ledger=new Ledger(p,new Accounting(p,{}));
  p.sql('INSERT INTO usage_runs(jobId,attempt,agent,recordedAt,ok,tokens) VALUES(?,?,?,?,?,?)')
    .run('legacy',1,'writer',start,1,4);
  p.sql("INSERT INTO job_attempts(jobId,attempt,node,agent,startedAt,endedAt,outcome) VALUES(?,?,?,?,?,?,'uncertain')")
    .run('lost',1,'mini','writer',start-1,start);
  const options=query({app:'',capability:'',group:'app'});
  const detail=ledger.entries(options);
  assert.deepEqual(detail.items.map(r=>[r.jobId,r.app,r.capability,r.source,r.outcome,r.pricing]),
    [['lost',null,null,null,'unreported','unreported'],['legacy',null,null,null,'succeeded','legacy']]);
  assert.deepEqual(ledger.report(options).items.map(r=>[r.key,r.reported,r.unreported,r.legacy]),[[null,1,1,1]]);
  assert.equal(ledger.entries(query({app:'other'})).total,0);
});

test('UTC receipt ties and repeated attempts paginate deterministically, without mixing non-app rows',async t=>{
  const {pool,entries,groups,readOnly}=await setup(t);
  const insert=pool.sql('INSERT INTO usage_runs(jobId,attempt,agent,ok,recordedAt,tokens) VALUES(?,?,?,1,?,1)');
  const link=pool.sql('INSERT INTO app_jobs(job,appId,capability,requestId) VALUES(?,?,?,?)');
  const expected=[];
  pool.transaction(()=>{
    for(let i=0;i<24;i++){
      const jobId='entry-'+i;
      link.run(jobId,'pilot','brief','private-'+i);
      for(const attempt of [1,2]){
        const at=start-i%3;
        insert.run(jobId,attempt,'writer',at);
        expected.push({jobId,attempt,at});
      }
    }
    insert.run('manual',1,'writer',start);
  });
  const scope={group:'app',capability:'pilot/brief'};
  await readOnly(async()=>{
    const rows=[];
    for(const page of [1,2,3,4]){
      const data=await entries({...scope,page});
      assert.equal(data.total,48);
      assert.equal(data.page,page);
      assert.equal(data.items.length,[20,20,8,0][page-1]);
      rows.push(...data.items.map(({jobId,attempt,at})=>({jobId,attempt,at})));
    }
    assert.deepEqual(rows,expected.sort(compare));
    const result=await groups(scope);
    assert.equal(result.total,1);
    assert.equal(result.summary.reported,48);
    assert.equal((await entries({capability:''})).total,1);
  });
});
