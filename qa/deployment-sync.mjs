// Read-only audit of the standard single-controller Compose deployment.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {verifySourceSync} from './source-sync.mjs';

const root=resolve(import.meta.dirname,'..');
const repo='HappyStupidChild/clawpool';
const digest=bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const inputs=['package.json','LICENSE','NOTICE','THIRD_PARTY_NOTICES.md','server.mjs',
  'upstream/sources.lock.json','ops/recovery.mjs','integrations/openapi.json','lib','web'];

export function compareFiles(expected,actual){
  for(const [file,hash] of expected){
    if(!actual.has(file))throw Error('缺少文件 '+file);
    if(actual.get(file)!==hash)throw Error('文件内容不同 '+file);
  }
  if(actual.size!==expected.size)throw Error('存在额外文件');
}

export function verifyAssets(release,version,read){
  const pkg='clawpool-'+version+'.tgz';
  const names=['ClawPool-Worker.zip','ClawPool-Worker.update.json','ClawPool-Worker-Bootstrap.zip',
    'ClawPool-Apps.zip','ClawPool-Controller.zip','SHA256SUMS',pkg,pkg+'.sha256'];
  if(release.tag_name!=='v'+version||release.draft||release.assets.length!==names.length)
    throw Error('发布标签、状态或附件数量不匹配');
  for(const name of names){
    const asset=release.assets.find(a=>a.name===name);
    const local=read(name);
    if(asset?.state!=='uploaded'||asset.size!==local.length||asset.digest!==digest(local))
      throw Error('未能核实发布附件 '+name);
  }
  return names.length;
}

// Avoid data volumes and environment files. Only hash paths tracked in the build.
function probe(inputs,tracked){
  const {lstatSync,readdirSync,readFileSync}=require('node:fs');
  const files=[],allowed=new Set(tracked);
  function visit(path){
    const stat=lstatSync(path);
    if(stat.isDirectory())for(const file of readdirSync(path))visit(path+'/'+file);
    else if(stat.isFile()&&allowed.has(path))files.push([path,digest(readFileSync(path))]);
    else throw Error('Unexpected controller file');
  }
  inputs.forEach(visit);
  console.log(JSON.stringify(files));
}

export function checkDeployment(cwd,github){
  function run(cmd,args,input){
    try{return execFileSync(cmd,args,{input,cwd,encoding:'utf8',stdio:'pipe',timeout:60000,maxBuffer:4*1024*1024}).trimEnd();}
    catch{throw Error(cmd+' '+args[0]+' 检查失败，请检查安装、连接、文件与读取权限');}
  }
  const git=(...args)=>run('git',args);
  const clean=()=>{
    if(git('branch','--show-current')!=='main'||git('status','--porcelain','--ignore-submodules=none','--untracked-files=normal'))
      throw Error('请在没有未提交更改的 main 工作区核对');
  };
  clean();
  const {revision,count}=verifySourceSync(cwd);
  const modules=git('submodule','status').split('\n');
  if(modules.length!==count||modules.some(s=>!s.startsWith(' ')))throw Error('请核对本地子模块的检出状态和版本');
  const endpoint=(!process.env.DOCKER_CONTEXT&&process.env.DOCKER_HOST)||
    run('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}']);
  if(!endpoint.startsWith('unix:///'))throw Error('仅支持本机 Docker Unix 套接字');
  const id=run('docker',['inspect','--type','container','--format',
    '{{.Id}} {{.State.Health.Status}} {{index .Config.Labels "org.opencontainers.image.revision"}}','clawpool-pool-1']);
  const container=id.split(' ')[0];
  if(!/^[a-f0-9]{64}$/.test(container)||id!==container+' healthy '+revision)throw Error('调度端健康状态或镜像提交与本机不符');
  const paths=git('ls-files','-z','--',...inputs).split('\0').filter(Boolean);
  const expected=new Map(paths.map(file=>[file,digest(readFileSync(join(cwd,file)))]));
  const code="const {createHash}=require('node:crypto');const digest="+digest.toString()+';('+probe.toString()+')('+
    JSON.stringify(inputs)+','+JSON.stringify(paths)+');';
  const files=JSON.parse(run('docker',['exec','-i','-w','/app',container,'node','--input-type=commonjs'],code));
  compareFiles(expected,new Map(files));
  console.log(revision+' · '+count+' 个上游源码及 '+paths.length+' 个调度端文件核对通过');
  if(github){
    const version=JSON.parse(readFileSync(join(cwd,'package.json'))).version;
    if(!/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(version))throw Error('不支持的版本号');
    if(git('rev-parse','--verify','refs/tags/v'+version+'^{commit}')!==revision)throw Error('本地标签 v'+version+' 与 HEAD 不符');
    const origin=git('remote','get-url','origin').replace(/\.git$/,'');
    if(!['https://github.com/'+repo,'git@github.com:'+repo].includes(origin))throw Error('origin 与发布仓库不符');
    const api=(path,...args)=>run('gh',['api','--hostname','github.com','repos/'+repo+'/'+path,...args]);
    if(api('branches/main','--jq','.commit.sha')!==revision)throw Error('远程 main 与 HEAD 不符');
    const tag=api('git/ref/tags/v'+version,'--jq','.object | .type+" "+.sha');
    const [type,sha]=tag.split(' ');
    if(!['commit','tag'].includes(type)||!/^[a-f0-9]{40}$/.test(sha)||
      (type==='tag'?api('git/tags/'+sha,'--jq','.object.sha'):sha)!==revision)throw Error('远程标签与 HEAD 不符');
    if(run('unzip',['-z','dist/ClawPool-Controller.zip']).split('\n').at(-1)!==revision)
      throw Error('控制端压缩包与 HEAD 不符');
    const n=verifyAssets(JSON.parse(api('releases/tags/v'+version)),version,name=>readFileSync(join(cwd,'dist',name)));
    console.log('GitHub main、v'+version+' 和 '+n+' 个附件核对通过');
  }else console.log('未检查 GitHub，可加 --github');
  clean();
  if(git('rev-parse','HEAD')!==revision||run('docker',['inspect','--format','{{.Id}}','clawpool-pool-1'])!==container)
    throw Error('检查期间提交或容器改变，请重试');
}

if(import.meta.main){
  try{
    const args=process.argv.slice(2);
    if(args.length&&!(args.length===1&&args[0]==='--github'))throw Error('用法 npm run verify:deployment [-- --github]');
    checkDeployment(root,args.length>0);
  }catch(e){console.error(e.message);process.exitCode=1;}
}
