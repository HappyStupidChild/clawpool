#!/usr/bin/env node
// Offline only. No env files from the process, network requests, trust changes or rotation.
import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {readNativeLan} from './access.mjs';
import {certificateStatus} from '../lib/certificate-window.mjs';

const usage='node ops/lan-status.mjs [--json]';
const codes={ok:0,warning:1,critical:1,expired:2,notYetValid:2,invalid:2};
const labels={ok:'正常',warning:'30 天内到期',critical:'紧急，7 天内到期',
  expired:'已过期',notYetValid:'尚未生效',invalid:'核验失败'};
const advice={
  ok:'仅向受管终端分发 ops/lan/root.crt，通过独立可信渠道核对指纹。',
  warning:'请预约维护窗口，按 docs/lan.md 在到期前轮换证书并重新核验各终端信任。',
  critical:'请立即安排排空任务并停服，按 docs/lan.md 轮换证书并重新核验各终端信任。',
  expired:'请暂停使用相关入口，不要跳过证书校验。核对系统时间，按 docs/lan.md 轮换证书并重新核验各终端信任。',
  notYetValid:'请暂停使用相关入口，核对系统时间和签发时间，生效后重新检查。',
  invalid:'请暂停分发和使用，核对原地址、证书和私钥是否属于同一次初始化，参见 docs/lan.md。'
};
const names={WORKER:'执行机',APP:'第三方应用',MOBILE:'手机管理'};
const checksText={rootSelfSigned:'根证书自签名',serverSigned:'服务器证书由该根证书签发',ipMatch:'服务器证书与配置地址匹配',
  keyMatch:'服务器证书与私钥匹配',serverAuth:'服务器身份验证用途'};

export function inspectLan({dir,now=Date.now()}={}) {
  const {ip,mode,root,server,checks={},issues,fingerprint}=readNativeLan(dir);
  const entries=[];
  function add(kind,port){entries.push({kind,port,url:'https://'+ip+':'+port});}
  if(ip) add('WORKER',9443);
  if(mode&2) add('APP',9444);
  if(mode&1) add('MOBILE',9445);
  const describe=cert=>cert?{...cert,status:certificateStatus(cert,now)}:null;
  const report={checkedAt:now,entries,root:describe(root),server:describe(server),checks};
  const states=[report.root?.status,report.server?.status];
  const verified=root&&server&&!issues.length&&Object.values(checks).every(Boolean);
  const status=verified?['expired','notYetValid','critical','warning','ok'].find(value=>states.includes(value)):'invalid';
  if(codes[status]<2) report.root.fingerprint256=fingerprint;
  return {...report,status,advice:[...issues,advice[status]].join('。')};
}

function format(report) {
  const time=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'long',hourCycle:'h23'}).format;
  const lines=['原生局域网证书 · '+labels[report.status]+' · '+time(report.checkedAt),
    '仅核对 ops/lan 文件，未验证服务运行状态、网络可达性或客户端信任。'];
  for(const {kind,url} of report.entries) lines.push('计划启用 · '+names[kind]+' '+url);
  for(const [label,cert] of [['根证书',report.root],['服务器证书',report.server]]){
    if(cert) lines.push(label+' · '+labels[cert.status]+' · '+time(cert.validFrom)+' 至 '+time(cert.validTo));
  }
  for(const [check,passed] of Object.entries(report.checks))
    lines.push(checksText[check]+' · '+(passed===null?'无法核验':passed?'通过':'失败'));
  if(report.root?.fingerprint256) lines.push('根证书 SHA-256 指纹 '+report.root.fingerprint256);
  lines.push(report.advice);
  return lines.join('\n');
}

if(import.meta.main) {
  const args=process.argv.slice(2);
  const json=args.includes('--json');
  if(args.length===1&&args[0]==='--help') console.log(usage);
  else if(args.length===0||(json&&args.length===1)) {
    const report=inspectLan();
    const present=file=>!!lstatSync(join(import.meta.dirname,file),{throwIfNoEntry:false});
    if(report.status==='invalid'&&!present('lan')&&present('worker-lan.env')&&present('worker-lan-root.crt')){
      report.advice='本目录未启用原生监听，发现 Docker Worker 入口配置。此命令不检查 Docker 证书。请按 docs/docker-stack.md 使用 node ops/check-worker-lan.mjs 检查实际地址与 ops/worker-lan-root.crt。';
    }
    console.log(json?JSON.stringify(report):format(report));
    process.exitCode=codes[report.status];
  } else {
    const message='用法 '+usage;
    console.log(json?JSON.stringify({status:'invalid',advice:message}):message);
    process.exitCode=codes.invalid;
  }
}
