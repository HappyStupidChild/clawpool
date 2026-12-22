// Only the local device owner can change permission. Never accept a path or URL from the dashboard.
import {join,dirname} from 'node:path';
import {lstatSync,mkdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {LocalError,readConfig} from './worker-settings.mjs';

const stat=path=>lstatSync(path,{throwIfNoEntry:false});
const check=(ok,msg)=>{if(!ok)throw new LocalError(msg);};
const safe=(st,mask)=>st?.uid===process.getuid()&&!(st.mode&mask);
export function permissionState(dir,id){
  const root=dirname(dir);
  check(typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id),'节点 ID 无效');
  const guide='需要独立的 Worker 包。源码目录、控制端与 npm 安装请沿用原更新方式。';
  if(['.git','node_modules','server.mjs','package.json'].some(name=>stat(join(root,name))))
    return {available:false,enabled:false,reason:guide};
  for(const path of [root,dir]){
    const st=stat(path);
    check(st?.isDirectory()&&safe(st,0o022),'请核对安装目录所有者和写入权限');
  }
  const storage=join(dir,'.worker-updates'),folder=stat(storage);
  check(!folder||folder.isDirectory()&&safe(folder,0o077),'请检查本机更新目录权限');
  const file=join(storage,id+'.json'),st=stat(file);
  if(!st)return {available:true,enabled:false};
  check(st.isFile()&&st.nlink===1&&safe(st,0o077)&&st.size<1024,'请核对本机授权文件');
  let data;
  try{data=JSON.parse(readFileSync(file,'utf8'));}catch{}
  check(data?.id===id&&data.protocol===1,'请检查本机 Worker 授权记录');
  return {available:true,enabled:true};
}
export function setPermission(dir,id,enabled){
  const {env}=readConfig(dir,id);
  const state=permissionState(dir,id);
  check(state.available,state.reason);
  check(typeof enabled==='boolean'&&state.enabled!==enabled,'授权状态已变化，请重新检测');
  const folder=join(dir,'.worker-updates'),file=join(folder,id+'.json');
  if(!enabled){unlinkSync(file);return;}
  check((env.WORKER_OUTBOX??'1')==='1','请先启用加密结果补传。');
  check(stat(join(dir,'../lib/worker-installer.mjs'))?.isFile(),'旧包需要先运行新版「启用远程升级.command」。');
  if(!stat(folder))mkdirSync(folder,{mode:0o700});
  writeFileSync(file,JSON.stringify({id,protocol:1})+'\n',{flag:'wx',mode:0o600});
}
