// Diagnostics are read-only. Only the publish cycle consumes explicit admin actions.
import {statfsSync,chmodSync,existsSync,lstatSync,mkdirSync,readFileSync,rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {execFile,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {inspectLocal} from './local-diagnostics.mjs';
import {localReport,reportOf,reportFormat,hostMatchKey} from '../lib/local-status.mjs';
import {processCertificateAction} from './certificate-bridge.mjs';
import {caddyControl} from './caddy-control.mjs';
import {collectCertificates} from './certificate-monitor.mjs';
import {mergeCertificateHistory} from '../lib/certificate-report.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {changeAgent,checkMac,launchLabel,loginFile,nodePath,stableNode,system,trusted,writeAtomic,xml} from './login-agent.mjs';

const dir=join(import.meta.dirname,'.status'),report=join(dir,'report.json');
export function diagnosticPlist(){
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>${launchLabel('diagnostics')}</string>
  <key>ProgramArguments</key><array>
    <string>${xml(stableNode())}</string><string>${xml(import.meta.filename)}</string><string>publish</string>
  </array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(nodePath())}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>60</integer>
  <key>ProcessType</key><string>Background</string>
  <key>Umask</key><integer>63</integer>
</dict></plist>\n`;
}
export function startupCheck(home=homedir(),run=system,interactive=false){
  const file=loginFile('diagnostics',home);
  const row=(state,detail)=>({id:'startup',state,detail});
  try{
    // Reading another app's protected preferences from launchd can block on a macOS consent dialog.
    // Only the interactive doctor inspects that setting. Do not infer it from the running engine.
    if(interactive){
      const path=join(home,'Library/Group Containers/group.com.docker/settings-store.json');
      const st=lstatSync(path);
      if(!st.isFile()||st.size>1048576)throw Error();
      const settings=JSON.parse(readFileSync(path,'utf8'));
      if((settings.AutoStart??settings.autoStart)!==true)return row('warn','请在 Docker Desktop 开启登录时启动');
    }
    if(!existsSync(file))return row('warn','尚未安装定时体检');
    trusted(file);
    if(readFileSync(file,'utf8')!==diagnosticPlist())return row('warn','定时体检路径已变化，请重新安装');
    if(!run('/bin/launchctl',['list']).split('\n').some(s=>s.trim().split(/\s+/).at(-1)===launchLabel('diagnostics')))return row('warn','定时体检未加载，请重新安装');
    return row('ok',interactive?'登录后自动启动 Docker，每分钟核对本机服务':'体检已设为登录自启，每分钟检查一次。用 npm run doctor 核对 Docker 登录项');
  }catch{return row('unknown','请在 Docker Desktop 及系统登录项核实自启设置')}
}
// Derive the same macOS identity used by lib/machine.mjs, inside the host
// collector. Neither command output nor a failed probe enters diagnostics.
export async function macHostMatch(run=promisify(execFile)){
  try{
    const {stdout}=await run('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{
      timeout:4000,killSignal:'SIGKILL',maxBuffer:1024*1024,encoding:'utf8',env:{LC_ALL:'C'}
    });
    const uuid=stdout.match(/"IOPlatformUUID"\s*=\s*"([a-f\d-]+)"/i)?.[1];
    if(!uuid||!/^[a-f\d]{32}$/i.test(uuid.replaceAll('-','')))return;
    return hostMatchKey(createHash('sha256').update('clawpool:device:v1:'+uuid.toLowerCase()).digest('hex'));
  }catch{return undefined;}
}
function hostDisk(){
  try{
    const {blocks,bavail,bsize}=statfsSync('/');
    return {total:blocks*bsize,free:bavail*bsize};
  }catch{return undefined;}
}
export async function snapshot(interactive=false){
  const [{checks,inventory},certificateMonitor,hostMatch]=await Promise.all([
    inspectLocal(),collectCertificates().catch(()=>null),process.platform==='darwin'?macHostMatch():undefined
  ]);
  if(certificateMonitor?.scopeKey){
    const status=await caddyControl('status');
    certificateMonitor.mode=status.mode;
    if(status.mode==='unknown')certificateMonitor.controlIssue=status.code;
    certificateMonitor.pausedUntil=status.pauseUntil;
  }
  const edge=checks.find(c=>c.id==='edge');
  if(edge?.state==='ok'&&certificateMonitor&&(['warn','error'].includes(certificateMonitor.state)||certificateMonitor.reason==='noLogs'||certificateMonitor.mode==='paused'||certificateMonitor.controlIssue)){
    edge.state=certificateMonitor.state==='error'?'error':'warn';
    edge.detail=certificateMonitor.reason==='healthy'&&certificateMonitor.controlIssue?
      '证书已续签，自动续签设置未能核实。请打开「证书管理」查看原因。':'请到「证书管理」核对续签记录和证书链';
  }
  const data={format:reportFormat,version:releaseVersion,checkedAt:Date.now(),hostDisk:hostDisk(),hostMatch,certificateMonitor,inventory,checks:[startupCheck(homedir(),system,interactive),...checks]};
  if(reportOf(data,Date.now()).checkedAt===null)throw Error('体检输出格式不正确');
  return data;
}
function prepare(){
  if(!lstatSync(dir,{throwIfNoEntry:false}))mkdirSync(dir,{mode:0o755});
  const st=lstatSync(dir);
  if(!st.isDirectory()||st.uid!==process.getuid()||st.mode&0o022)throw Error('请使用当前用户拥有的独立体检目录');
  chmodSync(dir,0o755);
}
export function publish(data){
  prepare();
  const now=Date.now(),summary=reportOf(data,now,true);
  if(summary.stale)throw Error('请重新生成有效的体检摘要');
  // The container's non-root user needs read access. Only the whitelisted fields are published.
  const {checkedAt,checks,inventory}=summary;
  const previous=localReport(report,now,true);
  if(previous.checkedAt>checkedAt)return;
  const certificateMonitor=mergeCertificateHistory(summary.certificateMonitor,previous.certificateMonitor,checkedAt);
  writeAtomic(report,JSON.stringify({format:reportFormat,version:data.version,checkedAt,checks,hostDisk:summary.hostDisk,hostMatch:summary.hostMatch,certificateMonitor,inventory})+'\n');
  chmodSync(report,0o644);
}
// A child process puts a hard limit on synchronous OS calls as well as stalled I/O.
export function collectOnce(run=execFileSync){
  const raw=run(process.execPath,[import.meta.filename,'collect'],{
    timeout:15000,killSignal:'SIGKILL',maxBuffer:16384,encoding:'utf8',stdio:['ignore','pipe','pipe']
  });
  return JSON.parse(raw);
}
async function main(){
  const [action='check',extra]=process.argv.slice(2);
  if(extra!==undefined||!['install','publish','check','uninstall','collect'].includes(action))throw Error('用法 node ops/local-watch.mjs check | install | publish | uninstall');
  if(action!=='check')checkMac();
  if(action==='install'||action==='uninstall'){
    if(action==='install')prepare();
    changeAgent({name:'diagnostics',entry:import.meta.filename,action:action==='install'?'repair':action,plist:diagnosticPlist()});
    if(action==='uninstall'){
      if(lstatSync(dir,{throwIfNoEntry:false})?.isDirectory())rmSync(report,{force:true});
      console.log('本机定时体检已停用');return;
    }
    console.log('登录后自动体检已启用，每 60 秒更新一次');return;
  }
  if(action==='publish'){
    const refresh=()=>{
      const data=collectOnce();
      publish(data);
      return reportOf(data,Date.now(),true);
    };
    const report=refresh();
    // A stopped controller must not prevent the independent health snapshot.
    // Claim only a short-lived, authenticated request for this observed edge.
    await processCertificateAction(report,{control:caddyControl,refresh}).catch(()=>{
      console.error('证书操作通道未就绪，体检报告已保存。请核对控制端和入口版本。');
    });
    return;
  }
  const data=await snapshot(action==='check');
  if(action==='collect'){
    // A timed-out probe may still own a socket. Finish once stdout has flushed.
    process.stdout.write(JSON.stringify(data),()=>process.exit(0));
    return;
  }
  for(const {id,state,detail} of data.checks)console.log(id+' · '+state+' · '+detail);
  if(data.checks.some(c=>c.state==='error'))process.exitCode=1;
}
if(import.meta.main)main().catch(e=>{
  console.error(e.status!==undefined||e.code?'无法完成本机检查，请核对登录项和体检目录权限':e.message);
  process.exitCode=1;
});
