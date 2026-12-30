// Read a bounded, read-only status snapshot. The controller never gets the host Docker socket.
import {createHash} from 'node:crypto';
import {openSync,readFileSync,closeSync,fstatSync,constants} from 'node:fs';
import {certificateSummary} from './certificate-report.mjs';
import {releaseVersion,isReleaseVersion} from './protocol.mjs';

// Collector and controller roll out separately. Version the document itself
// so releasing a UI change does not erase a valid chain or its history.
export const reportFormat='clawpool-diagnostics-v1';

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
// Never put the host UUID or the enrollment fingerprint into a report.
// The domain-specific comparison value is used only for picker defaults.
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export function hostMatchKey(fingerprint){
  if(digest(fingerprint))return createHash('sha256').update('clawpool:controller-host:v1:'+fingerprint).digest('hex');
}

const missing=(issue='invalid')=>({checkedAt:null,stale:true,checks:[],issue});
export function reportOf(data,now,internal=false){
  if(!Number.isSafeInteger(data?.checkedAt)||data.checkedAt<=0)return missing();
  if(data.checkedAt>now+5000)return missing('clock');
  // rc.67 was the last collector without an independent format identifier.
  // Never fall back to the old path for an explicitly unsupported format.
  const compatible=Object.hasOwn(data,'format')?data.format===reportFormat:
    data.version===releaseVersion||data.version==='1.0.0-rc.67';
  if(!isReleaseVersion(data.version)||!compatible)return missing('format');
  if(!Array.isArray(data.checks)||data.checks.length!==components.length)return missing();
  const checks=[];
  for(const id of components){
    const row=data.checks.find(c=>c?.id===id);
    if(!row||!['ok','warn','error','unknown'].includes(row.state)||typeof row.detail!=='string'||
      !row.detail.length||row.detail.length>120||/[\u0000-\u001f<>]|[A-Za-z0-9_-]{30}/.test(row.detail))return missing();
    checks.push({id,state:row.state,detail:row.detail});
  }
  const certificateMonitor=certificateSummary(data.certificateMonitor,data.checkedAt,now,internal);
  const inventory=inventoryOf(data.inventory);
  const {free,total}=data.hostDisk||{};
  const hostDisk=internal&&Number.isSafeInteger(total)&&total>0&&Number.isSafeInteger(free)&&free>=0&&free<=total?{total,free}:null;
  return {checkedAt:data.checkedAt,stale:now-data.checkedAt>=180000,checks,...(hostDisk?{hostDisk}:{}),
    ...(internal&&data.format===reportFormat&&digest(data.hostMatch)?{hostMatch:data.hostMatch}:{}),
    ...(data.version!==releaseVersion?{collectorVersion:data.version}:{}),
    ...(!certificateMonitor&&(data.format===reportFormat||data.certificateMonitor!=null)?{issue:'certificate'}:{}),
    ...(certificateMonitor?{certificateMonitor}:{}),...(inventory?{inventory}:{})};
}
export function localReport(file,now=Date.now(),internal=false){
  if(!file)return missing('unconfigured');
  let fd;
  try{
    fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.size>16384)return missing();
    if(stat.mode&0o022)return missing('permissions');
    return reportOf(JSON.parse(readFileSync(fd,'utf8')),now,internal);
  }catch(e){return missing(e.code==='ENOENT'?'absent':['EACCES','EPERM','ELOOP'].includes(e.code)?'permissions':'invalid')}
  finally{if(fd!==undefined)closeSync(fd)}
}

// Resolve against the entire roster before filtering on access. Never guess
// from the node name, loopback transport, or the first reachable device.
export function controllerHost(file,now,nodes){
  if(!file||!Number.isSafeInteger(now)||!Array.isArray(nodes))return;
  const {stale,hostMatch}=localReport(file,now,true);
  if(stale||!hostMatch)return;
  const matches=nodes.filter(n=>hostMatchKey(n?.machine?.fingerprint)===hostMatch);
  const [node]=matches;
  if(matches.length===1&&node.online===true&&node.machine.managed===true&&!node.mock&&!node.setupPending&&
    typeof node.id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(node.id))return node.id;
}
