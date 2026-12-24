import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {master} from '../lib/access.mjs';
import {employeeScope} from '../lib/employee-scopes.mjs';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const add={action:'add',version:0,name:'周报',source:'starter:report',agent:'brief',byRole:true};
async function fixture(t){
  const admin=key(),department='设计部',agents=['brief'],roles=['brief'];
  const {server,pool:p,jobInputs,schedules}=createPoolServer({file:':memory:',workers:{mini:key()},admin,recoveryEnv:{},accountingEnv:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const issue=id=>p.access.issue({id,department,role:'employee',agents,roles},master).token;
  const token=issue('editor'),other=issue('peer'),user=p.access.identity('editor');
  async function api(path,body={},expected=200,auth=token,request=randomUUID()){
    const get=path==='workbench/view'&&!Object.keys(body).length;
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      method:get?'GET':'POST',body:get?undefined:JSON.stringify(body),headers:{authorization:'Bearer '+auth,'Content-Type':'application/json','Idempotency-Key':request}});
    const result=await res.json();
    assert.equal(res.status,expected,path+' '+(result.error||''));
    return result;
  }
  const desk=(path,...args)=>api('workbench/'+path,...args);
  const view=(auth=token)=>desk('view',{},200,auth);
  return {admin,p,jobInputs,schedules,user,api,desk,view,token,other};
}

test('workbench scopes quick launches to employee and role, excludes arbitrary prompt and routing fields',async t=>{
  const {view,desk,admin,other,token}=await fixture(t);
  await desk('view',{},403,admin);
  await desk('view?x=1',{},400);
  await desk('view',{user:'peer'},405);
  await desk('save',{...add,pin:'mini'},400);
  await desk('save',{...add,name:token},400);
  await desk('save',{...add,agent:'admin'},409);
  await desk('prepare',{...add,prompt:'inject'},400);
  const request=randomUUID();
  assert.equal((await desk('save',add,200,token,request)).version,1);
  assert.equal((await desk('save',add,200,token,request)).duplicate,true);
  await desk('save',{...add,byRole:false},409,token,request);
  await desk('save',{...add,byRole:false},409);
  const {shortcuts:[{id}]}=await view();
  assert.deepEqual((await view(other)).shortcuts,[]);
  await desk('prepare',{id,version:0},409,other);
  const form=await desk('prepare',{id,version:1});
  assert.equal(form.byRole,true);
  assert.match(form.prompt,/周报/);
  assert.deepEqual((await view()).activity.active,[]);
});

test('removed template disables shortcuts, editing and ordering do not overwrite concurrent changes',async t=>{
  const {desk,api,view,other}=await fixture(t);
  const {id}=await api('templates',{name:'个人材料',prompt:'这是一份私人指令'},201);
  const source='template:'+id;
  await desk('save',{...add,source},409,other);
  await desk('save',{...add,source});
  const a=await view(),shortcut=a.shortcuts[0].id;
  assert.ok(!JSON.stringify(a).includes('私人指令'));
  assert.equal((await desk('prepare',{id:shortcut,version:1})).prompt,'这是一份私人指令');
  await api('templates/'+id+'/delete');
  assert.match((await view()).shortcuts[0].reason,/已删除/);
  await desk('prepare',{id:shortcut,version:1},409);
  await desk('save',{...add,action:'edit',version:1,id:shortcut,byRole:false});
  await desk('save',{...add,name:'另一个',version:2});
  await desk('save',{action:'down',id:shortcut,version:3});
  assert.deepEqual((await view()).shortcuts.map(x=>x.byRole),[true,false]);
  await desk('save',{action:'up',id:shortcut,version:4});
  await desk('save',{action:'remove',id:shortcut,version:4},409);
  await desk('save',{action:'remove',id:shortcut,version:5});
  assert.equal((await view()).shortcuts.length,1);
});

test('workbench never substitutes a direct agent with the same ID for a revoked role',async t=>{
  const {desk,p,user,view}=await fixture(t);
  await desk('save',add);
  const d={agents:user.agents,roles:[],revision:user.revision};
  const {confirmation}=employeeScope(p.access,master,user.id,d,true);
  employeeScope(p.access,master,user.id,{...d,confirmation},false);
  const [row]=(await view()).shortcuts;
  assert.match(row.reason,/授权/);
  await desk('prepare',{id:row.id,version:1},409);
  await desk('prepare',{version:1,source:add.source,byRole:true,agent:'brief'},409);
  const next=await desk('prepare',{version:1,source:add.source,byRole:false,agent:'brief'});
  assert.equal(next.byRole,false);
});

test('only personal activity, next schedule, rooms, stars and draft metadata appear',async t=>{
  const {api,p,schedules,user,jobInputs,view,other}=await fixture(t);
  const task={agent:'brief',byRole:true,prompt:'仅允许单独打开的内容'};
  const submit=title=>jobInputs.submit(user,{...task,title}).id;
  submit('等待');
  for(const status of ['failed','succeeded','review'])p.sql('UPDATE jobs SET status=? WHERE id=?').run(status,submit(status));
  p.sql("UPDATE jobs SET status='succeeded',output='交付结果' WHERE id=?").run(submit('完整交付'));
  const plan={...task,name:'早间回顾',days:[1,2,3,4,5],time:'09:00',zone:'UTC',limit:5};
  const expectedNextAt=schedules.preview(user,plan).slots[0];
  schedules.create(user,{...plan,confirm:true,expectedNextAt},randomUUID());
  jobInputs.drafts.save(user,randomUUID(),{...task,title:'草稿',revision:0,missing:0,knowledge:[]});
  const {room}=await api('chat/create',{title:'新会话',members:['agent:brief']});
  await api('chat/star',{target:'role:brief',star:true});
  const mine=await view(),theirs=await view(other);
  assert.doesNotMatch(JSON.stringify(mine),/仅允许单独打开的内容|prompt|requestKey|node|fingerprint/);
  assert.equal(mine.drafts[0].title,'草稿');
  assert.equal(mine.rooms[0].id,room);
  assert.deepEqual(mine.stars,['role:brief']);
  assert.equal(mine.plans[0].nextAt,expectedNextAt);
  assert.deepEqual(mine.activity.active.map(x=>x.title),['等待']);
  assert.equal(mine.activity.attention.length,3);
  assert.equal(mine.activity.done[0].title,'完整交付');
  for(const k of ['stars','rooms','plans','drafts'])assert.deepEqual(theirs[k],[]);
  assert.deepEqual(theirs.activity,{active:[],attention:[],done:[]});
});
