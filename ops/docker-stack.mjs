// Static inspection never resolves service env files. Only explicit up/offline/status use deployment settings.
import {execFileSync} from 'node:child_process';
import {readFileSync, existsSync, statSync} from 'node:fs';
import {connect, isIPv4} from 'node:net';
import {join, resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {parseEnv} from 'node:util';

const root=resolve(import.meta.dirname,'..');
const local='127.0.0.1';
const profiles={
  pool:{file:'ops/compose.yaml',services:['pool']},
  redis:{file:'connectors/compose.yaml',services:['redis']},
  temporal:{file:'connectors/compose.yaml',services:['temporal']},
  monitor:{file:'observability/compose.yaml',services:['prometheus','grafana'],env:'observability/monitor.env'},
  gateway:{file:'observability/gateway.yaml',services:['db','litellm'],env:'observability/gateway.env'},
  remote:{file:'ops/rustdesk.yaml',services:['hbbs','hbbr']}
};
const names=Object.keys(profiles);
const help='用法 node ops/docker-stack.mjs check [all|组名] | pull <all|组名> | build [pool] | up <组名> | offline pool | status <组名>\n组名 '+names.join('、')+'。部署步骤见 docs/docker-stack.md';
const preview={RUSTDESK_BIND:local,RUSTDESK_HOST:'example.invalid',OPENAI_API_KEY:'config-only',
  LITELLM_MASTER_KEY:'config-only',LITELLM_SALT_KEY:'config-only',LITELLM_DB_PASSWORD:'config-only'};
const runtime=Object.fromEntries(Object.entries(process.env).filter(([k])=>
  /^(PATH|HOME|USER|TMPDIR|LANG|XDG_\w+|DOCKER_\w+|BUILDKIT_\w+|BUILDX_\w+|SSH_AUTH_SOCK|SSL_CERT_FILE|HTTPS?_PROXY|NO_PROXY)$/i.test(k)));

export function plan([action='check',name,...extra]){
  name??=action==='check'?'all':action==='build'?'pool':'';
  if(extra.length || !['check','pull','build','up','offline','status'].includes(action)
    || (name==='all'?!['check','pull'].includes(action):!names.includes(name))
    || (['build','offline'].includes(action)&&name!=='pool'))throw Error(help);
  return {action,targets:name==='all'?names:[name]};
}
export function buildHint(args,diagnostic){
  if(args[0]!=='build'&&!args.includes('--build'))return '';
  if(!/failed to resolve source metadata|failed to fetch anonymous token|dial tcp|i\/o timeout|network is unreachable|TLS handshake timeout|no such host|registry-1\.docker\.io/i.test(diagnostic))return '';
  return '。请检查镜像仓库连接和 Docker 代理。本机已有本次发布的控制端镜像时，可执行 npm run docker:stack -- offline pool';
}
function docker(args,message,env=runtime,timeout=12000){
  try{
    return execFileSync('docker',args,{cwd:root,env,encoding:'utf8',timeout,maxBuffer:8*1024*1024,
      stdio:['ignore','pipe','pipe']}).trim();
  }catch(e){
    // Compose diagnostics can contain interpolated credentials.
    if(e.code==='ENOENT')throw Error('找不到 docker，请先安装 Docker CLI 和 Compose 插件');
    const hint=buildHint(args,[e.stdout,e.stderr].join(' '));
    throw Error(message+(e.code==='ETIMEDOUT'?'（超时）':'')+hint);
  }
}
function compose(name,live,empty=false){
  const {env}=profiles[name],file=empty?'observability/gateway-local.yaml':profiles[name].file;
  let vars=runtime;
  if(!live)vars={...runtime,...preview};
  else if(name==='remote'){
    const {RUSTDESK_BIND,RUSTDESK_HOST}=process.env;
    if(!isIPv4(RUSTDESK_BIND??'')||RUSTDESK_BIND==='0.0.0.0'||
       !/^[a-z0-9][a-z0-9.-]*$/i.test(RUSTDESK_HOST??''))throw Error('请明确设置 RUSTDESK_BIND 为本机单个 IPv4 地址、RUSTDESK_HOST 为客户端可达的域名或 IPv4');
    vars={...runtime,RUSTDESK_BIND,RUSTDESK_HOST};
  }else if(live&&env){
    let config;
    try{config=parseEnv(readFileSync(join(root,env),'utf8'))}
    catch{throw Error('缺少或无法解析 '+env+'，请按 observability/README.md 初始化')}
    const required=name==='monitor'?['METRICS_TOKEN','GRAFANA_PASSWORD']:
      [...(empty?[]:['OPENAI_API_KEY']),'LITELLM_MASTER_KEY','LITELLM_SALT_KEY','LITELLM_DB_PASSWORD'];
    for(const k of required)if(!config[k]?.trim())throw Error('请在 '+env+' 设置 '+k);
  }else if(live&&name==='pool'&&!existsSync(join(root,'ops/server.env'))){
    throw Error('缺少 ops/server.env，请先执行 node ops/init.mjs <接入地址>');
  }
  const args=['compose','--env-file',live&&env?env:'/dev/null','-f',file];
  return (more,reason,timeout)=>docker([...args,...more],name+' · '+reason,vars,timeout);
}
// Image EXPOSE entries are not host listeners. Verify only actual publications,
// including the absence of any public port for PostgreSQL and Prometheus.
const published={
  pool:['4310/tcp'],redis:['6379/tcp'],temporal:['7233/tcp','8233/tcp'],grafana:['3000/tcp'],
  litellm:['4000/tcp'],hbbs:['21115/tcp','21116/tcp','21116/udp'],hbbr:['21117/tcp'],
  db:[],prometheus:[]
};
function bindings(id,active,host){
  if(active.length!==published[id].length||published[id].some(key=>!active.some(p=>
    p.URL===host&&p.TargetPort===p.PublishedPort&&p.TargetPort+'/'+p.Protocol===key))){
    throw Error(id+' 的端口映射与模板不符，请检查绑定地址、端口、协议和额外发布的端口');
  }
}
const dataVolumes={
  pool:'/app/data',redis:'/data',temporal:'/home/temporal',prometheus:'/prometheus',grafana:'/var/lib/grafana',
  db:'/var/lib/postgresql/data',hbbs:'/root',hbbr:'/root'
};
const configs={
  grafana:{
    '/etc/grafana/provisioning/datasources':'prometheus.yaml',
    '/etc/grafana/provisioning/dashboards':'clawpool.yaml',
    '/var/lib/clawpool/fleet.json':''
  },
  prometheus:{'/etc/prometheus/prometheus.yml':'','/etc/prometheus/clawpool.rules.yml':''},
  litellm:{'/app/config.yaml':''}
};
export function checkMounts(id,volumes=[]){
  const target=dataVolumes[id];
  if(target&&!volumes.some(v=>v.type==='volume'&&v.source&&v.target===target&&!v.read_only)){
    throw Error(id+' 缺少可写持久卷 '+target);
  }
  for(const [dest,file] of Object.entries(configs[id]??{})){
    const v=volumes.find(v=>v.type==='bind'&&v.target===dest);
    const st=v?.read_only&&statSync(join(v.source,file),{throwIfNoEntry:false});
    if(!st||!st.isFile()||!st.size)throw Error(id+' 缺少有效的只读配置挂载 '+join(dest,file));
  }
}
function inspect(name){
  const {file,services}=profiles[name];
  const text=compose(name,false)(['config','--no-env-resolution','--format','json',...services],
    '模板校验失败，请核对 '+file+' 和 Compose 版本');
  const config=JSON.parse(text),images=new Set();
  for(const id of services){
    const s=config.services?.[id];
    if(!s)throw Error(file+' 缺少服务 '+id);
    checkMounts(id,s.volumes);
    bindings(id,(s.ports??[]).map(p=>({
      URL:p.host_ip,TargetPort:p.target,PublishedPort:Number(p.published),Protocol:p.protocol
    })),local);
    if(id==='pool'){
      const base=readFileSync(join(root,'Dockerfile'),'utf8').match(/^FROM (\S+)$/m)?.[1];
      if(s.build?.context!==root||!base||!existsSync(join(root,'.dockerignore')))throw Error('请核对控制端构建目录、Dockerfile 和 .dockerignore');
      images.add(base);
    }else if(!s.image||s.image.endsWith(':latest'))throw Error(id+' 缺少确定的镜像版本');
    else images.add(s.image);
  }
  return [...images];
}
function engine(){
  const host=process.env.DOCKER_HOST&&!process.env.DOCKER_CONTEXT?process.env.DOCKER_HOST:
    docker(['context','inspect','--format','{{.Endpoints.docker.Host}}'],'无法读取 Docker 上下文');
  if(!host.startsWith('unix://'))throw Error('此入口只支持本机 Unix socket。请在部署主机执行并核对 Docker 上下文');
  docker(['version','--format','{{.Server.Version}}'],'无法连接本机 Docker 守护进程，请启动 Docker 并核对当前上下文及访问权限');
}

export function running(name,raw,bind=local){
  let rows;
  try{rows=raw.startsWith('[')?JSON.parse(raw):raw.split('\n').filter(Boolean).map(line=>JSON.parse(line))}
  catch{throw Error('无法解析 docker compose ps 的 JSON 输出')}
  for(const id of profiles[name].services){
    const matches=rows.filter(r=>r?.Service===id);
    const [row]=matches;
    if(matches.length!==1||row.State!=='running')throw Error(id+' 容器缺失、重复或未运行');
    if((row.Health||['pool','db','redis'].includes(id))&&row.Health!=='healthy')throw Error(id+' 健康检查未通过');
    bindings(id,(row.Publishers??[]).filter(p=>p.PublishedPort>0),bind);
  }
}
async function request(port,path){
  try{
    const res=await fetch('http://'+local+':'+port+path,{redirect:'error',signal:AbortSignal.timeout(6000)});
    if(res.ok)return await res.json();
  }catch{}
  throw Error('无法读取本机服务 '+port+path+' 的 JSON 响应');
}
function tcp(port,host=local){
  return new Promise((ok,fail)=>{
    const socket=connect({host,port,timeout:3500});
    const done=err=>{socket.destroy();err?fail(Error('TCP 端口 '+port+' 不可用')):ok()};
    socket.once('error',done).once('timeout',()=>done(true)).once('connect',()=>done(false));
  });
}
// The controller's admin token stays inside its own container. Return counts only.
export const controllerProbe=`
const r=await fetch('http://127.0.0.1:'+process.env.PORT+'/api/readiness',{
  headers:{authorization:'Bearer '+process.env.ADMIN_TOKEN},signal:AbortSignal.timeout(6000),redirect:'error'});
if(!r.ok)process.exit(1);
const v=await r.json();
if(v.demo!==false||!Array.isArray(v.nodes)||typeof v.automaticPass!=='boolean')process.exit(1);
console.log(JSON.stringify({version:v.controllerVersion,count:v.nodes.length,pass:v.automaticPass}));
`;
export async function probe(name,run,http=request,port=tcp){
  const exec=(service,args,why)=>run(['exec','-T',service,...args],why);
  if(name==='pool'){
    if((await http(4310,'/healthz'))?.ok!==true)throw Error('控制端健康检查失败');
    const report=JSON.parse(exec('pool',['node','--input-type=module','-e',controllerProbe],'控制端认证或投产检查接口失败'));
    if(report.version!==JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version||
      !Number.isSafeInteger(report.count)||report.count<0||typeof report.pass!=='boolean')throw Error('控制端版本或投产报告不符');
    return '控制端 API 正常，已登记 '+report.count+' 台。设备自动检查'+(report.pass?'通过':'未通过')+'，现场验证另行执行';
  }
  if(name==='redis'){
    await port(6379);
    if(exec('redis',['redis-cli','--raw','PING'],'Redis PING 失败')!=='PONG')throw Error('Redis 未返回 PONG');
    return 'Redis 已返回 PONG，BullMQ 连接器需另行启动';
  }
  if(name==='temporal'){
    await Promise.all([port(7233),port(8233)]);
    exec('temporal',['temporal','operator','namespace','describe','--namespace','default','--address','127.0.0.1:7233'],'Temporal 默认命名空间查询失败');
    return 'Temporal 开发服务 default 命名空间可查询，UI 端口可连接，连接器需另行启动';
  }
  if(name==='monitor'){
    if((await http(3000,'/api/health'))?.database!=='ok')throw Error('Grafana 数据库未就绪');
    const expr='(up{job="clawpool"} == 1) and on(job,instance) (time() - timestamp(clawpool_available_slots{job="clawpool"}) < 45)';
    const samples=JSON.parse(exec('prometheus',['promtool','query','instant','--format=json','http://127.0.0.1:9090',expr],'Prometheus 查询失败'));
    if(!Array.isArray(samples)||samples.length!==1||samples[0]?.metric?.job!=='clawpool'||samples[0]?.value?.[1]!=='1')
      throw Error('未收到有效的 ClawPool 指标，请核对控制端网络与 METRICS_TOKEN');
    return 'Grafana 数据库正常，Prometheus 已采集控制端近 45 秒的指标';
  }
  if(name==='gateway'){
    const result=await http(4000,'/health/readiness');
    if(result?.status!=='healthy'||result.db!=='connected')throw Error('LiteLLM 或 PostgreSQL 连接未就绪');
    return 'LiteLLM 与 PostgreSQL 连接正常，未调用上游模型';
  }
  if(name==='remote'){
    await Promise.all([21115,21116,21117].map(p=>port(p,process.env.RUSTDESK_BIND)));
    return 'RustDesk 本机 TCP 可连接且 UDP 已映射，未验证外网、UDP 通信或远控会话';
  }
  throw Error(help);
}
async function waitFor(check,seconds){
  const deadline=Date.now()+seconds*1000;
  while(true){
    try{return await check()}
    catch(e){if(Date.now()>=deadline)throw e}
    await sleep(2000);
  }
}
// Check the locally built image without passing server.env or mounting the database.
// The deployed controller reports the protocol version, which may differ from package.json.
const imageProbe=`
import {readFileSync} from 'node:fs';
import {releaseVersion} from '/app/lib/protocol.mjs';
import '/app/lib/http.mjs';
const {name,version}=JSON.parse(readFileSync('/app/package.json','utf8'));
console.log(JSON.stringify({name,version,releaseVersion}));
`;
function verifyLocalImage(run,launch){
  const image=run(['config','--images','pool'],'无法确认 Compose 控制端镜像');
  if(!['clawpool-pool','clawpool-pool:latest'].includes(image))throw Error('离线启动仅支持本项目构建的 clawpool-pool 镜像');
  const meta=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
  const raw=launch(['run','--rm','--pull','never','--network','none','--read-only','--no-healthcheck',
    '--cap-drop','ALL','--security-opt','no-new-privileges','--user','node','--entrypoint','node',
    image,'--input-type=module','-e',imageProbe],
    '无法读取本机 clawpool-pool 镜像，请先联网执行 npm run docker:stack -- build pool');
  let info;
  try{info=JSON.parse(raw)}catch{}
  if(info?.name!=='clawpool'||info.version!==meta.version||info.releaseVersion!==meta.version){
    throw Error('本机镜像与当前控制端版本 '+meta.version+' 不符，未启动服务。请重新构建本次发布的镜像');
  }
}
export function startServices(name,run,{offline=false,launch=docker}={}){
  const up=(ids,options=[])=>run(['up','--detach','--wait','--wait-timeout','150',...options,...ids],
    '启动失败，请核对镜像、端口、网络与容器健康状态。已经启动的服务将保留',1800000);
  const {services}=profiles[name];
  if(offline){
    if(name!=='pool')throw Error(help);
    verifyLocalImage(run,launch);
    return up(services,['--no-build','--pull','never']);
  }
  // Compose hashes omit the contents of environment-backed secrets and bind mounts.
  if(name==='monitor')return up(services,['--force-recreate']);
  if(name==='gateway'){
    up(['db']);
    return up(['litellm'],['--no-deps','--force-recreate']);
  }
  return up(services,name==='pool'?['--build']:[]);
}
// Determine the existing model profile from the running container, never from
// the presence of a key. Only the status command may select the empty model list.
export function localGatewayStatus(read=docker){
  const id=read(['ps','-q','--filter','label=com.docker.compose.project=clawpool-gateway',
    '--filter','label=com.docker.compose.service=litellm'],'无法读取本机网关状态');
  if(!/^[a-f0-9]{12,64}$/.test(id))throw Error('未找到唯一运行中的 LiteLLM 网关，请检查 clawpool-gateway');
  const mounted=read(['inspect','--format','{{range .Mounts}}{{if eq .Destination "/app/config.yaml"}}{{.Source}}{{end}}{{end}}',id],
    '无法确认网关配置挂载');
  if(mounted===join(root,'observability/litellm-local.yaml'))return true;
  if(mounted===join(root,'observability/litellm.yaml'))return false;
  throw Error('运行中的网关使用其他配置目录，请在实际部署目录检查');
}
async function live(name,action){
  const start=action!=='status';
  const empty=!start&&name==='gateway'&&localGatewayStatus();
  const {services}=profiles[name],file=empty?'observability/gateway-local.yaml':profiles[name].file;
  const run=compose(name,true,empty);
  run(['config','--quiet'],'请核对 '+file+' 及实际部署配置');
  if(start){
    if(name==='remote'){
      run(['up','--detach','--wait','--wait-timeout','150','hbbs'],'RustDesk ID 服务启动失败',1800000);
      await waitFor(()=>tcp(21116,process.env.RUSTDESK_BIND),30);
    }
    startServices(name,run,{offline:action==='offline'});
  }
  const result=await waitFor(async()=>{
    const ps=run(['ps','--format','json',...services],'无法读取容器状态');
    running(name,ps,name==='remote'?process.env.RUSTDESK_BIND:local);
    return probe(name,run);
  },start?60:0);
  console.log(name+' · '+result+(empty?' · 本机空模型模板，未验证模型推理':''));
}
async function main(args){
  if(args.length===1&&['--help','-h'].includes(args[0]))return console.log(help);
  const {action,targets}=plan(args);
  docker(['compose','version'],'需要 Docker Compose 插件，请核对 docker compose version');
  if(action!=='check')engine();
  for(const name of targets){
    const images=inspect(name);
    if(action==='check')console.log(name+' · 模板通过 · '+images.join('、'));
    else if(action==='pull'){
      for(const image of images){
        console.log('拉取 '+image);
        docker(['pull',image],'镜像拉取失败，请核对镜像仓库、访问权限与架构',runtime,1800000);
        console.log('已拉取 '+docker(['image','inspect','--format','{{.Id}}',image],'无法确认本机镜像'));
      }
    }else if(action==='build'){
      console.log('正在构建控制端');
      docker(['build','-t','clawpool-pool','.'],'控制端构建失败，请核对基础镜像、构建器与 Dockerfile',runtime,1800000);
      console.log('已构建 '+docker(['image','inspect','--format','{{.Id}}','clawpool-pool'],'未找到控制端镜像'));
    }else await live(name,action);
  }
  if(action==='check')console.log('仅校验模板和本地挂载源，尚未检查部署凭据、镜像下载或服务运行状态');
}
if(import.meta.main)main(process.argv.slice(2)).catch(e=>{
  console.error(e instanceof SyntaxError?'Docker 返回格式无效，未通过验证':e.message);
  process.exitCode=1;
});
