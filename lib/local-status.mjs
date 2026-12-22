// Read a bounded, read-only status snapshot. The controller never gets the host Docker socket.
import {openSync,readFileSync,closeSync,fstatSync,constants} from 'node:fs';
import {certificateSummary} from './certificate-report.mjs';
import {releaseVersion} from './protocol.mjs';

export const components=['startup','docker','pool','worker','openclaw','edge','remote','monitor','gateway','queues','paperclip'];
// Never trust container names, mount paths, port bindings or service labels
// supplied by a report. Both the observer and the UI use this fixed roster.
export const containerRoster=[
  ['pool','clawpool','pool'],['edge','clawpool-worker-lan','edge'],
  ['redis','clawpool-connectors','redis'],['temporal','clawpool-connectors','temporal'],
  ['prometheus','clawpool-monitor','monitor'],['grafana','clawpool-monitor','monitor'],
  ['litellm','clawpool-gateway','gateway'],['db','clawpool-gateway','gateway'],
  ['hbbs','clawpool-remote','remote'],['hbbr','clawpool-remote','remote']
].map(([id,project,group])=>({id,project,group,name:project+'-'+id+'-1'}));
const statuses=['running','paused','created','restarting','exited','dead','removing','missing','unknown'];
const healths=['healthy','unhealthy','starting','none','unknown'];
const restarts=['always','unless-stopped','on-failure','no','unknown'];
const hostGroups=['worker','openclaw','paperclip'];
function inventoryOf(raw){
  if(!raw||typeof raw.engine!=='boolean'||typeof raw.edgeConfigured!=='boolean'||
      !Array.isArray(raw.containers)||raw.containers.length!==containerRoster.length||
      !Array.isArray(raw.hosts)||!Array.isArray(raw.queues)||raw.queues.length!==2)return null;
  const containers=[];
  for(const {id} of containerRoster){
    const r=raw.containers.find(c=>c?.id===id);
    if(!r||!statuses.includes(r.status)||!healths.includes(r.health)||!restarts.includes(r.restart))return null;
    containers.push({id,status:r.status,health:r.health,restart:r.restart});
  }
  const queues=['redis','temporal'].map(id=>{
    const row=raw.queues.find(q=>q?.id===id);
    return ['ok','warn','error','unknown'].includes(row?.state)?{id,state:row.state}:null;
  });
  if(queues.includes(null))return null;
  return {engine:raw.engine,edgeConfigured:raw.edgeConfigured,containers,queues,
    hosts:hostGroups.filter(id=>raw.hosts.includes(id))};
}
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
  const inventory=inventoryOf(data.inventory);
  return {checkedAt:data.checkedAt,stale:now-data.checkedAt>=180000,checks,
    ...(certificateMonitor?{certificateMonitor}:{}),...(inventory?{inventory}:{})};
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
