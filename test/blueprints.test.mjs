import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {snapshot,recover} from '../lib/snapshot.mjs';

const token=()=>randomBytes(32).toString('hex');
const draft={name:'简报岗',roles:['brief','daily'],limit:2,skills:['report.export']};
const policy={paused:false,limit:1,roles:['writer']};
const selected=rows=>({targets:rows.map(({node,agent,version})=>({node,agent,version}))});
const direct=(node,agent)=>t=>t.node===node && t.agent===agent;
const skill={name:'report.export',enabled:true,eligible:true};
const asAgent=id=>({id,skills:[skill]});
async function setup(t,{file=':memory:',count=2,seed=true}={}){
  const ids=Array.from({length:count},(_,i)=>'mini-'+(i+1));
  const admin=token(),workers=Object.fromEntries(ids.map(id=>[id,token()]));
  let now=1781680000000;
  const {pool,server,fleet}=createPoolServer({workers,file,admin,clock:()=>now,recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(r=>server.close(r)));
  const api=async(path,body,status=200,actor=admin)=>{
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      headers:{authorization:'Bearer '+actor,'content-type':'application/json'},
      method:body?'POST':'GET',body:JSON.stringify(body),signal:AbortSignal.timeout(5000)
    });
    const result=await res.json();
    assert.equal(res.status,status,path+' '+(result.error||''));
    return result;
  };
  const member=role=>pool.access.issue({id:'test-'+role,role,department:'ops',agents:['main']},master).token;
  function beat(id,agents=['main','research'].map(asAgent),reported=agents.map(x=>x.id),extra={}){
    return fleet.heartbeat({id,instance:'test',agents:reported,slots:6,tags:[],running:[],mock:false,cpu:8,memory:30,
      machine:{fingerprint:(ids.indexOf(id)+1).toString(16).padStart(64,'0'),checkedAt:now,
        ready:true,gateway:true,managed:true,agents,skills:[skill],...extra}});
  }
  if(seed)for(const id of ids)beat(id);
  const create=async cfg=>'blueprints/'+(await api('blueprints',cfg||draft,201)).id;
  const current=(id,a='main')=>pool.nodes().find(n=>n.id===id).machine.agents.find(x=>x.id===a).policy;
  const view=async path=>(await api(path)).targets;
  const summary=async()=>(await api('state')).blueprintSummary;
  const changes=async()=>(await api('blueprints')).changes;
  return {pool,fleet,api,member,create,ids,current,view,summary,changes,beat,advance:v=>{now+=v;},time:()=>now};
}
test('blueprints are staff-visible, admin-managed and contain only declarative, unique fields',async t=>{
  const {api,member,create,view}=await setup(t);
  const path=await create(),operator=member('operator'),all=selected(await view(path));
  await api('blueprints',undefined,401,token());
  for(const role of ['viewer','employee','operator']){
    const key=role==='operator'?operator:member(role),staff=role==='operator';
    await api('blueprints',undefined,staff?200:403,key);
    await api(path,undefined,staff?200:403,key);
    assert.equal(!!(await api('state',undefined,200,key)).blueprintSummary,staff);
    await api('blueprints',draft,403,key);
    for(const action of ['apply','undo','delete','detach'])await api(path+'/'+action,all,403,key);
  }
  const publicData=JSON.stringify(await api(path,undefined,200,operator));
  for(const key of ['fingerprint','workspace','token','remoteId','context','epoch','secret','password','instance'])assert.ok(!publicData.includes('"'+key+'"'));
  for(const bad of [{name:''},{name:'   '},{name:'a\n'},{name:'x'.repeat(41)},{roles:['constructor']},{skills:['a..b']},
    {roles:['bad id']},{roles:['a','a']},{skills:['x','x']},{limit:'2'},{limit:0},{limit:65},{paused:false},{agent:'main'},
    {roles:Array.from({length:33},(_,i)=>'a'+i)}])await api('blueprints',{...draft,...bad},400);
  await api('blueprints',{...draft,name:' 简报岗 '},409);
  await api('blueprints',{...draft,name:'RÉSUMÉ'},201);
  await api('blueprints',{...draft,name:'ＲÉSUMÉ'},409);
  for(const bad of [[],[...all.targets,all.targets[0]],[null],[{}],[{...all.targets[0],paused:true}],[{...all.targets[0],version:'missing'}]])
    await api(path+'/apply',{targets:bad},400);
  const second=await create({...draft,name:'独立研究岗',roles:[],skills:[],limit:null});
  await api(second+'/delete',{});
  await api(second,undefined,404);
});
test('a batch updates distinct agents on one Mac and across Macs, keeps pauses, preserves live jobs and supports rollback',async t=>{
  const {pool,fleet,api,create,ids:[a,b],view,summary,current,changes}=await setup(t);
  const path=await create();
  fleet.agentSettings(a,'main',policy,'admin');
  fleet.agentSettings(b,'main',{...policy,paused:true},'admin');
  pool.action(b,'pause');
  const running=pool.create({agent:'main',pin:a,prompt:'live'}).id;
  assert.equal(pool.claim(a).job.id,running);
  const first=(await view(path)).filter(t=>t.node===a||t.agent==='main');
  assert.ok(first.every(t=>!t.blocked.length&&t.differences.length));
  assert.equal(first.at(-1).notes.length,2);
  const {changed,unchanged,changeId}=await api(path+'/apply',selected(first));
  assert.equal(changed,3);
  assert.equal(unchanged,0);
  assert.equal(current(b).paused,true);
  assert.deepEqual(current(b,'research').roles,[]);
  assert.ok(pool.nodes().find(n=>n.id===b).paused);
  assert.equal(pool.get(running).status,'running');
  assert.deepEqual(await summary(),{assigned:3,drift:0,unavailable:0});
  const record=(await changes())[0];
  assert.equal(record.id,changeId);
  assert.equal(record.canUndo,true);
  assert.deepEqual(record.targets[0],{node:a,agent:'main',roles:policy.roles,limit:1,assigned:false});
  await api(path+'/apply',selected(first),409);
  const again=await api(path+'/apply',selected((await view(path)).filter(t=>t.assigned)));
  assert.deepEqual(again,{changed:0,unchanged:3,changeId:null});
  assert.equal((await api('audit')).filter(r=>r.action.endsWith(changeId+'/apply')).length,3);
  assert.equal((await changes()).length,1);
  await api(path+'/delete',{},409);
  const submit=()=>pool.create({agent:'brief',pin:a,byRole:true,skill:'report.export',prompt:'new'}).id;
  const queued=submit();
  const lease=pool.claim(a).job;
  assert.equal(lease.agent,'research');
  assert.equal(lease.id,queued);
  assert.equal(lease.skill,'report.export');
  assert.deepEqual(await api(path+'/undo',{changeId}),{changed:3});
  assert.deepEqual(current(a),policy);
  assert.deepEqual(current(b),{...policy,paused:true});
  assert.equal(pool.get(queued).status,'running');
  submit();
  assert.equal(pool.claim(a).job,null);
  assert.deepEqual(await summary(),{assigned:0,drift:0,unavailable:0});
  await api(path+'/undo',{changeId},409);
  assert.equal((await api('audit')).filter(r=>r.action.endsWith(changeId+'/undo')).length,3);
});
test('unverified or missing agent skills cannot be inferred from global skills or other agents, and drift is visible',async t=>{
  const {pool,api,create,ids:[a,b],view,beat,summary}=await setup(t);
  const path=await create();
  await api(path+'/apply',selected(await view(path)));
  for(const skills of [undefined,[],[{...skill,eligible:false}],[{...skill,enabled:false}],[{name:skill.name,enabled:true}]]){
    beat(b,[asAgent('main'),{id:'research',skills}]);
    const targets=await view(path);
    const item=targets.find(direct(b,'research'));
    assert.deepEqual(await summary(),{assigned:4,drift:1,unavailable:1});
    assert.match(item.blocked.join(' '),/技能/);
    assert.match(pool.metrics(),/clawpool_blueprint_agents\{state="drift"\} 1/);
    await api(path+'/apply',selected(targets),409);
    assert.ok(!targets.find(direct(a,'research')).blocked.length);
  }
  beat(b);
  assert.deepEqual(await summary(),{assigned:4,drift:0,unavailable:0});
  assert.ok(!pool.metrics().includes('report.export'));
  beat(b,[asAgent('main')]);
  const missing=(await view(path)).find(direct(b,'research'));
  assert.equal(missing.missing,true);
  await api(path+'/detach',selected([missing]));
  assert.equal((await view(path)).length,3);
  assert.equal((await summary()).assigned,3);
});

test('previews recheck Worker scopes, group and device restrictions, freshness, maintenance and target identity',async t=>{
  const {pool,fleet,api,create,ids:[a,b],view,summary,beat,time,advance}=await setup(t);
  const path=await create();
  const original=await view(path);
  fleet.settings(b,{group:'Sales',department:'ops'});
  await api(path+'/apply',selected(original),409);
  const deny=async reason=>{
    const targets=await view(path);
    assert.match(targets.find(direct(b,'research')).blocked.join(' '),reason);
    await api(path+'/apply',selected(targets),409);
    assert.deepEqual(await summary(),{assigned:0,drift:0,unavailable:0});
  };
  beat(b,[asAgent('main'),asAgent('research')],['main']);
  await deny(/Worker/);
  beat(b);
  fleet.policy({name:'Sales',allowedAgents:['main']},'admin');
  await deny(/策略/);
  fleet.policy({name:'Sales'},'admin');
  fleet.policy({name:'*',allowedAgents:['main']},'admin');
  await deny(/策略/);
  fleet.policy({name:'*'},'admin');
  fleet.settings(b,{allowedAgents:['main']});
  await deny(/策略/);
  fleet.settings(b,{});
  const {ids:[operation]}=fleet.submit({nodes:[b],kind:'probe'},master);
  await deny(/维护/);
  fleet.decide(operation,'cancel',master);
  beat(b,undefined,undefined,{checkedAt:time()-90000});
  await deny(/过期/);
  beat(b,undefined,undefined,{gateway:false});
  await deny(/未就绪/);
  beat(b);
  advance(21_000);
  beat(a);
  await deny(/离线/);
  beat(b);
  const agents=await view(path);
  const forged=selected(agents);
  forged.targets[0].version=forged.targets[1].version;
  await api(path+'/apply',forged,409);
  assert.equal(pool.sql('SELECT count(*) n FROM agent_policies').get().n,0);
});
test('a stale batch cannot overwrite concurrent edits, and repairing drift can be undone without losing earlier membership',async t=>{
  const {api,create,view,current,summary,changes,ids:[a,b]}=await setup(t);
  const path=await create(),previous=await view(path);
  const {changeId}=await api(path+'/apply',selected(previous));
  const refreshed=await view(path);
  await api('nodes/'+a+'/agents/main',policy);
  assert.equal((await changes())[0].canUndo,false);
  assert.equal((await summary()).drift,1);
  await api(path+'/apply',selected(refreshed),409);
  await api(path+'/undo',{changeId},409);
  assert.deepEqual(current(a),policy);
  assert.deepEqual(current(b).roles,draft.roles);
  const repair=await api(path+'/apply',selected(await view(path)));
  assert.equal(repair.changed,1);
  assert.equal(repair.unchanged,3);
  assert.equal((await summary()).drift,0);
  assert.ok((await changes())[0].targets[0].assigned);
  await api(path+'/undo',{changeId:repair.changeId});
  assert.deepEqual(current(a),policy);
  assert.deepEqual(await summary(),{assigned:4,drift:1,unavailable:0});
  await api('nodes/'+a+'/agents/main',{...policy,limit:draft.limit,roles:draft.roles});
  assert.equal((await summary()).drift,0);
  await api(path+'/undo',{changeId},409);
  assert.ok(!(await changes()).some(c=>c.canUndo));
});
test('switching plans requires explicit detach and stale versions cannot restore or replace assignments',async t=>{
  const {api,create,view,current,changes,ids:[a]}=await setup(t);
  const one=await create(),two=await create({...draft,name:'文案',roles:['articles']});
  const target=async p=>selected([(await view(p))[0]]);
  const old=await target(two);
  const first=await api(one+'/apply',await target(one));
  await api(two+'/apply',old,409);
  const bound=(await view(two))[0];
  assert.equal(bound.boundName,draft.name);
  assert.match(bound.blocked.join(' '),/其他岗位方案/);
  await api(two+'/apply',selected([bound]),409);
  await api(two+'/detach',selected([bound]),409);
  const detached=await target(one);
  await api(one+'/detach',detached);
  assert.deepEqual(current(a).roles,draft.roles);
  await api(one+'/undo',{changeId:first.changeId},409);
  await api(one+'/detach',detached,409);
  assert.equal((await changes())[0].canUndo,false);
  await api(two+'/apply',await target(two));
  assert.deepEqual(current(a).roles,['articles']);
  await api(one+'/delete',{});
  assert.deepEqual(current(a).roles,['articles']);
});
test('a write error late in a rollout rolls back policies, epochs, membership, history and audit together',async t=>{
  const {api,create,view,summary,pool,changes,ids:[,b]}=await setup(t);
  const path=await create(),batch=selected(await view(path));
  const log=pool.access.audit.bind(pool.access);
  pool.access.audit=(user,verb,target)=>{
    if(target.startsWith(b+'/'))throw Object.assign(Error('模拟写入失败'),{status:409});
    return log(user,verb,target);
  };
  await api(path+'/apply',batch,409);
  assert.equal((await changes()).length,0);
  assert.equal((await api('audit')).length,1);
  assert.equal((await summary()).assigned,0);
  assert.equal(pool.sql('SELECT count(*) n FROM agent_policies').get().n,0);
  assert.deepEqual(selected(await view(path)),batch);
  pool.access.audit=log;
  assert.equal((await api(path+'/apply',batch)).changed,4);
});
test('fifty agents may be configured together and each change is audited without exposing inventory metadata',async t=>{
  const {api,create,view,summary}=await setup(t,{count:26});
  const path=await create(),targets=await view(path);
  await api(path+'/apply',selected(targets),400);
  const first=selected(targets.slice(0,50));
  assert.equal((await api(path+'/apply',first)).changed,50);
  assert.equal((await summary()).assigned,50);
  const audit=(await api('audit')).filter(a=>a.action.endsWith('/apply'));
  assert.equal(audit.length,50);
  assert.equal(new Set(audit.map(a=>a.target)).size,50);
  assert.ok(!JSON.stringify(audit).includes('report.export'));
  for(let i=1;i<50;i++)await create({...draft,name:'方案 '+i});
  await api('blueprints',{...draft,name:'方案 51'},409);
});
test('encrypted recovery preserves the plan library but retires old batch undo and does not reinstate agent grants',async t=>{
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(root,'blueprints-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  const before=await setup(t,{file:join(dir,'source.db')});
  const path=await before.create();
  const {changeId}=await before.api(path+'/apply',selected(await before.view(path)));
  const config={SNAPSHOT_DIR:join(dir,'archives'),SNAPSHOT_KEY:token()};
  const archive=await snapshot(before.pool.db,config);
  const {output}=await recover(archive,join(dir,'recovered'),config);
  const after=await setup(t,{file:output,seed:false});
  assert.equal((await after.api('blueprints')).plans[0].name,draft.name);
  assert.match((await after.changes())[0].reason,/灾备/);
  assert.equal((await after.summary()).assigned,0);
  for(const id of after.ids)after.beat(id);
  await after.api(path+'/undo',{changeId},409);
  assert.ok(after.pool.nodes().every(n=>n.paused&&n.machine.agents.every(a=>!a.policy.roles.length)));
  assert.equal(after.pool.sql('PRAGMA integrity_check').get().integrity_check,'ok');
});

test('a missing then rediscovered agent invalidates earlier previews and rollbacks, even without a policy row',async t=>{
  const {api,create,ids:[a],view,beat,changes}=await setup(t);
  const path=await create({...draft,roles:[],limit:null});
  const first=selected([(await view(path)).find(direct(a,'research'))]);
  beat(a,[asAgent('main')]);beat(a);
  await api(path+'/apply',first,409);
  const fresh=selected([(await view(path)).find(direct(a,'research'))]);
  const {changeId}=await api(path+'/apply',fresh);
  beat(a,[asAgent('main')]);beat(a);
  assert.equal((await changes())[0].canUndo,false);
  await api(path+'/undo',{changeId},409);
});
test('stale previews stay invalid after assignment-only changes that return to identical settings',async t=>{
  const {api,create,view}=await setup(t);
  const a=await create({...draft,roles:[],limit:null}),b=await create({...draft,name:'文稿岗'});
  for(const action of ['undo','detach']){
    const preview=selected(await view(b));
    const {changeId}=await api(a+'/apply',selected(await view(a)));
    await api(a+'/'+action,action==='undo'?{changeId}:selected(await view(a)));
    await api(b+'/apply',preview,409);
    assert.ok((await view(b)).every(t=>!t.assigned&&!t.boundName));
  }
});
test('a confirmed agent removal invalidates default-policy previews even if the node still reports the old roster',async t=>{
  const {api,create,ids:[a],view,beat,fleet}=await setup(t);
  const path=await create(),first=selected([(await view(path)).find(direct(a,'research'))]);
  const {ids:[id]}=fleet.submit({nodes:[a],kind:'agent.remove',args:{agent:'research'}},master);
  assert.equal(beat(a).command.id,id);
  const reply=fleet.heartbeat({id:a,instance:'test',agents:['main','research'],slots:6,tags:[],running:[],mock:false,cpu:5,memory:12,
    machine:{fingerprint:'1'.padStart(64,'0'),checkedAt:1781680000000,ready:true,gateway:true,managed:true,
      agents:['main','research'].map(asAgent),skills:[]},receipt:{id,ok:true,message:'fixture'}});
  assert.equal(reply.ack,id);
  await api(path+'/apply',first,409);
});
