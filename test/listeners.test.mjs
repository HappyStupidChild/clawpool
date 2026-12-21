import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {randomBytes,randomUUID,X509Certificate} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {request} from 'node:https';
import {checkServerIdentity} from 'node:tls';
import {setTimeout as sleep} from 'node:timers/promises';
import {join} from 'node:path';
import {configureAccess,loadAccess} from '../ops/access.mjs';
import {planListeners} from '../lib/listeners.mjs';

const project=join(import.meta.dirname,'..');
const temporary=join(project,'.local/tmp');
const ip='192.168.1.50';
const token=()=>randomBytes(32).toString('base64url');
function fixture(t) {
  mkdirSync(temporary,{recursive:true,mode:0o700});
  const root=mkdtempSync(join(temporary,'listeners-'));
  const dir=join(root,'lan');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  copyFileSync(join(project,'ops/lan.mjs'),join(root,'lan.mjs'));
  const env={HOME:root,TMPDIR:root,PATH:process.env.PATH};
  execFileSync(process.execPath,['lan.mjs',ip],{cwd:root,env});
  const path=name=>join(dir,name);
  const read=name=>readFileSync(path(name),'utf8');
  const messages=[];
  const ask=(...answers)=>configureAccess({dir,ask:async()=>answers.shift(),print:msg=>{
    assert.doesNotMatch(msg,/PRIVATE KEY|ADMIN_TOKEN|WORKER_TOKEN/);
    messages.push(msg);
  }});
  const settings=kind=>({[kind+'_BIND']:'127.0.0.1',[kind+'_CERT']:path('server.crt'),[kind+'_KEY']:path('server.key')});
  return {dir,path,read,env,root,ask,settings,messages};
}

test('LAN access choices only update an owner-only file on confirmation and reuse certificates byte-for-byte',async t=>{
  const {dir,path,read,ask,messages}=fixture(t);
  const original=['listener.env','server.key','server.crt','root.crt'].map(read);
  const env={};
  loadAccess(dir,env);
  assert.deepEqual(env,{});
  assert.equal(await ask('3','取消'),false);
  assert.equal(await ask('3;pwd'),false);
  assert.equal(existsSync(path('access.env')),false);
  for(const mode of [1,2,3,0]){
    messages.length=0;
    assert.equal(await ask(String(mode),'保存'),true);
    assert.equal(messages.some(m=>m.includes('用户权限 → 添加用户')),!!(mode&1));
    assert.equal(statSync(path('access.env')).mode&0o777,0o600);
    const state={};loadAccess(dir,state);
    assert.equal(state.APP_URL,mode&2?'https://'+ip+':9444':undefined);
    assert.equal(state.MOBILE_BIND,mode&1?ip:undefined);
    assert.equal(state.MOBILE_PORT,mode&1?'9445':undefined);
    assert.deepEqual(['listener.env','server.key','server.crt','root.crt'].map(read),original);
  }
  await ask('3','保存');
  assert.throws(()=>loadAccess(dir,{APP_URL:'https://other.invalid'}));
  writeFileSync(path('access.env'),read('access.env')+'HOST=0.0.0.0\n');
  assert.throws(()=>loadAccess(dir,{}));
  await assert.rejects(ask('0','保存'));
  rmSync(path('access.env'));
  symlinkSync(path('listener.env'),path('access.env'));
  assert.throws(()=>loadAccess(dir,{}));
  await assert.rejects(ask('3','保存'));
  assert.deepEqual(['listener.env','server.key','server.crt','root.crt'].map(read),original);
});

test('listener planning permits a reverse-proxy-only APP_URL, rejects incomplete, wildcard and conflicting bindings',t=>{
  const {settings}=fixture(t);
  const pair={...settings('APP'),...settings('MOBILE')};
  assert.deepEqual(planListeners({APP_URL:'https://apps.example.invalid',HOST:'0.0.0.0'}),[]);
  assert.deepEqual(planListeners(pair).map(n=>n.port),[9444,9445]);
  assert.equal(planListeners({...pair,APP_URL:'https://apps.example.invalid'})[0].url,'https://apps.example.invalid');
  for(const broken of [{HOST:'0.0.0.0'},{APP_PORT:'9445'},{APP_PORT:'4310'},{MOBILE_PORT:'70000'},
    {MOBILE_BIND:'0.0.0.0'},{MOBILE_BIND:'0:0:0:0:0:0:0:0'},{APP_BIND:'::'},{APP_CERT:''},
    {MOBILE_KEY:''},{APP_URL:'http://localhost:9444'}]) assert.throws(()=>planListeners({...pair,...broken}));
});

async function reservePorts(n){
  const probes=[];
  try{
    for(let i=0;i<n;i++){
      const probe=createServer();
      probes.push(probe);
      probe.listen(0,'127.0.0.1');
      await once(probe,'listening');
    }
    return probes.map(p=>String(p.address().port));
  } finally {await Promise.all(probes.map(p=>new Promise(resolve=>p.close(resolve))));}
}

test('real process binds three isolated HTTPS listeners on loopback, uses authentication and shuts down all sockets', {timeout:15000},async t=>{
  const {settings,root,read,path,env}=fixture(t);
  const [PORT,MOBILE_PORT,APP_PORT,WORKER_PORT]=await reservePorts(4);
  const APP_URL='https://apps.example.invalid';
  const admin=token(),worker=token();
  // Subscribe and unsubscribe on the HTTPS phone listener before any requests
  // exist. This fixture never tests a delivery or contacts a publisher.
  const noticeFile=join(root,'mobile-notice.json');
  writeFileSync(noticeFile,JSON.stringify({url:'http://127.0.0.1:'+PORT,token:'tk_'+token().slice(0,29),
    bindings:[{user:'admin',topic:'isolated-mobile'},{user:'ops',topic:'isolated-ops'}]}),{mode:0o600});
  const child=spawn(process.execPath,[join(project,'server.mjs')],{
    cwd:root,env:{...env,...settings('APP'),...settings('MOBILE'),...settings('WORKER'),APP_URL,CLAWPOOL_NTFY_FILE:noticeFile,
      PORT,MOBILE_PORT,APP_PORT,WORKER_PORT,DB_PATH:join(root,'state.db'),ADMIN_TOKEN:admin,WORKER_TOKENS:JSON.stringify({mini:worker})}
  });
  let logs='';
  child.stdout.on('data',c=>logs+=c);
  child.stderr.on('data',c=>logs+=c);
  const done=once(child,'exit');
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');await done;});
  for(let i=0;i<120 && !logs.includes('手机管理地址') && child.exitCode===null;i++) await sleep(50);
  assert.equal(child.exitCode,null);
  assert.ok(!logs.includes(admin)&&!logs.includes(worker));
  assert.match(logs,/手机管理地址/);
  const call=(port,path,{key,body,origin,requestId}={})=>new Promise((resolve,reject)=>{
    const q=request({host:'127.0.0.1',port,path,method:body?'POST':'GET',agent:false,
      // The test socket is loopback. Validate the private-IP subjectAltName issued by the isolated LAN fixture.
      ca:read('root.crt'),checkServerIdentity:(_,c)=>checkServerIdentity(ip,c),
      headers:{...(requestId?{'Idempotency-Key':requestId}:{}),...(key?{authorization:'Bearer '+key}:{}),...(body?{'content-type':'application/json'}:{}),...(origin?{origin}:{})}
    },r=>{
      let raw='';
      r.setEncoding('utf8');
      r.on('data',chunk=>raw+=chunk);
      r.on('end',()=>resolve({status:r.statusCode,headers:r.headers,raw}));
    });
    q.on('error',reject);
    q.end(body?JSON.stringify(body):undefined);
  });
  for(const file of ['/','/enrollment-inbox.js','/enrollment-inbox.css','/outage-history.js','/approval-notices.js','/approval-notices.css','/target-picker.js','/target-picker.css','/target-guides.js','/target-guides.css','/drafts.js','/drafts.css','/node-list.js','/node-list.css','/node-filter.js','/sent.js','/sent.css','/roster.js','/roster.css','/mobile.css','/mobile.js','/dispatch.css','/dispatch.js','/blueprints.css','/blueprints.js','/attempts.css','/attempts.js','/impact.css','/impact.js','/late.js','/late.css','/account.js','/account.css','/members.js','/members.css','/employee.js','/employee.css','/enroll-history.js','/enroll-history.css','/onboard.js','/onboard.css','/pricing.js','/pricing.css','/ledger.js','/ledger.css','/budgets.js','/budgets.css','/preflight.js','/preflight.css','/maintenance.js','/maintenance.css','/app-grants.js','/app-grants.css','/queue.js','/queue.css','/operations.js','/operations.css','/flows.js','/flows.css','/directory.js','/directory.css','/approvals.js','/approvals.css','/schedules.js','/schedules.css','/trial-coverage.js','/trial-coverage.css','/readiness.js','/readiness.css','/touch.png','/manifest.webmanifest']) {
    assert.equal((await call(MOBILE_PORT,file)).status,200);
  }
  for(const p of ['/api/worker/hello','/api/worker/claim','/api/integration/jobs','/api/v1/jobs','/api/enroll','/mcp','/metrics','/healthz','/api/v1/openapi.json','/api/%2e%2e/enroll']){
    assert.equal((await call(MOBILE_PORT,p,{key:admin})).status,404);
    assert.equal((await call(MOBILE_PORT,p,{key:admin,body:{}})).status,404);
  }
  assert.equal((await call(MOBILE_PORT,'/api/state')).status,401);
  const helloPath='/api/worker/hello';
  const hello=await call(WORKER_PORT,helloPath,{body:{}});
  assert.equal(hello.status,200);
  assert.deepEqual(JSON.parse(hello.raw),{service:'ClawPool',purpose:'worker',version:JSON.parse((await call(MOBILE_PORT,'/api/state',{key:admin})).raw).controllerVersion});
  assert.equal((await call(WORKER_PORT,helloPath)).status,404);
  assert.equal((await call(WORKER_PORT,helloPath+'?id=mini',{body:{}})).status,404);
  assert.equal((await call(WORKER_PORT,helloPath,{body:{code:'invalid'}})).status,400);
  assert.equal((await call(APP_PORT,helloPath,{body:{}})).status,404);
  const previewPath='/api/invitations/preview',selected={ids:['mini','new-mini']};
  const cleanup='/api/invitations/clear-expired',emptyCleanup={confirm:true,items:[]};
  assert.equal((await call(MOBILE_PORT,cleanup,{key:admin,body:emptyCleanup})).status,400);
  assert.equal((await call(MOBILE_PORT,cleanup,{key:admin})).status,405);
  const previewInvites=await call(MOBILE_PORT,previewPath,{key:admin,body:selected});
  assert.equal(previewInvites.status,200);
  assert.deepEqual(JSON.parse(previewInvites.raw).items.map(item=>item.state),['static','new']);
  assert.equal((await call(MOBILE_PORT,'/api/invitations/batches',{key:admin})).status,200);
  for(const port of [WORKER_PORT,APP_PORT]){
    assert.equal((await call(port,cleanup,{key:admin,body:emptyCleanup})).status,404);
    assert.equal((await call(port,previewPath,{key:admin,body:selected})).status,404);
    assert.equal((await call(port,'/api/invitations/batches',{key:admin})).status,404);
    for(const file of ['enrollment-inbox.js','enrollment-inbox.css','drafts.js','drafts.css','account.js','account.css','members.js','members.css','employee.js','employee.css','enroll-history.js','enroll-history.css','onboard.js','onboard.css'])
      assert.equal((await call(port,'/'+file,{key:admin})).status,404);
  }
  assert.equal((await call(MOBILE_PORT,'/api/state',{key:worker})).status,401);
  const leaf=new X509Certificate(read('server.crt'));
  const kinds=['APP','MOBILE','WORKER'];
  const checkListeners=async()=>{
    const {status,raw}=await call(MOBILE_PORT,'/api/state',{key:admin});
    assert.equal(status,200);
    assert.ok(!raw.includes(root)&&!/-----BEGIN|server\.crt|server\.key|root\.crt/.test(raw));
    const normalized=raw.toUpperCase().replaceAll(':','');
    for(const fingerprint of [leaf.fingerprint,leaf.fingerprint256,leaf.fingerprint512])
      assert.ok(!normalized.includes(fingerprint.replaceAll(':','')));
    const state=JSON.parse(raw);
    assert.equal(state.appUrl,APP_URL);
    assert.equal(state.mobileUrl,'https://127.0.0.1:'+MOBILE_PORT);
    assert.equal(state.workerUrl,'https://127.0.0.1:'+WORKER_PORT);
    assert.ok(Array.isArray(state.tlsCertificates));
    assert.deepEqual(state.tlsCertificates.map(row=>row.kind).sort(),kinds);
    for(const row of state.tlsCertificates){
      const proxy=row.kind==='APP';
      assert.deepEqual({...row,sharedWith:row.sharedWith.toSorted()},{
        kind:row.kind,validFrom:Date.parse(leaf.validFrom),validTo:Date.parse(leaf.validTo),
        status:'ok',scope:proxy?'separate':'direct',nameMatches:proxy?null:false,
        sharedWith:kinds.filter(kind=>kind!==row.kind)
      });
    }
  };
  await checkListeners();
  // A different certificate on disk must not change the certificate reported by the running listeners.
  copyFileSync(path('root.crt'),path('server.crt'));
  await checkListeners();
  assert.equal((await call(MOBILE_PORT,'/api/templates',{key:admin})).status,200);
  assert.equal((await call(MOBILE_PORT,'/api/templates',{key:admin,body:{name:'日报',prompt:'简单概括'}})).status,201);
  assert.equal((await call(MOBILE_PORT,'/api/jobs/receipt',{key:admin})).status,400);
  assert.equal((await call(MOBILE_PORT,'/api/jobs?q=test',{key:admin})).status,200);
  assert.equal((await call(MOBILE_PORT,'/api/nodes/intake',{key:admin,body:{}})).status,400);
  assert.equal((await call(MOBILE_PORT,'/api/blueprints',{key:admin})).status,200);
  assert.equal((await call(MOBILE_PORT,'/api/blueprints',{key:admin,body:{name:'周报岗',roles:['weekly'],skills:[],limit:null}})).status,201);
  const member={id:'view',role:'viewer'};
  assert.equal((await call(MOBILE_PORT,'/api/users',{key:admin,body:member,origin:'https://external.invalid'})).status,403);
  const created=await call(MOBILE_PORT,'/api/users',{key:admin,body:member,origin:'https://127.0.0.1:'+MOBILE_PORT});
  assert.equal(created.status,201);
  const viewer=JSON.parse(created.raw).token;
  const approvalPath='/api/approval-notifications';
  const prefs=await call(MOBILE_PORT,approvalPath,{key:admin});
  assert.equal(prefs.status,200);
  const {available,apps:appsOn,operations:opsOn,last,revision:initial}=JSON.parse(prefs.raw);
  assert.deepEqual([available,appsOn,opsOn,last],[true,false,false,null]);
  const activate={action:'set',revision:initial,apps:true,operations:true};
  const onMobile=body=>call(MOBILE_PORT,approvalPath,{key:admin,body,origin:'https://127.0.0.1:'+MOBILE_PORT});
  const saved=await onMobile(activate);
  assert.equal(saved.status,200);
  const chosen=JSON.parse(saved.raw);
  assert.ok(chosen.apps&&chosen.operations&&chosen.revision!==initial);
  assert.equal((await onMobile(activate)).status,409);
  const off=await onMobile({...activate,revision:chosen.revision,apps:false,operations:false});
  assert.equal(off.status,200);
  const cleared=JSON.parse(off.raw);
  assert.deepEqual([cleared.apps,cleared.operations,cleared.last],[false,false,null]);
  for(const key of [viewer,admin]){
    for(const body of [undefined,{action:'test',revision:'b'.repeat(64)}]){
      if(key===viewer)assert.equal((await call(MOBILE_PORT,approvalPath,{key,body})).status,403);
      for(const port of [APP_PORT,WORKER_PORT])assert.equal((await call(port,approvalPath,{key,body})).status,404);
    }
  }
  const operator=await call(MOBILE_PORT,'/api/users',{key:admin,body:{id:'ops',role:'operator'}});
  assert.equal(operator.status,201);
  for(const key of [viewer,JSON.parse(operator.raw).token]){
    const restricted=await call(MOBILE_PORT,'/api/state',{key});
    assert.equal(restricted.status,200);
    const state=JSON.parse(restricted.raw);
    for(const field of ['appUrl','mobileUrl','workerUrl','tlsCertificates'])assert.ok(!Object.hasOwn(state,field));
  }
  assert.equal((await call(MOBILE_PORT,cleanup,{key:viewer,body:emptyCleanup})).status,403);
  assert.equal((await call(MOBILE_PORT,previewPath,{key:viewer,body:selected})).status,403);
  assert.equal((await call(MOBILE_PORT,'/api/users',{key:viewer,body:{}})).status,403);
  const staff={id:'mobile-writer',role:'employee',department:'内容',agents:['main']};
  const grant=await call(MOBILE_PORT,'/api/users',{key:admin,body:staff});
  assert.equal(grant.status,201);
  const employeeToken=JSON.parse(grant.raw).token;
  {
    // The phone and desktop edit the same personal setting. Neither the
    // app nor the Worker listener exposes it, even with an admin key.
    const url='/api/expiry-notifications',origin='https://127.0.0.1:'+MOBILE_PORT;
    const phone=body=>call(MOBILE_PORT,url,{key:admin,body,origin});
    const first=await phone();
    assert.equal(first.status,200);
    assert.equal(first.headers['cache-control'],'no-store');
    assert.doesNotMatch(first.raw,/isolated-mobile|binding|topic|tk_/);
    const {available,enabled,last,revision}=JSON.parse(first.raw);
    assert.deepEqual([available,enabled,last],[true,false,null]);
    const enable={action:'set',enabled:true,revision};
    for(const body of [undefined,enable]){
      for(const port of [APP_PORT,WORKER_PORT])assert.equal((await call(port,url,{key:admin,body})).status,404);
      for(const key of [undefined,worker])assert.equal((await call(MOBILE_PORT,url,{key,body})).status,401);
      for(const key of [viewer,JSON.parse(operator.raw).token,employeeToken])
        assert.equal((await call(MOBILE_PORT,url,{key,body})).status,403);
      assert.equal((await call(MOBILE_PORT,url,{key:admin,body,origin:'https://outside.invalid'})).status,403);
      assert.equal((await call(MOBILE_PORT,url+'?owner=admin',{key:admin,body})).status,400);
    }
    assert.equal((await phone({...enable,revision:cleared.revision})).status,409);
    const accepted=await phone(enable);
    assert.equal(accepted.status,200);
    const saved=JSON.parse(accepted.raw);
    assert.equal(saved.enabled,true);
    assert.notEqual(saved.revision,revision);
    const desktop=await fetch('http://127.0.0.1:'+PORT+url,{headers:{Authorization:'Bearer '+admin}});
    assert.equal(desktop.status,200);
    assert.equal((await desktop.json()).revision,saved.revision);
    assert.equal((await phone(enable)).status,409);
    const disabled=await phone({action:'set',enabled:false,revision:saved.revision});
    assert.equal(disabled.status,200);
    assert.equal(JSON.parse(disabled.raw).enabled,false);
    assert.equal(JSON.parse((await onMobile()).raw).revision,cleared.revision);
  }
  {
    const path='/api/outage-notifications',origin='https://127.0.0.1:'+MOBILE_PORT;
    const operatorKey=JSON.parse(operator.raw).token;
    const pref=async(key,body)=>JSON.parse((await call(MOBILE_PORT,path,{key,body,origin})).raw);
    const first=await pref(operatorKey),initial=await pref(admin);
    assert.equal(first.available,true);
    assert.notEqual(first.revision,initial.revision);
    const enable={action:'set',revision:first.revision,enabled:true};
    for(const body of [undefined,enable]){
      for(const port of [WORKER_PORT,APP_PORT])
        assert.equal((await call(port,path,{key:admin,body})).status,404);
      for(const key of [viewer,employeeToken])
        assert.equal((await call(MOBILE_PORT,path,{key,body})).status,403);
      assert.equal((await call(MOBILE_PORT,path,{key:operatorKey,body,origin:'https://outside.invalid'})).status,403);
      assert.equal((await call(MOBILE_PORT,path+'?owner=ops',{key:operatorKey,body})).status,400);
    }
    assert.equal((await call(MOBILE_PORT,path,{key:admin,body:enable})).status,409);
    const saved=await pref(operatorKey,enable);
    assert.equal(saved.enabled,true);
    assert.equal((await pref(admin)).enabled,false);
    const desk=await fetch('http://127.0.0.1:'+PORT+path,{headers:{Authorization:'Bearer '+operatorKey}});
    assert.equal((await desk.json()).revision,saved.revision);
    assert.equal((await pref(operatorKey,{...enable,revision:saved.revision,enabled:false})).enabled,false);
    const history='/api/nodes/mini/outages';
    for(const key of [admin,operatorKey,viewer,employeeToken]){
      const staff=key===admin||key===operatorKey;
      const state=JSON.parse((await call(MOBILE_PORT,'/api/state',{key})).raw);
      assert.deepEqual(state.workerOutages,staff?[]:undefined);
      const reply=await call(MOBILE_PORT,history,{key});
      assert.equal(reply.status,staff?200:403);
      if(staff)assert.deepEqual(JSON.parse(reply.raw).events,[]);
    }
    for(const port of [APP_PORT,WORKER_PORT])
      assert.equal((await call(port,history,{key:admin})).status,404);
  }
  {
    const list='/api/users/target-guides/list',save='/api/users/target-guides/save';
    const query={department:staff.department,q:'main',page:1,filter:'agent'};
    const target={agent:'main',byRole:false};
    const label={name:'内容助理',description:'整理材料和校对文稿'};
    const publish={department:staff.department,...target,...label,revision:0};
    const origin='https://127.0.0.1:'+MOBILE_PORT;
    for(const [path,body] of [[list,query],[save,publish]]){
      for(const port of [WORKER_PORT,APP_PORT])
        assert.equal((await call(port,path,{key:admin,body})).status,404);
      for(const key of [viewer,JSON.parse(operator.raw).token,employeeToken])
        assert.equal((await call(MOBILE_PORT,path,{key,body,origin})).status,403);
      assert.equal((await call(MOBILE_PORT,path,{key:admin,body,origin:'https://external.invalid'})).status,403);
    }
    const mobile=async(path,body)=>{
      const response=await call(MOBILE_PORT,path,{key:body?admin:employeeToken,body,origin});
      assert.equal(response.status,200);
      return JSON.parse(response.raw);
    };
    const initial=await mobile('/api/state');
    assert.deepEqual(initial.user,{...staff,roles:[],revision:1});
    const empty={...target,name:'',description:'',revision:0,active:true};
    assert.deepEqual((await mobile(list,query)).items,[empty]);
    const published=await mobile(save,publish);
    assert.deepEqual(published,{...publish,revision:1,active:true});
    assert.equal((await call(MOBILE_PORT,save,{key:admin,body:publish,origin})).status,409);
    assert.deepEqual((await mobile(list,query)).items,[{...empty,...label,revision:1}]);
    const annotated=await mobile('/api/state');
    assert.deepEqual(annotated.user,initial.user);
    assert.deepEqual(annotated.employeeTargets,[{...initial.employeeTargets[0],...label}]);
    await mobile(save,{...publish,name:'',description:'',revision:published.revision});
    assert.deepEqual((await mobile(list,query)).items,[{...empty,revision:2}]);
    const restored=await mobile('/api/state');
    assert.deepEqual(restored.user,initial.user);
    assert.deepEqual(restored.employeeTargets,initial.employeeTargets);
  }
  const draftPath='/api/drafts/'+randomUUID();
  const draftBody={title:'手机试写',agent:'main',byRole:false,revision:0,missing:0,prompt:'未发送的内容',knowledge:[]};
  const saveDraft={key:employeeToken,body:draftBody};
  for(const port of [WORKER_PORT,APP_PORT]){
    assert.equal((await call(port,draftPath+'/save',saveDraft)).status,404);
    assert.equal((await call(port,draftPath,{key:employeeToken})).status,404);
  }
  assert.equal((await call(MOBILE_PORT,draftPath+'/save',{...saveDraft,origin:'https://external.invalid'})).status,403);
  assert.equal((await call(MOBILE_PORT,draftPath+'/save',saveDraft)).status,201);
  assert.equal((await call(MOBILE_PORT,draftPath,{key:admin})).status,404);
  assert.equal((await call(MOBILE_PORT,draftPath,{key:viewer})).status,403);
  const fromDesktop=await fetch('http://127.0.0.1:'+PORT+draftPath,{headers:{Authorization:'Bearer '+employeeToken}});
  assert.equal((await fromDesktop.json()).prompt,draftBody.prompt);
  assert.equal((await call(MOBILE_PORT,draftPath+'/delete',{key:employeeToken,body:{revision:1}})).status,200);
  assert.equal((await call(MOBILE_PORT,draftPath,{key:employeeToken})).status,404);
  const executionsURL='/api/executions/history';
  assert.equal((await call(MOBILE_PORT,executionsURL,{key:employeeToken,body:{}})).status,403);
  const lookupURL='/api/jobs/lookup';
  const lookup=(key,body={q:'writer'},port=MOBILE_PORT)=>call(port,lookupURL,{key,body});
  for(const port of [WORKER_PORT,APP_PORT])assert.equal((await lookup(admin,undefined,port)).status,404);
  assert.equal((await lookup(viewer)).status,403);
  assert.equal((await lookup(employeeToken,{mode:'request',q:'writer'})).status,403);
  assert.equal((await lookup(employeeToken)).status,200);
  assert.equal((await call(MOBILE_PORT,lookupURL,{key:admin,body:{q:'writer'},origin:'https://external.invalid'})).status,403);
  const sent=(key,port=MOBILE_PORT,origin)=>call(port,'/api/jobs/sent',{key,body:{},origin});
  for(const port of [WORKER_PORT,APP_PORT])assert.equal((await sent(employeeToken,port)).status,404);
  for(const key of [employeeToken,admin])assert.equal((await sent(key)).status,200);
  assert.equal((await sent(viewer)).status,403);
  assert.equal((await sent(employeeToken,MOBILE_PORT,'https://external.invalid')).status,403);
  const progressURL='/api/jobs/progress';
  const progress=async(key,port=MOBILE_PORT,origin)=>call(port,progressURL,{key,body:{},origin});
  for(const port of [WORKER_PORT,APP_PORT])assert.equal((await progress(employeeToken,port)).status,404);
  for(const key of [admin,viewer])assert.equal((await progress(key)).status,403);
  assert.equal((await progress(employeeToken,MOBILE_PORT,'https://external.invalid')).status,403);
  const empty=await progress(employeeToken);
  assert.equal(empty.status,200);
  assert.equal(JSON.parse(empty.raw).total,0);
  const scopePath='/api/users/mobile-writer/scope';
  const next={agents:[],roles:['reports'],revision:1};
  const scopeCheck=await call(MOBILE_PORT,scopePath+'/preview',{key:admin,body:next});
  assert.equal(scopeCheck.status,200);
  const save={...next,confirmation:JSON.parse(scopeCheck.raw).confirmation};
  for(const port of [WORKER_PORT,APP_PORT]){
    assert.equal((await call(port,scopePath+'/preview',{key:admin,body:next})).status,404);
    assert.equal((await call(port,scopePath,{key:admin,body:save})).status,404);
  }
  assert.equal((await call(MOBILE_PORT,scopePath,{key:employeeToken,body:save})).status,403);
  assert.equal((await call(MOBILE_PORT,scopePath,{key:admin,body:save})).status,200);
  const self=await call(MOBILE_PORT,'/api/state',{key:employeeToken});
  assert.deepEqual(JSON.parse(self.raw).user.roles,['reports']);
  assert.ok(!Object.hasOwn(JSON.parse(self.raw),'tlsCertificates'));
  const pathToMember='/api/users/mobile-writer/';
  const info=pathToMember+'lifecycle',rotate=pathToMember+'rotate',revoke=pathToMember+'revoke';
  const current=await call(MOBILE_PORT,info,{key:admin});
  assert.equal(current.status,200);
  const intent={confirmId:staff.id,version:JSON.parse(current.raw).version};
  assert.equal((await call(MOBILE_PORT,info,{key:viewer})).status,403);
  assert.equal((await call(MOBILE_PORT,rotate,{key:employeeToken,body:intent})).status,403);
  assert.equal((await call(MOBILE_PORT,rotate,{key:admin,body:intent,origin:'https://external.invalid'})).status,403);
  for(const port of [WORKER_PORT,APP_PORT]){
    assert.equal((await call(port,info,{key:admin})).status,404);
    assert.equal((await call(port,rotate,{key:admin,body:intent})).status,404);
    assert.equal((await call(port,revoke,{key:admin,body:{}})).status,404);
  }
  const rotated=await call(MOBILE_PORT,rotate,{key:admin,body:intent});
  assert.equal(rotated.status,200);
  const replacement=JSON.parse(rotated.raw).token;
  assert.equal((await call(MOBILE_PORT,'/api/state',{key:employeeToken})).status,401);
  assert.equal((await call(MOBILE_PORT,'/api/state',{key:replacement})).status,200);
  assert.equal((await progress(employeeToken)).status,401);
  assert.equal((await progress(replacement)).status,200);
  assert.equal((await lookup(employeeToken)).status,401);
  assert.equal((await lookup(replacement)).status,200);
  const {version,confirmation}=JSON.parse((await call(MOBILE_PORT,info,{key:admin})).raw);
  assert.equal((await call(MOBILE_PORT,revoke,{key:admin,body:{version,confirmation,confirmId:staff.id}})).status,200);
  assert.equal((await call(MOBILE_PORT,'/api/state',{key:replacement})).status,401);
  assert.equal((await progress(replacement)).status,401);
  // Exercise the real TLS listeners with synthetic reports, including a lost response.
  const beat={id:'mini',instance:'one',mock:false,slots:2,cpu:10,memory:20,agents:['main'],tags:[],running:[],
    machine:{ready:true,gateway:true,checkedAt:Date.now(),fingerprint:'a'.repeat(64),agents:[{id:'main'}],skills:[]}};
  assert.equal((await call(WORKER_PORT,'/api/worker/heartbeat',{key:worker,body:beat})).status,200);
  const busy=await call(WORKER_PORT,'/api/worker/heartbeat',{key:worker,body:{...beat,instance:'other-instance'}});
  assert.equal(busy.status,409);
  assert.equal(busy.headers['x-clawpool-heartbeat'],'instance_busy');
  assert.ok(Number(busy.headers['retry-after'])>=1 && Number(busy.headers['retry-after'])<=21);
  const heartbeatReports=async key=>JSON.parse((await call(MOBILE_PORT,'/api/state',{key})).raw).workerConnections;
  assert.equal(await heartbeatReports(viewer),undefined);
  assert.deepEqual((await heartbeatReports(admin)).map(row=>[row.id,row.code,row.recoveredAt]),[['mini','instance_busy',null]]);
  const appBase='/api/apps/touch/grants/';
  const appBody={id:'touch',name:'Test',capabilities:[{id:'brief',agent:'main',description:'Report',nodes:['mini']}]};
  const issued=await call(MOBILE_PORT,'/api/apps',{key:admin,body:appBody});
  assert.equal(issued.status,201);
  const appAuth=JSON.parse(issued.raw).token;
  assert.equal((await lookup(appAuth)).status,401);
  assert.equal((await lookup(worker)).status,401);
  for(const body of [undefined,{action:'test',revision:'a'.repeat(64)}])
    assert.equal((await call(MOBILE_PORT,'/api/expiry-notifications',{key:appAuth,body})).status,401);
  for(const path of ['/api/nodes/mini/outages','/api/outage-notifications'])
    assert.equal((await call(MOBILE_PORT,path,{key:appAuth})).status,401);
  const coveragePath='/api/dispatch/coverage';
  for(const port of [WORKER_PORT,APP_PORT]){
    assert.equal((await call(port,coveragePath,{key:admin,body:{}})).status,404);
  }
  for(const [key,status] of [[viewer,403],[appAuth,401],[worker,401]])
    assert.equal((await call(MOBILE_PORT,coveragePath,{key,body:{}})).status,status);
  assert.equal((await call(MOBILE_PORT,coveragePath,{key:admin,origin:'https://outside.invalid',body:{}})).status,403);
  const inspected=await call(MOBILE_PORT,coveragePath,{key:admin,body:{kind:'application',exclude:['mini']}});
  assert.equal(inspected.status,200);
  assert.doesNotMatch(inspected.raw,/fingerprint|Report|prompt|cp_/);
  assert.deepEqual(JSON.parse(inspected.raw).items.map(r=>[r.owner,r.capability,r.current.only,r.lost,r.after.eligible]),
    [['touch','brief','mini',true,0]]);
  const edit={revision:0,capabilities:appBody.capabilities,dailyLimit:20,maxActive:2};
  for(const route of ['preview','apply','history']){
    const path=appBase+route,req={key:admin,...(route==='history'?{}:{body:edit})};
    for(const port of [APP_PORT,WORKER_PORT])assert.equal((await call(port,path,req)).status,404);
    assert.equal((await call(MOBILE_PORT,path,{...req,key:viewer})).status,403);
    assert.equal((await call(MOBILE_PORT,path,{...req,key:appAuth})).status,401);
    assert.equal((await call(MOBILE_PORT,path,{...req,origin:'https://outside.invalid'})).status,403);
  }
  const checkedGrant=await call(MOBILE_PORT,appBase+'preview',{key:admin,body:edit});
  assert.equal(checkedGrant.status,200);
  const changeId=randomUUID();
  const changedGrant=await call(MOBILE_PORT,appBase+'apply',{key:admin,body:{
    ...edit,changeId,confirm:true,confirmId:'touch',confirmation:JSON.parse(checkedGrant.raw).confirmation}});
  assert.equal(changedGrant.status,200);
  const matches=await call(MOBILE_PORT,appBase+'history?changeId='+changeId,{key:admin});
  assert.equal(JSON.parse(matches.raw).items[0].revision,1);
  const appCatalog=await call(APP_PORT,'/api/v1/capabilities',{key:appAuth});
  assert.equal(JSON.parse(appCatalog.raw).limits.dailyLimit,20);
  const inbound={requestId:'phone-review',capability:'brief',prompt:'mobile review fixture'};
  const submission=await call(APP_PORT,'/api/v1/jobs',{key:appAuth,body:inbound});
  assert.equal(submission.status,201);
  const external=JSON.parse(submission.raw);
  const receiptBody={requestIds:['unmatched',inbound.requestId]};
  const externalPath='/api/v1/receipts',controlPath='/api/apps/touch/receipts';
  for(const port of [WORKER_PORT,MOBILE_PORT])
    assert.equal((await call(port,externalPath,{key:appAuth,body:receiptBody})).status,404);
  for(const port of [APP_PORT,WORKER_PORT])
    assert.equal((await call(port,controlPath,{key:admin,body:receiptBody})).status,404);
  for(const [key,status] of [[viewer,403],[appAuth,401],[worker,401]])
    assert.equal((await call(MOBILE_PORT,controlPath,{key,body:receiptBody})).status,status);
  assert.equal((await call(MOBILE_PORT,controlPath,{key:admin,body:receiptBody,origin:'https://outside.invalid'})).status,403);
  assert.equal((await call(APP_PORT,externalPath,{key:admin,body:receiptBody})).status,401);
  for(const url of ['/quick.js','/quick-items.js','/quick.css','/coverage.js','/coverage.css','/connections.js','/connections.css','/executions.css','/executions.js','/progress.css','/progress.js','/receipts.css','/receipts.js']){
    assert.equal((await call(MOBILE_PORT,url)).status,200);
    for(const port of [APP_PORT,WORKER_PORT])assert.equal((await call(port,url)).status,404);
  }
  const verifyReceipts=async status=>{
    const result=await call(APP_PORT,externalPath,{key:appAuth,body:receiptBody});
    assert.equal(result.status,200);
    const mobile=await call(MOBILE_PORT,controlPath,{key:admin,body:receiptBody});
    assert.equal(mobile.status,200);
    const {items}=JSON.parse(result.raw);
    assert.deepEqual(JSON.parse(mobile.raw),{items});
    assert.deepEqual(items[0],{requestId:'unmatched',found:false});
    assert.deepEqual(items[1],{requestId:inbound.requestId,found:true,id:external.id,capability:inbound.capability,
      status,createdAt:external.createdAt,updatedAt:items[1].updatedAt,needsReview:false});
    assert.ok(items[1].updatedAt>=external.createdAt);
  };
  await verifyReceipts('pending');
  const inbox='/api/apps/approvals?requestId='+inbound.requestId;
  for(const port of [APP_PORT,WORKER_PORT,MOBILE_PORT])
    assert.equal((await call(port,'/api/apps/approvals/demo',{key:admin,body:{}})).status,404);
  const reviewPath='/api/apps/touch/jobs/'+external.id+'/';
  const refusal={decisionId:randomUUID()};
  for(const [path,payload] of [[inbox],[reviewPath+'review'],[reviewPath+'reject',refusal],[reviewPath+'approve',refusal]]){
    const req={key:admin,body:payload};
    for(const port of [WORKER_PORT,APP_PORT])assert.equal((await call(port,path,req)).status,404);
    for(const [key,status] of [[viewer,403],[appAuth,401],[worker,401]])
      assert.equal((await call(MOBILE_PORT,path,{...req,key})).status,status);
    assert.equal((await call(MOBILE_PORT,path,{...req,origin:'https://outside.invalid'})).status,403);
  }
  const mobileRead=async path=>JSON.parse((await call(MOBILE_PORT,path,{key:admin})).raw);
  assert.deepEqual((await mobileRead(inbox)).items.map(i=>i.id),[external.id]);
  assert.equal((await mobileRead(reviewPath+'review')).prompt,inbound.prompt);
  assert.equal((await call(MOBILE_PORT,reviewPath+'reject',{key:admin,body:refusal})).status,200);
  const record=await mobileRead(reviewPath+'review');
  assert.equal(record.decision.decisionId,refusal.decisionId);
  assert.equal(record.status,'cancelled');
  assert.equal((await mobileRead(inbox)).total,0);
  const caller=JSON.parse((await call(APP_PORT,'/api/v1/jobs/'+external.id,{key:appAuth})).raw);
  assert.equal(caller.decision,undefined);
  assert.equal(caller.status,'cancelled');
  await verifyReceipts('cancelled');
  const checkMaintenance='/api/nodes/maintenance/preview';
  const stopIntake='/api/nodes/maintenance/confirm-pause';
  const body={ids:['mini']},mobile={key:admin,body,origin:'https://127.0.0.1:'+MOBILE_PORT};
  for(const path of [checkMaintenance,stopIntake]){
    for(const port of [WORKER_PORT,APP_PORT])assert.equal((await call(port,path,{body,key:admin})).status,404);
    assert.equal((await call(MOBILE_PORT,path,{...mobile,key:viewer})).status,403);
    assert.equal((await call(MOBILE_PORT,path,{...mobile,origin:'https://outside.invalid'})).status,403);
  }
  const inspection=await call(MOBILE_PORT,checkMaintenance,mobile);
  assert.equal(inspection.status,200);
  const checked=JSON.parse(inspection.raw);
  assert.equal(checked.nodes[0].phase,'needsPause');
  assert.equal((await call(MOBILE_PORT,stopIntake,{...mobile,body:{...body,confirmation:checked.confirmation,confirm:true}})).status,200);
  assert.equal((await call(MOBILE_PORT,'/api/nodes/mini/resume',{...mobile,body:{}})).status,200);
  const directory='/api/agents/directory';
  const query={...mobile,body:{node:'mini'}};
  for(const port of [WORKER_PORT,APP_PORT])assert.equal((await call(port,directory,query)).status,404);
  assert.equal((await call(MOBILE_PORT,directory,{...query,key:viewer})).status,403);
  assert.equal((await call(MOBILE_PORT,directory,{...query,origin:'https://outside.invalid'})).status,403);
  const roster=await call(MOBILE_PORT,directory,query);
  assert.equal(roster.status,200);
  assert.equal(JSON.parse(roster.raw).items[0].agent,'main');
  const opsBase='/api/commands',opReceipt={requestId:'check-on-mobile'};
  const opProbe={key:admin,body:{kind:'probe',nodes:['mini'],...opReceipt}};
  const opCreated=await call(MOBILE_PORT,opsBase,opProbe);
  assert.equal(opCreated.status,201);
  const opResult=JSON.parse(opCreated.raw),opUrl=opsBase+'/'+opResult.ids[0];
  const opQuery={batchId:opResult.batchId,mine:true};
  const original=await call(MOBILE_PORT,opsBase+'/receipt',{key:admin,body:opReceipt});
  assert.deepEqual(JSON.parse(original.raw),opResult);
  const opPage=await call(MOBILE_PORT,opsBase+'/history',{key:admin,body:opQuery});
  assert.equal(JSON.parse(opPage.raw).items[0].id,opResult.ids[0]);
  const guard={expectedStatus:'queued'};
  for(const [path,body] of [[opUrl],[opsBase+'/history',opQuery],[opsBase+'/receipt',opReceipt],[opUrl+'/cancel',guard]]){
    for(const port of [WORKER_PORT,APP_PORT])assert.equal((await call(port,path,{key:admin,body})).status,404);
    assert.equal((await call(MOBILE_PORT,path,{key:viewer,body})).status,403);
    assert.equal((await call(MOBILE_PORT,path,{key:admin,body,origin:'https://outside.invalid'})).status,403);
  }
  assert.equal((await call(MOBILE_PORT,opUrl+'/cancel',{key:admin,body:guard})).status,200);
  assert.equal(JSON.parse((await call(MOBILE_PORT,opUrl,{key:admin})).raw).decisions[0].verb,'cancel');
  assert.deepEqual(JSON.parse((await call(MOBILE_PORT,opsBase,opProbe)).raw),{...opResult,duplicate:true});
  const flowBase='/api/workflows',flowReceipt={requestId:'day-on-mobile'};
  const newFlow={key:admin,requestId:flowReceipt.requestId,body:{name:'mobile',steps:[
    {agent:'main',prompt:'sample input'},{agent:'writer',byRole:true,prompt:'sample follow up'}
  ]}};
  const createdFlow=await call(MOBILE_PORT,flowBase,newFlow);
  assert.equal(createdFlow.status,201);
  const flowId=JSON.parse(createdFlow.raw).id;
  const flowPath=flowBase+'/'+flowId;
  const byOwner=await call(MOBILE_PORT,flowBase+'/receipt',{key:admin,body:flowReceipt});
  assert.equal(JSON.parse(byOwner.raw).id,flowId);
  const timeline=await call(MOBILE_PORT,flowPath,{key:admin});
  const {steps,cancelGuard}=JSON.parse(timeline.raw);
  assert.deepEqual(steps.map(s=>s.status),['queued','waiting']);
  assert.doesNotMatch(timeline.raw,/sample input|sample follow up/);
  const queuePath='/api/queue/analysis',inspectionPath='/api/queue/'+steps[0].jobId+'/inspection';
  const queueFilter={source:'workflow',q:steps[0].jobId};
  for(const [path,body] of [[queuePath,queueFilter],[inspectionPath]]){
    for(const port of [WORKER_PORT,APP_PORT])assert.equal((await call(port,path,{key:admin,body})).status,404);
    assert.equal((await call(MOBILE_PORT,path,{key:viewer,body})).status,403);
    assert.equal((await call(MOBILE_PORT,path,{key:admin,body,origin:'https://outside.invalid'})).status,403);
  }
  const queueView=await call(MOBILE_PORT,queuePath,{key:admin,body:queueFilter});
  assert.equal(queueView.status,200);
  assert.deepEqual(JSON.parse(queueView.raw).items.map(x=>[x.id,x.cause]),[[steps[0].jobId,'ready']]);
  const diagnosis=await call(MOBILE_PORT,inspectionPath,{key:admin});
  assert.equal(diagnosis.status,200);
  assert.equal(JSON.parse(diagnosis.raw).options[0].candidate,'main');
  assert.doesNotMatch(queueView.raw+diagnosis.raw,/sample input|sample follow up|fingerprint|requestKey/);
  const byStep=await call(MOBILE_PORT,flowBase+'/history',{key:admin,body:{q:steps[0].jobId}});
  assert.equal(JSON.parse(byStep.raw).items[0].id,flowId);
  for(const [path,body] of [[flowPath],[flowBase+'/receipt',flowReceipt],[flowBase+'/history',{}],[flowPath+'/cancel',{cancelGuard}]]){
    for(const port of [WORKER_PORT,APP_PORT])assert.equal((await call(port,path,{key:admin,body})).status,404);
    assert.equal((await call(MOBILE_PORT,path,{key:viewer,body})).status,403);
    assert.equal((await call(MOBILE_PORT,path,{key:admin,body,origin:'https://outside.invalid'})).status,403);
  }
  assert.equal((await call(MOBILE_PORT,flowPath+'/cancel',{key:admin,body:{cancelGuard}})).status,200);
  assert.equal((await call(MOBILE_PORT,inspectionPath,{key:admin})).status,409);
  assert.equal(JSON.parse((await call(MOBILE_PORT,queuePath,{key:admin,body:queueFilter})).raw).total,0);
  const checkPath='/api/dispatch/preview';
  const route={key:admin,body:{agent:'main',pin:'mini'}};
  assert.equal((await call(MOBILE_PORT,checkPath,{...route,origin:'https://outside.invalid'})).status,403);
  assert.equal((await call(MOBILE_PORT,checkPath,{...route,key:viewer})).status,403);
  const preflight=await call(MOBILE_PORT,checkPath,{...route,origin:'https://127.0.0.1:'+MOBILE_PORT});
  assert.equal(preflight.status,200);
  assert.equal(JSON.parse(preflight.raw).options[0].candidate,'main');
  const dispatch=await call(MOBILE_PORT,'/api/jobs',{key:admin,body:{pin:'mini',agent:'main',prompt:'test only',maxAttempts:2}});
  assert.equal(dispatch.status,201);
  const jobId=JSON.parse(dispatch.raw).id;
  const lookupResult=await lookup(admin,{q:jobId});
  assert.equal(lookupResult.status,200);
  assert.deepEqual(JSON.parse(lookupResult.raw).items.map(item=>item.id),[jobId]);
  assert.doesNotMatch(lookupResult.raw,/prompt|output|assignedAgent|lease|requestKey/);
  const live=await call(WORKER_PORT,'/api/worker/claim',{key:worker,body:{id:'mini',instance:'one',exclude:[]}});
  const job=JSON.parse(live.raw).job;
  assert.equal(job.id,jobId);
  assert.equal((await call(MOBILE_PORT,'/api/executions/demo',{key:admin,body:{confirm:true}})).status,404);
  assert.equal((await mobileRead('/api/state')).executionDemo,undefined);
  const scopeRuns={key:admin,body:{q:jobId,node:'mini',agent:'main'}};
  for(const port of [WORKER_PORT,APP_PORT])
    assert.equal((await call(port,executionsURL,scopeRuns)).status,404);
  for(const [key,status] of [[viewer,403],[appAuth,401],[worker,401]])
    assert.equal((await call(MOBILE_PORT,executionsURL,{...scopeRuns,key})).status,status);
  assert.equal((await call(MOBILE_PORT,executionsURL,{...scopeRuns,origin:'https://outside.invalid'})).status,403);
  const executing=await call(MOBILE_PORT,executionsURL,scopeRuns);
  assert.equal(executing.status,200);
  assert.deepEqual(JSON.parse(executing.raw).items.map(row=>[row.id,row.attempt,row.outcome]),[[jobId,1,'running']]);
  const finish=()=>call(WORKER_PORT,'/api/worker/finish',{key:worker,body:{id:'mini',instance:'one',
    jobId,lease:job.lease,uncertain:true,output:'simulated lost reply',usage:{total:15}}});
  assert.equal((await finish()).status,200);
  assert.equal(JSON.parse((await finish()).raw).duplicate,true);
  const afterFinish=await call(MOBILE_PORT,executionsURL,scopeRuns);
  assert.equal(afterFinish.status,200);
  assert.deepEqual(JSON.parse(afterFinish.raw).items.map(row=>[row.id,row.outcome,row.status,row.tokens]),[[jobId,'uncertain','review',15]]);
  assert.doesNotMatch(afterFinish.raw+executing.raw,/simulated lost reply|test only|lease|prompt|output|fingerprint/);
  for(const url of ['/api/pricing','/api/ledger','/api/ledger/entries','/api/budgets','/api/budgets/history']){
    assert.equal((await call(MOBILE_PORT,url)).status,401);
    assert.equal((await call(MOBILE_PORT,url,{key:viewer})).status,403);
  }
  const overview=await call(MOBILE_PORT,'/api/budgets',{key:admin});
  assert.equal(overview.status,200);
  const month=JSON.parse(overview.raw).month;
  const budgetPlan={key:admin,body:{action:'set',month,department:'office',limitUsd:null,limitTokens:10,
    warningPct:70,revision:0,confirm:true}};
  assert.equal((await call(MOBILE_PORT,'/api/budgets',{...budgetPlan,origin:'https://outside.invalid'})).status,403);
  assert.equal((await call(MOBILE_PORT,'/api/budgets',budgetPlan)).status,200);
  assert.equal((await call(MOBILE_PORT,'/api/budgets/history?month='+month+'&department=office',{key:admin})).status,200);
  const prices=await call(MOBILE_PORT,'/api/pricing',{key:admin});
  assert.equal(prices.status,200);
  const rate={key:admin,body:{action:'set',revision:JSON.parse(prices.raw).revision,confirm:true,model:'demo/local',rate:{input:0,output:0}}};
  assert.equal((await call(MOBILE_PORT,'/api/pricing',{...rate,origin:'https://outside.invalid'})).status,403);
  assert.equal((await call(MOBILE_PORT,'/api/pricing',rate)).status,200);
  const ledger=await call(MOBILE_PORT,'/api/ledger?group=source',{key:admin});
  assert.equal(ledger.status,200);
  assert.doesNotMatch(ledger.raw,/simulated lost reply|test only|lease/);
  const detailsPath='/api/ledger/entries?group=capability&app=';
  const usageDetails=await call(MOBILE_PORT,detailsPath,{key:admin});
  assert.equal(usageDetails.status,200);
  const cost=JSON.parse(usageDetails.raw).items.find(j=>j.jobId===jobId);
  assert.equal(cost.tokens,15);assert.equal(cost.outcome,'uncertain');
  assert.doesNotMatch(usageDetails.raw,/simulated lost reply|test only|lease|requestId/);
  for(const port of [WORKER_PORT,APP_PORT])
    assert.equal((await call(port,detailsPath,{key:admin})).status,404);
  const download={key:admin,body:{format:'csv'}};
  assert.equal((await call(MOBILE_PORT,'/api/ledger/export',{...download,key:viewer})).status,403);
  assert.equal((await call(MOBILE_PORT,'/api/ledger/export',download)).status,200);
  const detail='/api/jobs/'+jobId+'/attempts/1/late';
  assert.equal((await call(MOBILE_PORT,'/api/jobs/late',{key:admin})).status,200);
  assert.equal((await call(MOBILE_PORT,'/api/jobs/late',{key:viewer})).status,403);
  assert.equal((await call(MOBILE_PORT,detail,{key:viewer})).status,403);
  const tracking=['/api/jobs/'+jobId+'/attempts','/api/nodes/impact','/api/nodes/mini/impact'];
  for(const path of tracking){
    const read=await call(MOBILE_PORT,path,{key:admin});
    assert.equal(read.status,200);
    const data=JSON.parse(read.raw);
    assert.doesNotMatch(read.raw,/simulated lost reply|test only|lease/);
    if(data.runs)assert.deepEqual([data.status,data.runs[0].tokens],['review',15]);
    else if(data.items)assert.equal(data.items[0].counts.review,1);
    else assert.equal(data.jobs[0].id,jobId);
    assert.equal((await call(MOBILE_PORT,path,{key:viewer})).status,403);
  }
  const probe={key:admin,requestId:'mobile-trial',body:{targets:[{node:'mini',agent:'main'}],confirm:true}};
  for(const path of ['/api/readiness','/api/trials','/api/trials/mobile-trial']){
    assert.equal((await call(MOBILE_PORT,path)).status,401);
    assert.equal((await call(MOBILE_PORT,path,{key:viewer})).status,403);
  }
  const trialPath='/api/readiness?requireTrials=1&trialDetails=1';
  assert.equal((await call(MOBILE_PORT,trialPath,{key:viewer})).status,403);
  const report=await call(MOBILE_PORT,trialPath,{key:admin});
  assert.equal(report.status,200);
  assert.equal(JSON.parse(report.raw).nodes[0].trialReady,true);
  const firstTrial=r=>JSON.parse(r.raw).nodes[0].coverage.find(a=>a.id==='main');
  assert.equal(firstTrial(report).state,'missing');
  probe.body.targets[0].version=JSON.parse(report.raw).nodes[0].agents[0].version;
  assert.match(probe.body.targets[0].version,/^[a-f0-9]{64}$/);
  assert.equal((await call(MOBILE_PORT,'/api/trials',{...probe,origin:'https://external.invalid'})).status,403);
  assert.equal((await call(MOBILE_PORT,'/api/trials',{...probe,key:viewer})).status,403);
  assert.equal((await call(MOBILE_PORT,'/api/trials',probe)).status,201);
  assert.equal(JSON.parse((await call(MOBILE_PORT,'/api/trials',probe)).raw).duplicate,true);
  const fromPhone=await call(MOBILE_PORT,'/api/trials/mobile-trial',{key:admin});
  assert.equal(fromPhone.status,200);
  assert.equal(firstTrial(await call(MOBILE_PORT,trialPath,{key:admin})).state,'queued');
  assert.equal(JSON.parse(fromPhone.raw).items.length,1);
  assert.doesNotMatch(fromPhone.raw,/CLAWPOOL_OK|simulated lost reply|test only|lease/);
  // Creating a schedule is a management action. Its idempotency key must
  // make it through the phone endpoint without granting any client a job.
  const proposal={name:'手机日报',prompt:'本次日期 {{date}}',agent:'main',zone:'UTC',
    time:new Date(Date.now()+3600_000).toISOString().slice(11,16),days:[1,2,3,4,5],limit:2};
  const preview=await call(MOBILE_PORT,'/api/schedules/preview',{key:admin,body:proposal});
  assert.equal(preview.status,200);
  const schedule={key:admin,requestId:'phone-day',body:{...proposal,confirm:true,expectedNextAt:JSON.parse(preview.raw).slots[0]}};
  assert.equal((await call(MOBILE_PORT,'/api/schedules',{...schedule,key:viewer})).status,403);
  assert.equal((await call(MOBILE_PORT,'/api/schedules',{...schedule,origin:'https://example.invalid'})).status,403);
  const scheduled=await call(MOBILE_PORT,'/api/schedules',schedule);
  assert.equal(scheduled.status,201);
  const plan=JSON.parse(scheduled.raw);
  assert.equal(plan.used,0);
  assert.equal(JSON.parse((await call(MOBILE_PORT,'/api/schedules/receipt',{key:admin,requestId:schedule.requestId})).raw).id,plan.id);
  assert.equal((await call(MOBILE_PORT,'/api/schedules/'+plan.id+'/pause',{key:admin,body:{revision:plan.revision}})).status,200);
  for(const port of [APP_PORT,WORKER_PORT]){
    assert.equal((await call(port,'/api/schedules',schedule)).status,404);
    assert.equal((await call(port,'/api/pricing',rate)).status,404);
    assert.equal((await call(port,'/api/budgets',budgetPlan)).status,404);
    assert.equal((await call(port,checkPath,route)).status,404);
    assert.equal((await call(port,'/api/ledger/export',download)).status,404);
    assert.equal((await call(port,'/api/trials',probe)).status,404);
    assert.equal((await call(port,trialPath,{key:admin})).status,404);
    for(const path of ['/','/approval-notices.js','/approval-notices.css','/target-picker.js','/target-picker.css','/target-guides.js','/target-guides.css','/node-list.js','/node-list.css','/node-filter.js','/sent.js','/sent.css','/roster.js','/roster.css','/api/state','/api/users','/api/templates','/api/blueprints','/api/jobs/receipt','/api/nodes/intake','/metrics','/api/jobs/late',detail,'/late.js','/late.css','/ledger.js','/ledger.css','/budgets.js','/budgets.css','/preflight.js','/preflight.css','/maintenance.js','/maintenance.css','/app-grants.js','/app-grants.css','/queue.js','/queue.css','/operations.js','/operations.css','/flows.js','/flows.css','/directory.js','/directory.css','/approvals.js','/approvals.css','/pricing.js','/pricing.css','/api/ledger','/api/pricing','/api/budgets','/api/budgets/history','/schedules.js','/schedules.css','/api/schedules','/api/schedules/receipt','/trial-coverage.js','/trial-coverage.css','/readiness.js','/readiness.css','/api/readiness','/api/trials','/api/trials/mobile-trial',...tracking]) assert.equal((await call(port,path,{key:admin})).status,404);
  }
  assert.equal((await call(APP_PORT,'/api/v1/capabilities',{key:admin})).status,401);
  assert.equal((await call(APP_PORT,'/api/v1/openapi.json')).status,200);
  assert.equal((await call(WORKER_PORT,'/api/v1/openapi.json')).status,404);
  assert.equal((await call(APP_PORT,'/api/enroll',{body:{}})).status,404);
  assert.equal((await call(WORKER_PORT,'/api/worker/claim',{body:{id:'mini'}})).status,401);
  child.kill('SIGTERM');
  assert.equal((await done)[0],0);
  for(const port of [MOBILE_PORT,APP_PORT,WORKER_PORT])await assert.rejects(call(port,'/'));
});
