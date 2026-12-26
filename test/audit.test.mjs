// Real authenticated HTTP routes, in-memory database and synthetic heartbeats only.
// No workers run and no RustDesk, credential vault or system operations are launched.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const now=Date.UTC(2026,11,18,3);
async function fixture(t,integration,integrations=[]){
  const admin=key(),workers={alpha:key(),beta:key()};
  const {server,pool}=createPoolServer({
    file:':memory:',admin,workers,integration,integrations,clock:()=>now,
    recoveryEnv:{BITWARDEN_URL:'https://vault.example.invalid'},
    recoveryRequest:async()=>assert.fail('No external requests are expected')
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const call=async(path,body,token=admin,status=200,requestId)=>{
    const headers={'content-type':'application/json'};
    if(token)headers.authorization='Bearer '+token;
    if(requestId)headers['idempotency-key']=requestId;
    const res=await fetch(base+path,{headers,method:body?'POST':'GET',body:JSON.stringify(body),redirect:'error'});
    assert.equal(res.status,status,path.split('?')[0]);
    assert.equal(res.headers.get('cache-control'),'no-store');
    return res.json();
  };
  const history=(filters={},status=200)=>call('audit/history?'+new URLSearchParams(filters),undefined,admin,status);
  const member=async(id,role)=>(await call('users',{id,role,department:'office',agents:['main']},admin,201)).token;
  const beat=id=>call('worker/heartbeat',{id,instance:'mock-'+id,agents:['main'],tags:[],cpu:4,memory:6,slots:2,
    running:[],mock:false,machine:{fingerprint:(id==='alpha'?'a':'b').repeat(64),managed:true,ready:true,gateway:true,
      checkedAt:now,agents:[{id:'main',skills:[]}],skills:[]}},workers[id]);
  const issueApp=async()=>(await call('apps',{id:'reports',name:'Office',capabilities:[
    {id:'summary',agent:'main',nodes:['alpha'],description:'Audit test',approval:true}
  ]},admin,201)).token;
  const insert=pool.sql('INSERT INTO audits(at,actor,action,target) VALUES(?,?,?,?)');
  return {call,admin,workers,pool,history,member,beat,issueApp,insert};
}

// Never print credentials or full request bodies when an assertion fails.
function protectedRows(rows,forbidden){
  const text=JSON.stringify(rows);
  assert.ok(!forbidden.some(v=>typeof v==='string'&&v&&text.includes(v)),'Sensitive value reached the audit API');
  return rows.map(({actor,action,target})=>[actor,action,target]);
}

test('history and legacy audit require a current administrator session',async t=>{
  const {call,member,beat,issueApp,workers,history}=await fixture(t);
  assert.deepEqual(await history(),{rows:[],nextBefore:null});
  await beat('alpha');
  const app=await issueApp(),other=await member('second','admin');
  const restricted=await Promise.all(['employee','operator','viewer'].map(role=>member(role,role)));
  for(const path of ['audit/history','audit']){
    for(const token of [null,key(),app,workers.alpha])await call(path,undefined,token,401);
    for(const token of restricted)await call(path,undefined,token,403);
    await call(path,undefined,other);
  }
  await call('users/second/revoke',{});
  await call('audit',undefined,other,401);
  await call('audit/history',undefined,other,401);
  const {rows}=await history({action:'users'});
  protectedRows(rows,[other,...restricted]);
  assert.equal(rows[0].action,'users/second/revoke');
  assert.equal(rows[0].target,'second');
  assert.deepEqual(rows.slice(1).map(r=>r.target).sort(),['employee','operator','second','viewer']);
});

test('single and batch invitations, failed transactions, redemption and withdrawal retain only device IDs',async t=>{
  const {call,admin,history}=await fixture(t);
  const issue=async ids=>(await call('invitations',{ids},admin,201)).invitations;
  const [one]=await issue(['mini-01']);
  const more=await issue(['mini-02','mini-03']);
  await call('invitations',{ids:['partial','alpha']},admin,409);
  const {token}=await call('enroll',one,null);
  await call('enroll',one,null,401);
  await call('nodes/mini-02/revoke',{invitationOnly:true,expiresAt:more[0].expiresAt});
  const both=await call('audit');
  const rows=protectedRows(both,[one.code,...more.map(i=>i.code),token,admin]);
  assert.deepEqual(rows,[
    ['admin','invitations','mini-01'],['admin','invitations','mini-02'],['admin','invitations','mini-03'],
    ['device:mini-01','enroll','mini-01'],['admin','nodes/mini-02/revoke','mini-02']
  ]);
  assert.deepEqual((await history()).rows,both.toReversed());
  assert.equal((await call('state')).enrollments.some(i=>i.id==='partial'),false);
});

test('jobs, application approvals, policy and batch maintenance record actors and specific targets without payloads',async t=>{
  const {call,admin,workers,history,member,beat,issueApp}=await fixture(t);
  await beat('alpha');await beat('beta');
  const operator=await member('ops','operator'),app=await issueApp();
  const prompt='sensitive task body '+randomUUID(),model='fixture/private-model',requestId=randomUUID();
  const job=await call('jobs',{agent:'main',prompt},operator,201);
  await call('jobs/'+job.id+'/cancel',{},operator);
  const external=await call('v1/jobs',{capability:'summary',prompt,requestId},app,201);
  await call('apps/reports/jobs/'+external.id+'/reject',{});
  await call('policies',{name:'上海组',maxSlots:2});
  const change={nodes:['beta','alpha'],kind:'model.set',args:{model}};
  await call('commands',{...change,nodes:['alpha','unknown']},operator,409);
  const {ids}=await call('commands',change,operator,201);
  assert.equal(ids.length,2);
  await call('commands/'+ids[0]+'/approve',{},operator,403);
  await call('commands/'+ids[0]+'/reject',{});
  await call('commands/'+ids[1]+'/cancel',{},operator);
  const rows=protectedRows((await history()).rows.toReversed(),[admin,...Object.values(workers),operator,app,prompt,model,requestId]);
  assert.deepEqual(rows,[
    ['admin','users','ops'],['admin','apps','reports'],
    ['ops','jobs',job.id],['ops','jobs/'+job.id+'/cancel',job.id],
    ['app:reports','应用申请 · summary',external.id],
    ['admin','apps/reports/jobs/'+external.id+'/reject','reports / '+external.id],
    ['admin','policies','上海组'],
    ['ops','commands','beta / '+ids[0]],['ops','commands','alpha / '+ids[1]],
    ['admin','commands/'+ids[0]+'/reject',ids[0]],['ops','commands/'+ids[1]+'/cancel',ids[1]]
  ]);
});

test('legacy and named integration jobs audit once per source even after an idempotent retry',async t=>{
  const legacy={agent:'main',pin:'alpha',token:key()};
  const named={id:'reports',agent:'main',nodes:['beta'],token:key()};
  const {call,history}=await fixture(t,legacy,[named]);
  const prompt='private integration prompt '+randomUUID(),requestId=randomUUID();
  const expected=[];
  for(const source of [legacy,named]){
    const submit=(input,status)=>call('integration/jobs',{prompt:input},source.token,status,requestId);
    const result=await submit(prompt,201);
    assert.equal((await submit(prompt,200)).id,result.id);
    await submit(prompt+' changed',409);
    expected.push(['integration:'+(source.id||'legacy'),'integration/jobs',result.id]);
  }
  assert.notEqual(expected[0][2],expected[1][2]);
  const records=protectedRows((await history()).rows.toReversed(),[legacy.token,named.token,prompt,requestId]);
  assert.deepEqual(records,expected);
});

test('device policy and document actions use stable IDs without settings, file names or knowledge text',async t=>{
  const {call,admin,history,member,beat}=await fixture(t);
  await beat('alpha');
  const employee=await member('staff','employee');
  const text='synthetic document '+randomUUID(),name='synthetic-brief.md',data=Buffer.from(text).toString('base64');
  await call('nodes/alpha/settings',{name:'for-audit-test',department:'office',allowedAgents:['main']});
  await call('nodes/alpha/agents/main',{paused:false,limit:2,roles:['private-role']});
  const {id}=await call('files',{name,kind:'knowledge',data},employee,201);
  await call('files/'+id,undefined,employee);
  await call('files/'+id+'/delete',{},admin);
  const rows=protectedRows((await history()).rows.toReversed(),[employee,name,data,text,'office','for-audit-test','private-role']);
  assert.deepEqual(rows,[
    ['admin','users','staff'],['admin','nodes/alpha/settings','alpha'],
    ['admin','nodes/alpha/agents/main','alpha'],['staff','files',id],
    ['staff','下载资料',id],['admin','files/'+id+'/delete',id]
  ]);
});

test('remote binding, connection and vault actions exclude RustDesk IDs, vault UUIDs, passwords and request details',async t=>{
  const {call,admin,history,beat}=await fixture(t);
  await beat('alpha');
  const remoteId='983724615204',password=key(),reason='synthetic reason '+randomUUID();
  const refs={login:randomUUID(),recovery:randomUUID(),remote:randomUUID()};
  await call('nodes/alpha/remote',{remoteId:remoteId+'?password='+password},admin,400);
  await call('nodes/alpha/remote',{remoteId});
  const link=await call('nodes/alpha/connect',{reason});
  assert.ok(link.id===remoteId);
  await call('nodes/alpha/remote',{remoteId:''});
  await call('nodes/alpha/vault',{...refs,password},admin,400);
  await call('nodes/alpha/vault',refs);
  await call('nodes/alpha/vault/open',{purpose:'login'});
  const rows=protectedRows((await history()).rows.toReversed(),[remoteId,password,reason,...Object.values(refs),'rustdesk://','https://vault']);
  assert.deepEqual(rows,[
    ['admin','nodes/alpha/remote','alpha'],['admin','nodes/alpha/connect','alpha'],
    ['admin','nodes/alpha/remote','alpha'],['admin','nodes/alpha/vault','alpha'],
    ['admin','请求保险库链接','alpha / login']
  ]);
});

test('guarded vault changes preserve concurrent updates and store only current UUIDs',async t=>{
  const {call,admin,history,beat}=await fixture(t);
  await beat('alpha');
  const api='nodes/alpha/vault',empty={login:'',recovery:'',remote:''},expected={...empty,fingerprint:'a'.repeat(64)};
  const first={...empty,login:randomUUID()},second={...empty,remote:randomUUID()};
  await call(api,{...first,expected:{...expected,unexpected:''}},admin,400);
  await call(api,{...first,expected:{...expected,fingerprint:'b'.repeat(64)}},admin,409);
  await call(api,{...first,expected});
  await call(api,{...empty,expected},admin,409);
  await call(api,{...second,expected},admin,409);
  await call(api,{...second,expected:{...expected,...first}});
  assert.deepEqual((await call('state')).nodes.find(n=>n.id==='alpha').vault,second);
  protectedRows((await history()).rows,[first.login,second.remote,expected.fingerprint]);
});

test('descending sequence cursor ignores later insertions and legacy after remains ascending and capped',async t=>{
  const {history,call,pool,insert}=await fixture(t);
  pool.transaction(()=>{for(let i=0;i<503;i++)insert.run(now,'ops','commands','node-'+i);});
  const initial=await history();
  assert.equal(initial.rows.length,50);
  assert.deepEqual(initial.rows[0],{seq:503,actor:'ops',action:'commands',target:'node-502',at:now});
  assert.equal(initial.nextBefore,454);
  insert.run(now-5000,'ops','commands','new');
  assert.equal((await history({limit:1})).rows[0].seq,504);
  const all=initial.rows.slice();
  let cursor=initial.nextBefore;
  while(cursor!==null){
    const {rows,nextBefore}=await history({limit:200,before:cursor});
    assert.ok(rows.length<=200 && rows.every(r=>r.seq<cursor));
    assert.ok(nextBefore===null || nextBefore===rows.at(-1)?.seq);
    all.push(...rows);
    cursor=nextBefore;
  }
  assert.deepEqual(all.map(r=>r.seq),Array.from({length:503},(_,i)=>503-i));
  assert.deepEqual(await history({before:1}),{rows:[],nextBefore:null});
  const old=await call('audit');
  assert.deepEqual(old.map(r=>r.seq),Array.from({length:500},(_,i)=>i+1));
  assert.deepEqual((await call('audit?after=500')).map(r=>r.seq),[501,502,503,504]);
  assert.deepEqual(await call('audit?after=504'),[]);
  for(const after of ['-1','abc','1.5','9007199254740992'])await call('audit?after='+after,undefined,undefined,400);
});

test('actor matches exactly, keywords and Chinese match literally, time range includes only its lower boundary',async t=>{
  const {history,insert}=await fixture(t);
  const action="审批 Report_100% 'v2'",target='上海_A%区';
  insert.run(99,'ops',action,target);
  insert.run(100,'ops',action,target);
  insert.run(101,'Ops',action,target);
  insert.run(102,'ops-team',action,target);
  insert.run(103,'ops','审批 ReportX1000','上海XA1区');
  insert.run(104,'ops',action,target);
  const seq=async query=>(await history(query)).rows.map(r=>r.seq);
  assert.deepEqual(await seq({actor:'ops',action:"审批 report_100% 'V2'",target:'海_a%',from:100,until:104}),[2]);
  for(const name of ['action','target']){
    for(const literal of ['%','_'])assert.deepEqual(await seq({[name]:literal}),[6,4,3,2,1]);
  }
  assert.deepEqual(await seq({actor:'ops',from:0,until:100}),[1]);
  assert.deepEqual(await seq({actor:' Ops '}),[3]);
  assert.deepEqual(await seq({action:'审批',target:'区',before:3,limit:1}),[2]);
  assert.deepEqual(await seq({action:'📱'.repeat(80)}),[]);
});

test('history rejects malformed ranges, repeated or unknown fields, overlong strings and control characters',async t=>{
  const {history,call}=await fixture(t);
  for(const bad of [{limit:0},{limit:201},{limit:'1.5'},{limit:'1e2'},{before:0},{before:'-1'},{from:-1},
    {until:0},{until:'abc'},{from:''},{from:200,until:200},{from:201,until:200},{before:'9007199254740992'},
    {after:1},{unknown:'value'}])await history(bad,400);
  for(const name of ['actor','action','target','from','until','limit','before'])
    await call('audit/history?'+name+'=1&'+name+'=2',undefined,undefined,400);
  for(const name of ['actor','action','target']){
    for(const bad of ['A'.repeat(161),'📱'.repeat(81),' '+'X'.repeat(160),'a\x00b','a\x7fb','a\tb','\tstart','end\n'])
      await history({[name]:bad},400);
  }
});
