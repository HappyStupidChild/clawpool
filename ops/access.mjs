// Optional LAN entry points. Never create or install a certificate here.
// The generated file is compared with a canonical template before use and cannot inject other env keys.
import {constants,closeSync,fstatSync,fsyncSync,lstatSync,openSync,readFileSync,
  renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createPrivateKey,randomUUID,X509Certificate} from 'node:crypto';
import {parseEnv} from 'node:util';
import {isIPv4} from 'node:net';
import {createInterface} from 'node:readline/promises';

const directory=join(import.meta.dirname,'lan');
class ConfigError extends Error {}
function requireValue(ok,why){if(!ok) throw new ConfigError(why);}

function inspectFile(dir,name,secret=false) {
  const fd=openSync(join(dir,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const st=fstatSync(fd);
    requireValue(st.isFile()&&st.nlink===1&&st.uid===process.getuid()&&!(st.mode&(secret?0o077:0o022))&&
      st.size<=65536,'请检查 ops/lan 下 '+name+' 的归属、类型和权限');
    return readFileSync(fd,'utf8');
  } finally {closeSync(fd);}
}
function contents(ip,mode){
  const rows=['# ClawPool LAN access v1'];
  if(mode&1) rows.push('MOBILE_BIND='+ip,'MOBILE_PORT=9445','MOBILE_CERT=ops/lan/server.crt','MOBILE_KEY=ops/lan/server.key');
  if(mode&2) rows.push('APP_BIND='+ip,'APP_PORT=9444','APP_CERT=ops/lan/server.crt','APP_KEY=ops/lan/server.key','APP_URL=https://'+ip+':9444');
  return rows.join('\n')+'\n';
}
function current(dir){
  const path=join(dir,'access.env');
  if(!lstatSync(path,{throwIfNoEntry:false})) return null;
  return inspectFile(dir,'access.env',true);
}

function inspect(dir,nativeOnly=false) {
  const folder=lstatSync(dir);
  requireValue(folder.isDirectory()&&folder.uid===process.getuid()&&!(folder.mode&0o077),'请确认 ops/lan 是本人持有的私有目录，权限 700');
  const source=inspectFile(dir,'listener.env',true);
  const listener=parseEnv(source);
  const ip=listener.WORKER_BIND;
  const expected={WORKER_BIND:ip,WORKER_PORT:'9443',WORKER_CERT:'ops/lan/server.crt',
    WORKER_KEY:'ops/lan/server.key',WORKER_URL:'https://'+ip+':9443'};
  requireValue(isIPv4(ip)&&/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip)&&
    Object.entries(expected).every(([k,v])=>listener[k]===v)&&
    (!nativeOnly||source===Object.entries(expected).map(([k,v])=>k+'='+v+'\n').join('')),
    '未识别到原生局域网配置。请按 docs/access.md 手动配置');
  const previous=current(dir);
  const mode=previous===null?0:[0,1,2,3].find(n=>contents(ip,n)===previous);
  requireValue(mode!==undefined,'ops/lan/access.env 与当前局域网配置不匹配，请先人工核对，未覆盖文件');
  return {ip,mode,previous};
}

// OpenSSL and macOS LibreSSL can emit different unencrypted key envelopes.
const nativeKey=/^-----BEGIN ((?:RSA )?PRIVATE KEY)-----\r?\n[A-Za-z0-9+/=\r\n]+-----END \1-----\r?\n?$/;
function inspectPair(dir,ip,nativeOnly=false) {
  const issues=[];
  function read(name,secret=false) {
    try {
      const data=inspectFile(dir,name,secret);
      if(secret) {
        if(nativeOnly) requireValue(nativeKey.test(data),'私钥格式不符');
        return createPrivateKey(data);
      }
      const cert=new X509Certificate(data);
      // A distributable native root must contain one certificate and nothing else.
      if(nativeOnly) requireValue(data.replaceAll('\r\n','\n').trim()===cert.toString().trim()&&
        cert.validFromDate<cert.validToDate,'证书格式或有效期不符');
      return cert;
    } catch(error) {
      if(!nativeOnly) throw error;
      issues.push('请核对 ops/lan/'+name+' 的文件类型、归属、权限和内容');
      return null;
    }
  }
  const root=read('root.crt'),leaf=read('server.crt'),key=read('server.key',true);
  const checks={
    rootSelfSigned:root&&root.ca&&root.verify(root.publicKey)&&(!nativeOnly||root.checkIssued(root)),
    serverSigned:leaf&&root&&!leaf.ca&&leaf.verify(root.publicKey)&&(!nativeOnly||leaf.checkIssued(root)),
    ipMatch:leaf&&leaf.checkIP(ip)===ip,
    keyMatch:leaf&&key&&leaf.checkPrivateKey(key)
  };
  if(nativeOnly) checks.serverAuth=leaf&&!leaf.ca&&!!leaf.keyUsage?.includes('1.3.6.1.5.5.7.3.1');
  return {root,leaf,checks,issues};
}

// Read the generated files only. Return timestamps and checks, never PEM, env or raw errors.
export function readNativeLan(dir=directory) {
  const dates=cert=>cert&&{validFrom:cert.validFromDate.getTime(),validTo:cert.validToDate.getTime()};
  try {
    const {ip,mode}=inspect(dir,true);
    const {root,leaf,checks,issues}=inspectPair(dir,ip,true);
    return {ip,mode,root:dates(root),server:dates(leaf),checks,issues,fingerprint:root?.fingerprint256};
  } catch(error) {
    return {issues:[error instanceof ConfigError?error.message:
      '无法读取原生配置，请核对 ops/lan 的初始化状态、文件和权限，参见 docs/lan.md']};
  }
}

function verify(dir,ip) {
  const {root,leaf,checks}=inspectPair(dir,ip);
  const now=Date.now();
  requireValue(Object.values(checks).every(Boolean)&&
    [root,leaf].every(c=>Date.parse(c.validFrom)<=now&&now<Date.parse(c.validTo)),
    '证书已过期或与原地址、根证书、私钥不匹配，请按局域网指南核对');
  return {fingerprint:root.fingerprint256,expires:leaf.validTo};
}

function save(dir,ip,mode,previous) {
  const path=join(dir,'access.env');
  const tmp=join(dir,'access-'+randomUUID()+'.env');
  const fd=openSync(tmp,'wx',0o600);
  try{
    try {writeFileSync(fd,contents(ip,mode)); fsyncSync(fd);}
    finally {closeSync(fd);}
    const after=inspect(dir);
    requireValue(after.ip===ip&&after.previous===previous,'其他操作已更改配置，请重新打开本工具');
    renameSync(tmp,path);
  } catch(e){unlinkSync(tmp);throw e;}
}

const modes=['两种入口都关闭','仅手机管理','仅第三方应用','手机管理和第三方应用'];
export async function configureAccess({dir=directory,ask,print=console.log}) {
  const {ip,mode,previous}=inspect(dir);
  print('局域网地址 '+ip+' · 当前配置为'+modes[mode]);
  print('0 两种入口都关闭    1 仅手机管理    2 仅第三方应用    3 两者都开启');
  print('仅在企业可信内网或 VPN 使用手机管理。请勿把管理端口映射到公网。');
  const answer=(await ask('输入 0 至 3，其他输入取消：')).trim();
  if(!/^[0-3]$/.test(answer)) return false;
  const next=Number(answer);
  print('选择'+modes[next]+'，原 Worker 入口保持不变。');
  if(next){
    const {fingerprint,expires}=verify(dir,ip);
    if(next&1){
      print('手机管理地址 https://'+ip+':9445/');
      print('请管理员在本机控制台「用户权限 → 添加用户」签发个人令牌。手机通过获准的 Wi-Fi 或 VPN 登录。');
    }
    if(next&2) print('应用根地址 https://'+ip+':9444 · MCP https://'+ip+':9444/mcp');
    print('服务器证书有效期至 '+expires+'。只向受管终端分发 ops/lan/root.crt。');
    print('通过独立可信渠道核对根证书 SHA-256 指纹 '+fingerprint);
    print('请由 IT 部署并核验信任。遇到证书警告时停止操作，不要输入令牌。');
  }
  if((await ask('确认后输入「保存」，其他内容取消：')).trim()!=='保存') return false;
  save(dir,ip,next,previous);
  print('已保存 ops/lan/access.env。排空任务并停止旧进程后，重新打开「启动局域网控制台.command」生效。');
  return true;
}

export function loadAccess(dir=directory,env=process.env) {
  if(!lstatSync(join(dir,'access.env'),{throwIfNoEntry:false})) return;
  const {ip,mode,previous}=inspect(dir);
  if(mode) verify(dir,ip);
  const values=parseEnv(previous);
  for(const k of Object.keys(values)){
    requireValue(env[k]===undefined||env[k]===values[k],'检测到 '+k+' 的重复定义，请核对手工配置和局域网配置');
  }
  Object.assign(env,values);
}

if(import.meta.main){
  try {
    if(process.argv.length===3 && process.argv[2]==='--launch'){
      loadAccess();
      await import('../server.mjs');
    } else if(process.argv.length===2){
      const rl=createInterface({input:process.stdin,output:process.stdout});
      try{
        if(!await configureAccess({ask:q=>rl.question(q)})) console.log('已取消，未更改配置。');
      } finally {rl.close();}
    } else throw new ConfigError('请运行 node ops/access.mjs');
  } catch(e) {
    console.error(e instanceof ConfigError?e.message:'请先在调度服务器初始化局域网控制台，并检查 ops/lan 文件及权限。');
    process.exitCode=1;
  }
}
