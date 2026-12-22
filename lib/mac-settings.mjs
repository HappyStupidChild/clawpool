// Bounded per-user idle assertions only. Persistent power changes still go
// through the distinct, locally reviewed power policy. No remote shell or PID.
import {execFile,spawn} from 'node:child_process';
import {accessSync,constants,statfsSync} from 'node:fs';
import {networkInterfaces,uptime,arch} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {promisify} from 'node:util';

const pmset='/usr/bin/pmset',caffeinate='/usr/bin/caffeinate';
const commandEnv={LANG:'C',LC_ALL:'C',PATH:'/usr/bin:/bin:/usr/sbin:/sbin'};
const minute=60_000,gib=1024**3;
const run=promisify(execFile);
async function read(path,args){
  const child=run(path,args,{shell:false,timeout:2500,killSignal:'SIGKILL',maxBuffer:256*1024,
    cwd:'/',env:commandEnv,encoding:'utf8'});
  child.child?.stdin?.end();
  return (await child).stdout.trim();
}
const readable=fn=>{try{return fn()}catch{return null}};
const count=(value,max)=>Number.isSafeInteger(value)&&value>=0&&value<=max?value:null;
const flag=x=>typeof x==='boolean'?x:null;

// Reconstruct every field at both ends of the wire. Never let device paths,
// interface names, addresses, process names or unparsed output through.
export function cleanMac(m){
  if(!m||typeof m!=='object'||Array.isArray(m))return;
  return {
    macOS:typeof m.macOS==='string'&&/^\d{1,2}\.\d{1,3}(?:\.\d{1,3})?$/.test(m.macOS)?m.macOS:null,
    arch:['arm64','x64'].includes(m.arch)?m.arch:null,
    uptimeMinutes:count(m.uptimeMinutes,50_000_000),
    diskTotalGB:count(m.diskTotalGB,100_000_000),
    diskFreeGB:count(m.diskFreeGB,100_000_000),
    networkInterfaces:count(m.networkInterfaces,1024),
    powerSource:['ac','battery','ups'].includes(m.powerSource)?m.powerSource:null,
    sleepMinutes:count(m.sleepMinutes,86_400),
    displaySleepMinutes:count(m.displaySleepMinutes,86_400),
    diskSleepMinutes:count(m.diskSleepMinutes,86_400),
    wakeOnLan:flag(m.wakeOnLan),powerNap:flag(m.powerNap),
    firewall:flag(m.firewall),automaticChecks:flag(m.automaticChecks),
    canKeepAwake:m.canKeepAwake===true,
    awakeUntil:count(m.awakeUntil,8_640_000_000_000_000)||null
  };
}

function acSettings(text){
  let ac=false;
  const values=new Map();
  for(const line of text.split(/\r?\n/)){
    if(/:\s*$/.test(line))ac=/^\s*AC Power:\s*$/i.test(line);
    if(!ac)continue;
    const match=/^\s*(sleep|displaysleep|disksleep|womp|powernap)\s+(\d{1,5})\s*$/i.exec(line);
    if(match)values.set(match[1].toLowerCase(),Number(match[2]));
  }
  const enabled=k=>[0,1].includes(values.get(k))?values.get(k)===1:null;
  return {sleepMinutes:values.get('sleep'),displaySleepMinutes:values.get('displaysleep'),
    diskSleepMinutes:values.get('disksleep'),wakeOnLan:enabled('womp'),powerNap:enabled('powernap')};
}
const managed=({platform=process.platform,uid=process.getuid?.(),mock=false,env=process.env,
  allowed=false,id,executable=()=>{accessSync(caffeinate,constants.X_OK);return true}})=>
  platform==='darwin'&&uid>0&&!mock&&allowed===true&&env.WORKER_MANAGED==='1'&&
  typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)&&readable(executable)===true;

// Track only the child this Worker started. Do not enumerate or terminate
// assertions held by OpenClaw, another Worker or the interactive user.
const held=new Map(),busy=new Set();
export async function inspectMac(options={}){
  const {platform=process.platform,mock=false,directory='/',id,exec=read,clock=Date.now,
    storage=statfsSync,interfaces=networkInterfaces,age=uptime,architecture=arch}=options;
  if(platform!=='darwin'||mock)return;
  const query=async(path,args)=>{try{return (await exec(path,args)).trim()}catch{return ''}};
  const [macOS,power,source,firewall,automatic]=await Promise.all([
    query('/usr/bin/sw_vers',['-productVersion']),query(pmset,['-g','custom']),query(pmset,['-g','batt']),
    query('/usr/libexec/ApplicationFirewall/socketfilterfw',['--getglobalstate']),
    query('/usr/sbin/softwareupdate',['--schedule'])
  ]);
  const current=/^Now drawing from '(AC|Battery|UPS) Power'\s*$/m.exec(source)?.[1];
  const firewallFlag=/^Firewall [^\r\n]*\(State = ([012])\)$/i.exec(firewall)?.[1];
  const check=/^Automatic checking for updates is turned (on|off)\.?$/i.exec(automatic)?.[1];
  const disk=readable(()=>storage(directory));
  const active=held.get(id);
  return cleanMac({
    macOS,arch:readable(architecture),uptimeMinutes:readable(()=>Math.floor(age()/60)),
    diskTotalGB:disk?Math.floor(disk.blocks*disk.bsize/gib):null,
    diskFreeGB:disk?Math.floor(disk.bavail*disk.bsize/gib):null,
    networkInterfaces:readable(()=>Object.entries(interfaces()).filter(([name,values])=>
      /^en\d+$/.test(name)&&values?.some(x=>!x.internal&&['IPv4','IPv6'].includes(x.family))).length),
    powerSource:current?.toLowerCase(),...acSettings(power),
    firewall:firewallFlag===undefined?null:firewallFlag!=='0',
    automaticChecks:check===undefined?null:check.toLowerCase()==='on',
    canKeepAwake:managed(options),awakeUntil:active?.until>clock()?active.until:null
  });
}

export function validateMacAction(value){
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===1&&
    Object.hasOwn(value,'awakeMinutes')&&[0,15,30,60,120,240,480].includes(value.awakeMinutes);
}
function stop(record){
  if(record.ended)return;
  try{record.child.kill('SIGTERM')}catch{/* Native timeout also bounds the assertion. */}
}
async function cancel(record,delay){
  stop(record);
  for(let i=0;i<12&&!record.ended;i++)await delay(100);
  if(!record.ended)throw Error('尚未确认本机临时防休眠已结束，请核对后再试');
}

export async function applyMacAction(value,checkCurrent,options={}){
  if(!validateMacAction(value))throw Error('请选用允许的临时防休眠时长');
  const {id,exec=read,launch=spawn,clock=Date.now,delay=wait}=options;
  const guard=()=>{
    if(!managed(options))throw Error('本机未授权临时防休眠，或当前系统不支持');
    // The machine layer guard throws on a changed lease. Also support a
    // boolean guard and do not propagate raw exceptions from the host.
    if(!readable(()=>[undefined,true].includes(checkCurrent())))throw Error('节点状态已变化，已中止本次操作');
  };
  guard();
  if(busy.has(id))throw Error('正在调整本机临时防休眠，请等待回执');
  busy.add(id);
  const previous=held.get(id);
  let next;
  try{
    const minutes=value.awakeMinutes;
    if(!minutes){
      if(!previous)return '本节点当前没有临时防休眠请求';
      await cancel(previous,delay);
      return '本节点的临时防休眠已结束';
    }
    // -i prevents idle system sleep only. Neither display sleep nor the
    // screen lock is changed. -w ties the native assertion to this process.
    let child;
    try{
      child=launch(caffeinate,['-i','-t',String(minutes*60),'-w',String(process.pid)],
        {shell:false,stdio:'ignore',cwd:'/',env:commandEnv});
    }catch{throw Error('未能启动本机临时防休眠服务')}
    const record=next={child,until:clock()+minutes*minute,ended:false};
    const clear=()=>{
      record.ended=true;
      clearTimeout(record.timer);
      if(held.get(id)===record)held.delete(id);
    };
    child.once('exit',clear);
    child.on('error',()=>{if(!child.pid)clear()});
    record.timer=setTimeout(()=>stop(record),minutes*minute).unref();
    child.unref();
    const pid=child.pid;
    let verified=false;
    for(let i=0;i<4&&Number.isSafeInteger(pid)&&pid>0&&!record.ended;i++){
      await delay(150);
      if(record.ended)break;
      try{
        const lines=await exec(pmset,['-g','assertions']);
        verified=lines.split(/\r?\n/).some(line=>{
          const match=/^\s*pid\s+(\d+)\(caffeinate\):\s+\[0x[a-f0-9]+\]\s+\d+:\d{2}:\d{2}\s+PreventUserIdleSystemSleep\b/i.exec(line);
          return match&&Number(match[1])===pid;
        });
      }catch{ /* Retry transient system readback failures. */ }
      if(verified)break;
    }
    if(!verified||record.ended)throw Error('系统未确认临时防休眠，已撤回本次请求');
    guard();
    if(previous)await cancel(previous,delay);
    if(record.ended)throw Error('临时防休眠已退出，请核查本机状态');
    held.set(id,record);
    next=undefined;
    return '已核验本机临时防休眠 '+minutes+' 分钟，不改变显示器休眠及锁屏策略';
  }finally{
    if(next)stop(next);
    busy.delete(id);
  }
}
