import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {once} from 'node:events';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {offboardingPreview} from '../lib/offboarding.mjs';
import {quarantine} from '../lib/snapshot.mjs';

const token=()=>randomBytes(32).toString('base64url');
const base={name:'任务提醒',kind:'job.succeeded',source:'',threshold:0,hold:0,calendar:null,limit:10,cooldown:0,
  version:'',body:'{{time}} · {{subject}} · {{event}} · {{value}}'};
const calendar={zone:'UTC',days:[1,2,3,4,5,6,7],time:'09:00'};
function lab(t,{file=':memory:',admin=token(),worker=token(),noticeTransport,clock=Date.UTC(2027,0,4,8,59)}={}){
  let now=clock;
  const {server,pool:p,jobInputs,fleet}=createPoolServer({file,admin,noticeTransport,workers:{mini:worker},clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  t.after(()=>{if(p.db.isOpen)server.close();});
  const beat=(cpu=10,memory=32)=>p.transaction(()=>fleet.heartbeat({id:'mini',instance:'x',slots:3,cpu,memory,
    agents:['main'],tags:[],mock:false,running:[],machine:{fingerprint:'a'.repeat(64),hostname:'mini',managed:true,gateway:true,
      ready:true,agents:[{id:'main',name:'调研'}],checkedAt:now,skills:[]}}));
  beat();
  const api=(op,d={},u=master,key=randomUUID())=>p.automation.handle(u,op,d,key);
  const prepare=(changes={},u=master,id='',revision=0)=>{
    const spec={id,revision,config:{...base,...changes}};
    const {confirmation}=api('preview',spec,u);
    return {...spec,enable:true,confirmation};
  };
  const add=(changes={},u=master)=>api('save',prepare(changes,u),u).id;
  const flow=(name,type='notify',u=master,more={})=>p.studio.handle(u,'save',{name,nodes:[
    {id:'n1',type,name:'节点',from:[],x:70,y:110,...more}]},randomUUID());
  const msg=(op='list',d={},u=master,key=randomUUID())=>p.messages.handle(u,op,d,key);
  const remind=(title,ms=60000,u=master)=>msg('remind',{title,at:now+ms},u);
  const op=id=>{p.access.issue({id,role:'operator'},master);return p.access.identity(id);};
  return {server,p,fleet,admin,worker,jobInputs,beat,api,add,flow,msg,op,remind,advance:ms=>now+=ms};
}
const refs=(...items)=>({items:items.map(({item,revision})=>({item,revision}))});
import {changeFollows,followList} from '../lib/follows.mjs';

test('personal scope, future, stale batch rollback, search, attendance and finish',t=>{
  const {p,msg,op,remind,advance}=lab(t),user=op('ops');
  const k=randomUUID(),d={title:'核对交接',at:p.clock()+5000};
  const row=msg('remind',d,master,k);
  assert.deepEqual(msg('remind',d,master,k),row);
  assert.throws(()=>msg('remind',{...d,title:'重复'},master,k),/请求号/);
  for(const patch of [{at:p.clock()},{title:''},{title:'密码=abc'},{title:'x\nx'},{at:d.at+366*86400000}])
    assert.throws(()=>msg('remind',{...d,...patch}));
  remind('个人备忘',1000,user);
  remind('核对回执',12000);
  assert.equal(msg().summary.future,2);
  assert.equal(msg('list',{tab:'future'},user).items.length,1);
  const pending=msg('list',{tab:'future'}).items[0];
  assert.throws(()=>msg('seen',refs(pending)));
  advance(13000);
  const [a,b]=msg().items;
  assert.throws(()=>msg('seen',refs(a,pending)),/变化/);
  assert.throws(()=>msg('seen',refs(a,b),user),/变化/);
  assert.equal(msg('list',{q:'交接'}).count,1);
  assert.equal(msg().summary.unread,2);
  msg('seen',refs(a,b));
  assert.equal(msg().summary.unread,0);assert.equal(msg().summary.action,2);
  msg('later',{...refs(msg().items[0]),at:p.clock()+3000});
  assert.equal(msg().summary.future,1);
  advance(4000);
  assert.equal(msg().summary.unread,1);
  msg('finish',refs(msg().items[0]));
  assert.equal(msg().count,1);
  assert.equal(offboardingPreview(p,user.id).impact.reminders,1);
  p.access.revoke(user.id,master);
  assert.throws(()=>msg('list',{},user));
  assert.equal(p.sql('SELECT count(*) n FROM personal_reminders WHERE owner=?').get(user.id).n,0);
});

test('real follows and automation update both unread projections, delayed items wake on newer source revisions',t=>{
  const {msg,p,add,api,jobInputs,advance,op}=lab(t),user=op('ops');
  const rule=add();
  const {id}=jobInputs.submit(master,{agent:'main',prompt:'个人任务原文'});
  changeFollows(p,master,{action:'follow',id});
  const j=p.claim('mini').job;
  const first=msg().items[0];
  assert.equal(first.type,'follow');assert.equal(first.seen,false);
  msg('later',{...refs(first),at:p.clock()+60000});
  assert.equal(followList(p,master).unread,0);assert.equal(msg().summary.future,1);
  advance(1000);
  p.finish({id:'mini',jobId:id,lease:j.lease,ok:true,output:'个人任务结果'});
  p.automation.tick();
  const result=msg();
  assert.equal(result.summary.future,0);
  assert.equal(result.summary.unread,2);
  assert.doesNotMatch(JSON.stringify(result),/个人任务/);
  assert.equal(msg('list',{},user).count,0);
  const item=result.items.find(x=>x.type==='automation');
  assert.equal(item.route.id,rule);
  msg('seen',refs(...result.items));
  assert.equal(followList(p,master).unread,0);
  assert.equal(api('history',{id:rule}).items[0].seen,1);
  msg('later',{...refs(msg().items[0]),at:p.clock()+1000});
  msg('wake',refs(msg('list',{tab:'future'}).items[0]));
  assert.equal(msg().summary.unread,1);
  msg('later',{...refs(msg('list',{tab:'unread'}).items[0]),at:p.clock()+1000});
  advance(1000);
  assert.equal(msg().summary.unread,1);
});

test('canvas alerts remain private, marking read never approves or rejects',t=>{
  const {p,msg,flow,op}=lab(t),user=op('operator');
  const run=type=>p.studio.handle(master,'start',{version:flow('流程'+type,type).id,input:'不转发原文',confirmed:true},randomUUID()).id;
  const id=run('approval');run('notify');p.studio.tick();
  const r=msg();
  assert.equal(r.summary.unread,2);assert.equal(r.summary.action,1);
  assert.equal(msg('list',{},user).count,0);
  assert.equal(msg('list',{type:'approval'}).items[0].route.id,id);
  assert.doesNotMatch(JSON.stringify(r),/不转发原文/);
  msg('seen',refs(...r.items));
  assert.equal(p.studio.handle(master,'list',{}).inbox[0].seen,1);
  const row=p.sql('SELECT * FROM studio_runs WHERE id=?').get(id);
  assert.equal(JSON.parse(row.states).n1.status,'approval');
  assert.equal(msg('list',{tab:'action'}).count,1);
  p.studio.handle(master,'approve',{id,step:'n1',revision:row.revision,accept:true},randomUUID());
  assert.equal(msg().summary.action,0);
});

test('opt-in notification channel sends only a fixed kind, deduplicates, rotates binding, quarantines restored push',async t=>{
  const sent=[];
  let binding='a'.repeat(64);
  const {p,msg,remind,advance}=lab(t,{noticeTransport:{binding:()=>binding,publish:async (owner,kind)=>{sent.push([owner,kind]);return 'accepted';}}});
  const ch=()=>msg('channel'),tick=()=>p.messages.tick();
  remind('旧消息',50);advance(100);await tick();
  const revision=ch().revision;
  msg('settings',{choices:['reminder'],revision});
  assert.throws(()=>msg('test',{revision}));
  remind('下次会议',100);remind('提醒事项',500);
  advance(1000);await tick();await tick();
  assert.deepEqual(sent,[['admin','messageDigest']]);
  assert.equal(ch().last.status,'accepted');
  advance(61000);await tick();
  assert.equal(sent.length,1);
  msg('test',{revision:ch().revision});await tick();
  assert.equal(sent[1][1],'messageTest');
  assert.throws(()=>msg('test',{revision:ch().revision}),/等待/);
  binding='b'.repeat(64);
  assert.deepEqual(ch().choices,[]);
  advance(61000);await tick();binding='a'.repeat(64);
  assert.deepEqual(ch().choices,[]);
  msg('settings',{choices:['later'],revision:ch().revision});
  quarantine(p.db);assert.deepEqual(ch().choices,[]);
  assert.equal(msg().count,3);
});

test('HTTP rejects viewer scope and mutation without idempotency; badge contains no reminder body',async t=>{
  const {p,server,admin,remind,advance}=lab(t);
  const issued=p.access.issue({id:'visitor',role:'viewer'},master);
  remind('不要显示内容',100);advance(500);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const call=(path,token=admin,method='POST')=>fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,
    {method,headers:{authorization:'Bearer '+token,'Content-Type':'application/json','X-ClawPool-Messages':'badge'},body:method==='POST'?'{}':undefined});
  assert.equal((await call('messages/list',issued.token)).status,403);
  assert.equal((await call('messages/remind')).status,400);
  assert.equal((await call('messages/list')).status,200);
  const state=await (await call('state',admin,'GET')).json();
  assert.equal(state.messageBadge.unread,1);
  assert.doesNotMatch(JSON.stringify(state.messageBadge),/不要显示内容/);
  server.closeAllConnections();
});
test('employee filter and paging exclude other users and sensitive staff activity',t=>{
  const {p,msg,remind,advance}=lab(t);
  p.access.issue({id:'editor',department:'编辑部',role:'employee',agents:['main'],roles:[]},master);
  const editor=p.access.identity('editor');
  for(let i=0;i<23;i++)remind('校对 '+i,1000+i,editor);
  remind('管理员任务',500);advance(2000);
  assert.deepEqual(msg('channel',{},editor).options,['reminder','later']);
  assert.equal(msg('list',{q:'管理员'},editor).count,0);
  assert.equal(msg('list',{tab:'unread',page:2},editor).items.length,3);
  const first=msg('list',{},editor);
  msg('seen',refs(...first.items),editor);
  assert.equal(msg('list',{},editor).summary.unread,3);
  assert.equal(msg().summary.unread,1);
  assert.throws(()=>msg('list',{owner:'admin'},editor));
  assert.throws(()=>msg('list',{page:-1},editor));
  assert.throws(()=>msg('settings',{revision:'',choices:['studio']},editor));
});

test('pending operations link to the original batch and disappear on a separate decision',t=>{
  const {p,fleet,op,msg}=lab(t),actor=op('ops'),other=op('other');
  const order=p.transaction(()=>fleet.submit({nodes:['mini'],kind:'gateway.restart'},actor,randomUUID()));
  const approval=msg('list',{type:'approval'}).items[0];
  assert.equal(approval.route.batch,order.batchId);
  assert.equal(approval.route.id,order.ids[0]);
  assert.equal(msg('list',{},other).count,0);
  msg('seen',refs(approval));
  assert.equal(msg('list',{tab:'action'}).count,1);
  assert.equal(p.sql('SELECT status FROM operations WHERE id=?').get(order.ids[0]).status,'pending');
  p.transaction(()=>fleet.decide(order.ids[0],'reject',master));
  assert.equal(msg('list',{tab:'action'}).count,0);
  assert.equal(msg('list',{},actor).items[0].type,'operation');
  assert.throws(()=>msg('later',{...refs(approval),at:p.clock()+500}),/变化/);
});
