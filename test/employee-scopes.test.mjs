import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash,randomBytes} from 'node:crypto';
import {request} from 'node:http';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const user={id:'editor',role:'employee',department:'内容部',agents:['brief'],roles:['brief']};
const replacement={agents:['brief'],roles:['publish'],revision:1};
const scope='users/editor/scope';
const roleJob={agent:'brief',byRole:true,prompt:'仅处理合成数据'};
const start=Date.parse('2027-01-03T23:59:55Z');

async function setup(t){
  const admin=key(),workers={office:key(),other:key()};
  let now=start;
  const {pool,server,schedules}=createPoolServer({admin,workers,clock:()=>now,recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,body,token=admin,status=200,receipt){
    const res=await fetch(base+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,
      'Content-Type':'application/json',...(receipt?{'Idempotency-Key':receipt}:{})},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(5000)});
    const data=await res.json();
    assert.equal(res.status,status,path+' '+(data.error??''));
    return data;
  }
  const create=async input=>(await api('users',input,admin,201)).token;
  const employee=await create(user);
  async function join(id,department){
    const agents=['actual-writer','brief'];
    await api('worker/heartbeat',{id,instance:id,mock:false,agents,slots:3,cpu:10,memory:12,tags:[],running:[],
      machine:{ready:true,gateway:true,checkedAt:now,fingerprint:createHash('sha256').update(id).digest('hex'),
        agents:agents.map(id=>({id})),skills:[]}},workers[id]);
    await api('nodes/'+id+'/settings',{department});
    await api('nodes/'+id+'/agents/actual-writer',{roles:['brief','unlisted'],paused:false,limit:1});
  }
  const claim=async id=>(await api('worker/claim',{id,instance:id},workers[id])).job;
  const finish=job=>api('worker/finish',{id:'office',instance:'office',jobId:job.id,lease:job.lease,
    output:'交付成功',ok:true},workers.office);
  const post=async (overrides={},token=employee,receipt)=>api('jobs',{...roleJob,...overrides},token,201,receipt);
  const plan=async (overrides={})=>{
    const draft={...roleJob,zone:'Asia/Shanghai',name:'每周报表',days:[1],time:'08:00',limit:3,...overrides};
    const {slots}=await api('schedules/preview',draft,employee);
    return api('schedules',{...draft,confirm:true,expectedNextAt:slots[0]},employee,201,'plan-'+key().slice(0,12));
  };
  const preview=(input=replacement)=>api(scope+'/preview',input);
  const commit=async (input=replacement)=>api(scope,{...input,confirmation:(await preview(input)).confirmation});
  const self=()=>api('state',null,employee);
  return {pool,api,employee,create,admin,workers,join,claim,finish,post,preview,commit,plan,self,base,server,
    advance:ms=>{now+=ms;schedules.tick();}};
}

test('only administrators may grant direct or role targets and edit existing employees in place',async t=>{
  const {api,employee,create,admin,workers,preview,commit,self}=await setup(t);
  const peer=await create({...user,id:'peer',agents:[],roles:['brief','brief']});
  const operator=await create({id:'ops',role:'operator'});
  const viewer=await create({id:'view',role:'viewer'});
  const other=await create({id:'chief',role:'admin'});
  const initial={...user,revision:1};
  assert.deepEqual((await self()).user,initial);
  assert.deepEqual((await api('state',null,peer)).user.roles,['brief']);
  for(const bad of [{agents:[],roles:[]},{department:''},{roles:['bad id']},{roles:null},
    {roles:Array(257).fill('test')},{role:'viewer'},{roles:['prototype']},{agents:admin}]){
    await api('users',{...user,id:'rejected',...bad},admin,400);
  }
  for(const bad of [{agents:[],roles:[]},{revision:0},{roles:['brief']},{agents:null},{agents:['a.b']},
    {id:'bob'},{roles:['prototype']},{role:'operator'},{department:'销售部'},{confirmation:'extra'}])
    await api(scope+'/preview',{...replacement,...bad},admin,400);
  await api(scope+'/preview?replace=1',replacement,admin,400);
  await api(scope,{...replacement},admin,400);
  await api(scope+'/preview',{...replacement,revision:2},admin,409);
  const {confirmation,impact,added,removed}=await preview();
  assert.deepEqual(added,{agents:[],roles:['publish']});
  assert.deepEqual(removed,{agents:[],roles:['brief']});
  assert.deepEqual(impact,{queued:0,running:0,schedules:0});
  for(const token of [operator,viewer,employee,workers.office]){
    const status=token===workers.office?401:403;
    await api(scope+'/preview',replacement,token,status);
    await api(scope,{...replacement,confirmation},token,status);
  }
  for(const id of ['view','ops','chief','admin','unknown'])
    await api('users/'+id+'/scope/preview',replacement,admin,404);
  await api(scope,{...replacement,confirmation},other,409);
  await api(scope,{...replacement,roles:['more'],confirmation},admin,409);
  assert.deepEqual(await commit(),{ok:true,revision:2,impact});
  await api(scope,{...replacement,confirmation},admin,409);
  assert.deepEqual((await self()).user,{...user,...replacement,revision:2});
  const {rows}=await api('audit/history?action='+scope);
  assert.equal(rows.length,1);
  assert.equal(rows[0].actor,'admin');
  assert.match(rows[0].target,/editor.*版本 2/);
  for(const value of [employee,confirmation,'brief','publish'])assert.ok(!JSON.stringify(rows).includes(value));
  await api('users/editor/revoke',{});
  await api(scope+'/preview',replacement,admin,404);
  await api('state',null,employee,401);
});

test('same-name agent and role availability is department-specific without exposing the resolved assignment',async t=>{
  const {api,self,join,claim,post,employee,advance,finish,commit}=await setup(t);
  const targets=async (a,r)=>{
    const s=await self();
    assert.deepEqual(s.employeeTargets,[{agent:'brief',byRole:false,status:a},{agent:'brief',byRole:true,status:r}]);
    assert.deepEqual(s.nodes,[]);
    assert.ok(!JSON.stringify(s).includes('actual-writer'));
    assert.ok(!JSON.stringify(s).includes('unlisted'));
  };
  await join('other','财务部');
  await targets('missing','missing');
  await join('office',user.department);
  await targets('ready','ready');
  const {id}=await post({},employee,'role-dispatch');
  await api('jobs',{...roleJob,byRole:false},employee,409,'role-dispatch');
  await api('jobs',{...roleJob,byRole:1},employee,400);
  for(const patch of [{pin:'office'},{tag:'admin'},{agent:'unlisted'},{byRole:false,agent:'actual-writer'}])
    await api('jobs',{...roleJob,...patch},employee,403);
  assert.equal(await claim('other'),null);
  const job=await claim('office');
  assert.equal(job.agent,'actual-writer');
  assert.equal(job.id,id);
  await targets('ready','busy');
  assert.equal((await api('jobs/'+id)).assignedAgent,'actual-writer');
  assert.deepEqual((await api('jobs?q=actual-writer',null,employee)).jobs,[]);
  await finish(job);
  await targets('ready','ready');
  const detail=await api('jobs/'+id,null,employee);
  assert.equal(detail.output,'交付成功');
  for(const row of [detail,(await self()).jobs[0],(await api('jobs',null,employee)).jobs[0]]){
    assert.equal(row.byRole,true);
    assert.equal(row.agent,'brief');
    assert.equal(row.node,'');
    assert.ok(!Object.hasOwn(row,'assignedAgent'));
  }
  await api('nodes/office/pause',{});
  await targets('offline','offline');
  await api('nodes/office/resume',{});
  await api('nodes/office/agents/actual-writer',{roles:['brief'],paused:true,limit:1});
  await targets('ready','missing');
  advance(21000);
  await targets('offline','missing');
  await commit({agents:[],roles:['brief'],revision:1});
  await api('jobs',{...roleJob,byRole:false},employee,403);
  await post();
});

test('scope changes withdraw only unauthorized queued jobs and pause only affected plans without interrupting a lease',async t=>{
  const {join,post,claim,employee,create,plan,api,advance,preview,commit,finish,pool}=await setup(t);
  const peer=await create({...user,id:'peer'});
  await join('office',user.department);
  const running=await post();
  const leased=await claim('office');
  assert.equal(leased.id,running.id);
  const queued=await post({},employee,'active-receipt');
  const direct=await post({byRole:false});
  const other=await post({},peer);
  const a=await plan(),b=await plan({byRole:false}),last=await plan({limit:1});
  advance(5000);
  const get=id=>api('schedules/'+id,null,employee);
  const before=await get(a.id),final=await get(last.id);
  assert.equal(before.runs[0].status,'queued');
  assert.equal(final.runs[0].status,'queued');
  const check=await preview();
  assert.deepEqual(check.impact,{queued:3,running:1,schedules:1});
  assert.equal((await get(a.id)).status,'active');
  assert.equal(pool.get(queued.id).status,'queued');
  assert.deepEqual((await commit()).impact,check.impact);
  assert.equal(pool.get(queued.id).status,'cancelled');
  for(const scheduled of [await get(a.id),await get(last.id)]){
    assert.equal(scheduled.runs[0].status,'cancelled');
    assert.match(scheduled.runs[0].reason,/权限/);
    assert.equal(pool.sql('SELECT waitingUntil FROM schedule_runs WHERE jobId=?').get(scheduled.runs[0].jobId).waitingUntil,null);
  }
  const held=await get(a.id);
  assert.equal(held.status,'paused');
  assert.equal(held.nextAt,null);
  assert.equal((await get(last.id)).status,final.status);
  assert.equal((await get(b.id)).status,'active');
  assert.equal((await get(b.id)).runs[0].status,'queued');
  assert.equal(pool.get(other.id).status,'queued');
  assert.equal(pool.get(direct.id).status,'queued');
  assert.equal(pool.get(leased.id).status,'running');
  await finish(leased);
  assert.equal(pool.get(leased.id).status,'succeeded');
  await api('jobs',roleJob,employee,403,'active-receipt');
  assert.equal((await api('jobs/receipt',null,employee,200,'active-receipt')).status,'cancelled');
  await api('schedules/'+a.id+'/resume',{revision:held.revision,confirm:true,expectedNextAt:held.slots[0]},employee,403);
  await commit({agents:['brief'],roles:['brief'],revision:2});
  assert.equal((await get(a.id)).status,'paused');
  assert.equal(pool.get(queued.id).status,'cancelled');
});

test('a replacement job with the same counts invalidates the preview, and a failed audit rolls the entire change back',async t=>{
  const {post,plan,api,preview,pool,self,employee}=await setup(t);
  const first=await post(),schedule=await plan();
  const before=await preview();
  await api('jobs/'+first.id+'/cancel',{expectedAttempt:0},employee);
  const next=await post();
  const current=await preview();
  assert.deepEqual(current.impact,before.impact);
  assert.notEqual(current.confirmation,before.confirmation);
  await api(scope,{...replacement,confirmation:before.confirmation},undefined,409);
  pool.db.exec(`CREATE TRIGGER deny_scope_audit BEFORE INSERT ON audits WHEN NEW.action='users/editor/scope'
    BEGIN SELECT RAISE(ABORT,'fixture'); END;`);
  const payload={...replacement,confirmation:current.confirmation};
  await api(scope,payload,undefined,500);
  assert.deepEqual((await self()).user,{...user,revision:1});
  assert.equal(pool.get(next.id).status,'queued');
  assert.equal((await api('schedules/'+schedule.id,null,employee)).status,'active');
  assert.equal((await preview()).confirmation,current.confirmation);
  pool.db.exec('DROP TRIGGER deny_scope_audit');
  assert.deepEqual((await api(scope,payload)).impact,current.impact);
  assert.equal(pool.get(next.id).status,'cancelled');
});

test('an in-flight request cannot use the old scope even if permissions are restored while the body arrives',async t=>{
  const {base,server,employee,commit,self}=await setup(t);
  const arrived=once(server,'request',{signal:AbortSignal.timeout(5000)});
  const req=request(base+'jobs',{method:'POST',headers:{Authorization:'Bearer '+employee,'Content-Type':'application/json'}});
  t.after(()=>req.destroy());
  const response=once(req,'response',{signal:AbortSignal.timeout(5000)});
  const body=JSON.stringify(roleJob);
  req.write(body.slice(0,-1));
  await arrived;
  await commit();
  await commit({agents:['brief'],roles:['brief'],revision:2});
  req.end('}');
  const [res]=await response;
  res.resume();
  assert.equal(res.statusCode,409);
  assert.deepEqual((await self()).jobs,[]);
});
