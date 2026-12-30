// Local migration of a standalone Mac Worker and its panel. Never take over a source checkout.
import {execFileSync} from 'node:child_process';
import {lstatSync,readFileSync,realpathSync,mkdtempSync,mkdirSync,writeFileSync,rmSync,rmdirSync,unlinkSync} from 'node:fs';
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
  return st;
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
  const current=installation(folder,id);
  check(current.version,'未识别原 Worker 版本，请核对安装目录。');
  return current;
}
function installation(folder,id){
  const dir=join(folder,'ops'),state=permissionState(dir,id);
  check(state.available,state.reason);
  const {env}=readConfig(dir,id);
  const file=join(folder,'lib/protocol.mjs'),loader=join(folder,'lib/worker-installer.mjs');
  owned(join(folder,'lib'),true);
  const installed=!!stat(loader);
  if(installed)owned(loader);
  check(installed||!state.enabled,'原安装缺少授权对应的升级组件，请先核对目录。');
  let version;
  if(installed||stat(file)){
    check(owned(file).size<=2*1024*1024,'原安装版本文件大小异常。');
    version=/^export const releaseVersion\s*=\s*['"]([^'"]+)['"]/m.exec(readFileSync(file,'utf8'))?.[1];
    check(validWorkerVersion(version),'未识别原 Worker 版本，请核对安装目录。');
    check(installed||newerWorker(version,'1.0.0-rc.64'),'原安装缺少升级组件，请先核对程序完整性。');
    check(newerWorker(version,releaseVersion)||installed&&version===releaseVersion,'不允许降级，请使用新版官方执行机包。');
  }
  const needsInstall=version!==releaseVersion;
  // An existing install keeps its grant exactly as it is. Only a new grant requires an outbox.
  if(!installed||!needsInstall)check((env.WORKER_OUTBOX??'1')==='1','请先在执行机上启用加密结果补传。');
  return {folder,dir,id,version,installed,needsInstall,enabled:state.enabled};
}
function unchanged(previous,current){
  check(['folder','id','version','installed','enabled'].every(name=>current[name]===previous[name]),
    '安装或授权状态已变化，请重新核对。');
}

// The launch agent may already be running a newer signed release. Do not rewrite
// its slots, replace a pending update or silently switch to different bytes.
function runtime(dir,id,bundle,verify){
  const slots=join(dir,'.worker-updates',id+'.runtime'),file=join(slots,'state.json');
  if(!stat(slots))return;
  const issue='请先核对本机运行版本记录及权限，未修改运行记录。';
  check(!(owned(slots,true).mode&0o077),issue);
  if(!stat(file))return;
  const st=owned(file);
  check(!(st.mode&0o077)&&st.size<=2*workerBundleLimit+4096,issue);
  const data=readFileSync(file,'utf8');
  let saved;
  try{saved=JSON.parse(data);}catch{throw new LocalError(issue);}
  check(saved?.protocol===1&&saved.id===id,issue);
  check(!Object.hasOwn(saved,'pending'),'远程升级尚未完成，请先在调度端核对升级结果。');
  if(Object.hasOwn(saved,'active')){
    const {active}=saved;
    try{verify(active);}catch{throw new LocalError(issue);}
    check(newerWorker(active.version,bundle.version)||active.version===bundle.version&&active.sha256===bundle.sha256,
      '已生效的运行版本更高或同版摘要不符，请核对官方执行机包。');
  }
  return data;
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
    let size=0;
    for(const name of read(['-Z1',zip]).toString().split('\n')){
      if(!/^ClawPool-Worker\/(worker\.mjs|(?:lib|ops)\/[a-z0-9-]+\.mjs|ops\/worker-ui\/(?:app\.js|index\.html|style\.css))$/.test(name))continue;
      const relative=name.slice('ClawPool-Worker/'.length);
      check(!entries.has(relative),'检测到重复的程序文件。');
      const data=read(['-p',zip,name]);
      check(entries.size<128&&(size+=data.length)<=8*1024*1024,'更新包程序文件大小异常。');
      entries.set(relative,data);
    }
    for(const name of ['worker.mjs','lib/worker-installer.mjs','lib/worker.mjs','lib/protocol.mjs','ops/worker-permission.mjs'])
      check(entries.has(name),'更新包缺少必要文件。');
    check(entries.get('lib/protocol.mjs').toString().includes("releaseVersion = '"+releaseVersion+"'"),'包内版本不一致。');
    return entries;
  }finally{rmSync(virtual,{recursive:true,force:true});}
}
// A confirmed signed slot may bring the installed panel along. Do not touch
// the stable loader, its version, credentials, grants or running service.
export function syncActivePanel(folder,id,verify=verifyWorkerBundle){
  const current=installation(folder,id);
  check(current.enabled&&current.installed,'未授权独立 Worker 更新');
  const file=join(current.dir,'.worker-updates',id+'.runtime','state.json');
  check(owned(file).size<=2*workerBundleLimit+4096,'运行记录过大');
  const saved=JSON.parse(readFileSync(file,'utf8'));
  check(saved.protocol===1&&saved.id===id&&!saved.pending&&saved.active?.version===releaseVersion,'等待升级确认');
  check(!newerWorker(current.version,'1.0.0-rc.67'),'较早的底包请使用首次启用包更新面板');
  applyBootstrap(folder,id,saved.active,()=>{},verify,current,true);
}
export function applyBootstrap(folder,id,bundle,reload,verify=verifyWorkerBundle,confirmed,panelOnly=false){
  check(bundle?.version===releaseVersion,'引导版本与签名版本不一致。');
  const entries=programs(verify(bundle));
  const current=installation(folder,id);
  if(confirmed)unchanged(confirmed,current);
  const {dir,installed,needsInstall,enabled}=current;
  check(needsInstall,'本机程序已经是该版本。');
  if(installed||stat(join(dir,'worker-panel.mjs'))){
    for(const file of ['ops/worker-panel.mjs','ops/worker-ui/index.html','ops/worker-ui/app.js','ops/worker-ui/style.css',
      'lib/managed-operations.mjs','lib/worker-management.mjs','lib/worker-delegation.mjs',
      'lib/device-policy.mjs','lib/device-settings.mjs','lib/device-apply.mjs','lib/claw-config.mjs','lib/mac-settings.mjs'])
      check(entries.get(file)?.length,'更新包缺少控制台或配置管理组件。');
  }
  const previous=runtime(dir,id,bundle,verify);
  const ui=join(dir,'worker-ui'),createUI=!stat(ui);
  if(!createUI)owned(ui,true);
  const files=panelOnly?['ops/launchd.mjs','ops/worker-settings.mjs','ops/upgrade-trust.mjs','lib/dispatch-settings.mjs','lib/remote-contract.mjs','lib/remote-local.mjs','lib/worker-delegation.mjs','lib/worker-network.mjs','lib/worker-share.mjs','ops/worker-ui/style.css','ops/worker-ui/app.js',
    'ops/worker-ui/index.html','ops/worker-panel.mjs']:
    [...entries.keys()].sort((a,b)=>Number(a==='worker.mjs')-Number(b==='worker.mjs'));
  if(panelOnly){
    const active=previous&&JSON.parse(previous).active;
    check(enabled&&installed&&active?.version===releaseVersion&&active.sha256===bundle.sha256&&
      files.every(name=>entries.get(name)?.length),'签名控制台包不完整');
  }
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
  let granted=false,created=false;
  try{
    if(createUI){mkdirSync(ui,{mode:0o700});created=true;}
    for(const name of files){
      const path=join(folder,name);
      if(panelOnly&&originals.get(path)?.body.equals(entries.get(name)))continue;
      writeAtomic(path,entries.get(name),0o600);
      written.push(path);
    }
    const state=permissionState(dir,id);
    check(state.available&&state.enabled===enabled&&runtime(dir,id,bundle,verify)===previous,
      '升级或授权记录已变化，请先核对调度端。');
    if(!installed){setPermission(dir,id,true);granted=true;}
    reload();
  }catch(e){
    let incomplete=false;
    if(granted)try{setPermission(dir,id,false);}catch{incomplete=true;}
    for(const path of written.reverse()){
      const old=originals.get(path);
      try{
        if(old)writeAtomic(path,old.body,old.mode);
        else unlinkSync(path);
      }catch{incomplete=true;}
    }
    if(created)try{rmdirSync(ui);}catch{incomplete=true;}
    check(!incomplete,'自动恢复未完成，请保持暂停并核对原程序文件和授权状态。');
    throw e;
  }
}
async function main(){
  process.umask(0o077);
  checkMac();
  const initial=discover();
  const {folder,dir,id,version,enabled,installed,needsInstall}=initial;
  check(needsInstall||!enabled,'本机程序已是该版本且已授权远程升级。请从原目录打开「执行机控制台.command」。');
  check(process.stdin.isTTY&&process.stdout.isTTY,'请在本机终端交互确认。');
  console.log('检测到 '+id+' · '+version+' · '+folder);
  if(needsInstall){
    console.log('将升级原目录的程序与执行机控制台至 '+releaseVersion+' 并重载登录服务，保留凭据和本机配置，不新增配置管理权限。');
    console.log('请关闭原执行机控制台，在调度端暂停本机接单，确认运行任务、运维操作与待补传结果均为零。');
  }
  if(installed&&needsInstall)console.log('远程升级授权保持'+(enabled?'开启':'关闭')+'。');
  else console.log('本次将开启远程升级，允许调度端管理员在排空任务后分发经签名核验的新版 Worker 并重启服务。');
  const tty=createInterface({input:process.stdin,output:process.stdout});
  try{check((await tty.question('核对后输入节点 ID 确认，回车取消  ')).trim()===id,'已取消。');}
  finally{tty.close();}
  const bundle=needsInstall?await signedBundle():undefined;
  unchanged(initial,discover());
  if(!needsInstall){setPermission(dir,id,true);console.log('本机已授权，请在管理中心核对新心跳。');return;}
  check((await inspectStartup({directory:folder,id})).worker==='ready','请先核对原登录服务是否在运行。');
  applyBootstrap(folder,id,bundle,()=>system('/bin/launchctl',['kill','SIGTERM','gui/'+process.getuid()+'/local.clawpool.worker']),verifyWorkerBundle,initial);
  console.log('请从原安装目录打开「执行机控制台.command」核对本机授权。');
  console.log('已写入新版并请求原登录服务优雅退出。请等调度端确认新版本、心跳和授权状态后恢复接单。');
}
if(import.meta.main)main().catch(e=>{
  console.error(e instanceof LocalError?e.message:'未能完成初始化，请核对权限、安装包、登录服务和网络，再在管理中心检查实际状态。');
  process.exitCode=1;
});
