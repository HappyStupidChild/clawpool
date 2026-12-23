// Read-only macOS lifecycle metadata. Only the three enums cross the Worker boundary.
import {execFile} from 'node:child_process';
import {accessSync,constants,lstatSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute,join,resolve} from 'node:path';
import {promisify} from 'node:util';

const exec=promisify(execFile);
const root=resolve(import.meta.dirname,'..');
const labels={worker:'local.clawpool.worker',gateway:'ai.openclaw.gateway'};
const states=['ready','missing','disabled','stopped','mismatch'];
export function startupSummary(value){
  return {
    worker:states.includes(value?.worker)?value.worker:'unknown',
    gateway:states.includes(value?.gateway)?value.gateway:'unknown',
    remote:['running','installed','missing'].includes(value?.remote)?value.remote:'unknown'
  };
}

async function run(bin,args){
  const {stdout}=await exec(bin,args,{encoding:'utf8',timeout:1500,killSignal:'SIGKILL',
    maxBuffer:256*1024,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C'}});
  return stdout.trim();
}
function validProgram(path){
  if(!isAbsolute(path)||!statSync(path,{throwIfNoEntry:false})?.isFile())return false;
  try{accessSync(path,constants.X_OK);return true}catch{return false}
}

async function launchStatus(label,{home,uid,run,directory,id,pid},disabled){
  const file=join(home,'Library/LaunchAgents',label+'.plist');
  const st=lstatSync(file,{throwIfNoEntry:false});
  if(!st)return 'missing';
  if(!st.isFile()||st.uid!==uid||st.mode&0o022||st.size>65536)return 'mismatch';
  const field=name=>run('/usr/bin/plutil',['-extract',name,'raw','-o','-',file]);
  const worker=label===labels.worker;
  // Never read the entire plist or the contents of the node's environment file.
  const [name,keep,program,envArg,entry]=await Promise.all([
    field('Label'),field('KeepAlive').catch(()=>null),field('ProgramArguments.0'),
    worker?field('ProgramArguments.1'):null,worker?field('ProgramArguments.2'):null
  ]);
  if(name!==label||!validProgram(program))return 'mismatch';
  if(worker){
    if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id??''))return 'unknown';
    const env=resolve(directory,'ops',id+'.env');
    if(envArg!=='--env-file='+env||entry!==resolve(directory,'worker.mjs')||
       !statSync(entry,{throwIfNoEntry:false})?.isFile())return 'mismatch';
    const cfg=lstatSync(env,{throwIfNoEntry:false});
    if(!cfg?.isFile()||cfg.uid!==uid||cfg.mode&0o077)return 'mismatch';
  }
  if(keep!=='true'||disabled?.includes('"'+label+'" => disabled'))return 'disabled';
  if(disabled===null)return 'unknown';
  // launchctl can include environment variables. Consume only the top-level state and PID.
  try{
    const status=await run('/bin/launchctl',['print','gui/'+uid+'/'+label]);
    const state=status.match(/^\s*state = ([^\n]+)/m)?.[1]?.trim();
    if(!state)return 'unknown';
    const actual=status.match(/^\s*pid = ([1-9]\d*)\s*$/m)?.[1];
    if(state!=='running'||!actual)return 'stopped';
    if(worker&&pid!==undefined&&Number(actual)!==pid)return 'mismatch';
    return 'ready';
  }catch(e){return e.code===113||e.code===3?'stopped':'unknown'}
}

async function remoteStatus({run,uid,client}){
  if(!validProgram(client))return 'missing';
  try{
    const pid=await run('/usr/bin/pgrep',['-U',String(uid),'-x','RustDesk']);
    return /^\d+$/m.test(pid)?'running':'unknown';
  }catch(e){return e.code===1?'installed':'unknown'}
}

export async function inspectStartup({id,directory=root,home=homedir(),pid}={},options={}){
  if((options.platform??process.platform)!=='darwin')return startupSummary();
  const io={home,directory,id,pid,run:options.run??run,uid:process.getuid(),
    client:options.client??'/Applications/RustDesk.app/Contents/MacOS/RustDesk'};
  const disabled=await io.run('/bin/launchctl',['print-disabled','gui/'+io.uid]).catch(()=>null);
  const [worker,gateway,remote]=await Promise.all([
    launchStatus(labels.worker,io,disabled),launchStatus(labels.gateway,io,disabled),remoteStatus(io)
  ].map(p=>p.catch(()=>'unknown')));
  return startupSummary({worker,gateway,remote});
}

// Only strictly numeric public version strings from known bundle locations.
export function packageVersion(v){
  return typeof v==='string'&&/^v?\d{1,6}(?:\.\d{1,6}){1,4}(?:-rc\.\d{1,5})?$/.test(v)?v.replace(/^v/,''):undefined;
}
export function softwareSummary(value){
  return Object.fromEntries(['node','dockerDesktop','rustdesk'].flatMap(k=>{
    const version=packageVersion(value?.[k]);
    return version?[[k,version]]:[];
  }));
}
export async function inspectSoftware({read=run,platform=process.platform}={}){
  const values={node:process.versions.node};
  if(platform==='darwin'){
    await Promise.all([['rustdesk','RustDesk'],['dockerDesktop','Docker']].map(async ([field,name])=>{
      try{
        values[field]=await read('/usr/bin/plutil',['-extract','CFBundleShortVersionString','raw','-o','-',
          '/Applications/'+name+'.app/Contents/Info.plist']);
      }catch{/* A missing app or unreadable bundle is not evidence of a version. */}
    }));
  }
  return softwareSummary(values);
}
