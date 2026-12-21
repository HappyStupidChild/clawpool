// Per-user launchd jobs only. Never record environment file contents in the plist.
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {homedir} from 'node:os';

export const root=dirname(import.meta.dirname);
export const xml=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
export function stableNode(){
  for(const path of ['/opt/homebrew/bin/node','/usr/local/bin/node','/opt/homebrew/opt/node/bin/node']){
    try{if(realpathSync(path)===realpathSync(process.execPath))return path}catch{}
  }
  return process.execPath;
}
export const nodePath=()=>[...new Set([dirname(stableNode()),'/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin','/usr/sbin','/sbin'])].join(':');
export function system(bin,args){
  return execFileSync(bin,args,{encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe'],maxBuffer:1048576}).trim();
}
export function launchLabel(name){
  if(!['worker','diagnostics'].includes(name))throw Error('未知启动项');
  return 'local.clawpool.'+name;
}
export function loginFile(name,home=homedir()){
  return join(home,'Library/LaunchAgents',launchLabel(name)+'.plist');
}

const present=file=>lstatSync(file,{throwIfNoEntry:false});
export function trusted(file,uid=process.getuid()){
  const st=present(file);
  if(!st||!st.isFile()||st.nlink!==1||st.uid!==uid||(st.mode&0o022)||st.size>65536)throw Error('请核对文件归属、权限和类型，不支持链接');
  return st;
}
export function writeAtomic(file,body,mode=0o600){
  const tmp=file+'.'+randomUUID();
  try{
    writeFileSync(tmp,body,{mode,flag:'wx'});
    renameSync(tmp,file);
  }finally{if(existsSync(tmp))unlinkSync(tmp)}
}
export function checkMac(){
  if(process.platform!=='darwin'||process.getuid()===0)throw Error('请用登录 Mac 的普通用户执行，请勿用 sudo');
}

// Reject unknown or conflicting LaunchAgents instead of taking them over.
export function changeAgent({name,action,plist,entry,identity,home=homedir(),run=system}){
  const label=launchLabel(name),domain='gui/'+process.getuid();
  const file=loginFile(name,home),folder=dirname(file);
  const ctl=(...args)=>run('/bin/launchctl',args);
  const loaded=()=>ctl('list').split('\n').some(s=>s.trim().split(/\s+/).at(-1)===label);
  const current=present(file);
  const running=loaded();
  if(!['install','repair','uninstall'].includes(action))throw Error('未知操作');
  if(!current&&running)throw Error('同名服务来自其他位置，请先核对启动项');
  if(!current&&action==='uninstall')return 'absent';
  mkdirSync(folder,{recursive:true,mode:0o700});
  const st=lstatSync(folder);
  if(!st.isDirectory()||st.uid!==process.getuid()||st.mode&0o022)throw Error('请检查 LaunchAgents 目录权限');
  let old;
  if(current){
    trusted(file);
    const spec=JSON.parse(run('/usr/bin/plutil',['-convert','json','-o','-',file]));
    const args=spec.ProgramArguments;
    if(spec.Label!==label||!Array.isArray(args)||(name==='diagnostics'?args[1]!==entry||args[2]!=='publish':args.at(-1)!==entry)||
      (identity&&args[1]!==identity))throw Error('已有启动项对应其他目录或节点，请从原目录管理');
    old=readFileSync(file);
    if(action==='install'&&running){
      if(old.equals(Buffer.from(plist)))return 'unchanged';
      throw Error('服务已加载。请先暂停接单、等待排空，再选择修复');
    }
  }
  if(action!=='uninstall'){
    const temp=join(folder,'.'+randomUUID()+'.plist');
    try{
      writeFileSync(temp,plist,{flag:'wx',mode:0o600});
      run('/usr/bin/plutil',['-lint',temp]);
    }finally{if(existsSync(temp))unlinkSync(temp)}
  }
  const service=domain+'/'+label;
  const disabled=action!=='uninstall'&&ctl('print-disabled',domain).includes('"'+label+'" => disabled');
  if(disabled&&action!=='repair')throw Error('该启动项已停用，请选择修复后重新启用');
  if(running){
    ctl('bootout',service);
    // launchctl returns while a terminating job can still own the label.
    // Never bootstrap the replacement until launchd has released it.
    const deadline=Date.now()+30000;
    const timer=new Int32Array(new SharedArrayBuffer(4));
    do{
      Atomics.wait(timer,0,0,150);
      if(!loaded())break;
      if(Date.now()>=deadline)throw Error('旧服务仍在退出，已保留原启动文件，请核对状态后再试');
    }while(true);
  }
  try{
    if(action==='uninstall'){unlinkSync(file);return 'removed'}
    writeAtomic(file,plist);
    if(disabled)ctl('enable',service);
    for(let retry=0;;retry++){
      try{ctl('bootstrap',domain,file);break}
      catch(e){
        if(!running||e.status!==5||retry>=3)throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,300*(retry+1));
      }
    }
    return 'loaded';
  }catch{
    try{
      if(old)writeAtomic(file,old);
      else if(present(file))unlinkSync(file);
      if(disabled)ctl('disable',service);
      if(running&&!loaded())ctl('bootstrap',domain,file);
    }catch{throw Error('应用失败，未能恢复原启动项，请核对系统登录项')}
    throw Error('启动操作失败，已回退。请检查登录项权限及 launchctl 状态');
  }
}
