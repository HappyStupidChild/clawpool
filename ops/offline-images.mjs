// Export only image layers by immutable ID. Never inspect process environments,
// copy container files, commit a container or include its volumes.
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream,createWriteStream,existsSync,readFileSync,mkdirSync,mkdtempSync,renameSync,writeFileSync,copyFileSync,statSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {createGzip} from 'node:zlib';
import {once} from 'node:events';

const root=resolve(import.meta.dirname,'..');
const recipes={
  pool:['clawpool','ops/compose.yaml',{pool:'clawpool-pool'}],
  edge:['clawpool-worker-lan','ops/worker-lan.yaml',{edge:'caddy'}],
  queue:['clawpool-connectors','connectors/compose.yaml',{redis:'redis',temporal:'temporalio/temporal'}],
  monitor:['clawpool-monitor','observability/compose.yaml',{prometheus:'prom/prometheus',grafana:'grafana/grafana'}],
  gateway:['clawpool-gateway','observability/gateway.yaml',{db:'postgres',litellm:'ghcr.io/berriai/litellm'}],
  remote:['clawpool-remote','ops/rustdesk.yaml',{hbbs:'ghcr.io/rustdesk/rustdesk-server',hbbr:'ghcr.io/rustdesk/rustdesk-server'}]
};
const sha=/^sha256:[a-f0-9]{64}$/;
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']}).trim();
function localEngine(){
  const endpoint=process.env.DOCKER_HOST&&!process.env.DOCKER_CONTEXT?process.env.DOCKER_HOST:
    docker('context','inspect','--format','{{.Endpoints.docker.Host}}');
  if(!endpoint.startsWith('unix://'))throw Error('请使用本机 Docker 引擎');
}
function check(value,message){if(!value)throw Error(message)}
function metadata(){
  localEngine();
  const images=[];
  for(const [project,yaml,services] of Object.values(recipes)){
    const file=readFileSync(join(root,yaml),'utf8');
    for(const [service,repo] of Object.entries(services)){
      const container=project+'-'+service+'-1';
      const [id,ref]=docker('container','inspect','--format','{{.Image}} {{.Config.Image}}',container).split(' ');
      check(sha.test(id),'无法确认镜像 ID '+service);
      const expected=service==='pool'?repo:[...file.matchAll(/^ +image: (\S+)\s*$/gm)].map(m=>m[1]).find(r=>r.startsWith(repo+':'));
      check(expected&&ref===expected,'容器镜像与模板不一致 '+service);
      const platform=docker('image','inspect','--format','{{.Os}}/{{.Architecture}}',id);
      check(/^linux\/(arm64|amd64)$/.test(platform),'不支持的 Docker 平台');
      if(service==='hbbr'){
        check(images.find(i=>i.service==='hbbs')?.id===id,'RustDesk 的两个容器应使用同一镜像');
        continue;
      }
      images.push({service,ref,id,platform});
    }
  }
  check(new Set(images.map(i=>i.id)).size===9,'请检查所有镜像');
  return images;
}
const fileFor=i=>i.service+'.tar.gz';
const alias=i=>'clawpool-offline/'+i.service+':'+i.id.slice(7);
async function digest(file){
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function save(dir,item){
  const file=join(dir,fileFor(item));
  const child=spawn('docker',['image','save',item.id],{stdio:['ignore','pipe','ignore']});
  try{
    const [[status]]=await Promise.all([once(child,'close'),
      pipeline(child.stdout,createGzip({level:1}),createWriteStream(file,{flags:'wx',mode:0o600}))]);
    check(status===0,'镜像导出失败 '+item.service);
  }finally{if(child.exitCode===null)child.kill()}
  item.sha256=await digest(file);
  item.bytes=statSync(file).size;
  console.log(item.service,item.platform,item.bytes);
}
async function exportAll(){
  const images=metadata().sort((a,b)=>['litellm','grafana'].includes(b.service)-['litellm','grafana'].includes(a.service));
  const dist=join(root,'dist');
  mkdirSync(dist,{recursive:true});
  const out=join(dist,'ClawPool-Docker-Offline');
  check(!existsSync(out),'已有离线包，请先移走旧备份');
  const dir=mkdtempSync(join(dist,'.offline-images-'));
  const queue=[...images];
  const worker=async()=>{while(queue.length)await save(dir,queue.shift())};
  const results=await Promise.allSettled([worker(),worker(),worker()]);
  for(const r of results)if(r.status==='rejected')throw r.reason;
  writeFileSync(join(dir,'images.json'),JSON.stringify(images,null,2)+'\n');
  console.log('STAGED',dir);
  await finish(dir,out,images);
}
function composeOverrides(images){
  return Object.fromEntries(Object.entries(recipes).map(([name,[,,rows]])=>[
    name+'.offline.json',JSON.stringify({services:Object.fromEntries(Object.keys(rows).map(service=>{
      const i=images.find(item=>item.service===(service==='hbbr'?'hbbs':service));
      return [service,{image:alias(i),pull_policy:'never'}];
    }))},null,2)+'\n'
  ]));
}
function verifyArchive(dir,item){
  const text=execFileSync('tar',['-xOf',join(dir,fileFor(item)),'manifest.json'],
    {encoding:'utf8',timeout:300000,maxBuffer:4194304,stdio:['ignore','pipe','pipe']});
  const entries=JSON.parse(text),config=item.id.slice(7);
  check(entries.length===1&&!entries[0].RepoTags?.length&&
    [config+'.json','blobs/sha256/'+config].includes(entries[0].Config)&&entries[0].Layers?.length,
    '镜像元数据不符或存档包含会覆盖标签的引用 '+item.service);
}
async function verify(dir){
  const images=JSON.parse(readFileSync(join(dir,'images.json'),'utf8'));
  const services=new Set(Object.values(recipes).flatMap(([,,rows])=>Object.keys(rows)));
  services.delete('hbbr');
  check(Array.isArray(images)&&images.length===services.size,'镜像数量错误');
  for(const i of images){
    check(services.delete(i.service)&&sha.test(i.id)&&/^[a-f0-9]{64}$/.test(i.sha256),'镜像清单无效');
    const file=join(dir,fileFor(i));
    check(statSync(file).size===i.bytes&&await digest(file)===i.sha256,'镜像摘要不符 '+i.service);
  }
  for(const [file,content] of Object.entries(composeOverrides(images)))
    check(readFileSync(join(dir,file),'utf8')===content,'请检查 Compose 覆盖文件 '+file);
  for(const i of images)verifyArchive(dir,i);
  console.log('已核对 9 个镜像的 SHA-256、镜像 ID、未绑定标签的 Docker 清单和 6 组 Compose 覆盖文件');
  return images;
}
function currentID(tag){
  const ids=docker('image','ls','--no-trunc','--quiet','--filter','reference='+tag);
  return ids||null;
}
async function loadAll(dir){
  const images=await verify(dir);
  localEngine();
  const platform=docker('version','--format','{{.Server.Os}}/{{.Server.Arch}}');
  for(const i of images){
    check(i.platform===platform,'目标 Docker 平台不匹配 '+i.service);
    const present=currentID(alias(i));
    check(!present||present===i.id,'已有同名离线标签，未覆盖');
  }
  for(const i of images){
    const known=docker('image','ls','--no-trunc','--quiet','--all').split('\n').includes(i.id);
    if(!known)execFileSync('docker',['image','load','--input',join(dir,fileFor(i))],
      {timeout:600000,stdio:['ignore','ignore','pipe']});
    check(docker('image','inspect','--format','{{.Id}}',i.id)===i.id,'导入 ID 不匹配');
  }
  for(const i of images){
    const tag=alias(i),present=currentID(tag);
    check(!present||present===i.id,'标签冲突，未覆盖 '+tag);
    if(!present)docker('image','tag',i.id,tag);
    check(docker('image','inspect','--format','{{.Id}}',tag)===i.id,'无法确认新标签');
  }
  console.log('镜像已就绪。请使用配套 Compose 覆盖文件，原有服务未改变。');
}
const readme=`# ClawPool 本地 Docker 镜像包

只供本机备份或同架构的受信任环境恢复。请勿上传本包。每个镜像独立分发，按原有授权使用。跨组织分发前需另行处理各项目的许可、版权及相应源码义务。

本包只包含部署中使用的 9 个镜像及离线恢复工具。RustDesk 的注册和中继共用一个镜像。数据库、任务记录、密钥、证书、宿主机的 Worker、RustDesk 客户端及 Docker 引擎均需单独准备。恢复原集群时请使用原配置和卷的独立备份。

## 验收和导入

1. 保留整个目录，在可信渠道另行核对 SHA256SUMS 文件本身的摘要。只接受来源可信的完整包。
2. 使用相同平台的 Docker、Compose、Node.js 24.2 或更新版本，在本目录运行下面的命令。第一行核对文件，第二行只检查镜像归档。第三行会加载镜像、核对 ID 并创建 clawpool-offline 专用标签，无需联网。既有业务镜像的标签保持原样。

\`\`\`sh
shasum -a 256 -c SHA256SUMS
node offline-images.mjs verify
node offline-images.mjs load
\`\`\`

## 启动

将此目录放入同版 ClawPool 控制端的 dist 文件夹，回到控制端项目根目录。参考 docs/docker-stack.md 先准备每组独立配置。只有恢复对应服务时才执行该行。管理端和执行机需要分别配置。新增集群的配置请使用全新凭据。

\`\`\`sh
B=dist/ClawPool-Docker-Offline
docker compose --env-file /dev/null -f ops/compose.yaml -f "$B/pool.offline.json" up -d --wait --no-build --pull never
docker compose --env-file ops/worker-lan.env -f ops/worker-lan.yaml -f "$B/edge.offline.json" up -d --wait --no-build --pull never
docker compose --env-file /dev/null -f connectors/compose.yaml -f "$B/queue.offline.json" up -d --wait --no-build --pull never
docker compose --env-file observability/monitor.env -f observability/compose.yaml -f "$B/monitor.offline.json" up -d --wait --no-build --pull never
docker compose --env-file observability/gateway.env -f observability/gateway-local.yaml -f "$B/gateway.offline.json" up -d --wait --no-build --pull never
docker compose --env-file ops/rustdesk.env -f ops/rustdesk.yaml -f "$B/remote.offline.json" up -d --wait --no-build --pull never hbbs
docker compose --env-file ops/rustdesk.env -f ops/rustdesk.yaml -f "$B/remote.offline.json" up -d --wait --no-build --pull never hbbr
\`\`\`

ops/rustdesk.env 由管理员填写 RUSTDESK_BIND、RUSTDESK_HOST。LiteLLM 示例使用空模型清单，已有上游密钥时改用 observability/gateway.yaml。镜像按本机完整 ID 导出。即使导入后缺少 GHCR 的仓库摘要，也可通过配套覆盖文件复用本机镜像。后续离线更新请继续带上两份 Compose 文件并保留 --no-build --pull never。
`;
export async function finish(dir,out,images){
  const sums=images.map(i=>i.sha256+'  '+fileFor(i));
  const extras={'README.md':readme,...composeOverrides(images)};
  for(const [file,content] of Object.entries(extras))writeFileSync(join(dir,file),content);
  copyFileSync(import.meta.filename,join(dir,'offline-images.mjs'));
  for(const f of ['images.json','offline-images.mjs',...Object.keys(extras)])sums.push(await digest(join(dir,f))+'  '+f);
  writeFileSync(join(dir,'SHA256SUMS'),sums.join('\n')+'\n');
  await verify(dir);
  check(!existsSync(out),'目标目录已存在');
  renameSync(dir,out);
  console.log(out,'SHA256SUMS',await digest(join(out,'SHA256SUMS')));
}
if(import.meta.main){
  try{
    process.umask(0o077);
    const action=process.argv[2];
    const bundled=existsSync(join(import.meta.dirname,'images.json'));
    const dir=bundled?import.meta.dirname:join(root,'dist','ClawPool-Docker-Offline');
    if(process.argv.length===3&&action==='export'&&!bundled)await exportAll();
    else if(process.argv.length===3&&action==='verify')await verify(dir);
    else if(process.argv.length===3&&action==='load')await loadAll(dir);
    else throw Error('用法 node ops/offline-images.mjs export | verify | load');
  }catch(e){
    console.error(e.status===undefined?e.message:'外部工具执行失败，请核对本机 Docker、部署状态、tar 和磁盘空间');
    process.exitCode=1;
  }
}
