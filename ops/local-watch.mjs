// Periodic, read-only diagnostics on the scheduler Mac. No credentials or Docker socket enter the controller.
import {chmodSync,existsSync,lstatSync,mkdirSync,readFileSync,rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {inspectLocal} from './local-diagnostics.mjs';
import {reportOf} from '../lib/local-status.mjs';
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
export function startupCheck(home=homedir(),run=system){
  const file=loginFile('diagnostics',home);
  const row=(state,detail)=>({id:'startup',state,detail});
  try{
    const settings=JSON.parse(readFileSync(join(home,'Library/Group Containers/group.com.docker/settings-store.json'),'utf8'));
    if((settings.AutoStart??settings.autoStart)!==true)return row('warn','请在 Docker Desktop 开启登录时启动');
    if(!existsSync(file))return row('warn','Docker 登录自启已启用，尚未安装定时体检');
    trusted(file);
    if(readFileSync(file,'utf8')!==diagnosticPlist())return row('warn','定时体检路径已变化，请重新安装');
    if(!run('/bin/launchctl',['list']).split('\n').some(s=>s.trim().split(/\s+/).at(-1)===launchLabel('diagnostics')))return row('warn','定时体检未加载，请重新安装');
    return row('ok','登录后自动启动 Docker，每分钟核对本机服务');
  }catch{return row('unknown','请在 Docker Desktop 及系统登录项核实自启设置')}
}
export async function snapshot(){
  const {checks}=await inspectLocal();
  const data={version:releaseVersion,checkedAt:Date.now(),checks:[startupCheck(),...checks]};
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
  const summary=reportOf(data,Date.now());
  if(summary.stale)throw Error('请重新生成有效的体检摘要');
  // The container's non-root user needs read access. Only the whitelisted fields are published.
  writeAtomic(report,JSON.stringify({version:releaseVersion,checkedAt:summary.checkedAt,checks:summary.checks})+'\n');
  chmodSync(report,0o644);
}
async function main(){
  const [action='check',extra]=process.argv.slice(2);
  if(extra!==undefined||!['install','publish','check','uninstall'].includes(action))throw Error('用法 node ops/local-watch.mjs check | install | publish | uninstall');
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
  const data=await snapshot();
  if(action==='publish')publish(data);
  else{
    for(const {id,state,detail} of data.checks)console.log(id+' · '+state+' · '+detail);
    if(data.checks.some(c=>c.state==='error'))process.exitCode=1;
  }
}
if(import.meta.main)main().catch(e=>{
  console.error(e.status!==undefined||e.code?'无法完成本机检查，请核对登录项和体检目录权限':e.message);
  process.exitCode=1;
});
