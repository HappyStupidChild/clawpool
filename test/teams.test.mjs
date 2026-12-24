import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
const token=()=>randomBytes(32).toString('base64url');
async function setup(t){
  const admin=token(),workers={a:token(),b:token(),c:token()};
  const {pool,server,fleet}=createPoolServer({file:':memory:',admin,workers,accountingEnv:{},recoveryEnv:{}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(ok=>server.close(ok)));
  const operator=pool.access.issue({id:'planner',role:'operator'},master).token;
  const api=async(op,d={},status=200,user=admin,request=randomUUID())=>{
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+(op.includes('/')?op:'teams/'+op),{
      headers:{'content-type':'application/json',authorization:'Bearer '+user,'idempotency-key':request},body:JSON.stringify(d),method:'POST'});
    const result=await res.json();
    assert.equal(res.status,status,op+' '+result.error);return result;
  };
  const beat=(id,fingerprint=id.repeat(64))=>pool.transaction(()=>fleet.heartbeat({
    id,instance:'qa',mock:false,cpu:5,memory:10,slots:2,agents:['main'],tags:[],running:[],
    machine:{fingerprint,hostname:id,agents:[{id:'main'}],ready:true,checkedAt:Date.now(),skills:[],gateway:true,managed:true}}));
  for(const id in workers)beat(id);
  const list=await api('list');
  const members=list.roster.sort((a,b)=>a.key.localeCompare(b.key)).map(({key,identity},i)=>({key,identity,role:['经理','竞品','受众'][i],supervisor:i?'a/main':''}));
  const team={name:'研究组',archived:false,memory:'事实与建议分开',members};
  const save=async()=>{await api('save',team);return (await api('list')).teams[0];};
  const space=(await api('drive/project',{name:'市场研究',grants:[]})).id;
  const start=async(options={})=>{
    const {id:team,revision}=await save();
    return api('start',{team,revision,name:'产品分析',mode:'parallel',space,goal:'比较产品',memory:'提供依据',files:[],...options});
  };
  const take=async id=>(await api('worker/claim',{id,instance:'qa'},200,workers[id])).job;
  const done=async(id,job,output)=>{
    await api('worker/finish',{id,instance:'qa',lease:job.lease,jobId:job.id,ok:true,output},200,workers[id]);
    pool.workflows.tick();
  };
  return {api,pool,team,save,start,take,done,space,operator,beat,admin};
}
const ref=({id,flow,revision})=>({id,flow,revision});
test('lead plans, same-name agents work concurrently, delegation requires review, accepted delivery is versioned',async t=>{
  const {api,pool,start,take,done,space,operator,admin}=await setup(t);
  const {version}=await api('drive/upload',{space,name:'资料.txt',data:Buffer.from('市场数据').toString('base64')});
  const {id}=await start({files:[version]});
  await api('detail',{id},404,operator);
  const plan=await take('a');
  assert.match(plan.prompt,/市场数据/);assert.match(plan.prompt,/事实与建议分开/);
  assert(!(await take('b')));
  await done('a',plan,'计划一');
  const left=await take('b'),right=await take('c');
  assert.match(left.prompt,/计划一/);assert.match(right.prompt,/计划一/);
  await done('b',left,'竞争现状\n@委派 c/main 补充样本\n@委派 other/main 禁止');
  assert(!(await take('a')));
  await done('c',right,'人群细分');
  const merge=await take('a');
  assert.match(merge.prompt,/竞争现状/);assert.match(merge.prompt,/人群细分/);
  await done('a',merge,'待改进的版本');
  const review=await api('detail',{id});
  assert.equal(review.status,'inspect');
  assert.deepEqual(review.runs[0].steps[1].offers,[{to:'c/main',note:'补充样本'}]);
  assert.equal(pool.sql("SELECT count(*) n FROM jobs").get().n,4);
  await api('memory',{...ref(review),memory:'请关注复购'});
  await api('rerun',ref(review),409);
  const changed=await api('detail',{id});
  const extra={...ref(changed),source:left.id,to:'c/main',note:'核对样本'};
  await api('delegate',{...extra,to:'other/main'},409);
  const request=randomUUID();
  await api('delegate',extra,200,admin,request);
  assert((await api('delegate',extra,200,admin,request)).duplicate);
  const more=await take('c');assert.match(more.prompt,/请关注复购/);assert.match(more.prompt,/竞争现状/);
  await done('c',more,'补充的样本');
  const improved=await take('a');assert.match(improved.prompt,/补充的样本/);assert.match(improved.prompt,/待改进的版本/);
  await done('a',improved,'最终报告');
  const current=await api('detail',{id});
  const {delivery}=await api('accept',{...ref(current),publish:true,note:'同意交付'});
  assert.equal(Buffer.from(pool.drive.version(master,delivery,true).data,'base64').toString(),'最终报告');
  assert.equal((await api('detail',{id})).status,'accepted');
  await api('rerun',ref(current),409);
  assert.equal(pool.sql("SELECT count(*) n FROM grants WHERE owner='user:admin'").get().n,6);
});
test('reject cycles, stale members and repeated IDs, preserve dependencies in serial mode and on return',async t=>{
  const {api,team,start,take,done}=await setup(t);
  const bad=structuredClone(team);bad.members[1].supervisor='c/main';bad.members[2].supervisor='b/main';
  await api('save',bad,400);
  await api('save',{...team,members:[...team.members,team.members[0]]},400);
  const old=structuredClone(team);old.members[1].identity='stale';await api('save',old,409);
  const {id}=await start({mode:'serial'});
  await done('a',await take('a'),'计划');
  assert(!(await take('c')));
  await done('b',await take('b'),'第一份');
  const second=await take('c');assert.match(second.prompt,/第一份/);
  await done('c',second,'第二份');
  const last=await take('a');await done('a',last,'要修改');
  await api('return',{...ref(await api('detail',{id})),source:last.id,to:'b/main',note:'按原文重做'});
  const redo=await take('b');assert.match(redo.prompt,/按原文重做/);assert.match(redo.prompt,/要修改/);
  await done('b',redo,'修改稿');await done('a',await take('a'),'新稿');
  await api('rerun',ref(await api('detail',{id})));
  assert.match((await take('a')).prompt,/拆解项目/);
});
test('changed device binding cancels a pending branch before project context is delivered',async t=>{
  const {start,take,done,beat,pool}=await setup(t);
  await start();await done('a',await take('a'),'原计划');
  assert.throws(()=>beat('b','f'.repeat(64)),/指纹/);
  pool.sql("UPDATE inventory SET department='new-dept' WHERE node='b'").run();
  assert(!(await take('b')));
  assert.equal(pool.sql("SELECT count(*) n FROM jobs WHERE pin='b' AND status='cancelled'").get().n,1);
});

test('project file scope and editor permissions are checked again at claim',async t=>{
  const {api,save,space,operator,pool,take}=await setup(t);
  await api('drive/project',{id:space,name:'共享项目',revision:1,grants:[{id:'planner',department:null,role:'edit'}]});
  const {id:parent}=await api('drive/mkdir',{space,name:'调研'});
  const {version}=await api('drive/upload',{space,parent,name:'原稿.txt',data:Buffer.from('资料').toString('base64')});
  const {items}=await api('files',{space,q:'原稿'},200,operator);
  assert.equal(items[0].name,'调研 / 原稿.txt');
  const {id:team,revision}=await save();
  await api('start',{team,revision,name:'项目',mode:'parallel',space,goal:'目标',memory:'',files:[version]},200,operator);
  await api('drive/project',{id:space,name:'共享项目',revision:2,grants:[{id:'planner',department:null,role:'read'}]});
  assert(!(await take('a')));
  assert.match(pool.sql("SELECT output FROM jobs WHERE status='cancelled'").get().output,/授权/);
});
