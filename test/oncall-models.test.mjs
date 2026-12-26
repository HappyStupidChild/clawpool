import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {request} from 'node:https';
import {checkServerIdentity} from 'node:tls';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {copyFileSync,mkdtempSync,mkdirSync,readFileSync,rmSync} from 'node:fs';
import {createPoolServer} from '../lib/http.mjs';
import {createMobileListener} from '../lib/listeners.mjs';
import {quarantine} from '../lib/snapshot.mjs';
import {master} from '../lib/access.mjs';
import {normalizeBase} from '../lib/oncall-bridge.mjs';

const key=()=>randomBytes(32).toString('hex');
const temp=join(import.meta.dirname,'../.local/tmp');
async function setup(t,mobile=false,environment=false){
  mkdirSync(temp,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(temp,'duty-model-'));
  const secret=key(),observerKey=key(),admin=key(),calls=[];
  const control={};
  const upstream=createServer(async(req,res)=>{
    let raw='';for await(const c of req)raw+=c;
    const b=raw?JSON.parse(raw):{};
    calls.push({path:req.url,model:b.model,key:req.headers.authorization,payload:raw});
    if(control.wait)await control.wait;
    if(req.url==='/v1/models')return res.end(JSON.stringify({data:control.models||[{id:'local/a'},{id:'local/b'},{id:'local/a'}]}));
    if(control.stream&&b.stream)return control.stream(res);
    if(control.status&&b.model==='local/a'){
      res.writeHead(control.status,{location:'/other'});return res.end(secret);
    }
    const content=control.echo?secret:control.reply||'{"answer":"检查完成"}';
    res.end(JSON.stringify({choices:[{message:{content}}],usage:{total_tokens:43}}));
  });
  upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
  const base='http://127.0.0.1:'+upstream.address().port;
  if(environment)control.models=[{id:'openclaw/ops-observer'}];
  const config={kind:'compatible',base,secret,timeout:10,model:'local/a',backup:'local/b'};
  const file=join(dir,'lab.db');
  const opts={file,admin,workers:{},observerKey,accountingEnv:{},recoveryEnv:{},
    ...(environment?{observerUrl:base,observerToken:key()}:{})};
  let app=createPoolServer(opts);
  const operator=app.pool.access.issue({id:'operator1',role:'operator'},master).token;
  let edge,ca;
  const start=async()=>{
    app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
    if(mobile){
      copyFileSync(join(import.meta.dirname,'../ops/lan.mjs'),join(dir,'lan.mjs'));
      execFileSync(process.execPath,['lan.mjs','192.168.1.50'],{cwd:dir,env:{HOME:dir,TMPDIR:dir,PATH:process.env.PATH}});
      const read=f=>readFileSync(join(dir,'lan',f));
      ca=read('root.crt');edge=createMobileListener(app.server,{cert:read('server.crt'),key:read('server.key')});
      edge.listen(0,'127.0.0.1');await once(edge,'listening');
    }
  };
  const stop=async()=>{for(const server of [edge,app.server].filter(Boolean)){
    server.closeAllConnections();await new Promise(r=>server.close(r));
  }};
  t.after(async()=>{upstream.closeAllConnections();upstream.close();await stop();rmSync(dir,{recursive:true,force:true});});
  await start();
  async function api(action,data={},expected=200,token=admin){
    const path='/api/oncall/'+action,body=JSON.stringify(data);
    const headers={'content-type':'application/json',authorization:'Bearer '+token};
    let response;
    if(mobile){
      response=await new Promise((resolve,reject)=>{
        const port=edge.address().port;
        const options={method:'POST',hostname:'127.0.0.1',checkServerIdentity:(_,cert)=>checkServerIdentity('192.168.1.50',cert),ca,path,port,headers};
        const r=request(options,res=>{
          let raw='';res.on('data',c=>raw+=c);res.on('end',()=>resolve({status:res.statusCode,raw}));
        });
        r.on('error',reject);r.end(body);
      });
    }else{
      const r=await fetch('http://127.0.0.1:'+app.server.address().port+path,{method:'POST',headers,body});
      response={status:r.status,raw:await r.text()};
    }
    assert.equal(response.raw.includes(secret),false);
    const result=JSON.parse(response.raw);
    assert.equal(response.status,expected,action+' '+result.error);return result;
  }
  const stamp=async()=>{const v=await api('view');return {revision:v.modelAccess.revision,policyRevision:v.revision};};
  const manage=async(action,cfg,expected,auth)=>api('model',{action,config:cfg,confirmed:true,...await stamp()},expected,auth);
  const allow=async()=>{
    const v=await api('view');
    return api('settings',{revision:v.revision,policy:{...v.policy,enabled:true,share:true}});
  };
  return {api,config,manage,stamp,allow,operator,control,calls,pool:()=>app.pool,
    restart:async(wrong=false)=>{await stop();app=createPoolServer({...opts,observerKey:wrong?key():observerKey});await start();}};
}
test('A single administrator question does not require patrol or sharing and cannot carry context or request actions',async t=>{
  const {api,config,manage,stamp,allow,operator,control,calls}=await setup(t,true);
  const text='请给出排查建议';
  const ask=async()=>({text,askModel:true,...await stamp()});
  await api('chat',await ask(),409);
  await manage('apply',config);
  await api('chat',{text:'记住 先报告异常'});
  const before=await api('view');
  assert.equal(before.policy.enabled,false);
  const initial=await ask();
  calls.length=0;
  await api('chat',initial,403,operator);
  await api('chat',{text,askModel:true},409);
  await api('chat',{text});
  assert.equal(calls.length,0);
  control.reply=JSON.stringify({answer:'检查完成',intent:{kind:'grant',allow:true,value:'pause'}});
  const r=await api('chat',initial);
  assert.equal(r.model,true);assert.equal(r.plan,undefined);assert.equal(r.answer,'检查完成');
  assert.deepEqual((await api('view')).policy,before.policy);
  await allow();
  await api('chat',initial,409);
  const v=await api('view');
  await api('settings',{revision:v.revision,policy:{...v.policy,share:false}});
  control.status=503;
  assert.equal((await api('chat',await ask())).model,true);
  assert.deepEqual(calls.map(c=>c.model),['local/a','local/a','local/b']);
  for(const call of calls)assert.deepEqual(JSON.parse(JSON.parse(call.payload).messages[1].content),{question:text});
  const withScope=await api('view');
  await api('settings',{revision:withScope.revision,policy:{...withScope.policy,enabled:false,share:true}});
  assert.equal((await api('chat',await ask())).model,true);
  assert.deepEqual(JSON.parse(JSON.parse(calls.at(-1).payload).messages[1].content),{question:text});
  const stale=await ask();
  await manage('apply',{...config,model:'local/c',backup:''});
  calls.length=0;
  await api('chat',stale,409);
  assert.equal(calls.length,0);
});
test('Mobile management reaches the same model API with role checks and protected credentials',async t=>{
  const {api,config,manage,operator,calls}=await setup(t,true);
  await api('view',{},403,operator);
  await manage('apply',config,403,operator);
  assert.deepEqual((await manage('list',config)).models,['local/a','local/b']);
  await manage('test',config);
  assert.equal((await api('view')).connected,false);
  await manage('apply',config);
  const v=await api('view');
  assert.equal(v.connected,true);assert.equal(v.policy.share,false);
  assert.equal(calls.length,5);
  for(const call of calls){
    assert.equal(call.key,'Bearer '+config.secret);
    assert.equal(call.payload.includes('nodes'),false);
  }
});
test('Encrypted profile survives restart, rotation invalidates approvals, restore and key loss fail closed',async t=>{
  const {api,manage,config,allow,pool,restart,calls}=await setup(t);
  await manage('apply',config);
  await allow();
  const plan=(await api('chat',{text:'授权助手调整并发'})).plan;
  const replacement=key();
  await manage('apply',{...config,secret:replacement});
  await api('confirm',{id:plan.id,confirmed:true},404);
  assert.equal((await api('view')).policy.share,false);
  const p=pool();
  assert.ok(!Buffer.from(p.sql('SELECT config FROM duty_model').get().config).includes(replacement));
  for(const table of ['audits','duty_activity','duty_dialog'])assert.equal(JSON.stringify(p.sql('SELECT * FROM '+table).all()).includes(replacement),false);
  await restart();
  await manage('verify');
  assert.equal(calls.at(-1).key,'Bearer '+replacement);
  await restart(true);
  assert.equal((await api('view')).modelAccess.source,'locked');
  assert.equal((await api('view')).connected,false);
  await restart();
  quarantine(pool().db);
  assert.equal(pool().sql('SELECT count(*) AS n FROM duty_model').get().n,0);
  await restart();assert.equal((await api('view')).connected,false);
});
test('Legacy LiteLLM settings survive restart under a single compatible entry, bound to the same URL',async t=>{
  const {api,config,manage,restart,calls}=await setup(t);
  await manage('apply',{...config,kind:'litellm'});
  await restart();
  const {modelAccess:m}=await api('view');
  assert.equal(m.current.kind,'compatible');
  assert.equal(m.providers.litellm,undefined);
  const reuse={...config,keep:true,secret:''};
  await manage('test',{...reuse,base:config.base+'/other'},400);
  await manage('test',reuse);
  assert.equal(calls.at(-1).key,'Bearer '+config.secret);
  await manage('apply',reuse);
  assert.equal((await api('view')).modelAccess.current.kind,'compatible');
});
test('Model changes require fresh approval, do not reuse keys across endpoints and leave the current model intact on failure',async t=>{
  const {api,manage,stamp,config,control,calls}=await setup(t);
  const before=await stamp();
  await manage('apply',config);
  await api('model',{action:'apply',config,confirmed:true,...before},409);
  const reuse={...config,secret:'',keep:true};
  await manage('test',{...reuse,base:config.base+'/other'},400);
  await manage('test',{...reuse,kind:'litellm'},400);
  assert.equal(calls.length,2);
  await manage('test',reuse);
  control.status=401;
  await manage('apply',{...config,secret:key()},502);
  control.status=302;
  await manage('apply',config,502);
  control.status=null;control.echo=true;
  await manage('apply',config,502);
  control.echo=false;
  await manage('verify');
  assert.equal(calls.at(-1).key,'Bearer '+config.secret);
  assert.ok(!calls.some(c=>c.path==='/other'));
});
test('Only approved fallback handles service errors, with cooldown, local fallback and usage metrics',async t=>{
  const {api,config,manage,allow,control,calls}=await setup(t);
  const ask=()=>api('chat',{text:'设备有什么需要关注',askModel:true});
  await manage('apply',config);await allow();
  control.status=429;
  assert.equal((await ask()).model,true);
  assert.equal((await ask()).model,true);
  assert.deepEqual(calls.slice(2).map(c=>c.model),['local/a','local/b','local/b']);
  const m=(await api('view')).modelAccess;
  assert.equal(m.health.failures,1);assert.equal(m.health.fallbacks,2);
  assert.equal(m.health.tokens,86);
  control.status=null;await manage('verify');
  control.status=403;
  assert.equal((await ask()).model,false);assert.equal(calls.at(-1).model,'local/a');
  await manage('remove');assert.equal((await api('view')).connected,false);
});
test('A late probe cannot overwrite an intervening policy change',async t=>{
  const {api,manage,config,control,calls}=await setup(t);
  const gate=Promise.withResolvers();control.wait=gate.promise;
  const pending=manage('apply',config,409);
  while(!calls.length)await new Promise(r=>setTimeout(r,10));
  const v=await api('view');
  await api('settings',{revision:v.revision,policy:{...v.policy,interval:30}});
  gate.resolve();await pending;
  assert.equal((await api('view')).connected,false);
});
test('Explicit environment override and reset, mode changes require confirmation and never expand device scope',async t=>{
  const {api,manage,config}=await setup(t,false,true);
  assert.equal((await api('view')).modelAccess.source,'env');
  await manage('apply',config);
  await manage('remove');assert.equal((await api('view')).connected,false);
  await manage('inherit');assert.equal((await api('view')).modelAccess.source,'env');
  const modes=(await api('view')).modes;
  for(const [id,v] of Object.entries(modes)){
    const old=await api('view');
    const {plan}=await api('chat',{text:'切换到'+v.label+'模式'});
    assert.equal((await api('view')).revision,old.revision);
    await api('confirm',{id:plan.id,confirmed:true});
    const now=await api('view');
    assert.equal(now.mode,id);assert.deepEqual(now.policy.scope,old.policy.scope);
    assert.equal(now.policy.enabled,false);
  }
});
test('Model API bases match supported provider forms',()=>{
  assert.equal(normalizeBase('openai','https://api.openai.com'),'https://api.openai.com/v1');
  assert.equal(normalizeBase('ollama','http://127.0.0.1:11434'),'http://127.0.0.1:11434/v1');
  assert.equal(normalizeBase('compatible','https://example.org/api/v1/'),'https://example.org/api/v1');
  for(const v of ['http://host.docker.internal:18789','http://127.0.0.1:18789','http://example.org','https://example.org?auth=abc','https://a:b@example.org','https://example.org/v1/chat/completions'])
    assert.throws(()=>normalizeBase('compatible',v));
});
test('A gateway sharing agents or losing the dedicated observer never receives a duty chat',async t=>{
  const {config,manage,control,calls,api,allow}=await setup(t);
  const expected=['openclaw','openclaw/default','openclaw/ops-observer'].map(id=>({id}));
  const candidate={...config,kind:'openclaw',model:'openclaw/ops-observer',backup:''};
  await manage('test',{...candidate,kind:'compatible'},400);
  control.models=[...expected,{id:'openclaw/main'}];
  await manage('apply',candidate,502);
  control.models=expected.slice(0,2);
  await manage('apply',candidate,502);
  assert.equal(calls.filter(x=>x.model).length,0);
  control.models=expected;
  await manage('apply',candidate);await allow();
  assert.equal(calls.filter(x=>x.model).length,1);
  control.models.push({id:'openclaw/qc'});
  const response=await api('chat',{askModel:true,text:'只能交给独立值班实例'});
  assert.equal(response.model,false);
  assert.equal(calls.filter(x=>x.model).length,1);
  assert.equal(calls.at(-1).path,'/v1/models');
});

test('Topics isolate history and plans, keep the main inbox and discard stale replies',async t=>{
  const {api,config,manage,stamp,allow,calls,operator,control,restart}=await setup(t);
  await manage('apply',config);await allow();
  const {id}=await api('thread',{title:'巡检交接',pinned:true,persona:'coach',prompt:'列举风险'});
  await api('thread',{title:'越权'},403,operator);
  await api('chat',{text:'总览的私有问题'});
  const v=await api('view',{thread:id}),topic={thread:id,threadRevision:v.current.revision};
  assert.equal(v.threads[0].id,id);assert.equal(v.messages.length,0);
  await api('chat',{...topic,text:'查看值班情况'});
  const ask={...topic,text:'整理交接内容',askModel:true,...await stamp()};
  await api('chat',ask);
  assert.doesNotMatch(calls.at(-1).payload,/总览的私有问题/);
  assert.match(calls.at(-1).payload,/查看值班情况/);
  assert.match(calls.at(-1).payload,/列举风险/);
  const results=await api('view',{q:'交接内容'});
  assert.equal(results.threads.length,1);assert.ok(results.threads[0].hit);
  assert.equal(results.messages.length,1);
  const a=await api('chat',{text:'授权助手调整并发'});
  const b=await api('chat',{...topic,text:'授权助手调整并发'});
  assert.ok(a.plan.id&&b.plan.id);
  const gate=Promise.withResolvers();
  control.wait=gate.promise;
  const n=calls.length;
  const delayed=api('chat',ask,409);
  for(let i=0;i<100&&calls.length===n;i++)await new Promise(r=>setTimeout(r,5));
  assert.ok(calls.length>n);
  await api('clear',{thread:id,confirm:true,revision:'stale'},409);
  await api('clear',{thread:id,confirm:true,revision:topic.threadRevision});
  gate.resolve();await delayed;
  await api('chat',ask,409);
  await api('confirm',{id:b.plan.id,confirmed:true},404);
  await api('confirm',{id:a.plan.id,confirmed:true});
  await restart();
  const latest=await api('view',{thread:id});
  assert.equal(latest.messages.length,0);
  assert.equal(latest.current.prompt,'列举风险');
  await api('thread',{id,revision:latest.current.revision,remove:true});
  await api('view',{thread:id},404);
  await api('thread',{id:'main',revision:'initial',remove:true},400);
});
test('Model analysis receives one validated ephemeral document or image, never interprets it as an operation',async t=>{
  const {api,config,manage,stamp,allow,calls,control}=await setup(t,true);
  await manage('apply',config);
  const file={name:'值班.md',data:Buffer.from('仅此文档内容').toString('base64')};
  const ask={text:'分析附件',file,askModel:true,...await stamp()};
  calls.length=0;
  await api('chat',{...ask,askModel:false},400);
  for(const f of [{...file,name:'../sample.md'},{...file,name:'fake.png'},{...file,data:Buffer.from('token=hidden').toString('base64')}]){
    await api('chat',{...ask,file:f},400);
  }
  assert.equal(calls.length,0);
  assert.equal((await api('chat',ask)).answer,'检查完成');
  assert.match(calls[0].payload,/仅此文档内容/);
  const v=await api('view');
  assert.equal(v.messages.at(-1).attachment,file.name);
  assert.doesNotMatch(JSON.stringify(v),/仅此文档内容/);
  await allow();
  control.reply=JSON.stringify({answer:'图片已分析',intent:{kind:'capacity',node:'mini-00',value:3}});
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aV0AAAAASUVORK5CYII=';
  const r=await api('chat',{...ask,...await stamp(),file:{name:'设备.png',data:png}});
  assert.equal(r.answer,'图片已分析');assert.equal(r.plan,undefined);
  assert.equal(JSON.parse(calls.at(-1).payload).messages[1].content[1].image_url.url,'data:image/png;base64,'+png);
  assert.ok(!JSON.stringify(await api('view')).includes(png));
});
test('SSE transmits just the answer, cancellation aborts the request and stores no partial response',async t=>{
  const {api,config,manage,stamp,operator,control,pool}=await setup(t);
  await manage('apply',config);
  const second=pool().access.issue({id:'another',role:'admin'},master).token;
  const ask={text:'总结本次值班',askModel:true,...await stamp()};
  const chunk=content=>'data: '+JSON.stringify({choices:[{delta:{content,reasoning_content:'隐藏内容'}}]})+'\r\n\r\n';
  const gate=Promise.withResolvers();
  control.stream=res=>{
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const bytes=Buffer.from(chunk('{"answer":"正在分析'));
    res.write(bytes.subarray(0,bytes.indexOf('在')+1));
    res.write(bytes.subarray(bytes.indexOf('在')+1));
    gate.resolve();
  };
  const d={generation:'first'};
  const chat=api('chat',{...ask,...d});
  await gate.promise;
  await api('stop',d,403,operator);
  assert.deepEqual(await api('stop',d,200,second),{active:false});
  assert.equal((await api('progress',d)).preview,'正在分析');
  assert.equal((await api('view')).messages.length,0);
  await api('stop',d);
  assert.deepEqual(await chat,{stopped:true});
  assert.equal((await api('view')).messages.length,0);
  control.stream=res=>{
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(chunk('{"answer":"生成完毕",')+chunk('"intent":{"kind":"pause"}}')+'data: [DONE]\n\n');
  };
  const r=await api('chat',{...ask,generation:'second'});
  assert.equal(r.answer,'生成完毕');assert.equal(r.plan,undefined);
  assert.deepEqual(await api('progress',{generation:'second'}),{active:false});
  control.stream=res=>{
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(chunk('{"answer":"没有结束'));
  };
  assert.equal((await api('chat',{...ask,generation:'third'})).model,false);
  assert.doesNotMatch(JSON.stringify((await api('view')).messages),/隐藏内容|没有结束/);
  control.stream=res=>{
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const pending={choices:[{delta:{tool_calls:[{id:'still-running'}]},finish_reason:'stop'}]};
    res.end(chunk('{"answer":"不完整建议","intent":{"kind":"pause"}}')+'data: '+JSON.stringify(pending)+'\n\ndata: [DONE]\n\n');
  };
  const last=await api('chat',{...ask,generation:'fourth'});
  assert.equal(last.model,false);assert.equal(last.plan,undefined);
  assert.doesNotMatch(JSON.stringify((await api('view')).messages),/不完整建议|still-running/);
});
