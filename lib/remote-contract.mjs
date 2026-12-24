import {createHash} from 'node:crypto';

// This is also packaged into the signed Worker. An administrator selects items
// by opaque reference. No caller-supplied commands, paths, URLs or session keys.
export const topics={
  apps:['已安装应用','mac',['open']],
  startup:['登录启动项','mac',['add','remove']],
  updates:['系统更新','mac',['download','settings']],
  storage:['磁盘与存储','mac',[]],
  network:['网络配置','mac',[]],
  agents:['智能体身份','claw',['rename']],
  workspace:['工作区文件','claw',['edit']],
  plugins:['插件','claw',['enable','disable']],
  channels:['消息渠道','claw',['enable','disable']],
  sessions:['原生会话','claw',['archive']],
  cron:['定时任务','claw',['enable','disable']],
  config:['配置与差异','claw',[]]
};
export const scopeLabels={
  mac:'Mac 应用、网络、磁盘、系统更新和登录项清单',
  claw:'OpenClaw 身份、配置结构、插件、渠道、会话摘要和定时任务',
  apps:'打开已核实的 Mac 应用',
  startup:'添加或移除已安装应用的登录项',
  updates:'下载已列出的系统更新、打开软件更新设置',
  agents:'修改智能体中文名称',
  workspaceRead:'读取已共享智能体的指定工作区文件',
  workspace:'编辑已授权写入的智能体工作区文件',
  plugins:'启用或停用已安装插件',
  channels:'启用或停用已配置的渠道',
  sessions:'归档非主会话（保留记录）',
  cron:'启用或停用已有定时任务',
  market:'技能市场 · 在已授权智能体的独立工作区检查、安装、更新和移除经审核的 ClawPool 技能（会改变智能体行为）'
};
export const remoteScopes=Object.keys(scopeLabels);
export const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export const version=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export const atom=v=>typeof v==='string'&&/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(v)&&!['constructor','prototype'].includes(v.toLowerCase());
export const topic=k=>typeof k==='string'&&Object.hasOwn(topics,k);
export const plain=(s,n)=>typeof s==='string'&&s.length<=n&&s.isWellFormed()&&!/[\p{Cc}\p{Cf}]/u.test(s);
export const protectedText=s=>/(?:authorization\s*:|bearer\s+\S+|-----BEGIN |(?:token|api[_-]?key|password|secret|密码|密钥)\s*["']?\s*[:=：]|(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|cp_)[\w-]{10,}|\b[A-Za-z0-9_-]{40,}\b)/i.test(s);
export const documentText=s=>typeof s==='string'&&s.length<=20000&&s.isWellFormed()&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s)&&!protectedText(s);
export const visibleName=v=>plain(v,48)&&!!v.trim()&&v===v.trim()&&!v.startsWith('-')&&!/[\\/:@<>]/.test(v)&&!protectedText(v);
export const canRead=(s,k)=>topic(k)&&s.includes(topics[k][1])&&(k!=='workspace'||s.includes('workspaceRead'));
export const canWrite=(s,k,verb)=>canRead(s,k)&&s.includes(k)&&topics[k][2].includes(verb);
export function remoteGrant(v){
  if(v?.protocol!==1||!version(v.revision)||!Array.isArray(v.scopes)||v.scopes.length>remoteScopes.length||
    v.scopes.some(k=>!remoteScopes.includes(k))||new Set(v.scopes).size!==v.scopes.length)return null;
  return {protocol:1,revision:v.revision,scopes:[...v.scopes]};
}
export function validQuery(k,q){
  if(!q||typeof q!=='object'||Array.isArray(q))return false;
  if(k==='workspace')return Object.keys(q).length===2&&atom(q.agent)&&workspaceFiles.includes(q.file);
  if(k==='config'&&Object.hasOwn(q,'backup'))return Object.keys(q).length===1&&typeof q.backup==='string'&&/^cfg-[0-9a-f-]{36}$/.test(q.backup);
  return !Object.keys(q).length;
}
export const workspaceFiles=['IDENTITY.md','SOUL.md','AGENTS.md','TOOLS.md','USER.md','HEARTBEAT.md','README.md','NOTES.md'];
export function validAction(d){
  const {topic:k,op,ref,value,query}=d||{};
  if(!topic(k)||!validQuery(k,query))return false;
  if(op==='scan')return ref===undefined&&value===undefined;
  if(!topics[k][2].includes(op)||!version(ref))return false;
  return op==='edit'?documentText(value)&&!!value.trim():op==='rename'?visibleName(value):value===undefined;
}
export function validInventory(k,v){
  return topic(k)&&v&&typeof v==='object'&&Object.keys(v).every(x=>['rows','note','text'].includes(x))&&
    (v.note===undefined||plain(v.note,280))&&(v.text===undefined||k==='workspace'&&documentText(v.text))&&
    Array.isArray(v.rows)&&v.rows.length<=1200&&v.rows.every(r=>r&&Object.keys(r).every(x=>['title','detail','state','ref','ops'].includes(x))&&
      plain(r.title,180)&&plain(r.detail,400)&&plain(r.state,80)&&version(r.ref)&&Array.isArray(r.ops)&&r.ops.length<=4&&
      r.ops.every(op=>topics[k][2].includes(op)))&&new Set(v.rows.map(r=>r.ref)).size===v.rows.length&&
    Buffer.byteLength(JSON.stringify(v))<=384000;
}
