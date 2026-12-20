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
  const config=join(dir,'ntfy.json');
  writeFileSync(config,JSON.stringify({url,token,bindings:[{user:'admin',topic}]}),{mode:0o600});
  const transport=loadNoticeTransport({CLAWPOOL_NTFY_FILE:config});
  const read=async(target=topic,subscription=reader)=>{
    const res=await fetch(url+'/'+target+'/json?poll=1',{headers:{Authorization:'Bearer '+subscription},
      redirect:'error',signal:AbortSignal.timeout(2500)});
    assert.equal(res.status,200);
    return (await res.text()).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(x=>x.event==='message');
  };
  const admin=key(),prompt='仅保留在任务中的模拟指令';
  controller=createPoolServer({admin,workers:{},noticeTransport:transport,accountingEnv:{},recoveryEnv:{}});
  const {server,notices,pool}=controller;
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const api=async (path,body)=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      headers:{Authorization:'Bearer '+admin,'Content-Type':'application/json'},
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
  const messages=await read();
  assert.equal(messages.length,2);
  assert.deepEqual(await read(otherTopic,otherReader),[],'a different subscriber received a message');
  assert.match(messages[0].message,/测试提醒/);
  assert.match(messages[1].message,/已有结果/);
  for(const x of messages){
    assert.ok(x.topic===topic&&x.title==='ClawPool'&&!x.click&&!x.attachment);
    for(const secret of [job.id,admin,token,reader,prompt,'私密任务标题'])assert.ok(!JSON.stringify(x).includes(secret));
  }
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
