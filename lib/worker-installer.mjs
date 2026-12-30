// Stable bootstrap for an independently installed Worker. The controller can
// select an authenticated release, never an executable, URL, path or command.
// Only this file at the original installation participates in boot selection.
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,mkdirSync,mkdtempSync,openSync,readFileSync,
  readdirSync,realpathSync,renameSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {releaseVersion} from './protocol.mjs';
import {inspectStartup} from './startup.mjs';
import {newerWorker,validWorkerVersion,verifyWorkerBundle,workerBundleLimit} from './worker-release.mjs';

const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s);
const hash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const stat=p=>lstatSync(p,{throwIfNoEntry:false});
function requireSafe(ok){
  if(!ok)throw Error('本机升级目录或签名版本异常');
}
function directory(p,privateOnly=true){
  const s=stat(p);
  requireSafe(s?.isDirectory()&&s.uid===process.getuid()&&!(s.mode&(privateOnly?0o077:0o022)));
}
function read(file,max){
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const st=fstatSync(fd);
    requireSafe(st.isFile()&&st.nlink===1&&st.uid===process.getuid()&&!(st.mode&0o077)&&st.size<=max);
    return JSON.parse(readFileSync(fd,'utf8'));
  }finally{closeSync(fd)}
}
function commit(file,state){
  const temp=file+'.'+randomUUID();
  writeFileSync(temp,JSON.stringify(state),{mode:0o600,flag:'wx',flush:true});
  try{renameSync(temp,file)}catch(e){unlinkSync(temp);throw e}
}
function sourceTree(root){
  if(['server.mjs','package.json','node_modules'].some(name=>stat(join(root,name))))return true;
  for(let p=root;dirname(p)!==p;p=dirname(p)){
    if(basename(p)==='node_modules'||stat(join(p,'.git')))return true;
  }
  return false;
}

// Do not unpack an archive into a live installation. Read verified modules on
// stdout into newly created regular files, ignoring all non-code entries,
// metadata, modes, symlinks and extra files such as ops/*.env.
function unpack(base,bytes){
  const target=mkdtempSync(join(base,'code-'));
  const zip=join(target,'verified.zip');
  try{
    writeFileSync(zip,bytes,{mode:0o600,flag:'wx'});
    const unzip=args=>execFileSync('/usr/bin/unzip',args,{timeout:2500,killSignal:'SIGKILL',
      maxBuffer:2*1024*1024,env:{LC_ALL:'C'},stdio:['ignore','pipe','ignore']});
    const prefix='ClawPool-Worker/';
    const names=unzip(['-Z1',zip]).toString('utf8').split('\n')
      .filter(n=>/^ClawPool-Worker\/(?:lib|ops)\/[a-zA-Z0-9_-]+\.mjs$/.test(n));
    requireSafe(names.length<=128&&names.includes(prefix+'lib/worker.mjs')&&names.includes(prefix+'lib/protocol.mjs'));
    for(const part of ['lib','ops'])mkdirSync(join(target,part),{mode:0o700});
    let total=0;
    for(const name of names){
      const data=unzip(['-p',zip,name]);
      requireSafe((total+=data.length)<=8*1024*1024);
      writeFileSync(join(target,name.slice(prefix.length)),data,{mode:0o600,flag:'wx'});
    }
    unlinkSync(zip);
    return target;
  }catch(e){rmSync(target,{recursive:true,force:true});throw e}
}

function proof(id,bundle,outcome){
  requireSafe(uuid(id)&&hash(bundle.sha256)&&validWorkerVersion(bundle.version));
  return {id,version:bundle.version,sha256:bundle.sha256,outcome};
}

// The launch agent always starts the same root/worker.mjs. Persistent data,
// credentials, certificates and configuration never move to the release slot.
// Only tests supply alternative verification keys and service checks.
export function workerInstaller({root,id,configured,persistent},{
  platform=process.platform,source=sourceTree,verifyBundle=verifyWorkerBundle,
  service=async()=> (await inspectStartup({id,pid:process.pid,directory:root})).worker==='ready',
  onExit=fn=>process.once('exit',fn),now=Date.now,timeout=120_000,onTimeout=()=>process.exit(1)
}={}){
  const valid=typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id);
  const ops=join(root,'ops'),updates=join(ops,'.worker-updates');
  const marker=join(updates,id+'.json'),slots=join(updates,id+'.runtime'),file=join(slots,'state.json');
  let state={},trial,watchdog,broken=false,location=root,version=releaseVersion;
  function installation(){
    if(!valid||!configured)return 'service';
    if(platform!=='darwin')return 'platform';
    if(source(root))return 'source';
    requireSafe(realpathSync(root)===root);
    directory(root,false);directory(ops,false);
    if(!stat(updates))return 'disabled';
    directory(updates);
    if(stat(slots))directory(slots);
  }
  function reason(ready){
    try{
      const unavailable=installation();
      if(unavailable)return unavailable;
      if(broken)return 'storage';
      if(!stat(marker))return 'disabled';
      const grant=read(marker,1024);
      if(grant?.id!==id||grant.protocol!==1)return 'disabled';
      if(!persistent)return 'outbox';
      if(!ready)return 'service';
      if(trial)return 'activating';
    }catch{return 'storage'}
  }
  function select(bundle,temporary=false){
    location=unpack(slots,verifyBundle(bundle));
    version=bundle.version;
    if(temporary){
      // A foreground launch owns only the directory it just unpacked.
      const path=location,before=stat(path);
      onExit(()=>{
        try{
          directory(updates);directory(slots);
          const current=stat(path);
          if(current?.isDirectory()&&current.ino===before.ino&&current.dev===before.dev)
            rmSync(path,{recursive:true,force:true});
        }catch{} // A later registered start can retry.
      });
    }
  }
  function sweep(){
    directory(updates);directory(slots);
    for(const name of readdirSync(slots)){
      const path=join(slots,name);
      if(/^code-[A-Za-z0-9]{6}$/.test(name)){
        if(stat(path)?.isDirectory())rmSync(path,{recursive:true,force:true});
      }else if(name.startsWith('state.json.')&&uuid(name.slice('state.json.'.length))){
        // Interrupted atomic commits can contain a full signed bundle.
        const s=stat(path);
        if(s?.isFile()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&0o077))unlinkSync(path);
      }
    }
  }
  function load(){
    if(installation()||!stat(slots)||!stat(file))return;
    const saved=read(file,2*workerBundleLimit+4096);
    requireSafe(saved?.protocol===1&&saved.id===id);
    const {active,pending,result}=saved;
    if(active&&newerWorker(releaseVersion,active.version)){
      verifyBundle(active);
      state.active=active;
    }
    if(result&&['activated','rolledBack'].includes(result.outcome))
      state.result=proof(result.id,result,result.outcome);
    return pending;
  }
  function save(next){
    directory(updates);directory(slots);
    commit(file,{protocol:1,id,...next});
    state=next;
  }
  async function boot(){
    try{
      const pending=load();
      // Only the registered launch agent may consume a trial. A manual
      // invocation never substitutes for a reboot or deletes its runtime.
      const registered=!installation()&&!!stat(slots)&&await service();
      if(registered)sweep();
      if(pending&&registered){
        const {bundle,id:op,stagedAt}=pending;
        // Consume once BEFORE importing any new JS. A crash, timeout or
        // reboot during trial will therefore load exactly the previous slot.
        save({active:state.active,result:proof(op,bundle,'rolledBack')});
        const elapsed=now()-stagedAt;
        if(!reason(true)&&elapsed>=0&&elapsed<=300_000&&newerWorker(state.active?.version??releaseVersion,bundle.version)){
          select(bundle);
          trial=pending;
          watchdog=setTimeout(onTimeout,timeout).unref();
          return;
        }
      }
      if(state.active)select(state.active,!registered);
    }catch{
      // Failed staging or tampering must never import unverified code.
      broken=true;
      if(state.active)select(state.active);
    }
  }
  async function start(){
    await boot();
    const module=name=>import(pathToFileURL(join(location,'lib',name+'.mjs')).href);
    requireSafe((await module('protocol')).releaseVersion===version);
    const {startWorker}=await module('worker');
    requireSafe(typeof startWorker==='function');
    return startWorker;
  }
  function report(startup){
    const issue=reason(startup==='ready');
    return {protocol:1,enabled:!issue,...(issue?{reason:issue}:{}),
      ...(!trial&&state.result?{result:state.result}:{})};
  }
  async function stage(command,ready){
    const {id:op,args,bundle}=command;
    requireSafe(command.kind==='worker.update'&&uuid(op)&&newerWorker(version,args?.version)&&
      args.version===bundle?.version&&hash(args.sha256)&&args.sha256===bundle.sha256&&
      state.result?.id!==op&&!state.pending&&!reason(true)&&ready());
    const bytes=verifyBundle(bundle);
    requireSafe(await service()&&!reason(true)&&ready());
    if(!stat(slots))mkdirSync(slots,{mode:0o700});
    directory(slots);
    // Validate archive structure and disk access before stopping this process.
    const check=unpack(slots,bytes);
    rmSync(check,{recursive:true,force:true});
    requireSafe(!reason(true)&&ready());
    save({active:state.active,pending:{bundle,id:op,stagedAt:now()}});
  }
  function confirm(){
    if(!trial)return;
    requireSafe(reason(true)==='activating');
    save({active:trial.bundle,result:proof(trial.id,trial.bundle,'activated')});
    clearTimeout(watchdog);
    trial=undefined;
  }
  return {start,stage,confirm,report,get trial(){return !!trial}};
}

// This helper runs from the signed runtime slot. The original bootstrap remains
// responsible for verifying and unpacking active on each launch. Same-version
// repair must never fall back to the original installation or replace its loader.
export function workerSlotRepair({root,id,configured,persistent,installer},{
  platform=process.platform,source=sourceTree,verifyBundle=verifyWorkerBundle,
  service=async()=> (await inspectStartup({id,pid:process.pid,directory:root})).worker==='ready'
}={}){
  if(platform!=='darwin'||!configured||!persistent||!installer||
      typeof id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id))return;
  const ops=join(root,'ops'),updates=join(ops,'.worker-updates'),slots=join(updates,id+'.runtime');
  const file=join(slots,'state.json'),marker=join(updates,id+'.json');
  const runtime=dirname(import.meta.dirname);
  if(dirname(runtime)!==slots||!/^code-[A-Za-z0-9]{6}$/.test(basename(runtime))||
    basename(import.meta.dirname)!=='lib')return;

  function inspect(report){
    requireSafe(!installer.trial&&report?.enabled===true&&report.protocol===1&&
      report.result?.outcome==='activated'&&uuid(report.result.id)&&report.result.version===releaseVersion&&
      hash(report.result.sha256)&&!source(root)&&realpathSync(import.meta.dirname)===import.meta.dirname);
    directory(root,false);directory(ops,false);
    for(const path of [updates,slots,runtime,import.meta.dirname])directory(path);
    const grant=read(marker,1024);
    requireSafe(grant?.protocol===1&&grant.id===id);
    const st=stat(file);
    requireSafe(st?.isFile()&&st.nlink===1&&st.uid===process.getuid()&&!(st.mode&0o077));
    return [st.dev,st.ino,st.size,st.ctimeMs,st.mtimeMs,report.result.id,report.result.sha256].join(':');
  }
  function active(report){
    const saved=read(file,2*workerBundleLimit+4096);
    requireSafe(saved?.protocol===1&&saved.id===id&&!Object.hasOwn(saved,'pending')&&
      saved.active?.version===releaseVersion&&saved.active.sha256===report.result.sha256&&
      saved.result?.id===report.result.id&&saved.result.outcome==='activated'&&
      saved.result.version===releaseVersion&&saved.result.sha256===saved.active.sha256);
    verifyBundle(saved.active);
    return saved.active;
  }

  // Avoid reading a whole ZIP on every heartbeat. The actual operation always
  // rechecks live grant, service, loader proof and signed state from disk.
  let checked,staged=false;
  function available(report){
    if(staged)return false;
    try{
      const stamp=inspect(report);
      if(checked!==stamp){active(report);checked=stamp;}
      return true;
    }catch{return false;}
  }
  async function stage(command,ready){
    const {id:op,args,bundle}=command;
    requireSafe(!staged&&command.kind==='worker.update'&&uuid(op)&&args?.repair===true&&
      Object.keys(args).length===3&&args.version===releaseVersion&&hash(args.sha256)&&
      bundle?.version===releaseVersion&&bundle.sha256===args.sha256&&ready());
    const before=inspect(installer.report('ready'));
    const bytes=verifyBundle(bundle);
    requireSafe(await service()&&ready());
    const report=installer.report('ready');
    requireSafe(!staged&&inspect(report)===before&&report.result.id!==op);
    const current=active(report);
    requireSafe(current.sha256===args.sha256&&current.signature===bundle.signature&&current.zip===bundle.zip);
    // Preflight an isolated unpack. No files from the current slot are copied
    // back into the trusted bundle or overwritten in the running process.
    const probe=unpack(slots,bytes);
    rmSync(probe,{recursive:true,force:true});
    requireSafe(inspect(installer.report('ready'))===before&&ready());
    // Do not mutate the loader's in-memory proof. Only a newly registered
    // process running the verified active release can report this result.
    commit(file,{protocol:1,id,active:current,result:proof(op,current,'activated')});
    staged=true;
  }
  return {available,stage};
}
