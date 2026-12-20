// Optional integration test against an operator-supplied server-capable ntfy
// executable. All users, credentials, storage and receivers are temporary.
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {execFileSync,spawn} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {loadNoticeTransport} from '../lib/ntfy.mjs';
import {createPoolServer} from '../lib/http.mjs';

if(process.argv.length!==3)throw Error('用法 node qa/ntfy.mjs /path/to/ntfy');
const binary=resolve(process.argv[2]);
const tmp=join(import.meta.dirname,'../.local/tmp');
mkdirSync(tmp,{recursive:true,mode:0o700});
const dir=mkdtempSync(join(tmp,'ntfy-'));
const env={HOME:dir,TMPDIR:dir,XDG_CACHE_HOME:dir,XDG_CONFIG_HOME:dir,PATH:process.env.PATH};
const key=()=>randomBytes(32).toString('hex');
const cfg=join(dir,'server.yml');
const run=(cmd,...args)=>{
  try{
    return execFileSync(binary,[cmd,'--config',cfg,...args],{cwd:dir,timeout:15000,
      env:cmd==='user'?{...env,NTFY_PASSWORD:key()}:env,stdio:'pipe',encoding:'utf8'});
  }catch{throw Error('无法初始化 ntfy 的 '+cmd+'。需要具备服务端功能的 ntfy 可执行文件。');}
};
function identity(name,topic,access){
  run('user','add',name);
  run('access',name,topic,access);
  const token=run('token','add',name).match(/\btk_[A-Za-z0-9_-]{29}(?![A-Za-z0-9_-])/)?.[0];
  assert.ok(token,'ntfy token add did not return a token');
  return token;
}
let controller,service;
try{
  const probe=createServer();
  probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const host='127.0.0.1:'+probe.address().port,url='http://'+host;
  await new Promise(done=>probe.close(done));
  writeFileSync(cfg,[
    'listen-http: '+JSON.stringify(host),'web-root: disable','auth-default-access: deny-all',
    'auth-file: '+JSON.stringify(join(dir,'users.db')),'cache-duration: 30m',''
  ].join('\n'),{mode:0o600});
  // ntfy creates its authentication database during the first server start.
  service=spawn(binary,['serve','--config',cfg],{cwd:dir,env,stdio:'ignore'});
  await once(service,'spawn');
  let healthy=false;
  for(let i=0;i<100;i++){
    assert.equal(service.exitCode,null,'local ntfy exited during startup');
    const ready=await fetch(url+'/v1/health',{redirect:'error',signal:AbortSignal.timeout(1000)}).catch(()=>null);
    if(ready)await ready.body.cancel();
    if(ready?.ok){healthy=true;break;}
    await delay(75);
  }
  assert.ok(healthy,'local ntfy did not become ready');
  const topic='notice-'+key().slice(0,20);
  const token=identity('dispatcher',topic,'write-only');
  const reader=identity('recipient',topic,'read-only');
  const otherTopic='notice-'+key().slice(0,20);
  const otherReader=identity('colleague',otherTopic,'read-only');
  run('access','dispatcher',otherTopic,'write-only');
  const config=join(dir,'ntfy.json');
  const bindings=[{user:'admin',topic},{user:'colleague',topic:otherTopic}];
  writeFileSync(config,JSON.stringify({url,token,bindings}),{mode:0o600});
  const transport=loadNoticeTransport({CLAWPOOL_NTFY_FILE:config});
  const read=async(target=topic,subscription=reader)=>{
    const res=await fetch(url+'/'+target+'/json?poll=1',{headers:{Authorization:'Bearer '+subscription},
      redirect:'error',signal:AbortSignal.timeout(2500)});
    assert.equal(res.status,200);
    return (await res.text()).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(x=>x.event==='message');
  };
  const admin=key(),prompt='仅保留在任务中的模拟指令';
  const node='isolated-node',monitored=['mini-qa1','mini-qa2'];
  let now=Date.now();
  controller=createPoolServer({admin,workers:{[node]:key(),...Object.fromEntries(monitored.map(id=>[id,key()]))},noticeTransport:transport,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  const {server,notices,pool,expiryNotices}=controller;
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const api=async (path,body,actor=admin)=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      headers:{Authorization:'Bearer '+actor,'Content-Type':'application/json'},
      method:body?'POST':'GET',body:body&&JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(5000)});
    assert.ok(response.ok,path+' '+response.status);return response.json();
  };
  const prefs='follows/notifications';
  const first=await api(prefs);
  assert.equal(first.mode,'off');assert.ok(first.available);assert.deepEqual(await read(),[]);
  const checked=await api(prefs,{action:'test',revision:first.revision});
  await notices.tick();
  assert.equal((await api(prefs)).last.status,'accepted');
  await api(prefs,{action:'set',mode:'finished',revision:checked.revision});
  const job=await api('jobs',{title:'私密任务标题',agent:'writer',prompt});
  await api('follows',{action:'follow',id:job.id});
  await api('jobs/'+job.id+'/cancel',{expectedAttempt:0});
  await notices.tick();
  const final=await api(prefs);
  assert.equal(final.last.status,'accepted');assert.equal(final.last.kind,'finished');
  assert.equal((await api('follows')).unread,1);
  assert.equal(pool.get(job.id).status,'cancelled');
  const {approvalNotices:alerts,apps,fleet}=controller;
  const path='approval-notifications';
  const firstApproval=await api(path);
  assert.deepEqual([firstApproval.apps,firstApproval.operations],[false,false]);
  const approvalTest=await api(path,{action:'test',revision:firstApproval.revision});
  await alerts.tick();
  for(let i=0;i<80&&(await api(path)).last?.status!=='accepted';i++)await delay(50);
  assert.equal((await api(path)).last?.status,'accepted');
  await api(path,{action:'set',apps:true,operations:true,revision:approvalTest.revision});
  fleet.heartbeat({id:node,instance:'fixture',agents:['writer'],tags:[],slots:1,cpu:2,memory:20,running:[],
    mock:false,machine:{fingerprint:key(),checkedAt:pool.clock(),gateway:true,ready:true,managed:true,
      skills:[],agents:[{id:'writer'}]}});
  const operator='ops-person';
  await api('users',{id:operator,role:'operator'});
  const issued=apps.issue({id:'isolated-app',name:'隔离应用',capabilities:[{id:'report',description:'模拟专用',
    agent:'writer',nodes:[node],approval:true}]});
  const requestId='isolated-request';
  const pending=apps.submit(apps.authenticate('Bearer '+issued.token),{capability:'report',prompt,requestId});
  const operation=pool.transaction(()=>fleet.submit({nodes:[node],kind:'backup'},pool.access.identity(operator)));
  await alerts.tick();
  const delivered=await api(path);
  assert.deepEqual([delivered.last.kind,delivered.last.status],['both','accepted']);
  assert.equal(pool.get(pending.id).status,'pending');
  assert.equal(pool.sql('SELECT status FROM operations WHERE id=?').get(operation.ids[0]).status,'pending');
  // Only the controller clock moves. The local ntfy process, subscriptions,
  // delivery receipts and the controller's periodic timer all run normally.
  const expiry='expiry-notifications',day=86_400_000;
  const colleague=await api('users',{id:'colleague',role:'admin'});
  const untouched=await api(expiry,undefined,colleague.token);
  assert.deepEqual([untouched.available,untouched.enabled,untouched.last],[true,false,null]);
  const expiring=['A','B'].map(suffix=>apps.issue({id:'sunset-'+suffix,name:'即将失效的私有应用'+suffix,days:7,
    capabilities:[{id:'summary',description:'仅供内部汇总',agent:'writer',nodes:[node]}]}));
  const initial=await api(expiry);
  assert.deepEqual([initial.available,initial.enabled,initial.last],[true,false,null]);
  await expiryNotices.tick();
  assert.equal((await read()).length,4);
  const tested=await api(expiry,{action:'test',revision:initial.revision});
  await expiryNotices.tick();
  const probeResult=await api(expiry);
  assert.deepEqual([probeResult.enabled,probeResult.last.kind,probeResult.last.status],[false,'test','accepted']);
  assert.equal((await read()).length,5);
  now+=120_000;
  const enabled=await api(expiry,{action:'set',enabled:true,revision:tested.revision});
  const checkBatch=async count=>{
    let {last}=await api(expiry);
    for(let i=0;i<120&&!(last?.kind==='expiry'&&last.status==='accepted'&&last.at===now);i++){
      await delay(50);
      last=(await api(expiry)).last;
    }
    assert.deepEqual([last?.kind,last?.status,last?.at],['expiry','accepted',now]);
    assert.equal((await read()).length,count);
    // Wait past the channel cooldown so it cannot mask a duplicate.
    now+=120_000;
    await expiryNotices.tick();
    assert.equal((await read()).length,count);
  };
  await checkBatch(6); // First delivery must originate from the controller timer.
  now=expiring[0].expiresAt-day;
  await expiryNotices.tick();
  await checkBatch(7);
  now=expiring[0].expiresAt;
  pool.expire();
  await expiryNotices.tick();
  await checkBatch(8);
  const rotated=apps.rotate(expiring[0].id,{days:1});
  now+=120_000;
  await expiryNotices.tick();
  await checkBatch(9);
  await api(expiry,{action:'set',enabled:false,revision:enabled.revision});
  now=rotated.expiresAt;
  pool.expire();
  await expiryNotices.tick();
  assert.equal((await read()).length,9);
  const outage='outage-notifications',watch=controller.outageNotices;
  pool.sql('UPDATE nodes SET paused=1 WHERE id=?').run(node);
  const off=await api(outage);
  assert.deepEqual([off.available,off.enabled,off.last],[true,false,null]);
  const test=await api(outage,{action:'test',revision:off.revision});
  await watch.tick();
  assert.equal((await api(outage)).last?.status,'accepted');
  const on=await api(outage,{action:'set',enabled:true,revision:test.revision});
  const machines=monitored.map(id=>({id,fingerprint:key()}));
  function beat(){
    for(const {id,fingerprint} of machines)fleet.heartbeat({id,instance:'fixture',agents:['writer'],tags:[],
      slots:1,cpu:2,memory:20,running:[],mock:false,machine:{fingerprint,checkedAt:now,gateway:true,
        ready:true,managed:true,skills:[],agents:[{id:'writer'}]}});
  }
  beat();
  now+=119_999;
  await watch.tick();
  assert.equal((await read()).length,10);
  now+=1;
  // Let the periodic sweep discover and combine both outages.
  for(let i=0;i<120&&(await api(outage)).last?.kind!=='outage';i++)await delay(50);
  for(let i=0;i<120&&(await api(outage)).last?.status!=='accepted';i++)await delay(50);
  const firstOutage=(await api(outage)).last;
  assert.deepEqual([firstOutage?.kind,firstOutage?.at,firstOutage?.status],['outage',now,'accepted']);
  assert.equal((await read()).length,11);
  assert.deepEqual((await api('state')).workerOutages.map(e=>e.id).sort(),monitored);
  now+=120_000;
  await watch.tick();
  assert.equal((await read()).length,11);
  beat();
  now+=120_000;
  await watch.tick();
  for(const id of monitored){
    const history=await api('nodes/'+id+'/outages');
    assert.equal(history.total,2);
    assert.deepEqual(history.events.map(e=>e.recoveredAt),[null,now-120_000]);
  }
  await api(outage,{action:'set',enabled:false,revision:on.revision});
  beat();
  now+=120_000;
  await watch.tick();
  const messages=await read();
  assert.equal(messages.length,12);
  assert.match(messages[9].message,/离线测试提醒/);
  assert.match(messages[10].message,/有设备持续离线/);
  assert.equal(messages[11].message,messages[10].message);
  assert.match(messages[2].message,/审批测试提醒/);
  assert.match(messages[3].message,/应用请求和运维申请/);
  assert.match(messages[4].message,/到期测试提醒/);
  assert.equal(messages[5].message,'有应用令牌即将到期或刚刚到期，请打开 ClawPool 的「应用接入」，查看「到期巡检」。');
  for(const event of messages.slice(6,9))assert.equal(event.message,messages[5].message);
  assert.deepEqual(await read(otherTopic,otherReader),[],'a different subscriber received a message');
  const other=await api(expiry,undefined,colleague.token);
  assert.deepEqual([other.revision,other.enabled,other.last],[untouched.revision,false,null]);
  assert.match(messages[0].message,/测试提醒/);
  assert.match(messages[1].message,/已有结果/);
  for(const x of messages){
    assert.ok(x.topic===topic&&x.title==='ClawPool'&&!x.click&&!x.attachment&&!x.actions?.length);
    for(const secret of [job.id,admin,token,reader,colleague.token,prompt,'私密任务标题',operator,issued.id,issued.token,node,
      requestId,pending.id,operation.ids[0],'隔离应用','即将失效的私有应用','仅供内部汇总',rotated.token,...monitored,...machines.map(m=>m.fingerprint),
      ...expiring.flatMap(item=>[item.id,item.token,String(item.expiresAt)])])assert.ok(!JSON.stringify(x).includes(secret));
  }
  console.log('PASS scheduled outage notice · two devices · repeat after recovery · unsubscribe · private topic');
  console.log('PASS scheduled expiry notice · two applications · one per phase · rotation · unsubscribe · no identifying details');
  console.log('PASS approval test and one combined app + operation notice, both pending at receipt, no identifying details');
  console.log('PASS ntfy server · private topic · independent publisher and reader · test + cancelled follow · no task content');
}finally{
  if(controller)await new Promise(done=>controller.server.close(done));
  if(service?.pid&&service.exitCode===null&&service.signalCode===null){
    const stopped=once(service,'exit');
    service.kill('SIGTERM');
    const timeout=setTimeout(()=>service.kill('SIGKILL'),4000);
    try{await stopped;}finally{clearTimeout(timeout);}
  }
  rmSync(dir,{recursive:true,force:true});
}
