import {lstatSync,realpathSync,renameSync,unlinkSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {directConfig} from './device-policy.mjs';
import {localShare} from './worker-share.mjs';
import {atom,documentText,protectedText} from './remote-contract.mjs';

export const ensure=x=>{if(!x)throw Error('local verification failed');};
const hash=x=>createHash('sha256').update(x).digest('hex');
const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
const privateField=/(api.?key|secret|credentials?|auth|token|password|cookie|sessionkey|headers?|env$|headers?|whitelist|allowFrom|accounts?|webhook|^bindings$|^users$)/i;
const printableNumber=/^(timeoutSeconds|maxConcurrent|port|contextWindow|maxTokens|historyLimit|limit|contextTokens|intervalMs|maxBytes|retentionDays)$/;
const printableValue=/^(local|remote|loopback|lan|auto|off|all|main|non-main|none|on|disabled|enabled|sandbox|deny|allowlist|pairing|openai-completions|openai-responses|anthropic-messages)$/;

// Keep exact values local for comparison. Only a bounded path, value category
// and a small allowlist of benign settings cross the device boundary.
function tree(config){
  const rows=new Map();
  function visit(x,path,name,depth){
    ensure(depth<=24&&path.length<=170&&rows.size<=1200);
    if(privateField.test(name)){rows.set(path,{label:'受保护的配置',x});return;}
    if(Array.isArray(x)||object(x)){
      const entries=Object.entries(x);
      if(!entries.length)rows.set(path||'配置',{label:Array.isArray(x)?'空列表':'空对象',x});
      for(const [i,[k,v]] of entries.entries()){
        const ok=/^[A-Za-z][A-Za-z0-9_-]{0,49}$/.test(k)&&!protectedText(k)&&!/[A-Za-z0-9]{28}/.test(k);
        const part=Array.isArray(x)?'['+i+']':ok?k:'{字段 '+(i+1)+'}';
        visit(v,path?(path+(Array.isArray(x)?'':'.')+part):part,k,depth+1);
      }
    }else{
      const label=typeof x==='boolean'?x?'开启':'关闭':x===null?'未设置':
        typeof x==='number'&&printableNumber.test(name)?String(x):
        typeof x==='string'&&printableValue.test(x)?x:'值已隐藏';
      rows.set(path,{x,label});
    }
  }
  visit(config,'','',0);
  return rows;
}
export function describeConfig(c,current){
  const raw=directConfig(current.bytes);
  ensure(raw);
  const now=tree(raw);
  let before=new Map();
  if(c.query.backup){
    const name=c.query.backup;
    ensure(c.backups().includes(name));
    const saved=JSON.parse(c.readLocal(join(c.vault(true),name),true));
    const bytes=Buffer.from(saved.body,'base64'),config=directConfig(bytes);
    ensure(saved.pathHash===hash(resolve(current.path))&&saved.digest===hash(bytes)&&config);
    before=tree(config);
  }
  for(const k of new Set([...now.keys(),...before.keys()])){
    const a=before.get(k),b=now.get(k);
    const change=!c.query.backup?'当前':!a?'新增':!b?'移除':isDeepStrictEqual(a.x,b.x)?'不变':'变化';
    if(change==='不变')continue;
    c.add(k,k,(c.query.backup?(a?.label||'无')+' → ':'')+(b?.label||'无'),change);
  }
  return c.query.backup?'从所选备份到当前配置的变化。隐藏值在设备本地比较，恢复将在设备详情单独确认。':
    '按层级列出主配置。敏感分支合并，字符串和自定义内容默认隐藏，模型、网络等详情请看设备配置。';
}
export async function toggleChannel(c,current,id,enabled){
  const raw=directConfig(current.bytes);
  ensure(atom(id)&&object(raw?.channels?.[id])&&Object.hasOwn(raw.channels,id));
  const patch=JSON.stringify({channels:{[id]:{enabled}}});
  const candidate=join(dirname(current.path),'.clawpool-'+randomUUID()+'.json');
  const expected=structuredClone(raw);expected.channels[id].enabled=enabled;
  c.writePrivate(candidate,current.bytes);
  try{
    const dry=JSON.parse(await c.cli(['config','patch','--stdin','--dry-run','--json'],30000,candidate,patch));
    ensure(dry.ok===true&&dry.checks?.schema===true);
    await c.cli(['config','patch','--stdin'],30000,candidate,patch);
    const valid=JSON.parse(await c.cli(['config','validate','--json'],30000,candidate));
    const result=directConfig(c.readLocal(candidate,true));
    ensure(valid.valid===true&&result?.channels?.[id]?.enabled===enabled);
    // The CLI may update its own metadata. Never accept an unrelated edit.
    delete result.meta;delete expected.meta;
    ensure(isDeepStrictEqual(expected,result));
    const backup=c.backup(current);
    c.mutate();ensure(c.readLocal(current.path).equals(current.bytes));
    renameSync(candidate,current.path);
    ensure(directConfig(c.readLocal(current.path))?.channels?.[id]?.enabled===enabled);
    return '已核对渠道配置，按需重载网关。原配置备份 '+backup;
  }finally{if(lstatSync(candidate,{throwIfNoEntry:false}))unlinkSync(candidate);}
}
export function workspaceFile(c){
  const {agent,file}=c.query,entries=c.workspaces();
  const share=localShare(join(c.directory,'ops'),c.id,c.env.POOL_URL,c.env.WORKER_TOKEN,c.workspaces);
  const access=()=>share.report()?.spaces?.find(s=>s.agent===agent)?.mode;
  const mode=access();
  ensure(mode&&c.allowed.has(agent));
  const dir=entries.find(x=>x.id===agent)?.workspace;
  ensure(dir&&realpathSync(dir)===dir);
  const path=join(dir,file),bytes=c.readLocal(path);
  const value=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  ensure(documentText(value));
  c.text=value;
  c.add([agent,file,hash(bytes),mode,share.report().revision],file,agent+' · '+bytes.length+' 字节',mode==='write'?'已共享读写':'只读',mode!=='write'?{}:{
    edit:async()=>{
      const next=c.value;
      ensure(next!==value&&documentText(next)&&next.trim());
      const tmp=join(dir,'.clawpool-'+randomUUID()+'.tmp');
      c.writePrivate(tmp,next);
      try{
        ensure(access()==='write'&&realpathSync(dir)===dir&&c.readLocal(path).equals(bytes));
        const root=c.privateDir(c.privateDir(c.privateDir(c.directory,'.local'),'workspace-history'),c.id);
        const copy=randomUUID()+'.json';
        c.writePrivate(join(root,copy),JSON.stringify({agent,file,body:bytes.toString('base64')}));
        c.mutate();ensure(access()==='write'&&c.readLocal(path).equals(bytes));
        renameSync(tmp,path);
        ensure(c.readLocal(path).equals(Buffer.from(next)));
        return '工作区文件已更新并回读。原文保留在执行机本地备份 '+copy;
      }finally{if(lstatSync(tmp,{throwIfNoEntry:false}))unlinkSync(tmp);}
    }
  });
  return '只支持已获本机双重授权的现有文本。内容属于智能体上下文，请核实变更对后续任务的影响。';
}
