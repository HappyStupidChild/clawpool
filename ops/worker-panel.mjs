// Per-launch, loopback-only UI. It never serves a worker env file, token, raw CLI output or path.
import {execFile} from 'node:child_process';
import {createHmac,randomBytes} from 'node:crypto';
import {lstatSync,readFileSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {basename,join} from 'node:path';
import {rootCertificates} from 'node:tls';
import {promisify} from 'node:util';
const releaseVersion='1.0.0-rc.117'; // Panel can update independently of the root loader.
import {cliEnvironment} from '../lib/machine.mjs';
import {openClawRelease,newerOpenClaw} from '../lib/protocol.mjs';
import {inspectStartup} from '../lib/startup.mjs';
import {primaryAddress,locationStore} from '../lib/worker-network.mjs';
import {EnrollmentError,enroll,dispatchOptions} from './enroll.mjs';
import {localDispatch,readDispatchNotice} from '../lib/dispatch-settings.mjs';
import {checkLocation,macLogin,preflight,startupRisk} from './worker-preflight.mjs';
import {guardLaunch,internalCa,localFile,parse,registrationFormat,savedIds,savedSettings,validate} from './onboard.mjs';
import {permissionState,setPermission} from './worker-permission.mjs';
import {LocalError,readConfig,saveConfig} from './worker-settings.mjs';

const dir=import.meta.dirname, rootFile=join(dir,'root.crt'), presetFile=join(dir,'../接入配置.txt');
const format='clawpool-worker-v1', loopback='127.0.0.1', execute=promisify(execFile);
const assets=new Map([['/',['index.html','text/html']],['/style.css',['style.css','text/css']],['/app.js',['app.js','text/javascript']]]);
const present=file=>!!lstatSync(file,{throwIfNoEntry:false});
const fail=msg=>{throw new EnrollmentError(msg)};
const ensure=(ok,msg)=>{if(!ok)fail(msg)};
const random=()=>randomBytes(32).toString('hex');
const fields=(body,keys)=>ensure(body&&typeof body==='object'&&!Array.isArray(body)&&
  Object.keys(body).every(key=>keys.includes(key)),'请求字段无效，请重新打开执行机控制台。');
function checkDir(){
  const st=lstatSync(dir);
  ensure(st.isDirectory()&&st.uid===process.getuid()&&!(st.mode&0o022),'请核对 ops 目录的所有者和写入权限。');
}
const options={cwd:join(dir,'..'),encoding:'utf8',maxBuffer:1024*1024,timeout:65000,killSignal:'SIGKILL'};
async function detect(){
  let raw;
  try{raw=(await execute(process.execPath,[join(dir,'onboard.mjs'),'--detect','--json'],options)).stdout}
  catch(e){
    if(e.code!==1||!e.stdout)fail('无法完成本机检测，请检查 Node.js、OpenClaw 和执行机文件。');
    raw=e.stdout;
  }
  const report=JSON.parse(raw);
  ensure(report.format==='clawpool-worker-detection-v1','本机检测版本不匹配。');
  return report;
}
// Read-only local check. Never return the CLI report, credentials or paths to the browser.
async function upgradeReport(openclaw){
  try{
    const {stdout}=await execute('openclaw',['update','status','--json'],{...options,timeout:8000,
      env:{...cliEnvironment(),OPENCLAW_CONFIG_READONLY:'1',NO_COLOR:'1'}});
    const data=JSON.parse(stdout),r=data?.releaseStatus,v=data?.update?.registry?.latestVersion;
    const latest=openClawRelease(v)?v:null;
    const status=!openclaw.gateway?'网关异常，请重新核验':
      !r||r.gatewayScope==='remote'||r.gateway?.kind!=='responding'?'请在调度端核验运行版本':
      r.split||r.cli?.version!==openclaw.version||r.gateway.version!==openclaw.version?'CLI 与网关版本不一致':
      data.activeRun||data.runStatusPending||data.runStatusError||data.packageActivation||data.packageActivationError?'待激活或待确认':
      !latest?'请重新核验':latest===openclaw.version?'已是最新版本':
      newerOpenClaw(openclaw.version,latest)?'发现新版本，请在调度端核验':'当前版本高于软件源版本';
    return {latest,status};
  }catch{return {latest:null,status:'未能核验，请重新检测'};}
}
async function service(id,action){
  ensure(process.platform==='darwin'&&process.getuid()!==0,'启动项操作需要在 macOS 上使用普通登录账号。');
  try{
    await execute(process.execPath,[join(dir,'worker-service.mjs'),action,id],{...options,timeout:155000});
  }catch(e){
    const message=e.stderr?.trim();
    if(e.code===1&&message&&/^[\p{Script=Han}][^\r\n]{0,440}$/u.test(message))fail(message);
    fail('启动项操作未完成，请在「管理自启.command」核对实际状态。');
  }
}
function validateSettings(input,scope){
  const config=parse(JSON.stringify(input??null));
  if(config.format===registrationFormat){
    // Local choices are never taken from a v2 invitation, even for the bundled installer.
    fields(scope,['agents','slots','tags']);
  }else ensure(scope===undefined,'旧版配置不能同时指定新的本机名单。');
  const checked=validate({...config,...scope});
  return {...config,...scope,url:checked.origin};
}
function knownCA(){
  return present(rootFile)?internalCa():null;
}
function trust(internal,text=''){
  ensure(typeof text==='string'&&Buffer.byteLength(text)<=65536,'请使用 PEM 格式的公有 CA 证书。');
  if(!internal){
    ensure(!text,'请先选择使用内部 CA。');
    return {ca:rootCertificates,fingerprint:''};
  }
  const existing=knownCA();
  const next=text?internalCa(Buffer.from(text.trim()+'\n')):existing;
  ensure(next,'请先导入公有根证书，或放入 ops/root.crt。');
  ensure(!existing||existing.fingerprint===next.fingerprint,'原根证书与导入文件不一致，未替换。请先向管理员核实。');
  return existing??next;
}
function preset(){
  if(!present(presetFile))return null;
  try{
    const config=parse(localFile(presetFile,false).toString('utf8').trim());
    return config.format===registrationFormat?config:validateSettings(config);
  }
  catch{return null}
}
// The local panel works even if a previous standalone installation lacks
// the policy module. A failed policy lookup must never grant a new scope.
async function policyView(id){
  try{
    const [{panelPolicy},{validPermissions,revisionId,labels,newProvider},{validProvider,safeBaseUrl}]=await Promise.all([
      import('../lib/device-policy.mjs'),import('../lib/device-settings.mjs'),import('../lib/claw-config.mjs')
    ]);
    const view=await panelPolicy(dir,id);
    if(!revisionId(view?.revision)||!validPermissions(view.permissions)||!Array.isArray(view.providers))return null;
    const {runtime,mac,providers}=view.permissions;
    const seen=new Set(),choices=[];
    for(const p of view.providers){
      if(!validProvider(p?.id)||seen.has(p.id))return null;
      seen.add(p.id);
      const baseUrl=safeBaseUrl(p.baseUrl);
      const create=p.create===true&&newProvider(p.id)&&!p.baseUrl&&p.profile!==true;
      choices.push({id:p.id,baseUrl,editable:p.editable===true&&(!!baseUrl||create),
        ...(create?{create:true}:{}),...(p.profile===true?{profile:true}:{})});
    }
    return {revision:view.revision,providers:choices,
      permissions:{runtime,mac,providers:providers.map(({id,urls,keys})=>({id,urls,keys}))},
      reason:Object.values(labels).includes(view.reason)?view.reason:''};
  }catch{return null}
}
// Older standalone packages may not have the delegation module yet.
// Keep other local settings usable even if a scope file needs repair.
async function delegationView(id){
  try{
    const {readDelegation}=await import('../lib/worker-delegation.mjs');
    const {revision,grants}=readDelegation(dir,id);
    const {create,agents,slots,models,skills,upgrades}=grants;
    return {revision,grants:{create,agents,slots,models,skills,upgrades}};
  }catch{return null}
}
// This is a standing, enrollment-bound delegation. It never processes a
// previous request and is independent of the individual grants below.
async function upgradeAccessView(id){
  try{
    const {upgradeAccessStore}=await import('../lib/worker-delegation.mjs');
    const {revision,grants}=upgradeAccessStore.readDelegation(dir,id);
    if(typeof grants.profileV1==='boolean')return {revision,enabled:grants.profileV1};
  }catch{/* Older local panels may not have this store. */}
  return null;
}
function pickedStamp(path){
  const st=lstatSync(path,{bigint:true,throwIfNoEntry:false});
  ensure(st?.isDirectory()&&st.uid===BigInt(process.getuid()),'请选自己拥有的真实文件夹。');
  return [st.dev,st.ino,st.birthtimeNs].join('/');
}
async function chooseFolder(){
  const script='POSIX path of (choose folder with prompt "选择要共享的业务文件夹。请勿选择个人资料或含密钥的目录。")';
  const {stdout}=await execute('/usr/bin/osascript',['-e',script],{...options,timeout:90000});
  return stdout.replace(/\/?\n$/,'');
}
function manager(clock,picker,volumeSource){
  const picks=new Map();
  let pending;
  const revisionKey=random();
  function profile(id){
    const current=readConfig(dir,id);
    const {internal}=savedSettings(current.path,id);
    const e=current.env;
    let local;
    try{local=localDispatch(e)}catch{fail('请核对默认并发、可调上限、自动跟随选项和手动名单。')}
    const {agents,tags,slots,followAgents}=local;
    const base=validateSettings({format,id,url:e.POOL_URL,internal,agents,tags,slots});
    const slotCeiling=e.WORKER_SLOT_CEILING?local.slotCeiling:null;
    const revision=createHmac('sha256',revisionKey).update(current.original).digest('hex');
    const managed=e.WORKER_MANAGED==='1';
    // Match the worker's comma-separated set. Do not send malformed environment entries to the browser.
    const list=managed?[...new Set((e.WORKER_UPGRADES||'').split(',').map(x=>x.trim()).filter(Boolean))]:[];
    const upgradeVersions=list.length<=128&&list.every(openClawRelease)?list:null;
    return {current,config:{...base,followAgents,slotCeiling,revision,managed,upgradeVersions,outbox:e.WORKER_OUTBOX!=='0'}};
  }
  // Notice timestamps change at each heartbeat. Bind the preview to the requested
  // scope only, and reject a withdrawn or changed recommendation before writing.
  function notice(id){
    const item=readDispatchNotice(dir,id);
    if(!item)return null;
    const {slots,agents,seenAt}=item;
    const revision=createHmac('sha256',revisionKey).update(JSON.stringify([id,slots,[...agents].sort()])).digest('hex');
    return {slots,agents,seenAt,revision};
  }
  function unused(id){
    guardLaunch();
    ensure(!present(join(dir,id+'.env')),'本机已有该节点的文件，请先核对原登记，未覆盖。');
    ensure(!savedIds().length,'此目录已有登记，请先核对原节点。');
  }
  // These lists form a closed profile. A new scope introduced by a future
  // Worker must never be enabled by an older confirmation screen.
  const delegationKeys=['create','agents','slots','models','skills','upgrades'];
  const remoteKeys=['mac','claw','apps','startup','updates','agents','workspaceRead','workspace','plugins','channels','sessions','cron','market'];
  const complete=(keys,item)=>item?.revision&&item.grants&&Object.keys(item.grants).length===keys.length&&
    keys.every(k=>typeof item.grants[k]==='boolean');
  const full=keys=>Object.fromEntries(keys.map(k=>[k,true]));
  function pendingAccess(module,{config,current}){
    const request=module.readAccessRequest?.(dir,config.id,config.url,current.env.WORKER_TOKEN);
    return request?.decision==='pending'?request:null;
  }
  function accessPlan(request,config,delegation,remote,share,policy,network){
    if(!request)return null;
    const problem=!config.managed?'请先在「配置执行机.command」开启受限管理。':
      request.version!==releaseVersion?'升级申请与当前控制台版本不同，请重开新版控制台。':
      !complete(delegationKeys,delegation)||!complete(remoteKeys,remote)||!remoteKeys.every(k=>remote.labels[k])||!share?.revision?
        '请先核对本机托管、远程管理和磁盘授权文件，再重新检测。':'';
    const preview=createHmac('sha256',revisionKey).update(JSON.stringify([request,config.revision,
      delegation?.revision,remote?.revision,share?.revision,policy?.revision,network?.locationRevision,
      network?.enabled,network?.addressHours])).digest('hex');
    return {...request,problem,preview};
  }
  async function answerAccess(body){
    fields(body,['id','revision','operation','preview','decision','confirm','hourly']);
    const notices=await import('../lib/dispatch-settings.mjs');
    const initial=profile(body.id),{config,current}=initial,{id,url}=config,token=current.env.WORKER_TOKEN;
    const request=pendingAccess(notices,initial);
    const stale='申请已处理、已失效或本机设置有变化，请重新检测。';
    ensure(request&&request.operation===body.operation&&body.revision===config.revision,stale);
    const record=decision=>notices.decideAccessRequest(dir,id,url,token,request.operation,decision);
    if(body.decision==='declined'){
      ensure(!body.hourly,'拒绝申请时不能同时修改定位。');
      record('declined');
      return {message:'已拒绝本次申请，现有权限保持不变。'};
    }
    ensure(config.managed&&body.decision==='accepted'&&body.confirm===id&&typeof body.hourly==='boolean',
      '请核对受限管理、授权选择和输入的节点 ID。');
    const [{readDelegation,saveDelegation},{localRemote,saveRemote},{localShare}]=await Promise.all([
      import('../lib/worker-delegation.mjs'),import('../lib/remote-local.mjs'),import('../lib/worker-share.mjs')
    ]);
    const guard=()=>{
      const live=profile(id),pending=pendingAccess(notices,live);
      ensure(live.config.revision===config.revision&&pending?.operation===request.operation&&
        pending.version===request.version&&pending.expiresAt===request.expiresAt,stale);
    };
    const policy=await policyView(id),policyModule=policy?await import('../lib/device-policy.mjs'):null;
    guard();
    const disk=localShare(dir,id,url,token),location=locationStore(dir,id,url,token);
    const delegation=readDelegation(dir,id),remote=localRemote(dir,id),share=disk.state();
    const network=()=>{
      try{
        const {enabled,addressHours,request:r}=location.nativeState(clock());
        return {enabled,addressHours,locationRevision:String(r??'off')};
      }catch{return null;}
    };
    const before=network(),plan=accessPlan(request,config,delegation,remote,share,policy,before);
    ensure(!plan.problem&&body.preview===plan.preview,stale);
    ensure(!body.hourly||before?.enabled&&before.addressHours!==1,'请先在本机核对定位授权和地址更新间隔。');
    // Independent grant stores are atomic individually. Preserve concurrent
    // edits and report exactly which saves completed if a subsequent one fails.
    const saved=[];
    let step='设备配置';
    try{
      if(policy&&(!policy.permissions.mac||!policy.permissions.runtime)){
        await policyModule.savePanelPolicy(dir,id,policy.revision,{...policy.permissions,mac:true,runtime:true});
        saved.push(step);
      }
      step='智能体托管';
      guard();
      if(delegationKeys.some(k=>!delegation.grants[k])){
        saveDelegation(dir,id,delegation.revision,full(delegationKeys));
        saved.push(step);
      }
      step='远程管理';
      guard();
      if(remoteKeys.some(k=>!remote.grants[k])){
        saveRemote(dir,id,remote.revision,full(remoteKeys));
        saved.push(step);
      }
      step='磁盘访问';
      guard();
      if(share.volumeMode!=='write'){
        disk.setVolumeMode(share.revision,'write');
        saved.push(step);
      }
      if(body.hourly){
        step='地址更新';
        guard();
        ensure(network()?.locationRevision===before.locationRevision,stale);
        location.setNative(true,1);
        saved.push(step);
      }
      step='记录本机决定';
      guard();
      record('accepted');
    }catch{
      fail((saved.length?'已保存「'+saved.join('、')+'」，不会自动撤销。':'')+
        '「'+step+'」未确认。请重新检测，核对已生效权限后再决定是否继续。');
    }
    return {message:'已在本机确认托管申请。'+(saved.length?'已保存「'+saved.join('、')+'」。':'原有授权已满足本次选择。')+
      '请核对调度端下一次心跳，可在本机逐项撤销。'};
  }
  return async function handle(action,body){
    checkDir();
    if(action==='status'){
      fields(body,['id']);
      const {system,openclaw,profiles,localReady}=await detect();
      ensure(body.id===undefined||profiles.includes(body.id),'未找到该节点，请刷新后重试。');
      const id=body.id??profiles[0], selected=id?profile(id):null,config=selected?.config??null;
      let network=null;
      if(config){
        const env=selected.current.env;
        network={addresses:env.WORKER_REPORT_IP==='0'?null:primaryAddress()};
        try{
          const store=locationStore(dir,id,env.POOL_URL,env.WORKER_TOKEN);
          const {enabled,fix,addressHours,request}=store.nativeState(clock());
          Object.assign(network,{enabled,fix,addressHours,locationRevision:String(request??'off')});
        }
        catch{network.issue=true;}
      }
      let caFingerprint='';
      try{caFingerprint=knownCA()?.fingerprint||''}catch{/* Invalid certificates remain blocked at preflight. */}
      const startup=await inspectStartup({id});
      const initial=config?null:preset();
      const presetIssue=!config&&!initial&&present(presetFile)?'无法读取「接入配置.txt」，请核对文件内容与权限，或重新导入调度端提供的单行配置。':'';
      let remoteUpdate;
      if(config){
        try{remoteUpdate=permissionState(dir,config.id);}
        catch{remoteUpdate={available:false,enabled:false,reason:'请检查本机升级授权文件和目录权限。'};}
      }
      const policy=config?.managed?await policyView(config.id):null;
      let share;
      if(config?.managed){
        try{
          const {localShare,localVolumes}=await import('../lib/worker-share.mjs');
          const mounts=await (volumeSource??localVolumes)();
          const store=localShare(dir,id,config.url,selected.current.env.WORKER_TOKEN,()=>[],()=>mounts);
          const state=store.state();
          const volumes=store.volumes().map(({label,mode})=>({label,mode}));
          share={volumeMode:state.volumeMode??'off',volumes,mode:state.mode,revision:state.revision,folders:(state.folders||[]).map(({id,label,mode,path})=>({id,label,mode,leaf:basename(path)})),spaces:state.spaces?.map(s=>s.agent)||[],access:state.access||'off'};
        }catch{}
      }
      let remote=null;
      if(config?.managed){
        try{remote=(await import('../lib/remote-local.mjs')).localRemote(dir,id);}
        catch{/* The signed Worker may be newer than the local panel. */}
      }
      const delegation=config?.managed?await delegationView(config.id):null;
      const upgradeAccess=config?.managed&&remoteUpdate?.enabled?await upgradeAccessView(config.id):null;
      const upgrade=delegation?.grants.upgrades?await upgradeReport(openclaw):null;
      let accessRequest=null;
      if(selected)try{
        const request=pendingAccess(await import('../lib/dispatch-settings.mjs'),selected);
        accessRequest=accessPlan(request,config,delegation,remote,share,policy,network);
      }catch{/* Optional notices must not disable granular local settings. */}
      return {version:releaseVersion,remoteUpdate,upgradeAccess,policy,delegation,remote,upgrade,network,share,accessRequest,startupRisk:startupRisk(),system,openclaw,profiles,localReady,startup,config,presetIssue,
        dispatchNotice:config?notice(id):null,preset:initial,caFingerprint,knownTags:[...new Set([...(config?.tags||[]),...(initial?.tags||[])])]};
    }
    if(action==='access')return answerAccess(body);
    if(action==='upgradeAccess'){
      fields(body,['id','revision','accessRevision','enabled','confirm']);
      const {id,enabled,confirm,accessRevision}=body;
      ensure(typeof enabled==='boolean'&&typeof id==='string'&&id===confirm,'请核对委托选择，并输入本机节点 ID 确认。');
      const {upgradeAccessStore}=await import('../lib/worker-delegation.mjs');
      const {config}=profile(id);
      ensure(config.managed&&permissionState(dir,id).enabled,'请先开启受限管理和 Worker 远程升级。');
      ensure(!enabled||config.outbox,'请先开启加密结果补传。');
      ensure(upgradeAccessStore&&config.revision===body.revision,'请使用最新执行机控制台重新检测后再操作。');
      upgradeAccessStore.saveDelegation(dir,id,accessRevision,{profileV1:enabled});
      return {message:enabled?'已开启升级授权委托。仅处理后续签名升级中勾选的申请，现有申请仍需手动核对。':
        '已撤销升级授权委托。已授予的权限仍然有效，可在各模块逐项关闭。'};
    }
    if(action==='location'){
      fields(body,['id','revision','enabled','addressHours','locationRevision']);
      const {current,config}=profile(body.id);
      ensure(config.revision===body.revision&&typeof body.enabled==='boolean','请重新检测后再操作。');
      const store=locationStore(dir,config.id,current.env.POOL_URL,current.env.WORKER_TOKEN);
      try{
        const hours=body.addressHours??0;
        if(![0,1,6,12].includes(hours)||(!body.enabled&&hours))fail('请选择有效的参考地址更新方式。');
        if(body.enabled&&(hours||body.locationRevision!==undefined)){
          const prior=store.nativeState(clock());
          ensure((!hours||prior.enabled)&&body.locationRevision===String(prior.request??'off'),
            '定位设置已变化，请重新检测后再试。');
        }
        store.setNative(body.enabled,hours);
        const {enabled,fix,addressHours,request}=store.nativeState(clock());
        return {enabled,fix,addressHours,locationRevision:String(request??'off')};
      }catch(e){
        if(e instanceof EnrollmentError)throw e;
        fail('未能更改定位设置，请检查本机目录权限。');
      }
    }
    if(action==='check'){
      fields(body,['config','scope','ca','slotCeiling','followAgents']);
      pending=null;
      if(macLogin())checkLocation();
      const config=validateSettings(body.config,body.scope);
      const options=dispatchOptions(body,config.slots);
      unused(config.id);
      const {ca,fingerprint}=trust(config.internal,body.ca);
      const {openclaw,localReady}=await detect();
      ensure(localReady,openclaw.issues.join(' ')||'OpenClaw 尚未就绪。');
      ensure(config.agents.every(id=>openclaw.agents.includes(id)),'部分智能体在本机不存在，请重新检测并核对。');
      const result=await preflight(config.url,ca);
      const ticket=random();
      pending={ticket,config,options,ca,fingerprint,until:clock()+300000};
      return {...result,ticket,fingerprint};
    }
    if(action==='enroll'){
      fields(body,['ticket','code','addressHours']);
      const {addressHours=1}=body;
      ensure([0,1,6,12].includes(addressHours),'请核对参考地址更新间隔。');
      const record=pending;
      ensure(record&&body.ticket===record.ticket&&record.until>clock(),'预检已失效，请重新预检。');
      ensure(typeof body.code==='string'&&/^[a-zA-Z0-9_-]{32}$/.test(body.code),'请填写 32 位一次性接入码。');
      pending=null;
      const {config:c,ca,fingerprint}=record;
      unused(c.id);
      if(c.internal){
        if(!present(rootFile))writeFileSync(rootFile,ca,{flag:'wx',mode:0o600});
        ensure(internalCa().fingerprint===fingerprint,'根证书已变化，未提交接入码。');
      }
      const warning=await enroll({id:c.id,origin:c.url,agents:c.agents.join(','),tags:c.tags.join(','),addressHours,
        slots:c.slots,internal:c.internal,ca,...record.options},body.code);
      return {id:c.id,message:'登记完成。请安装登录自启或手动启动 Worker，随后核对调度端心跳。'+
        (c.format===registrationFormat?'设备上线后，请在调度端勾选智能体并开启接单。':'')+(warning||'')};
    }
    if(action==='save'){
      fields(body,['id','revision','agents','tags','slots','slotCeiling','followAgents','noticeRevision']);
      const {config,current}=profile(body.id);
      ensure(body.revision===config.revision,'配置已被其他操作修改，请刷新并重新核对。');
      const {agents,tags,slots}=body;
      validate({...config,agents,tags,slots});
      const options=dispatchOptions({...config,...body},slots);
      const added=agents.filter(id=>!config.agents.includes(id));
      if(added.length){
        const {openclaw}=await detect();
        ensure(added.every(id=>openclaw.agents.includes(id)),'新增智能体未在本机检测到，请先在 OpenClaw 核对并重新检测。');
      }
      if(body.noticeRevision!==undefined)ensure(body.noticeRevision===notice(config.id)?.revision,
        '调度端建议已变更或撤回，请点「重新检测」并核对最新内容。未保存。');
      saveConfig(dir,config.id,current,{AGENTS:agents.join(','),TAGS:tags.join(','),SLOTS:String(slots),
        WORKER_FOLLOW_AGENTS:options.followAgents?'1':'0',WORKER_SLOT_CEILING:String(options.slotCeiling??'')});
      return {message:'已保存到本机。请在下一轮探测和心跳后核对调度端的生效范围。旧版 Worker 请先排空任务再升级并重载。'};
    }
    if(action==='remote'){
      fields(body,['id','revision','remoteRevision','grants','confirm']);
      const {config}=profile(body.id);
      ensure(config.managed&&body.confirm===config.id&&body.revision===config.revision,'请核对当前登记、受限管理和节点 ID。');
      const {saveRemote}=await import('../lib/remote-local.mjs');
      ensure(profile(body.id).config.revision===body.revision,'本机配置已变更，请刷新。');
      saveRemote(dir,config.id,body.remoteRevision,body.grants);
      return {message:'远程管理授权已保存，将在下一次心跳同步。'};
    }
    if(action==='pickFolder'){
      fields(body,['id','revision','shareRevision']);
      const {config}=profile(body.id);
      ensure(config.managed&&config.revision===body.revision,'请先重新检测本机登记。');
      let path;
      try{path=await picker();}
      catch{fail('已取消选择或无法打开 macOS 文件夹选择器。');}
      ensure(path?.startsWith('/')&&basename(path)&&profile(body.id).config.revision===body.revision,'选择无效或设备已变化。');
      const pick=random();
      if(picks.size>=32)picks.delete(picks.keys().next().value);
      picks.set(pick,{path,stamp:pickedStamp(path),id:body.id,revision:body.revision,grant:body.shareRevision});
      return {pick,leaf:basename(path)};
    }
    if(action==='share'){
      fields(body,['id','revision','shareRevision','mode','confirm','spaces','access','folders','volumeMode']);
      const {config,current}=profile(body.id);
      ensure(config.managed&&body.confirm===config.id&&body.revision===config.revision,'请核对当前登记、受限管理和节点 ID。');
      try{
        const {localShare}=await import('../lib/worker-share.mjs');
        let entries=[];
        if(body.spaces?.length){
          const {stdout}=await execute('openclaw',['agents','list','--json'],{...options,timeout:15000,
            env:{...cliEnvironment(),OPENCLAW_CONFIG_READONLY:'1',NO_COLOR:'1'}});
          const v=JSON.parse(stdout);
          if(v?.ok===false||v?.error||v?.success===false)throw Error();
          entries=Array.isArray(v)?v:v.agents;
          if(!Array.isArray(entries)||!entries.every(x=>typeof x?.id==='string'))throw Error();
          ensure(profile(body.id).config.revision===config.revision,'请刷新本机配置。');
        }
        const folders=body.folders?.map(f=>{
          const {label,mode}=f;
          if(f.id)return {id:f.id,label,mode};
          const g=picks.get(f.pick);
          ensure(g&&g.id===config.id&&g.revision===config.revision&&g.grant===body.shareRevision&&g.stamp===pickedStamp(g.path),'请重新选择共享文件夹。');
          return {path:g.path,label,mode};
        });
        localShare(dir,config.id,config.url,current.env.WORKER_TOKEN,()=>entries).save(body.shareRevision,body.mode,body.spaces,body.access,folders,body.volumeMode);
        picks.clear();
      }catch{fail('共享目录无法保存。请重新检测，检查目录所有者、权限、重叠、名称或路径。不能共享主目录、系统目录、Worker 安装目录或链接。');}
      return {message:body.volumeMode==='off'&&body.mode==='off'&&!body.spaces?.length&&!body.folders?.length?'已关闭文件读写，保留磁盘清单和原有文件。':'已保存文件访问设置，下一次心跳会自动上报。'};
    }
    if(action==='delegation'){
      fields(body,['id','revision','delegationRevision','grants','confirm']);
      const {saveDelegation}=await import('../lib/worker-delegation.mjs');
      const {config}=profile(body.id);
      ensure(config.managed,'请先在「配置执行机.command」开启受限管理，再重新检测。');
      ensure(body.confirm===config.id,'请手动输入当前节点 ID 确认托管范围。');
      ensure(body.revision===config.revision,'本机配置已变化，请重新检测。');
      const {grants}=saveDelegation(dir,config.id,body.delegationRevision,body.grants);
      return {message:(Object.values(grants).some(Boolean)?'已保存调度端托管范围。':'已撤销调度端托管。')+
        '请在调度端核对最新心跳。已完成的配置变更会保留。'};
    }
    if(action==='policy'){
      fields(body,['id','revision','policyRevision','permissions','confirm']);
      const {config}=profile(body.id);
      ensure(config.managed,'请先在「配置执行机.command」开启受限管理，再重新检测。');
      ensure(body.confirm===config.id,'请手动输入当前节点 ID 确认授权。');
      ensure(body.revision===config.revision,'本机配置已变化，请重新检测。');
      const view=await policyView(config.id);
      ensure(view,'授权模块不可用，请核对本机程序和权限。');
      ensure(view.revision===body.policyRevision,'本机配置授权已变化，请重新检测后核对。');
      const {validPermissions}=await import('../lib/device-settings.mjs');
      const next=body.permissions;
      ensure(validPermissions(next),'请核对授权范围和完整地址。仅允许 HTTPS 或本机回环地址，密钥管理限 HTTPS。');
      for(const grant of next.providers){
        const candidate=view.providers.find(p=>p.id===grant.id&&p.editable);
        ensure(candidate,'请取消不可用的服务商授权后再保存。');
        if(candidate.create)ensure(grant.keys&&grant.urls.every(s=>s.startsWith('https://')),
          '新服务商需使用 HTTPS 并授权密钥管理。');
        if(candidate.profile)ensure(grant.urls.length===1&&grant.urls[0]===candidate.baseUrl,
          '存在独立认证配置时，仅允许当前请求地址。');
      }
      const {config:fresh}=profile(config.id);
      ensure(fresh.managed&&fresh.revision===config.revision,'本机配置已变化，请重新检测。');
      try{
        const {savePanelPolicy}=await import('../lib/device-policy.mjs');
        await savePanelPolicy(dir,config.id,view.revision,next);
      }catch{fail('授权保存未确认，请重新检测，核对本机配置、请求地址和文件权限。')}
      return {message:'已保存本机设备配置授权。请在调度端核对最新心跳。未修改模型设置或密钥。'};
    }
    if(action==='upgrades'){
      fields(body,['id','revision','versions','confirm']);
      const {config,current}=profile(body.id);
      ensure(config.managed,'本机尚未启用受限管理，请先在「配置执行机.command」核对授权。');
      ensure(body.revision===config.revision,'本机配置已变化，请重新检测后核对。');
      ensure(body.confirm===config.id,'请手动输入当前节点 ID 确认更改升级授权。');
      const list=body.versions;
      ensure(Array.isArray(list)&&list.length<=128&&list.every(openClawRelease)&&new Set(list).size===list.length,
        '请逐项填写不同的 OpenClaw 固定版本，最多 128 个。');
      ensure(JSON.stringify(list)!==JSON.stringify(config.upgradeVersions),'升级授权未变更。');
      saveConfig(dir,config.id,current,{WORKER_UPGRADES:list.join(',')});
      return {message:(list.length?'已保存固定版本清单。':'已清空固定版本清单。')+
        'rc.72 起下一次心跳自动同步。请在调度端「高级设置」核对清单。旧版需排空并重载。未执行升级。'};
    }
    if(action==='probe'){
      fields(body,['id']);
      const {config}=profile(body.id);
      const {ca,fingerprint}=trust(config.internal);
      const result=await preflight(config.url,ca,{existing:true});
      return {message:'调度端 Worker 入口握手通过，实际接单状态以心跳为准。',...result,fingerprint};
    }
    if(action==='service'){
      fields(body,['id','action','confirm']);
      const {id,action:verb}=body;
      ensure(typeof id==='string'&&id===body.confirm,'请手动输入当前节点 ID 确认操作。');
      if(verb==='allowUpdates'||verb==='denyUpdates'){
        ensure(macLogin(),'请在执行机的 macOS 普通登录账户下操作。');
        profile(id);
        setPermission(dir,id,verb==='allowUpdates');
        return {message:verb==='allowUpdates'?'已允许调度端管理员分发已签名的新版 Worker。请核对登录自启和后续心跳。':'已关闭远程升级，升级授权委托随之失效。当前版本和已授予的权限保持不变。'};
      }
      ensure(['install','repair','uninstall','gateway'].includes(verb),'不支持此启动项操作。');
      profile(id);
      await service(id,verb);
      return {message:verb==='uninstall'?'已停用登录自启，保留原登记。':verb==='gateway'?
        '已调用 OpenClaw 官方安装程序，请复查 Gateway。':'已加载登录服务，请在调度端确认新心跳。'};
    }
    fail('不支持此操作。');
  };
}

async function requestBody(req){
  const chunks=[];
  let length=0;
  for await(const chunk of req){
    length+=chunk.length;
    ensure(length<=160*1024,'请求过大，请检查配置与证书。');
    chunks.push(chunk);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'))}
  catch{fail('请发送有效的 JSON 对象。')}
}

export async function startPanel({clock=Date.now,idleMs=1800000,picker=chooseFolder,volumeSource}={}){
  checkDir();
  const action=manager(clock,picker,volumeSource),key=random();
  let origin,working=false,timer;
  const server=createServer({requestTimeout:15000,headersTimeout:10000},async(req,res)=>{
    const send=(status,data,type='application/json')=>{
      res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
        'Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff',
        'Cross-Origin-Resource-Policy':'same-origin','Cross-Origin-Opener-Policy':'same-origin',
        'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
      res.end(type==='application/json'?JSON.stringify(data):data);
    };
    const reject=()=>send(403,{error:'访问已过期或来源无效，请重新打开执行机控制台。'});
    try{
      if(!origin||'http://'+req.headers.host!==origin||req.socket.remoteAddress!==loopback)return reject();
      if(req.method==='GET'&&assets.has(req.url)){
        const [file,type]=assets.get(req.url);
        return send(200,readFileSync(join(dir,'worker-ui',file)),type);
      }
      if(req.method!=='POST'||!/^\/api\/(status|check|enroll|save|location|upgrades|policy|delegation|access|upgradeAccess|remote|share|pickFolder|probe|service|close)$/.test(req.url))return send(404,{error:'无此接口'});
      if(req.headers.origin!==origin||req.headers.authorization!=='Bearer '+key||
         !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']||'')||
         (req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))return reject();
      const body=await requestBody(req);
      if(working)return send(409,{error:'上一项操作仍在执行，请稍后再试。'});
      working=true;
      try{
        reset();
        if(req.url==='/api/close'){
          fields(body,[]);
          send(200,{message:'已关闭本机控制台，Worker 运行状态不变。'});
          close();return;
        }
        send(200,await action(req.url.slice(5),body));
      }finally{working=false}
    }catch(e){
      const message=e instanceof EnrollmentError||e instanceof LocalError?e.message:'操作未完成，请核对文件、权限与启动项，避免重复登记。';
      if(!res.headersSent)send(400,{error:message});
    }
  });
  function close(){clearTimeout(timer);server.close()}
  function reset(){
    clearTimeout(timer);
    timer=setTimeout(()=>working?reset():close(),idleMs);
  }
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,loopback,resolve));
  origin='http://'+loopback+':'+server.address().port;
  reset();
  return {server,origin,url:origin+'/#'+key,close};
}
if(import.meta.main){
  process.umask(0o077);
  if(process.platform!=='darwin'||process.getuid()===0)throw Error('请在 Mac 的普通用户登录会话内启动。');
  const panel=await startPanel();
  try{
    await execute('/usr/bin/open',[panel.url],{timeout:15000});
    console.log('已在浏览器打开本机执行机控制台。保留本窗口以继续编辑，空闲 30 分钟后关闭。');
    console.log('关闭控制台不影响已经启动的 Worker。');
  }catch{
    panel.close();
    console.error('未能打开默认浏览器，请检查 macOS 登录会话后重试。');
    process.exitCode=1;
  }
}
