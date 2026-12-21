// Self-service login startup. A registered Worker is required. No remote shell or privilege escalation.
import {existsSync,statSync} from 'node:fs';
import {rootCertificates} from 'node:tls';
import {setTimeout as wait} from 'node:timers/promises';
import {leafCertificateStatus} from './check-worker-lan.mjs';
import {checkLocation,helloDetails,preflight,startupRisk} from './worker-preflight.mjs';
import {join} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {internalCa,savedIds,savedSettings} from './onboard.mjs';
import {renderWorker} from './launchd.mjs';
import {inspectStartup} from '../lib/startup.mjs';
import {root,system,changeAgent,checkMac,loginFile} from './login-agent.mjs';

const labels={ready:'已配置登录自启且正在运行',missing:'未安装',disabled:'启动项未启用',stopped:'启动项未运行',
  mismatch:'路径、权限或实例不匹配',unknown:'无法确认',installed:'已安装，未检测到运行',running:'客户端运行中'};
const actions={install:'安装并启动',repair:'修复并重载',uninstall:'卸载自启并停止后台服务',gateway:'安装并启动 OpenClaw Gateway 登录服务'};
const valid=id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)&&!/^(server|prototype|constructor)$/i.test(id);

export function planWorker(action,id){
  if(!valid(id)||!['install','repair','uninstall'].includes(action))throw Error('请核对动作和已登记的节点 ID');
  const env=join(import.meta.dirname,id+'.env');
  let plist;
  if(action!=='uninstall'){
    const {internal}=savedSettings(env,id);
    plist=renderWorker(env,internal?join(import.meta.dirname,'root.crt'):undefined)+'\n';
  }
  return {name:'worker',action,entry:join(root,'worker.mjs'),identity:'--env-file='+env,plist};
}
const logPath=join(import.meta.dirname,'clawpool-worker.log');
const logStamp=()=>{
  const info=statSync(logPath,{throwIfNoEntry:false});
  return info?.size?info.size+'@'+info.mtimeMs:'';
};

export async function waitForWorkerOutput(before,{stamp=logStamp,delay=wait}={}){
  for(let n=0;n<=20;n++){
    const current=stamp();
    if(current&&current!==before)return true;
    if(n!==20)await delay(250);
  }
  return false;
}

async function verifyEndpoint(id,background){
  const {endpoint,internal}=savedSettings(join(import.meta.dirname,id+'.env'),id);
  const ca=internal?internalCa().ca:rootCertificates;
  if(background)console.log('正在用 Node 检查前台与临时登录服务，未向调度端发送登记凭据。');
  const report=background?await preflight(endpoint,ca,{existing:true}):await helloDetails(endpoint,ca);
  console.log('调度端 '+report.version+' · '+(report.background?'前台和临时登录服务握手通过':'前台握手通过，未验证登录服务网络'));
  if(report.certificateExpiresAt)console.log(leafCertificateStatus(report.certificateExpiresAt));
  if(background&&!report.background)throw Error('未验证登录服务网络，请在本机 macOS 普通用户的图形会话中重试。');
}

async function show(id){
  const s=await inspectStartup({id});
  console.log('节点 '+id+'\nWorker  '+labels[s.worker]+'\nOpenClaw Gateway  '+labels[s.gateway]+
    '\nRustDesk  '+labels[s.remote]+'，不代表已获屏幕或控制权限');
  if(startupRisk())console.log(startupRisk());
  if(s.worker==='ready'){
    console.log('进程运行不代表心跳成功，请在调度端核对最近心跳。');
    if(!logStamp())console.log('启动日志尚无输出。若持续 5 秒以上，请检查执行机目录是否受 macOS 隐私权限保护。');
  }
  return s;
}
async function main(){
  checkMac();
  const [command='menu',arg,extra]=process.argv.slice(2);
  if(extra!==undefined||!['menu','status','check',...Object.keys(actions)].includes(command))throw Error('用法 node ops/worker-service.mjs [menu|status|check|install|repair|uninstall|gateway] [节点ID]');
  const rl=command==='menu'?createInterface({input:process.stdin,output:process.stdout,historySize:0}):null;
  try{
    const ids=arg?[]:savedIds();
    let id=arg??(ids.length===1?ids[0]:undefined);
    if(!id&&rl){
      console.log(ids.length?'已检测到 '+ids.join('、'):'未找到有效配置。首次使用请先完成接入。');
      id=(await rl.question('输入节点 ID  ')).trim();
    }
    if(!valid(id))throw Error('请指定唯一的节点 ID');
    const s=await show(id);
    let action=command;
    if(rl){
      console.log('同一用户只需一个 Worker。登录后自动启动，异常退出会重试。退出登录后服务会停止。');
      action=({1:'install',2:'repair',3:'uninstall',4:'gateway'})[await rl.question('1 安装自启   2 修复启动项   3 停用并移除   4 安装 Gateway 服务   回车退出  ')];
      if(!action)return;
      if(action==='repair'||action==='uninstall')console.log('请先在控制台暂停派单，等任务和结果补传完成。不会删除节点登记和本机凭据。');
      if(action==='install')console.log('请确认已退出当前前台 Worker，避免重复启动。');
      if((await rl.question('确认'+actions[action]+'，输入 '+id+'  ')).trim()!==id)return;
    }
    if(action==='status'||action==='check'){
      await verifyEndpoint(id,action==='check');
      return;
    }
    if(action==='gateway'){
      if(s.gateway!=='missing')throw Error('已有 Gateway 服务或状态无法确认。请在本机核对 OpenClaw，未覆盖。');
      system('openclaw',['gateway','install','--json']);
      console.log('已调用 OpenClaw 官方安装命令，请复查网关健康。');
    }else{
      let before;
      if(action!=='uninstall'){
        // Existing installations can recover in place only after a successful
        // rehearsal. changeAgent independently verifies the exact entry and ID.
        const existing=action==='repair'&&['ready','disabled','stopped'].includes(s.worker);
        checkLocation({existing});
        const previous=savedSettings(join(import.meta.dirname,id+'.env'),id);
        const fingerprint=previous.internal?internalCa().fingerprint:'';
        await verifyEndpoint(id,true);
        const current=savedSettings(join(import.meta.dirname,id+'.env'),id);
        if(previous.endpoint!==current.endpoint||previous.internal!==current.internal||
          (current.internal&&internalCa().fingerprint!==fingerprint))throw Error('预检期间入口或证书已更改，请重新检查。未修改启动项。');
        before=logStamp();
      }
      const result=changeAgent(planWorker(action,id));
      console.log({loaded:'登录启动项已加载，正在等待心跳。',unchanged:'相同启动项已加载，无需重复安装。',
        absent:'未找到登录启动项。',removed:'已停用并移除 Worker 登录启动项，保留原登记。'}[result]);
      if(result==='loaded'){
        console.log('macOS 15 及以上访问内网时，请核对「系统设置 → 隐私与安全性 → 本地网络」中的 node 或对应应用。');
        console.log('x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork');
        if(!await waitForWorkerOutput(before))
          throw Error('登录服务已加载，但 5 秒内未发现新启动日志。请检查目录、macOS 文件权限和登录项状态，勿另启实例。');
        console.log('已检测到启动日志，请核对控制端新心跳。');
      }
      if(action!=='uninstall'&&existsSync(loginFile('worker'))&&s.gateway!=='ready')console.log('请核对 Gateway 登录服务。若尚未安装，可通过本机菜单单独启用。');
    }
  }finally{rl?.close()}
}
if(import.meta.main)main().catch(e=>{
  console.error(e.status!==undefined||e.code?'本机服务操作失败，请检查节点配置、程序路径和系统登录项。':e.message);
  process.exitCode=1;
});
