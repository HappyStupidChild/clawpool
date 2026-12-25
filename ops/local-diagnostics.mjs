// Read-only macOS host checks. Never propagate process output, endpoints, paths or secrets.
import {execFile} from 'node:child_process';
import {constants,existsSync,statSync} from 'node:fs';
import {access,open} from 'node:fs/promises';
import {request} from 'node:http';
import {connect} from 'node:net';
import {homedir,networkInterfaces} from 'node:os';
import {join,resolve} from 'node:path';
import {parseEnv,promisify} from 'node:util';
import {inspectWorkerLan} from './check-worker-lan.mjs';
import {containerRoster} from '../lib/local-status.mjs';
import {isReleaseVersion,releaseVersion} from '../lib/protocol.mjs';

const here=import.meta.dirname, root=resolve(here,'..');
const exec=promisify(execFile);
const ids=containerRoster.map(c=>c.id);
const agents={worker:'local.clawpool.worker',openclaw:'ai.openclaw.gateway',paperclip:'local.clawpool.paperclip',
  bullmq:'local.clawpool.bullmq',temporal:'local.clawpool.temporal'};
const loopback='127.0.0.1';

async function file(path){
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const info=await fd.stat();
    if(!info.isFile()||info.size>65536)throw Error();
    return await fd.readFile('utf8');
  }finally{await fd.close()}
}
const attempt=async fn=>{try{return await fn()}catch{return null}};
// Some clients leave an unresolved promise after the peer closes mid-response.
async function within(fn,ms){
  let timer;
  try{
    return await Promise.race([attempt(fn),new Promise(resolve=>{timer=setTimeout(resolve,ms,null)})]);
  }finally{clearTimeout(timer)}
}
const run=(bin,args)=>exec(bin,args,{
  timeout:1400,killSignal:'SIGKILL',maxBuffer:256*1024,encoding:'utf8',
  env:{HOME:homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C'}
}).then(v=>v.stdout.trim());

async function readAgents(home){
  if(process.platform!=='darwin')return {};
  // Avoid process environments and service credentials. Query only startup metadata.
  const [list,disabled]=await Promise.all([
    run('/bin/launchctl',['list']),
    attempt(()=>run('/bin/launchctl',['print-disabled','gui/'+process.getuid()]))
  ]);
  const running=new Set(list.split('\n').filter(l=>/^[1-9]\d*\s/.test(l)).map(l=>l.trim().split(/\s+/).at(-1)));
  const rows=await Promise.all(Object.entries(agents).map(async ([key,label])=>{
    const path=join(home,'Library/LaunchAgents',label+'.plist');
    const [keep,registered,program]=await Promise.all(['KeepAlive','Label','ProgramArguments.0'].map(
      name=>attempt(()=>run('/usr/bin/plutil',['-extract',name,'raw','-o','-',path]))
    ));
    const executable=program?.startsWith('/')&&await attempt(async()=>{
      await access(program,constants.X_OK);
      return statSync(program).isFile();
    });
    const enabled=disabled!==null&&!disabled.includes('"'+label+'" => disabled');
    return [key,{configured:existsSync(path),running:running.has(label),keep:!!(keep==='true'&&registered===label&&executable&&enabled)}];
  }));
  return Object.fromEntries(rows);
}
async function containers(home){
  const socket=[join(home,'.docker/run/docker.sock'),'/var/run/docker.sock'].find(p=>statSync(p,{throwIfNoEntry:false})?.isSocket());
  if(!socket)return null;
  const cli=['/Applications/Docker.app/Contents/Resources/bin/docker','/usr/local/bin/docker','/opt/homebrew/bin/docker','/usr/bin/docker'].find(existsSync);
  if(!cli)return null;
  const docker=args=>run(cli,['--host','unix://'+socket,...args]);
  const names=containerRoster.map(c=>c.name);
  const format=['{{.Name}}','{{.State.Status}}','{{if .State.Health}}{{.State.Health.Status}}{{end}}',
    '{{.HostConfig.RestartPolicy.Name}}','{{json .NetworkSettings.Ports}}',
    '{{range .Mounts}}{{if eq .Destination "/app/config.yaml"}}{{json .Source}}{{end}}{{end}}'].join('\t');
  let data;
  try{data=await docker(['inspect','--type','container','--format',format,...names])}
  catch(e){
    // Docker still returns the other rows when one or more services are missing.
    if(e.killed||!e.stdout?.trim()){
      return await attempt(()=>docker(['version','--format','{{.Server.Version}}']))?{}:null;
    }
    data=e.stdout;
  }
  const rows={};
  for(const line of data.split('\n')){
    const [name,status,health,restart,ports,source]=line.split('\t');
    const id=ids[names.indexOf(name.slice(1))];
    if(!id)continue;
    rows[id]={status,health,restart,ports:JSON.parse(ports)??{},source:source?JSON.parse(source):null};
  }
  return rows;
}

// Direct requests have no cookies, authentication, redirects, proxy or remote DNS.
function http(port,path,post=false){
  return new Promise((ok,fail)=>{
    const req=request({hostname:loopback,port,path,agent:false,signal:AbortSignal.timeout(1800),
      method:post?'POST':'GET',headers:post?{'Content-Type':'application/json','Content-Length':2}:{}},res=>{
      if(res.statusCode!==200){res.destroy();return fail(Error())}
      const chunks=[];
      let size=0;
      res.on('error',fail);
      res.on('data',chunk=>{
        if((size+=chunk.length)>65536){res.destroy();fail(Error())}
        else chunks.push(chunk);
      });
      res.on('end',()=>{try{ok(JSON.parse(Buffer.concat(chunks).toString()))}catch{fail(Error())}});
    });
    req.on('error',fail);
    req.end(post?'{}':undefined);
  });
}
function tcp(host,port){
  return new Promise(ok=>{
    const socket=connect({host,port,timeout:1200});
    const finish=success=>{socket.destroy();ok(success)};
    socket.once('error',()=>finish(false)).once('timeout',()=>finish(false)).once('connect',()=>finish(true));
  });
}
const runtime={
  containers,readAgents,http,tcp,checkWorkerLan:inspectWorkerLan,
  addresses:()=>Object.values(networkInterfaces()).flat().filter(n=>n?.family==='IPv4').map(n=>n.address),
  lan:async()=>parseEnv(await file(join(here,'worker-lan.env'))).CLAWPOOL_PRIVATE_IP,
  client:async()=>!existsSync('/Applications/RustDesk.app/Contents/MacOS/RustDesk')?'absent':
    await attempt(()=>run('/usr/bin/pgrep',['-U',String(process.getuid()),'-x','RustDesk']))?'running':'stopped',
  modelConfig:async path=>{
    if(!['litellm-local.yaml','litellm.yaml'].some(f=>path===join(root,'observability',f)))return 'unknown';
    const yaml=await file(path);
    if(/^model_list:\s*\[\]\s*$/m.test(yaml)&&/^ +store_model_in_db: false\s*$/m.test(yaml))return 'empty';
    return /^ +- model_name: \S/m.test(yaml)?'configured':'unknown';
  }
};
const result=(state,detail)=>({state,detail});
const ok=detail=>result('ok',detail), warn=detail=>result('warn',detail),
  error=detail=>result('error',detail), unknown=detail=>result('unknown',detail);
function healthy(row,id){
  return row?.status==='running'&&((row.health||['pool','db','redis'].includes(id))?row.health==='healthy':true);
}
function binding(row,port,host,protocol='tcp'){
  const ports=row.ports[port+'/'+protocol];
  return ports?.length===1&&ports[0].HostIp===host&&ports[0].HostPort===String(port);
}
function agentStatus(agent){
  if(!agent)return unknown('无法读取登录启动项');
  if(!agent.running)return error('登录服务未运行，请检查启动项');
  if(!agent.keep)return warn('进程运行中，未确认登录后自动恢复');
  return ok('进程运行中，已配置登录后自动恢复');
}
function inventory(rows,jobs,ip,queues){
  const containers=ids.map(id=>{
    const row=rows?.[id];
    if(!row)return {id,status:rows?'missing':'unknown',health:'unknown',restart:'unknown'};
    const status=['running','paused','created','restarting','exited','dead','removing'].includes(row.status)?row.status:'unknown';
    const health=!row.health?'none':['healthy','unhealthy','starting'].includes(row.health)?row.health:'unknown';
    const restart=['always','unless-stopped','on-failure','no'].includes(row.restart)?row.restart:'unknown';
    return {id,status,health,restart};
  });
  const hosts=['worker','openclaw','paperclip'].filter(id=>{
    const job=jobs?.[id];
    return job?.configured||job?.keep||job?.running;
  });
  return {engine:!!rows,edgeConfigured:!!ip,containers,hosts,queues};
}

export async function inspectLocal(io=runtime,timeout=4500){
  const bounded=fn=>within(fn,timeout);
  const home=process.env.CLAWPOOL_USER_HOME||homedir();
  const [rows,jobs,ip,addresses]=await Promise.all([
    bounded(()=>io.containers(home)),bounded(()=>io.readAgents(home)),
    bounded(io.lan),bounded(io.addresses)
  ]);
  const valid=ids.filter(id=>healthy(rows?.[id],id));
  const restart=id=>['unless-stopped','always'].includes(rows?.[id]?.restart);
  const group=(members,probe)=>async()=>{
    if(!rows)return unknown('Docker 不可用，等待恢复');
    if(!members.every(id=>valid.includes(id)))return error('容器缺失、未运行或尚未就绪');
    const r=await probe();
    return r.state==='ok'&&!members.every(restart)?warn('容器运行中，请核对自动重启策略'):r;
  };
  const port=(id,p)=>binding(rows[id],p,loopback);
  // Redis and Temporal share a Compose project but may be deployed independently.
  // Retain the traditional combined check and keep the individual results for policy.
  const queues=Promise.all(['redis','temporal'].map(async id=>{
    const ports=id==='redis'?[6379]:[7233,8233];
    const job=id==='redis'?'bullmq':'temporal';
    const probe=group([id],async()=>{
      if(!ports.every(p=>port(id,p))||!(await io.tcp(loopback,ports[0])))return error('请检查队列服务的本机端口');
      if(!jobs)return unknown('无法核对队列连接器');
      if(!jobs[job]?.running)return error('队列端口可用，连接器未运行');
      if(!jobs[job].keep)return warn('请核对连接器登录启动项');
      return ok('队列端口可用，连接器运行中');
    });
    const measured=await bounded(probe);
    return {id,state:measured?.state??'error'};
  }));
  // Share the same read-only handshake between both probes. A development
  // checkout can be ahead of Docker while both live endpoints agree.
  const direct=valid.includes('pool')&&port('pool',4310)?bounded(async()=>{
    const hello=await io.http(4310,'/api/worker/hello',true);
    if(hello?.service==='ClawPool'&&hello.purpose==='worker'&&isReleaseVersion(hello.version))return hello.version;
    return null;
  }):null;
  const check={
    docker:()=>{
      if(!rows)return error('无法连接本机 Docker 引擎');
      if(valid.length!==ids.length)return error(valid.length+' / '+ids.length+' 个容器运行正常');
      if(!ids.every(restart))return warn('部分容器未配置自动重启');
      return ok('全部 '+ids.length+' 个容器运行正常，已配置自动重启');
    },
    pool:group(['pool'],async()=>{
      if(!port('pool',4310))return error('请检查控制端的本机端口绑定');
      const [health,version]=await Promise.all([io.http(4310,'/healthz'),direct]);
      if(health?.ok!==true)return error('调度端健康检查失败，请核对本机容器');
      if(!version)return error('调度端执行机握手失败，请检查本机服务');
      return version===releaseVersion?ok('健康检查通过，版本与本机源码一致'):
        warn('调度端运行正常，Docker '+version+' 与体检脚本 '+releaseVersion+' 版本不同');
    }),
    edge:async()=>{
      if(!ip||!addresses)return unknown('无法读取局域网入口配置');
      if(!addresses.includes(ip))return error('本机网络地址已变化，请更新入口和接入配置');
      return group(['edge'],async()=>{
        if(!binding(rows.edge,9443,ip))return error('入口端口与本机配置不一致');
        let verified;
        try{verified=await io.checkWorkerLan(ip,join(here,'worker-lan-root.crt'),{timeout:2000})}
        catch(e){
          return error(e?.ingressStage==='isolation'?'执行机握手通过，管理端隔离检查失败，请核对入口路由':'请核对入口地址、证书信任和执行机握手');
        }
        if(!isReleaseVersion(verified?.version))return error('入口握手未返回有效版本');
        const version=await direct;
        if(!version)return warn('入口握手和隔离通过，等待本机调度端恢复后核对版本');
        if(version!==verified.version)return error('入口与本机调度端的运行版本不同，请核对代理目标');
        const expiry=verified.leafExpiresAt;
        if(!Number.isFinite(expiry))return ok('证书、执行机握手和管理端隔离检查通过');
        const date=new Date(expiry).toISOString().slice(0,16).replace('T',' ')+' UTC';
        return expiry-Date.now()<=3600000?warn('检查续签，证书到期 '+date):ok('握手和隔离通过，证书到期 '+date);
      })();
    },
    worker:()=>agentStatus(jobs?.worker),
    openclaw:()=>agentStatus(jobs?.openclaw),
    remote:group(['hbbs','hbbr'],async()=>{
      const host=rows.hbbs.ports['21116/tcp']?.[0]?.HostIp;
      if(!addresses?.includes(host)||!binding(rows.hbbs,21116,host,'udp')||
        ![21115,21116,21117].every(p=>binding(p===21117?rows.hbbr:rows.hbbs,p,host)))return error('注册或中继绑定异常，请核对本机网络');
      if(!(await Promise.all([21115,21116,21117].map(p=>io.tcp(host,p)))).every(Boolean))return error('注册或中继端口连接失败');
      const state=await io.client();
      if(state==='absent')return warn('注册和中继端口可用，未发现桌面客户端');
      return state==='running'?ok('注册和中继端口可用，客户端运行中，待实连'):warn('注册和中继端口可用，桌面客户端未运行');
    }),
    monitor:group(['grafana','prometheus'],async()=>port('grafana',3000)&&(await io.http(3000,'/api/health'))?.database==='ok'
      ?ok('监控容器运行中，Grafana 数据库正常'):error('请检查 Grafana 健康状态和本机端口')),
    gateway:group(['litellm','db'],async()=>{
      const health=port('litellm',4000)&&await io.http(4000,'/health/readiness');
      if(health?.status!=='healthy'||health.db!=='connected')return error('模型网关或数据库未就绪');
      const models=await attempt(()=>io.modelConfig(rows.litellm.source));
      if(models==='empty')return warn('网关与数据库正常，尚未配置模型');
      return models==='configured'?ok('网关与数据库正常，未调用模型'):warn('网关与数据库正常，未确认模型清单');
    }),
    queues:async()=>{
      const states=(await queues).map(q=>q.state);
      if(states.includes('error'))return error('请分别核对 Redis、Temporal 和对应连接器');
      if(states.includes('unknown'))return unknown('无法核对队列服务或连接器');
      if(states.includes('warn'))return warn('请核对队列服务和连接器的自启设置');
      return ok('队列端口可用，两个连接器均在运行');
    },
    paperclip:async()=>{
      if((await io.http(3110,'/api/health'))?.status!=='ok')return error('服务尚未就绪');
      return agentStatus(jobs?.paperclip);
    }
  };
  const checks=await Promise.all(Object.entries(check).map(async ([id,fn])=>({
    id,...(await bounded(fn)??error('检测失败或超时，请检查本机服务'))
  })));
  return {checks,inventory:inventory(rows,jobs,ip,await queues)};
}
if(import.meta.main){
  const {checks}=await inspectLocal();
  console.log(JSON.stringify({checks},null,2));
  if(checks.some(c=>c.state==='error'))process.exitCode=1;
}
