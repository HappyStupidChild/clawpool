// First run only. No passwords, device IDs or privacy grants are provisioned here.
import {readFileSync,writeFileSync,lstatSync,mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {isIPv4} from 'node:net';
import {X509Certificate} from 'node:crypto';
import {createInterface} from 'node:readline/promises';
import {parse,registrationFormat} from './onboard.mjs';

export function checkedConfig(worker,server){
  const host=server?.host;
  const shape=worker?.format===registrationFormat ? Object.keys(worker).length===4 :
    worker?.format==='clawpool-worker-v1'&&Object.keys(worker).length===7&&
    JSON.stringify(worker.agents)==='["main"]'&&JSON.stringify(worker.tags)==='[]'&&worker.slots===2;
  if(typeof host!=='string'||!isIPv4(host)||!(/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/).test(host)||
     server.relay!==host+':21117'||server.api!==''||typeof server.key!=='string'||!/^[A-Za-z0-9+/]{43}=$/.test(server.key)||
     Object.keys(server).length!==4||!shape||worker.url!=='https://'+host+':9443'||
     worker.internal!==true||typeof worker.id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(worker.id)||
     /^(server|constructor|prototype)$/i.test(worker.id))throw Error('安装配置与局域网执行机不匹配');
  return {host,id:worker.id};
}
// Only a local, interactive user can opt in. Never accept this choice from the kit or the network.
export async function chooseAccess(id,input=process.stdin,output=process.stdout){
  if(!input.isTTY||!output.isTTY)return 'click';
  const rl=createInterface({input,output,historySize:0});
  try{
    output.write('默认每次连接都需在这台 Mac 点击接受。仅限获批的企业设备启用无人值守。\n');
    output.write('启用后，持有这台设备 RustDesk 固定密码的人可直接连接。请勿在此输入密码。\n');
    const confirm='授权 '+id;
    const choice=await rl.question('输入「'+confirm+'」选择固定密码验证，直接回车保留逐次确认  ');
    if(choice==='')return 'click';
    if(choice!==confirm)throw Error('未确认访问方式');
    return 'password';
  }finally{rl.close()}
}
export function configure(dir,worker,server,mode='click'){
  checkedConfig(worker,server);
  if(!['click','password'].includes(mode))throw Error('未知远控方式');
  try{mkdirSync(dir,{mode:0o700})}catch(e){if(e.code==='EEXIST')return false;throw e}
  const options={'custom-rendezvous-server':server.host,'relay-server':server.relay,key:server.key,
    'approve-mode':mode,'enable-file-transfer':'N','enable-tunnel':'N','enable-terminal':'N','enable-clipboard':'N'};
  if(mode==='password')options['verification-method']='use-permanent-password';
  const body='[options]\n'+Object.entries(options).map(([k,v])=>k+' = '+JSON.stringify(v)).join('\n')+'\n';
  writeFileSync(join(dir,'RustDesk2.toml'),body,{flag:'wx',mode:0o600});
  return true;
}
if(import.meta.main){
  try{
    const [action,...extra]=process.argv.slice(2);
    if(!['check','seed','id'].includes(action)||extra.length)throw Error('只支持 check、seed 和 id');
    const read=name=>{
      const path=join(import.meta.dirname,name),st=lstatSync(path);
      if(!st.isFile()||st.size>65536||st.mode&0o022)throw Error('请核对安装包文件类型和权限');
      return readFileSync(path,'utf8');
    };
    const worker=parse(read('../接入配置.txt').trim()),server=JSON.parse(read('../RustDesk/导入服务器配置.txt'));
    const {id,host}=checkedConfig(worker,server);
    const cert=new X509Certificate(read('root.crt'));
    if(!cert.ca||!(cert.validFromDate<=Date.now()&&Date.now()<cert.validToDate))throw Error('无效或过期的根证书');
    if(action==='seed'){
      if(process.platform!=='darwin'||process.getuid()===0)throw Error('请使用 Mac 的普通登录账号');
      const dir=join(homedir(),'Library/Preferences/com.carriez.RustDesk');
      const exists=lstatSync(dir,{throwIfNoEntry:false});
      const mode=exists?'click':await chooseAccess(id);
      const fresh=!exists&&configure(dir,worker,server,mode);
      if(!fresh)console.log('已保留原有配置。请在 RustDesk 设置 → 网络中核对服务器，必要时导入随包配置。');
      else if(mode==='click')console.log('已写入本用户的 RustDesk 服务器配置。每次连接须在被控端确认。');
      else console.log('已选择固定密码验证。仍需在 RustDesk 内设置本机专用密码才能使用。');
      if(!fresh||mode==='password'){
        console.log('获批无人值守的设备请在 RustDesk 设置 → 安全 → 密码中核对「只允许密码访问」「使用固定密码」。');
        console.log('仅在 RustDesk 里选择「设置固定密码」，每台 Mac 使用独立强密码。首次连接时仅在可信管理端选择「记住密码」。');
        console.log('如需撤销，请在 RustDesk 断开现有会话，改回「只允许点击访问」并更换固定密码。');
      }
    }else if(action==='id')console.log(id);
    else console.log('节点 '+id+' · 调度器 '+worker.url+' · RustDesk '+host+'\n请独立核对 CA 指纹 '+cert.fingerprint256);
  }catch{console.error('无法验证或初始化本机配置。请核对完整安装包、系统时间及目录权限。');process.exitCode=1}
}
