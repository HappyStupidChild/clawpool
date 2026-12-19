import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {request} from 'node:http';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {recover,snapshot} from '../lib/snapshot.mjs';

const key=()=>randomBytes(32).toString('base64url');
const begin=Date.parse('2027-01-03T23:59:55Z');
const member={id:'Lin',role:'employee',agents:['main'],roles:['report'],department:'市场部'};
const base='users/Lin/',view=base+'lifecycle',rotate=base+'rotate',revoke=base+'revoke';
const intent={confirmId:member.id,version:1};
const empty={queued:0,running:0,plans:0,operations:0,runningOperations:0,workflows:0,files:0,templates:0};
const task={agent:'report',byRole:true,prompt:'只需简短回答'};
function withoutSecrets(data,values){
  const text=JSON.stringify(data);
  for(const value of values)assert.ok(!text.includes(value),'Unexpected private data in response');
}

async function setup(t,{demo=false,file,admin=key(),worker=key()}={}){
  let now=begin;
  const {pool,server,schedules}=createPoolServer({admin,file,demo,workers:{test:worker},clock:()=>now,
    accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  const stop=()=>server.listening?new Promise(resolve=>server.close(resolve)):undefined;
  t.after(stop);
  async function api(path,body,token=admin,status=200,idempotency){
    const response=await fetch(url+path,{method:body?'POST':'GET',headers:{
      'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),
      ...(idempotency?{'Idempotency-Key':idempotency}:{})},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(5000),redirect:'error'});
    const data=await response.json();
    assert.equal(response.headers.get('cache-control'),'no-store');
    if(status!==null)assert.equal(response.status,status,path+' '+response.status+' '+(data.error??''));
    return status===null?{status:response.status,data}:data;
  }
  const issue=async(user=member)=>(await api('users',user,admin,201)).token;
  const plan=async who=>{
    const draft={...task,name:'模拟计划',days:[1],zone:'Asia/Shanghai',time:'08:00',limit:2};
    const [expectedNextAt]=(await api('schedules/preview',draft,who)).slots;
    return api('schedules',{...draft,confirm:true,expectedNextAt},who,201,'plan');
  };
  const tick=ms=>{now+=ms;schedules.tick();};
  return {admin,worker,server,url,pool,api,issue,plan,tick,stop};
}

test('the management boundary, account hierarchy and exact confirmations apply to issue metadata, rotation and offboarding',async t=>{
  const {admin,api,issue,worker}=await setup(t);
  const user=await issue(),other=await issue({id:'deputy',role:'admin'}),second=await issue({id:'lead',role:'admin'});
  const operator=await issue({id:'operator',role:'operator'}),viewer=await issue({id:'visitor',role:'viewer'});
  const before=await api(view);
  assert.deepEqual(before,{id:member.id,role:'employee',department:member.department,issuedAt:begin,
    version:1,impact:empty,confirmation:before.confirmation});
  assert.ok(typeof before.confirmation==='string'&&before.confirmation.length>0);
  for(const token of [null,user,worker,operator,viewer]){
    const status=!token||token===worker?401:403;
    await api(view,null,token,status);
    await api(rotate,intent,token,status);
    await api(revoke,{...intent,confirmation:before.confirmation},token,status);
  }
  for(const [target,actor] of [['admin',admin],['admin',other],['deputy',other],['lead',other],['deputy',second]]){
    await api('users/'+target+'/lifecycle',null,actor,403);
    await api('users/'+target+'/rotate',{version:1,confirmId:target},actor,403);
    await api('users/'+target+'/revoke',{},actor,403);
  }
  await api(view+'?extra=1',null,admin,400);
  await api(view,{},admin,405);
  await api(rotate,null,admin,405);
  await api(rotate+'?id=Lin',intent,admin,400);
  await api(revoke,undefined,admin,405);
  for(const body of [{},{confirmId:'Lin'},{...intent,token:'unexpected'},{...intent,confirmId:'lin'},
    {...intent,version:'1'},{...intent,version:0},{...intent,role:'admin'},{...intent,confirmId:'Lin '}]){
    await api(rotate,body,admin,400);
    if(Object.keys(body).length)await api(revoke,body,admin,400);
  }
  await api('users/lin/lifecycle',null,admin,404);
  await api('users/lin/rotate',intent,admin,404);
  await api('users/lead/rotate',{version:1,confirmId:'lead'},admin);
  await api('state',null,second,401);
  await api('users/visitor/rotate',{version:1,confirmId:'visitor'},other);
  await api('state',null,viewer,401);
  await api('users/operator/rotate',{version:1,confirmId:'operator'},other);
  await api('state',null,operator,401);
  assert.deepEqual(await api(view),before);
  const demo=await setup(t,{demo:true});
  for(const [path,body] of [[view,null],[rotate,intent],[revoke,{}]])await demo.api(path,body,null,403);
});

test('two administrators see only one rotation, without disclosing the replacement to a subsequent reader',async t=>{
  const {admin,api,issue,tick,pool}=await setup(t);
  const old=await issue(),other=await issue({id:'admin02',role:'admin'});
  const original=await api(view);
  tick(234);
  const responses=await Promise.all([admin,other].map(actor=>api(rotate,intent,actor,null)));
  const [first,conflict]=responses.sort((a,b)=>a.status-b.status);
  assert.equal(first.status,200);
  assert.equal(conflict.status,409);
  const {token,version,issuedAt}=first.data;
  assert.ok(typeof token==='string'&&token!==old&&token.length===43);
  assert.equal(version,2);
  assert.equal(issuedAt,begin+234);
  const now=await api(view);
  assert.equal(now.version,2);
  assert.notEqual(now.confirmation,original.confirmation);
  await api('state',null,old,401);
  assert.deepEqual((await api('state',null,token)).user,{...member,revision:1});
  await api(revoke,{...intent,confirmation:original.confirmation},admin,409);
  await api(revoke,{...intent,version,confirmation:original.confirmation},admin,409);
  await api(rotate,intent,other,409);
  const audit=await api('audit/history?action='+rotate);
  assert.equal(audit.rows.length,1);
  assert.match(audit.rows[0].target,/Lin.*版本 2/);
  withoutSecrets([original,now,conflict,audit,await api('state'),await api('audit'),pool.access.users()],
    [admin,other,token,old]);
  const {token:newest}=await api(rotate,{...intent,version});
  await api('state',null,token,401);
  await api('state',null,newest);
  assert.equal((await api(view)).version,3);
});

test('the replacement preserves the same grants, files, personal templates, receipts and future dispatch',async t=>{
  const {api,issue,plan,tick}=await setup(t);
  const old=await issue();
  const draft=await api('templates',{name:'个人草稿',prompt:'独立测试模板'},old,201);
  const file=await api('files',{name:'样本.md',kind:'knowledge',data:Buffer.from('合成内容').toString('base64')},old,201);
  const job=await api('jobs',task,old,201,'manual');
  const future=await plan(old);
  const before=await api(view);
  assert.deepEqual(before.impact,{...empty,files:1,templates:1,plans:1,queued:1});
  withoutSecrets(before,[task.prompt,future.name,draft.name,file.name??'样本.md',job.id]);
  const {token}=await api(rotate,intent);
  await api('templates',null,old,401);
  const state=await api('state',null,token);
  assert.deepEqual(state.user,{...member,revision:1});
  assert.equal(state.files[0].id,file.id);
  assert.equal((await api('templates/'+draft.id,null,token)).prompt,'独立测试模板');
  assert.equal((await api('jobs/receipt',null,token,200,'manual')).id,job.id);
  assert.deepEqual(await api('jobs',task,token,200,'manual'),{id:job.id,duplicate:true});
  assert.deepEqual(await api('schedules/'+future.id,null,token),future);
  tick(5000);
  const runs=(await api('schedules/'+future.id,null,token)).runs;
  assert.equal(runs.length,1);
  assert.equal(runs[0].status,'queued');
  assert.deepEqual((await api(view)).impact,{...before.impact,queued:2});
});

test('a checked revocation binds the reviewing administrator, exact queue and scope, even when counts match',async t=>{
  const {issue,api,admin,plan}=await setup(t);
  const user=await issue(),other=await issue({id:'admin02',role:'admin'});
  await plan(user);
  const a=await api('jobs',task,user,201);
  const current=await api(view);
  const confirm=preview=>({...intent,confirmation:preview.confirmation});
  await api(revoke,confirm(current),other,409);
  await api('jobs/'+a.id+'/cancel',{expectedAttempt:0},user);
  const b=await api('jobs',task,user,201);
  const changed=await api(view);
  assert.deepEqual(changed.impact,current.impact);
  await api(revoke,confirm(current),admin,409);
  const grants={agents:['main','extra'],roles:['report'],revision:1};
  const scope=await api(base+'scope/preview',grants);
  await api(base+'scope',{...grants,confirmation:scope.confirmation});
  await api(revoke,confirm(changed),admin,409);
  assert.equal((await api('jobs/'+b.id,null,user)).status,'queued');
  assert.deepEqual(await api(revoke,confirm(await api(view))),{ok:true});
  await api('state',null,user,401);
  await api(view,null,admin,404);
  await api(rotate,intent,admin,404);
  await api('users',{...member,id:'lin'},admin,409);
  assert.equal((await api('jobs/'+b.id)).status,'cancelled');
  assert.equal((await api('schedules?scope=all')).items[0].status,'archived');
  assert.equal((await api('audit/history?action='+revoke)).rows.length,1);
});

test('a request waiting for its JSON body cannot dispatch after a successful rotation',async t=>{
  const {api,issue,server,url}=await setup(t);
  const user=await issue();
  const signal=AbortSignal.timeout(5000);
  const waiting=once(server,'request',{signal});
  const req=request(url+'jobs',{method:'POST',headers:{Authorization:'Bearer '+user,'Content-Type':'application/json'}});
  t.after(()=>req.destroy());
  const response=once(req,'response',{signal});
  const body=JSON.stringify(task);
  req.write(body.slice(0,-1));
  await waiting;
  const {token}=await api(rotate,intent);
  req.end('}');
  const [res]=await response;
  res.resume();
  assert.equal(res.statusCode,401);
  assert.deepEqual((await api('state',null,token)).jobs,[]);
});

test('an audit write failure leaves the old credential, revision, pending work and schedule untouched',async t=>{
  const {issue,api,pool,plan,admin}=await setup(t);
  const user=await issue();
  await plan(user);
  await api('jobs',task,user,201);
  const before=await api(view);
  pool.db.exec(`CREATE TRIGGER unavailable_account_audit BEFORE INSERT ON audits
    WHEN NEW.action IN ('users/Lin/rotate','users/Lin/revoke')
    BEGIN SELECT RAISE(ABORT,'fixture'); END;`);
  await api(rotate,intent,admin,500);
  assert.deepEqual(await api(view),before);
  await api(revoke,{...intent,confirmation:before.confirmation},admin,500);
  assert.deepEqual(await api(view),before);
  assert.equal((await api('state',null,user)).jobs[0].status,'queued');
  assert.equal((await api('schedules',null,user)).items[0].status,'active');
  assert.equal((await api('audit/history?action='+rotate)).rows.length,0);
  assert.equal((await api('audit/history?action='+revoke)).rows.length,0);
  pool.db.exec('DROP TRIGGER unavailable_account_audit');
  assert.equal((await api(rotate,intent)).version,2);
});

test('rotation survives a normal restart but recovery cannot reactivate old or replacement credentials',async t=>{
  const parent=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(parent,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(parent,'issuance-'));
  const file=join(dir,'source.db'),env={SNAPSHOT_DIR:join(dir,'snapshots'),SNAPSHOT_KEY:randomBytes(32).toString('hex')};
  try{
    const f=await setup(t,{file});
    const old=await f.issue();
    f.pool.sql('UPDATE members SET createdAt=NULL WHERE id=?').run(member.id);
    assert.equal((await f.api(view)).issuedAt,null);
    f.tick(123);
    const {token}=await f.api(rotate,intent);
    const current=await f.api(view);
    assert.equal(current.issuedAt,begin+123);
    const backup=await snapshot(f.pool.db,env);
    await f.stop();
    const r=await setup(t,{file,admin:f.admin});
    assert.deepEqual(await r.api(view),current);
    await r.api(rotate,intent,r.admin,409);
    await r.api('state',null,old,401);
    await r.api('state',null,token);
    await r.stop();
    const {output}=await recover(backup,join(dir,'restored'),env);
    const incident=await setup(t,{file:output});
    await incident.api('state',null,old,401);
    await incident.api('state',null,token,401);
    await incident.api(view,null,incident.admin,404);
    await incident.api(rotate,{...intent,version:2},incident.admin,404);
    assert.deepEqual((await incident.api('state')).users,[]);
    assert.equal((await incident.api('audit/history?action='+rotate)).rows.length,1);
    await incident.stop();
  }finally{rmSync(dir,{recursive:true,force:true});}
});
