// Private offline kit for a single Mac. Never package live directories or configuration files.
import {execFileSync} from 'node:child_process';
import {createHash,X509Certificate} from 'node:crypto';
import {constants,chmodSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseEnv} from 'node:util';
import {packWorker} from './pack-worker.mjs';
import {checkedConfig} from './mac-client.mjs';
import {checkWorkerLan} from './check-worker-lan.mjs';

const root=resolve(import.meta.dirname,'..');
const run=(cwd,bin,...args)=>execFileSync(bin,args,{cwd,encoding:'utf8',env:{...process.env,COPYFILE_DISABLE:'1'}}).trim();
const git=(cwd,...args)=>run(cwd,'git',...args);
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const disk='rustdesk-1.5.5-aarch64.dmg';
const client='c8fcee54fa301850cbe22190e0c2dc38ba4f67bf';
const common='4aa4ed26519b15ede45ca3fa5b955c687b4cd3ae';
const digest='9ba7e31579d205f8e45aa2701f476f0bd42800f816a98167adec51202c98eb0a';
const [id,hbbPath,...extra]=process.argv.slice(2);
const get=k=>readFileSync(join(root,k),'utf8');
const dist=join(root,'dist'),image=join(dist,'RustDesk',disk);
let tmp;
try{
  if(!id||extra.length||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id))throw Error('用法 node ops/bundle-mac.mjs <节点ID> [hbb_common 仓库路径]');
  const {CLAWPOOL_PRIVATE_IP:host}=parseEnv(get('ops/worker-lan.env'));
  const {RUSTDESK_BIND,RUSTDESK_HOST}=parseEnv(get('ops/rustdesk.env'));
  if(host!==RUSTDESK_HOST||host!==RUSTDESK_BIND)throw Error('此安装包要求 Worker 与 RustDesk 共用同一调度端私网地址');
  const server={host,relay:host+':21117',api:'',key:get('ops/remote-server.pub').trim()};
  const worker={format:'clawpool-worker-v2',id,url:'https://'+host+':9443',internal:true};
  checkedConfig(worker,server);
  const cert=join(root,'ops/worker-lan-root.crt');
  const {fingerprint}=await checkWorkerLan(host,cert);
  const output=join(dist,'ClawPool-'+id+'-arm64.zip');
  if(existsSync(output)||existsSync(output+'.sha256'))throw Error('目标文件已存在，请先移走旧包');
  const rust=join(root,'upstream/src/rustdesk'),hbb=hbbPath?resolve(hbbPath):join(rust,'libs/hbb_common');
  if(hash(image)!==digest||git(rust,'rev-parse',client+':libs/hbb_common')!==common)throw Error('RustDesk 镜像或源码不匹配');
  const head=git(root,'rev-parse','HEAD');
  mkdirSync(join(root,'.local/tmp'),{recursive:true,mode:0o700});
  tmp=mkdtempSync(join(root,'.local/tmp/mac-bundle-'));
  const work=join(tmp,'ClawPool-Worker'),rd=join(work,'RustDesk');
  packWorker(head,join(tmp,'worker.zip'));
  run(tmp,'unzip','-q','worker.zip');
  mkdirSync(rd);
  for(const [src,dst] of [['ops/mac-start.command','开始安装.command'],['ops/mac-client.mjs','ops/mac-client.mjs'],
      ['ops/install-rustdesk.command','RustDesk/install-rustdesk.command'],['THIRD_PARTY_NOTICES.md','THIRD_PARTY_NOTICES.md']]){
    const bytes=execFileSync('git',['show',head+':'+src],{cwd:root});
    writeFileSync(join(work,dst),bytes,{mode:dst.endsWith('command')?0o755:0o644});
  }
  for(const name of ['开始安装.command','RustDesk/install-rustdesk.command','接入或启动执行机.command','配置执行机.command','管理自启.command','执行机控制台.command'])chmodSync(join(work,name),0o755);
  copyFileSync(image,join(rd,disk));
  if(hash(join(rd,disk))!==digest)throw Error('镜像复制失败');
  for(const [repo,rev,name] of [[rust,client,'rustdesk'],[hbb,common,'hbb_common']]){
    git(repo,'archive','--format=zip','--prefix='+name+'/', '--output='+join(rd,name+'-source.zip'),rev);
  }
  writeFileSync(join(rd,'LICENCE'),git(rust,'show',client+':LICENCE')+'\n');
  writeFileSync(join(rd,'导入服务器配置.txt'),JSON.stringify(server));
  writeFileSync(join(work,'接入配置.txt'),JSON.stringify(worker)+'\n');
  writeFileSync(join(work,'ops/root.crt'),new X509Certificate(readFileSync(cert)).toString());
  writeFileSync(join(work,'请先阅读.txt'),[
    'ClawPool · Apple 芯片 Mac · '+id,
    '图形方式请双击「执行机控制台.command」，自动读取本包的接入配置和公有证书。需要安装 RustDesk 时可用「开始安装.command」。完成一次登记即可，请勿同时启动两种方式。','调度器 '+worker.url,'请通过独立渠道核对 CA 指纹 '+fingerprint,
    '请将执行机放在 ~/ClawPool/节点ID/ 下，不要在桌面、文稿或下载目录安装。准备 Node.js 24.2+、至少有一个智能体的 OpenClaw 和健康的 Gateway。双击「开始安装.command」。',
    'RustDesk 独立安装到应用程序。首次初始化填入自建服务器，原有配置不会覆盖。已有客户端请从设置 → 网络导入 RustDesk/导入服务器配置.txt。',
    '默认每次连接由被控 Mac 点击接受。无人值守仅供已获授权的企业设备使用。首次配置时按提示输入「授权 '+id+'」可选择固定密码验证。',
    '仅在启用无人值守时，请在 RustDesk 设置 → 安全 → 密码中核对「只允许密码访问」「使用固定密码」。已有客户端需手动设置。仅在 RustDesk 内为本机设置独立强密码，勿使用开机密码或填写到 ClawPool。',
    '首次连接仅在可信管理端的 RustDesk 中选择「记住密码」。撤销时请断开会话，改回「只允许点击访问」并更换固定密码。仅解除 ClawPool 绑定无法撤销 RustDesk 访问。',
    '屏幕录制和辅助功能需要在被控 Mac 确认。请在 ClawPool 的节点详情绑定这台 Mac 实际的 RustDesk ID。',
    '接入地址已预填。请核对本机发现的成员与建议并发。使用「连接后勾选」签发时，登记并启动后还需管理员在设备详情勾选接单范围。按提示预检，在 macOS 本地网络设置中按需允许对应的 node 应用，前后台握手都通过后单独输入 30 分钟有效的接入码。接入码与管理员凭据均未放入包内。',
    '选择受限管理后按提示输入 '+id+'，选 1，逐项核对授权，确认时输入「启用 '+id+'」。选择登录自启后可关闭窗口，前台模式需要保留终端。',
    '只把原始 ZIP 交给目标设备。注册后的目录包含设备凭据，请勿转发。此包仅供内部部署。',
    'ClawPool '+head+' 的原创代码采用 Apache-2.0。RustDesk 是独立原版应用，许可见 RustDesk/LICENCE（AGPLv3）。',
    '随包的 RustDesk 1.5.5 源码提交 '+client+'，来自 https://github.com/rustdesk/rustdesk 。',
    '将 hbb_common-source.zip 的 hbb_common 目录放入 rustdesk/libs/。提交 '+common+' 来自 https://github.com/rustdesk/hbb_common 。',
    '构建流程和依赖见原项目源码及 CI。向组织外分发前须另行核对第三方授权和对应源码。'
  ].join('\n')+'\n');
  // The macOS zip utility leaves the UTF-8 flag unset, which breaks Chinese names in other readers.
  if(process.platform==='darwin'){
    execFileSync('/usr/bin/tar',['--format','zip','--options','zip:hdrcharset=UTF-8','-cf','kit.zip','ClawPool-Worker'],
      {cwd:tmp,env:{...process.env,LC_ALL:'en_US.UTF-8',COPYFILE_DISABLE:'1'}});
  }else run(tmp,'zip','-q','-r','-X','kit.zip','ClawPool-Worker');
  const sum=hash(join(tmp,'kit.zip'));
  copyFileSync(join(tmp,'kit.zip'),output,constants.COPYFILE_EXCL);
  chmodSync(output,0o600);
  writeFileSync(output+'.sha256',sum+'  ClawPool-'+id+'-arm64.zip\n',{flag:'wx',mode:0o600});
  console.log(output,sum);
}finally{if(tmp)rmSync(tmp,{recursive:true,force:true})}
