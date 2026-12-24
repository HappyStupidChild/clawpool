import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {executeAssignment} from '../lib/worker.mjs';

const key=()=>randomBytes(32).toString('base64url');
async function lab(t){
  const admin=key(),workers={left:key(),right:key()};
  const {server,pool,fleet}=createPoolServer({file:':memory:',admin,workers,accountingEnv:{},recoveryEnv:{}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const beat=(id,chatProtocol=1)=>pool.transaction(()=>fleet.heartbeat({
    id,instance:'qa',mock:false,cpu:8,memory:15,slots:3,agents:['main'],tags:[],running:[],acceptsAttachments:true,chatProtocol,
    machine:{fingerprint:(id==='left'?'a':'b').repeat(64),hostname:id,agents:[{id:'main',name:id==='left'?'调研':'审校'}],
      checkedAt:Date.now(),skills:[],ready:true,gateway:true,managed:true,
      delegation:{create:false,agents:false,slots:false,models:false,skills:false,upgrades:false,allowedAgents:['main'],
        allowedSkills:[],removable:[],availableModels:[],allowedModels:['provider/chat']}}}));
  beat('left');beat('right');
  const api=async(verb,data={},status=200,token=admin,request=randomUUID())=>{
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+(verb==='files'||verb.includes('/')?verb:'chat/'+verb),{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'Idempotency-Key':request},
      body:JSON.stringify(data)});
    const result=await r.json();assert.equal(r.status,status,verb+' '+JSON.stringify(result).slice(0,240));return result;
  };
  const members=['left/main','right/main'];
  const {room}=await api('create',{members,title:'研究组'});
  const take=async id=>(await api('worker/claim',{id,instance:'qa',chatProtocol:1,acceptsAttachments:true},200,workers[id])).job;
  const answer=(id,job,output)=>api('worker/finish',{id,instance:'qa',lease:job.lease,jobId:job.id,ok:true,output,tools:['read']},200,workers[id]);
  return {admin,api,room,pool,members,take,answer,beat};
}
test('same-name agents, personal history, atomic group send, handoff, model and native session reset',async t=>{
  const {api,room,members,pool,take,answer,admin}=await lab(t);
  const other=pool.access.issue({id:'different',role:'operator'},master).token;
  const viewer=pool.access.issue({id:'observer',role:'viewer'},master).token;
  await api('view',{},403,viewer);
  await api('view',{room},404,other);
  const {roster}=await api('view',{room});
  assert.deepEqual(roster.map(x=>x.key).sort(),members);
  await api('star',{target:members[0],star:true});
  const request=randomUUID();
  const send={room,revision:1,targets:members,text:'第一次调研',model:'provider/chat'};
  await api('send',{...send,model:'other/forbidden'},403);
  const r=await api('send',send,200,admin,request);
  assert.equal((await api('send',send,200,admin,request)).duplicate,true);
  assert.equal(r.jobs.length,2);
  await api('send',{...send,revision:2},409);
  const a=await take('left'),b=await take('right');
  assert.equal(a.id,r.jobs[0]);assert.equal(b.id,r.jobs[1]);
  assert.equal(a.chat.model,'provider/chat');assert.notEqual(a.chat.session,b.chat.session);
  await answer('left',a,'调研结论');await answer('right',b,'复核意见');
  const result=await api('view',{q:'复核意见',room});
  assert.equal(result.rooms.length,1);assert.equal(result.room.turns.length,1);
  assert.deepEqual(result.stars,['left/main']);
  assert.deepEqual(result.room.turns[0].answers[0].tools,['read']);
  assert.deepEqual((await api('view',{},200,other)).rooms,[]);
  await api('send',{room,revision:2,targets:[members[0]],text:'跟进'});
  assert.equal(await take('right'),null);
  const next=await take('left');
  assert.equal(next.chat.session,a.chat.session);
  assert.match(next.prompt,/复核意见/);assert.doesNotMatch(next.prompt,/调研结论/);
  await answer('left',next,'最终报告');
  await api('edit',{room,revision:3,title:'已确认',reset:true,pinned:true,archived:false});
  await api('send',{room,revision:4,targets:[members[0]],text:'新话题'});
  const fresh=await take('left');
  assert.notEqual(fresh.chat.session,a.chat.session);assert.equal(fresh.prompt,'新话题');
  await answer('left',fresh,'新答复');
  const convert={room,revision:5,job:a.id,prompt:'生成简报'};
  const task=await api('convert',{...convert,kind:'task',targets:['left/main']});
  assert.ok(task.job);assert.match((await take('left')).prompt,/调研结论/);
  const flow=await api('convert',{...convert,kind:'flow',targets:members});
  assert.ok(flow.flow);
});
test('old workers use bounded text context and jobs retain attachment authorization',async t=>{
  const {api,room,members,take,answer,beat}=await lab(t);
  beat('left',0);
  const d={room,revision:1,text:'材料',targets:[members[0]]};
  await api('send',{...d,model:'provider/chat'},403);
  const {id}=await api('files',{name:'分析.md',kind:'knowledge',data:Buffer.from('演示资料').toString('base64')},201);
  await api('send',{...d,files:[id]});
  const first=await take('left');
  assert.equal(first.chat,undefined);assert.match(first.prompt,/演示资料/);
  await answer('left',first,'摘要');
  await api('send',{...d,revision:2});
  assert.match((await take('left')).prompt,/摘要/);
});
test('worker rechecks per-turn model grants and session syntax before launch',()=>{
  const m={roster:['main'],snapshot:{ready:true,delegation:{allowedModels:['provider/chat']}}};
  const run=(model,session='e'.repeat(40))=>executeAssignment(m,{agent:'main',chat:{model,session}},()=>true);
  assert.equal(run('provider/chat'),true);
  assert.throws(()=>run('other/chat'));assert.throws(()=>run('','admin:main'));
});

test('employee conversations expose authorized agents and roles only, without device pinning or cross-account lookup',async t=>{
  const {api,pool,room}=await lab(t);
  const employee=pool.access.issue({id:'reader1',role:'employee',department:'sales',agents:['main'],roles:[]},master).token;
  const ask=(verb,d,code=200)=>api(verb,d,code,employee);
  const summary=await ask('view',{});
  assert.equal(summary.roster.length,1);
  assert.equal(summary.roster[0].key,'agent:main');
  assert.equal(summary.roster[0].pin,undefined);
  await ask('view',{room},404);
  await ask('create',{title:'私人',members:['left/main']},403);
  const own=await ask('create',{title:'日常',members:['agent:main']});
  await api('view',own,404);
  const send={...own,targets:['agent:main'],revision:1,text:'统计摘要'};
  const r=await ask('send',send);
  assert.equal(pool.sql('SELECT pin FROM jobs WHERE id=?').get(r.jobs[0]).pin,'');
  assert.equal(pool.sql('SELECT department FROM grants WHERE job=?').get(r.jobs[0]).department,'sales');
  assert.equal(pool.claim('left',[],true,true).job,null);
});
