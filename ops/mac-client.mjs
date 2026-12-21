// First run only. No passwords, device IDs or privacy grants are provisioned here.
import {readFileSync,writeFileSync,lstatSync,mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {isIPv4} from 'node:net';
import {X509Certificate} from 'node:crypto';

export function checkedConfig(worker,server){
  const host=server?.host;
  if(typeof host!=='string'||!isIPv4(host)||!(/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/).test(host)||
     server.relay!==host+':21117'||server.api!==''||typeof server.key!=='string'||!/^[A-Za-z0-9+/]{43}=$/.test(server.key)||
     Object.keys(server).length!==4||worker?.format!=='clawpool-worker-v1'||worker.url!=='https://'+host+':9443'||
     !worker.internal||typeof worker.id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(worker.id)||
     /^(server|constructor|prototype)$/i.test(worker.id)||JSON.stringify(worker.agents)!=='["main"]'||
     JSON.stringify(worker.tags)!=='[]'||worker.slots!==2||Object.keys(worker).length!==7)throw Error('安装配置与局域网执行机不匹配');
  return {host,id:worker.id};
}
export function configure(dir,worker,server){
  checkedConfig(worker,server);
  try{mkdirSync(dir,{mode:0o700})}catch(e){if(e.code==='EEXIST')return false;throw e}
  const options={'custom-rendezvous-server':server.host,'relay-server':server.relay,key:server.key,
    'approve-mode':'click','enable-file-transfer':'N','enable-tunnel':'N','enable-terminal':'N','enable-clipboard':'N'};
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
    const worker=JSON.parse(read('../接入配置.txt')),server=JSON.parse(read('../RustDesk/导入服务器配置.txt'));
    const {id,host}=checkedConfig(worker,server);
    const cert=new X509Certificate(read('root.crt'));
    if(!cert.ca||!(cert.validFromDate<=Date.now()&&Date.now()<cert.validToDate))throw Error('无效或过期的根证书');
    if(action==='seed'){
      if(process.platform!=='darwin'||process.getuid()===0)throw Error('请使用 Mac 的普通登录账号');
      const fresh=configure(join(homedir(),'Library/Preferences/com.carriez.RustDesk'),worker,server);
      console.log(fresh?'已写入本用户的 RustDesk 服务器配置。每次连接须在被控端确认。':'已保留原有配置。请在 RustDesk 设置 → 网络中核对服务器，必要时导入随包配置。');
    }else if(action==='id')console.log(id);
    else console.log('节点 '+id+' · 调度器 '+worker.url+' · RustDesk '+host+'\n请独立核对 CA 指纹 '+cert.fingerprint256);
  }catch{console.error('无法验证或初始化本机配置。请核对完整安装包、系统时间及目录权限。');process.exitCode=1}
}
