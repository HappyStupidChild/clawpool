// A probe is an anonymous Node request to the configured Worker endpoint.
// A temporary job has no KeepAlive, credentials, worker.env, or permanent login item.
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,lstatSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {request as http} from 'node:http';
import {request as https} from 'node:https';
import {homedir,userInfo} from 'node:os';
import {dirname,join,relative,resolve,sep} from 'node:path';
import {rootCertificates} from 'node:tls';
import {setTimeout as wait} from 'node:timers/promises';
import {promisify} from 'node:util';
import {isReleaseVersion} from '../lib/protocol.mjs';
import {connectionIssue,requestPhase} from '../lib/worker-network.mjs';
import {EnrollmentError} from './enroll.mjs';
import {root,stableNode,xml} from './login-agent.mjs';

const dir=import.meta.dirname, run=promisify(execFile);
const pathHint='macOS 可能阻止登录服务读取桌面、文稿或下载目录。建议使用 ~/ClawPool/节点ID/ 或 ~/Library/Application Support/ClawPool/节点ID/。已有设备请先暂停、排空，再从原目录停用启动项后迁移。';
const fail=message=>{throw new EnrollmentError(message)};
const physical=path=>{try{return realpathSync(path)}catch{return resolve(path)}};
export const macLogin=()=>process.platform==='darwin'&&process.getuid()!==0&&homedir()===userInfo().homedir;

export function startupRisk(directory=root,home=homedir(),platform=process.platform){
  if(platform!=='darwin')return '';
  for(const folder of ['Desktop','Documents','Downloads']){
    const prefix=join(home,folder);
    for(const [base,path] of [[resolve(prefix),resolve(directory)],[physical(prefix),physical(directory)]]){
      const name=relative(base.toLowerCase(),path.toLowerCase());
      if(name!=='..' && !name.startsWith('..'+sep))return pathHint;
    }
  }
  return '';
}

export function checkLocation({existing=false,risk=startupRisk()}={}){
  if(risk&&!existing)fail('已阻止在受保护目录新装执行机。'+risk+' 未修改启动项，未提交接入码。');
}

export function helloDetails(endpoint,ca,{timeout=25000}={}){
  const send=endpoint.startsWith('https:')?https:http;
  const mismatch=()=>new EnrollmentError('未识别执行机入口，请检查反向代理和端口。未提交接入码。');
  return new Promise((resolve,reject)=>{
    const req=send(endpoint+'/api/worker/hello',{
      method:'POST',agent:false,ca,rejectUnauthorized:true,
      headers:{'content-type':'application/json','content-length':2},
      signal:AbortSignal.timeout(timeout)
    },res=>{
      res.on('error',failed);
      if(res.statusCode!==200){reject(mismatch());res.destroy();return}
      const expires=res.socket.getPeerX509Certificate?.()?.validToDate;
      const certificateExpiresAt=expires?.toISOString()??null;
      const chunks=[];
      let size=0;
      res.on('data',chunk=>{
        size+=chunk.length;
        if(size>4096){reject(mismatch());res.destroy()}
        else chunks.push(chunk);
      });
      res.on('end',()=>{
        let data;
        try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{}
        if(data?.service!=='ClawPool'||data.purpose!=='worker'||!isReleaseVersion(data.version))return reject(mismatch());
        resolve({version:data.version,certificateExpiresAt,background:false});
      });
    });
    const phase=requestPhase(req);
    function failed(cause){
      const hint=connectionIssue({cause,phase:phase()},endpoint)||'请核对地址、网络、HTTPS 证书与本机时间。';
      reject(new EnrollmentError('无法连接调度器。'+hint+' 未提交接入码。'));
    }
    req.on('error',failed);
    req.end('{}');
  });
}

function probePlist(label,folder){
  const args=[stableNode(),import.meta.filename,'--background',folder];
  return '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>'+
    '<key>Label</key><string>'+xml(label)+'</string><key>ProgramArguments</key><array>'+
    args.map(a=>'<string>'+xml(a)+'</string>').join('')+'</array>'+
    '<key>WorkingDirectory</key><string>'+xml(root)+'</string>'+
    '<key>RunAtLoad</key><true/><key>KeepAlive</key><false/>'+
    '<key>Umask</key><integer>63</integer></dict></plist>';
}

const launch=(...args)=>run('/bin/launchctl',args,{timeout:7000,encoding:'utf8',maxBuffer:65536});
export async function backgroundProbe(endpoint,ca,{ctl=launch,clock=Date.now,sleep=wait,base=dir}={}){
  const label='local.clawpool.preflight.'+randomUUID();
  const domain='gui/'+process.getuid(),service=domain+'/'+label;
  const folder=mkdtempSync(join(base,'.worker-probe-'));
  const plist=join(folder,'probe.plist'),result=join(folder,'result');
  let loaded=false;
  try{
    // The public trust anchor is optional. Never copy the node profile, ID, or invitation.
    writeFileSync(join(folder,'target'),JSON.stringify({endpoint,pem:Buffer.isBuffer(ca)?ca.toString('utf8'):null}),{flag:'wx',mode:0o600});
    writeFileSync(plist,probePlist(label,folder),{flag:'wx',mode:0o600});
    try{await ctl('bootstrap',domain,plist);loaded=true}
    catch{fail('临时登录服务未能启动。请在此 Mac 普通用户的图形登录会话中检查启动项和安装目录。未修改正式服务。')}
    const start=clock();
    while(!existsSync(result)){
      const elapsed=clock()-start;
      if(elapsed>=6500&&!existsSync(join(folder,'started')))
        fail('临时登录服务未能读取执行机脚本，可能受 macOS 文件隐私权限限制。'+pathHint);
      if(elapsed>=39000)fail('临时登录服务握手超时，请检查本地网络权限、调度端和证书。未修改正式服务。');
      await sleep(120);
    }
    const reply=JSON.parse(readFileSync(result,'utf8'));
    if(reply.error)fail('终端握手通过，但登录服务预检失败。'+reply.error);
    if(!isReleaseVersion(reply.version))fail('登录服务返回了无效的预检结果。');
    return {...reply,background:true};
  }finally{
    try{
      if(loaded){
        try{await ctl('bootout',service)}
        catch(e){
          if(![3,113].includes(e.code))fail('未能确认临时检查项已卸载，请在系统登录项中检查。临时项不会自动重启。');
        }
      }
    }finally{rmSync(folder,{recursive:true,force:true})}
  }
}

async function runProbe(folder){
  if(dirname(folder)!==dir||!/^\.worker-probe-[A-Za-z0-9]{6}$/.test(folder.slice(dir.length+1)))return;
  const st=lstatSync(folder);
  if(!st.isDirectory()||st.uid!==process.getuid()||st.mode&0o077)return;
  writeFileSync(join(folder,'started'),'',{flag:'wx',mode:0o600});
  const {endpoint,pem}=JSON.parse(readFileSync(join(folder,'target'),'utf8'));
  const url=URL.parse(endpoint);
  if(!url||url.origin!==endpoint||!(url.protocol==='https:'||
    (url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))))return;
  let reply;
  try{reply=await helloDetails(endpoint,pem??rootCertificates)}
  catch(error){
    // TN3179 FB16131937: a short-lived agent may exit before macOS shows the privacy prompt.
    await wait(5000);
    reply={error:error instanceof EnrollmentError?error.message:'请检查网络与本机权限。'};
  }
  writeFileSync(join(folder,'pending'),JSON.stringify(reply),{flag:'wx',mode:0o600});
  renameSync(join(folder,'pending'),join(folder,'result'));
}

export async function preflight(endpoint,ca,{existing=false,background=macLogin()}={}){
  if(background)checkLocation({existing});
  const foreground=await helloDetails(endpoint,ca);
  if(!background)return foreground;
  const result=await backgroundProbe(endpoint,ca);
  if(foreground.version!==result.version)fail('两次握手的控制端版本不同，请等待升级完成后重新检查。');
  return result;
}

if(import.meta.main){
  if(process.argv.length===3&&process.argv[2]==='--check-directory'){
    try{checkLocation()}catch(err){console.error(err.message);process.exitCode=1}
  }else if(process.argv.length!==4||process.argv[2]!=='--background')process.exitCode=1;
  else await runProbe(process.argv[3]).catch(()=>{process.exitCode=1});
}
