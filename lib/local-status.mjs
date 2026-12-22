// Read a bounded, read-only status snapshot. The controller never gets the host Docker socket.
import {openSync,readFileSync,closeSync,fstatSync,constants} from 'node:fs';
import {certificateSummary} from './certificate-report.mjs';
import {releaseVersion} from './protocol.mjs';

export const components=['startup','docker','pool','worker','openclaw','edge','remote','monitor','gateway','queues','paperclip'];
const missing=()=>({checkedAt:null,stale:true,checks:[]});
export function reportOf(data,now,internal=false){
  if(!Number.isSafeInteger(data?.checkedAt)||data.checkedAt<=0||data.checkedAt>now+5000||
    data.version!==releaseVersion||!Array.isArray(data.checks)||data.checks.length!==components.length)return missing();
  const checks=[];
  for(const id of components){
    const row=data.checks.find(c=>c?.id===id);
    if(!row||!['ok','warn','error','unknown'].includes(row.state)||typeof row.detail!=='string'||
      !row.detail.length||row.detail.length>120||/[\u0000-\u001f<>]|[A-Za-z0-9_-]{30}/.test(row.detail))return missing();
    checks.push({id,state:row.state,detail:row.detail});
  }
  const certificateMonitor=certificateSummary(data.certificateMonitor,data.checkedAt,now,internal);
  return {checkedAt:data.checkedAt,stale:now-data.checkedAt>=180000,checks,
    ...(certificateMonitor?{certificateMonitor}:{})};
}
export function localReport(file,now=Date.now(),internal=false){
  if(!file)return missing();
  let fd;
  try{
    fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.size>16384||stat.mode&0o022)return missing();
    return reportOf(JSON.parse(readFileSync(fd,'utf8')),now,internal);
  }catch{return missing()}
  finally{if(fd!==undefined)closeSync(fd)}
}
