// Run explicitly after installing the pinned npm packages. Never touch a user's Gateway.
import {createMachine} from '../lib/machine.mjs';
import {executeAssignment,executeOpenClaw} from '../lib/worker.mjs';
import {platformPackages} from '../ops/packages.mjs';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync,symlinkSync} from 'node:fs';
import {execFileSync,spawn} from 'node:child_process';
import {join,resolve,dirname,delimiter} from 'node:path';
import {createServer} from 'node:net';
import {createServer as httpServer} from 'node:http';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';

const services=process.argv[2]==='--services';
if(process.argv.length!==(services?3:2))throw Error('用法 node qa/official-packages.mjs [--services]');
const root=resolve(import.meta.dirname,'..');
const temp=join(root,'.local','tmp');
mkdirSync(temp,{recursive:true,mode:0o700});
const home=mkdtempSync(join(temp,'official-'));
const state=join(home,'.openclaw');
const file=join(state,'openclaw.json');
const cli=id=>join(root,'upstream','npm',id,'node_modules','.bin',id);
const expected=id=>JSON.parse(readFileSync(join(root,'upstream','npm',id,'package.json'))).dependencies[id];
const env={HOME:home,TMPDIR:home,PATH:[dirname(cli('openclaw')),home,'/usr/bin','/bin'].join(delimiter),
  OPENCLAW_STATE_DIR:state,OPENCLAW_CONFIG_PATH:file,WORKER_MANAGED:'1',WORKER_REMOVABLE:'reviewer',
  PAPERCLIP_NO_BROWSER:'1',PAPERCLIP_TELEMETRY_DISABLED:'1',PAPERCLIP_UPDATE_CHECK:'0'};
const call=(id,...args)=>execFileSync(cli(id),args,{env,cwd:home,timeout:60000,encoding:'utf8'}).trim();
const host='127.0.0.1';
const unused=createServer(s=>s.destroy());
const shutdown=new AbortController();
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>shutdown.abort());

async function unusedPort(){
  const server=createServer().listen(0,host);
  await once(server,'listening');
  const {port}=server.address();
  await new Promise(resolve=>server.close(resolve));
  return port;
}

// Start only an isolated foreground service. Keep generated secrets and logs private.
async function withService(id,args,port,path,check,verify){
  shutdown.signal.throwIfAborted();
  const child=spawn(cli(id),args,{env:{...env,PORT:String(port)},cwd:home,detached:true,stdio:'ignore'});
  const exited=new Promise(resolve=>child.once('close',resolve));
  let failed;
  child.on('error',err=>{failed=err;});
  const end=Date.now()+90000;
  try{
    while(Date.now()<end){
      await sleep(250,undefined,{signal:shutdown.signal});
      if(failed)throw failed;
      if(child.exitCode!==null||child.signalCode)throw Error(id+' 服务提前退出，请核对平台依赖及 Node 版本');
      const response=await fetch('http://'+host+':'+port+path,{redirect:'error',signal:AbortSignal.timeout(2000)}).catch(()=>null);
      if(!response)continue;
      const payload=await response.json().catch(()=>null);
      if(response.ok&&check(payload))return await verify();
    }
    throw Error(id+' 未按时就绪');
  }finally{
    if(child.pid&&child.exitCode===null&&!child.signalCode)child.kill('SIGTERM');
    const timer=setTimeout(()=>{if(child.pid)try{process.kill(-child.pid,'SIGKILL');}catch{}},8000);
    await exited;
    clearTimeout(timer);
    // A launcher can exit before its child process.
    if(child.pid)try{process.kill(-child.pid,'SIGTERM');}catch{}
  }
}

async function checkPaperclip(){
  const data=join(home,'paperclip');
  const db=join(data,'instances/default/db');
  mkdirSync(db,{recursive:true,mode:0o700});
  // Use the shipped initdb and the same local defaults as Paperclip. Disable the
  // system PostgreSQL socket so all transient files stay inside this directory.
  const [pg]=platformPackages('paperclipai');
  const initdb=join(root,'upstream/npm/paperclipai/node_modules',pg,'native/bin/initdb');
  const pw=join(home,'db-bootstrap');
  writeFileSync(pw,'paperclip\n',{mode:0o600});
  execFileSync(initdb,['--pgdata='+db,'--username=paperclip','--auth=password','--pwfile='+pw,
    '--locale=C','--encoding=UTF8','--set=unix_socket_directories=','--set=listen_addresses='+host],
    {cwd:home,env,timeout:60000});
  rmSync(pw);
  const port=await unusedPort();
  await withService('paperclipai',['onboard','--yes','--bind','loopback','--no-install-service','--data-dir',data],
    port,'/api/health',status=>status?.status==='ok'&&status.deploymentMode==='local_trusted',()=>{
      const config=JSON.parse(readFileSync(join(data,'instances/default/config.json')));
      assert.equal(config.database.mode,'embedded-postgres');
      assert.equal(config.database.embeddedPostgresDataDir,db);
      assert.equal(config.server.port,port);
      console.log('Paperclip 本机首次初始化、内嵌 PostgreSQL、迁移和 /api/health 已通过');
    });
}

async function checkWorker(machine){
  const marker='clawpool-'+randomBytes(12).toString('hex');
  let calls=0;
  const provider=httpServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    if(req.url!=='/v1/chat/completions'||!raw.includes(marker)){res.writeHead(400);res.end();return;}
    calls++;
    res.writeHead(200,{'content-type':'text/event-stream'});
    for(const choice of [{delta:{role:'assistant',content:'clawpool-ready'},finish_reason:null},{delta:{},finish_reason:'stop'}]){
      const chunk={id:'chatcmpl-local',model:'clawpool',object:'chat.completion.chunk',
        created:Math.floor(Date.now()/1000),choices:[{index:0,...choice}]};
      res.write('data: '+JSON.stringify(chunk)+'\n\n');
    }
    res.end('data: [DONE]\n\n');
  }).listen(0,host);
  try{
    await once(provider,'listening');
    const port=await unusedPort();
    const settings={
      gateway:{mode:'local',bind:'loopback',port,auth:{mode:'token',token:randomBytes(32).toString('hex')},controlUi:{enabled:false}},
      logging:{file:join(home,'gateway.log')},discovery:{mdns:{mode:'off'}},update:{checkOnStart:false},tools:{deny:['*']},
      agents:{defaults:{model:{primary:'fixture/clawpool'},workspace:join(home,'workspace'),skipBootstrap:true,heartbeat:{every:'0m'}}},
      models:{mode:'replace',catalogRefresh:{enabled:false},providers:{fixture:{
        baseUrl:'http://'+host+':'+provider.address().port+'/v1',api:'openai-completions',apiKey:'local-fixture',
        models:[{id:'clawpool',name:'clawpool',contextWindow:128000,maxTokens:8192}]}}}
    };
    writeFileSync(file,JSON.stringify(settings),{mode:0o600});
    Object.assign(env,{OPENCLAW_DISABLE_BONJOUR:'1',OPENCLAW_SKIP_CHANNELS:'1',
      OPENCLAW_SKIP_CRON:'1',OPENCLAW_SKIP_BROWSER_CONTROL_SERVER:'1'});
    await withService('openclaw',['gateway','run'],port,'/readyz',()=>true,async()=>{
      await machine.refresh();
      const job={id:'test',agent:'main',prompt:marker,timeoutSec:60};
      const reply=await executeAssignment(machine,job,()=>executeOpenClaw(job,shutdown.signal));
      assert.equal(reply,'clawpool-ready');
      assert.equal(calls,1);
      console.log('真实 Worker 执行器通过 PATH 调用 OpenClaw Gateway，已核对一次请求及回传。模型响应由回环测试服务生成。');
    });
  }finally{provider.close();provider.closeAllConnections();}
}

try{
  // The Worker filters CLI environment variables. Keep the official executable
  // on PATH, but pin its Node interpreter and private temporary root in this run.
  symlinkSync(process.execPath,join(home,'runtime'));
  writeFileSync(join(home,'node'),'#!/bin/sh\nexport OPENCLAW_INTERNAL_WORKER_TMPDIR="$HOME/oc-tmp" OPENCLAW_NODE_UPDATE_RESPAWNED=1\nexec "$HOME/runtime" "$@"\n',{mode:0o700});
  process.env=env;
  unused.listen(0,host);
  await once(unused,'listening');
  mkdirSync(state,{mode:0o700});
  writeFileSync(file,JSON.stringify({gateway:{mode:'local',bind:'loopback',port:unused.address().port}}),{mode:0o600});
  assert.equal(call('paperclipai','--version'),expected('paperclipai'));
  assert.match(call('paperclipai','onboard','--help'),/--data-dir/);
  console.log('Paperclip CLI',expected('paperclipai'),'已核对版本和初始化命令');
  const machine=createMachine({id:'local-check',agents:['main','reviewer'],env,directory:home,identify:async()=>({})});
  const apply=async kind=>{
    const result=await machine.command({id:'local',kind,args:{agent:'reviewer'}});
    assert.equal(result.ok,true,kind+' '+result.message);
    assert.equal(machine.snapshot.version,expected('openclaw'));
    assert.equal(machine.snapshot.ready,false);
    const agents=JSON.parse(call('openclaw','agents','list','--json'));
    assert.deepEqual(agents.map(a=>a.id).sort(),kind==='agent.add'?['main','reviewer']:['main']);
    assert.deepEqual(machine.roster.sort(),agents.map(a=>a.id).sort());
    console.log('OpenClaw',machine.snapshot.version,kind,'已核对',machine.roster.join(', '));
  };
  await apply('agent.add');
  await apply('agent.remove');
  if(services){
    await checkPaperclip();
    await checkWorker(machine);
  }
  console.log('临时配置验证通过。未使用业务 Gateway 或外部模型。');
}finally{
  unused.close();
  rmSync(home,{recursive:true,force:true});
}
