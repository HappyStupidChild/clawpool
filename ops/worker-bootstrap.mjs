// One-time, local migration from an older standalone Mac Worker. Never take over a source checkout.
import {execFileSync} from 'node:child_process';
import {lstatSync,readFileSync,realpathSync,mkdtempSync,mkdirSync,writeFileSync,rmSync,unlinkSync} from 'node:fs';
import {dirname,basename,join,resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {tmpdir} from 'node:os';
import {releaseVersion} from '../lib/protocol.mjs';
import {workerBundleName,workerBundleLimit,newerWorker,validWorkerVersion,verifyWorkerBundle} from '../lib/worker-release.mjs';
import {downloadWorkerRelease} from '../lib/worker-catalog.mjs';
import {inspectStartup} from '../lib/startup.mjs';
import {checkMac,loginFile,root,system,trusted,writeAtomic} from './login-agent.mjs';
import {permissionState,setPermission} from './worker-permission.mjs';
import {readConfig,LocalError} from './worker-settings.mjs';
import {startupRisk} from './worker-preflight.mjs';

const stat=p=>lstatSync(p,{throwIfNoEntry:false});
const check=(ok,message)=>{if(!ok)throw new LocalError(message);};
function owned(path,directory=false){
  const st=stat(path);
  check((directory?st?.isDirectory():st?.isFile()&&st.nlink===1)&&st.uid===process.getuid()&&!(st.mode&0o022),
    '请核对安装包和原目录的文件归属与权限，不允许使用链接。');
}
export function installedWorker(spec){
  const args=spec?.ProgramArguments,folder=spec?.WorkingDirectory;
  check(spec?.Label==='local.clawpool.worker'&&spec.KeepAlive===true&&typeof folder==='string'&&
    resolve(folder)===folder&&Array.isArray(args)&&args.length===3&&args[2]===join(folder,'worker.mjs')&&
    typeof args[1]==='string','未识别到标准 Worker 登录项，请先从原目录配置登录自启。');
  const id=basename(args[1],'.env');
  check(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)&&args[1]==='--env-file='+join(folder,'ops',id+'.env'),
    '登录项与登记文件不匹配。');
  return {folder,id};
}
function discover(){
  const plist=loginFile('worker');
  check(stat(plist),'请先在执行机控制台完成登记并安装登录自启，再打开此工具。');
  trusted(plist);
  const {folder,id}=installedWorker(JSON.parse(system('/usr/bin/plutil',['-convert','json','-o','-',plist])));
  check(realpathSync(folder)===folder,'请从真实安装目录配置 Worker 登录项。');
  for(let p=folder;p!==dirname(p);p=dirname(p))
    check(basename(p)!=='node_modules'&&!stat(join(p,'.git')),'源码和 npm 安装由原部署方式更新，未修改任何文件。');
  const risk=startupRisk(folder);
  check(!risk,risk);
  const dir=join(folder,'ops'),state=permissionState(dir,id);
  check(state.available,state.reason);
  const {env}=readConfig(dir,id);
  check((env.WORKER_OUTBOX??'1')==='1','请先在执行机上启用加密结果补传。');
  const file=join(folder,'lib/protocol.mjs');
  owned(join(folder,'lib'),true);
  owned(file);
  const version=/^export const releaseVersion\s*=\s*['"]([^'"]+)['"]/m.exec(readFileSync(file,'utf8'))?.[1];
  check(validWorkerVersion(version),'未识别原 Worker 版本，请核对安装目录。');
  return {folder,dir,id,version,enabled:state.enabled};
}
async function signedBundle(){
  for(const path of [join(root,workerBundleName),join(dirname(root),workerBundleName)]){
    const st=stat(path);
    if(!st)continue;
    check(st.isFile()&&st.size<=workerBundleLimit,'本地更新包格式异常。');
    const bundle=JSON.parse(readFileSync(path,'utf8'));
    check(bundle.version===releaseVersion,'本地更新包与引导工具版本不同。');
    return bundle;
  }
  console.log('正在从 ClawPool 官方 GitHub Release 获取并验证签名更新包…');
  try{return await downloadWorkerRelease(releaseVersion);}
  catch{throw new LocalError('下载或签名核验未通过。请将同版 '+workerBundleName+' 放到此工具旁，再试一次。');}
}

// Copy code only from the authenticated archive. No config, key, custom file or backup is part of this list.
function programs(bytes){
  const virtual=mkdtempSync(join(tmpdir(),'clawpool-init-'));
  try{
    const zip=join(virtual,'release.zip');
    writeFileSync(zip,bytes,{mode:0o600,flag:'wx'});
    const read=args=>execFileSync('/usr/bin/unzip',args,{env:{LC_ALL:'C'},timeout:8000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','ignore']});
    const entries=new Map();
    for(const name of read(['-Z1',zip]).toString().split('\n')){
      if(!/^ClawPool-Worker\/(worker\.mjs|(?:lib|ops)\/[a-z0-9-]+\.mjs|ops\/worker-ui\/(?:app\.js|index\.html|style\.css))$/.test(name))continue;
      const relative=name.slice('ClawPool-Worker/'.length);
      check(!entries.has(relative),'检测到重复的程序文件。');
      entries.set(relative,read(['-p',zip,name]));
    }
    for(const name of ['worker.mjs','lib/worker-installer.mjs','lib/worker.mjs','lib/protocol.mjs','ops/worker-permission.mjs'])
      check(entries.has(name),'更新包缺少必要文件。');
    check(entries.get('lib/protocol.mjs').toString().includes("releaseVersion = '"+releaseVersion+"'"),'包内版本不一致。');
    return entries;
  }finally{rmSync(virtual,{recursive:true,force:true});}
}
export function applyBootstrap(folder,id,bundle,reload,verify=verifyWorkerBundle){
  check(bundle?.version===releaseVersion,'引导版本与签名版本不一致。');
  const entries=programs(verify(bundle));
  const dir=join(folder,'ops');
  const state=permissionState(dir,id);
  check(state.available&&!state.enabled,'请先核对本机当前授权状态。');
  readConfig(dir,id);
  owned(join(folder,'lib'),true);
  const ui=join(dir,'worker-ui');
  if(!stat(ui))mkdirSync(ui,{mode:0o700});
  owned(ui,true);
  const files=[...entries.keys()].sort((a,b)=>Number(a==='worker.mjs')-Number(b==='worker.mjs'));
  const originals=new Map();
  for(const name of files){
    const path=join(folder,name),st=stat(path);
    if(st){
      owned(path);
      check(st.size<=2*1024*1024,'原安装的程序文件大小异常。');
      originals.set(path,{body:readFileSync(path),mode:st.mode&0o777});
    }
  }
  const written=[];
  let granted=false;
  try{
    for(const name of files){
      const path=join(folder,name);
      writeAtomic(path,entries.get(name),0o600);
      written.push(path);
    }
    setPermission(dir,id,true);
    granted=true;
    reload();
  }catch(e){
    if(granted)setPermission(dir,id,false);
    for(const path of written.reverse()){
      const old=originals.get(path);
      if(old)writeAtomic(path,old.body,old.mode);
      else unlinkSync(path);
    }
    throw e;
  }
}
async function main(){
  process.umask(0o077);
  checkMac();
  const {folder,dir,id,version,enabled}=discover();
  check(!enabled,'此节点已授权远程升级，请直接到调度端「管理中心 → 版本与升级」操作。');
  const needsInstall=!stat(join(folder,'lib/worker-installer.mjs'));
  check(!needsInstall||newerWorker(version,releaseVersion),'请使用比原安装更新的官方执行机包。');
  check(process.stdin.isTTY&&process.stdout.isTTY,'请在本机终端交互确认。');
  console.log('检测到 '+id+' · '+version+' · '+folder);
  console.log(needsInstall?'将更新原目录中的 Worker 程序至 '+releaseVersion+' 并重载登录服务，保留凭据和本机配置。':'已有升级组件，本次只开启远程升级权限。');
  console.log('授权后，调度端管理员可在排空任务后分发经签名核验的新版 Worker 并重启服务。');
  if(needsInstall)console.log('请先在调度端暂停本机接单，确认运行任务、运维操作与待补传结果均为零。');
  const tty=createInterface({input:process.stdin,output:process.stdout});
  try{check((await tty.question('核对后输入节点 ID 确认，回车取消  ')).trim()===id,'已取消。');}
  finally{tty.close();}
  if(!needsInstall){setPermission(dir,id,true);console.log('本机已授权，请在管理中心核对新心跳。');return;}
  const bundle=await signedBundle();
  const current=discover();
  check(current.folder===folder&&current.id===id&&current.version===version&&!current.enabled,'安装状态已变化，请重新核对。');
  check((await inspectStartup({directory:folder,id})).worker==='ready','请先核对原登录服务是否在运行。');
  applyBootstrap(folder,id,bundle,()=>system('/bin/launchctl',['kill','SIGTERM','gui/'+process.getuid()+'/local.clawpool.worker']));
  console.log('已写入新版并请求原登录服务优雅退出。请等调度端确认新版本、心跳和授权状态后恢复接单。');
}
if(import.meta.main)main().catch(e=>{
  console.error(e instanceof LocalError?e.message:'未能完成初始化，请核对权限、安装包、登录服务和网络，再在管理中心检查实际状态。');
  process.exitCode=1;
});
