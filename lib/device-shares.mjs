import {randomUUID,createHash} from 'node:crypto';
import {transferPolicy,chunkBytes} from './transfer-policy.mjs';
import {transferFile,transferExtensions,segment,shareName,supported,scanQuery,scanMatch,scanLimits,folderId,validFolders} from './worker-share.mjs';
import {check} from './pool.mjs';

const abortPolicy={maxBytes:2**40,extensions:transferExtensions};
const identity=n=>createHash('sha256').update(JSON.stringify([n.id,n.department,n.machine.fingerprint,n.machine.share])).digest('hex');
const pathParts=(path,hidden=false)=>Array.isArray(path)&&path.length<=16&&path.every(s=>shareName(s,hidden));
const version=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const bytes=s=>typeof s==='string'&&s.length>0&&s.length<=6990508&&Buffer.byteLength(s,'base64')<=5242880&&Buffer.from(s,'base64').toString('base64')===s;
const validChunk=(v,size)=>version(v?.sha256)&&bytes(v.data)&&Buffer.byteLength(v.data,'base64')===size&&
  createHash('sha256').update(v.data,'base64').digest('hex')===v.sha256;
const bad='设备文件应答不完整，请重新读取目录';
export function shareReport(s){
  if(!['off','read','write'].includes(s?.mode)||!version(s.revision))return;
  const spaces=s.spaces??[],folders=s.folders??[];
  if(!validFolders(folders,true)||folders.length&&s.scan!==true)return;
  if(!Array.isArray(spaces)||spaces.length>16||!spaces.every(x=>typeof x?.agent==='string'&&
    /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(x.agent)&&['read','write'].includes(x.mode))||
    spaces.length!==new Set(spaces.map(x=>x.agent)).size||s.mode==='off'&&!spaces.length&&!folders.length)return;
  return {mode:s.mode,revision:s.revision,...(s.hidden===true?{hidden:true}:{}),...(s.chunks===true?{chunks:true}:{}),...(s.scan===true?{scan:true}:{}),
    ...(folders.length?{folders:folders.map(({id,label,mode,volume,home,systemRoot})=>({id,label,mode,...(volume?{volume:true}:{}),...(home?{home:true}:{}),...(systemRoot?{systemRoot:true}:{})}))}:{}),
    ...(spaces.length?{spaces:spaces.map(({agent,mode})=>({agent,mode}))}:{})};
}

// Requests are single-use, in memory, bound to a live admin and to the exact
// grant and device. No file bodies are placed in inventory, audit or job logs.
export class DeviceShares{
  pending=new Map();
  constructor(p,matchHost=()=>undefined){this.p=p;this.matchHost=matchHost;}
  devices(identify=true){
    const nodes=this.p.nodes({readOnly:true});
    const host=identify?this.matchHost(nodes):undefined;
    return nodes.filter(n=>!n.mock&&n.machine?.share&&n.machine.managed&&n.machine.fingerprint&&
      this.p.enabled.has(n.id)&&!n.setupPending).map(n=>({id:n.id,name:n.name,mode:n.machine.share.mode,online:n.online,
        identity:identity(n),...(host===n.id?{controllerHost:true}:{}),...(n.machine.share.hidden===true?{hidden:true}:{}),chunks:n.machine.share.chunks===true,scan:n.machine.share.scan===true,folders:n.machine.share.folders||[],
        spaces:(n.machine.share.spaces||[]).filter(s=>n.machine.agents.some(a=>a.id===s.agent)),agents:n.machine.agents.map(a=>({id:a.id,name:a.name})),revision:n.machine.share.revision}));
  }
  request(user,d,authenticate,res){
    check(d&&user.role==='admin'&&!this.p.demo,'仅管理员可查看设备共享目录',403);
    if(d.op==='devices')return {devices:this.devices()};
    const {node,op,path,name,agent,folder,query=''}=d,hidden=d.hidden===true;
    check(d.hidden===undefined||typeof d.hidden==='boolean','隐藏文件选项无效');
    const scan=op==='scan',listing=op==='list'||scan;
    const policy=transferPolicy(this.p);
    const chunk=['chunkOpen','chunkRead','chunkHash','chunkWrite','chunkCommit','chunkAbort'].includes(op);
    const space=op==='space',reading=op==='chunkRead'||op==='chunkHash',writing=op==='chunkWrite';
    const {size,offset,sha256}=d;
    if(chunk){
      check(version(d.transfer)&&transferFile(name,size,op==='chunkAbort'?abortPolicy:policy,hidden),'文件名称、类型或大小不符合传输策略');
      if(op==='chunkRead'||writing)check(Number.isSafeInteger(offset)&&offset>=0&&offset<size&&offset%chunkBytes===0,'文件分块偏移量无效');
      if(reading)check(version(d.version),'缺少文件版本');
      if(writing||op==='chunkCommit')check(version(sha256),'请核对 SHA-256 摘要');
      if(writing)check(validChunk(d,Math.min(chunkBytes,size-offset)),'文件分块校验失败',409);
    }
    check(folder===undefined||folderId(folder)&&agent===undefined,'请仅选择一个共享目录');
    check((chunk||space||['list','scan','read','put','mkdir'].includes(op))&&pathParts(path,hidden)&&
      (!scan||scanQuery(query))&&(space||listing||shareName(name,hidden))&&(op!=='read'||version(d.version))&&
      (op!=='put'||bytes(d.data))&&(listing||chunk||space||op==='mkdir'||supported(name,hidden)&&transferFile(name,op==='put'?Buffer.byteLength(d.data,'base64'):1,policy,hidden)),'请核对文件名、路径、搜索内容、版本和大小');
    const guard=()=>{
      const actor=authenticate();
      check(actor?.id===user.id&&actor.role==='admin','登录状态已变更',403);
      const target=this.devices(false).find(n=>n.id===node&&n.identity===d.identity&&n.online);
      check(target,'设备离线、授权或身份已变化，请刷新',409);
      check(policy.revision===transferPolicy(this.p).revision,'传输策略已变化，请刷新并核对',409);
      check(!(chunk||space)||target.chunks,'请先升级执行机再使用分块传输',409);
      check(!hidden||target.hidden,'请先升级执行机再显示隐藏文件',409);
      check(!scan||target.scan,'请先升级执行机再扫描子目录',409);
      const mode=folder?target.folders.find(x=>x.id===folder)?.mode:agent===undefined?target.mode:target.spaces.find(s=>s.agent===agent)?.mode;
      check(['read','write'].includes(mode),'目录未获授权或智能体已变化',403);
      check(listing||reading||space||op==='read'||mode==='write','设备只允许读取',403);
      this.p.ensureIntake();
      return target;
    };
    const target=guard();
    const active=[...this.pending.values()].filter(r=>r.node===node);
    check(active.length<(target.chunks?policy.concurrency:1)&&this.pending.size<12,'设备正在传输或系统繁忙，请稍后再试',429);
    const id=randomUUID();
    this.p.access.audit(user,'drive/device/'+op,node+(folder?'/'+folder:agent?'/'+agent:'')+' · '+id);
    return new Promise((resolve,reject)=>{
      const finish=(err,value)=>{
        if(!this.pending.has(id))return;
        clearTimeout(timer);this.pending.delete(id);res.off('close',cancel);
        if(err)reject(err);else resolve(value);
      };
      const cancel=()=>finish(Object.assign(Error('未收到完整回执。写入后请先刷新目录再决定是否重试。'),{status:504}));
      const timer=setTimeout(cancel,op==='chunkCommit'||op==='chunkHash'?600000:chunk?120000:45000);
      res.once('close',cancel);
      const task={op,path,...(hidden?{hidden:true}:{}),...(listing||space?{}:{name}),...(agent?{agent}:{}),...(folder?{folder}:{}),...(scan?{query}:{}),
        revision:target.revision,...((listing||chunk)&&target.chunks?{policy:op==='chunkAbort'?abortPolicy:{maxBytes:policy.maxBytes,extensions:policy.extensions}}:{}),
        ...(chunk?{size,transfer:createHash('sha256').update(JSON.stringify([user.id,target.identity,d.transfer])).digest('hex')}:{}),
        ...(op==='chunkRead'||writing?{offset}:{}),...(writing||op==='chunkCommit'?{sha256}:{}),
        ...(op==='read'||reading?{version:d.version}:op==='put'||writing?{data:d.data}:{})};
      this.pending.set(id,{id,node,user,task,policy,guard,finish,claimed:false});
      this.wake(node);
    });
  }
  ticket(node){
    return [...this.pending.values()].find(r=>r.node===node&&!r.claimed)?.id;
  }
  waiting=new Map();
  wake(node){this.waiting.get(node)?.();}
  poll(node,res){
    if(this.ticket(node)||this.waiting.has(node)||this.waiting.size>=256)
      return {ok:true,ticket:this.ticket(node)};
    return new Promise(resolve=>{
      const done=()=>{
        clearTimeout(timer);this.waiting.delete(node);res.off('close',done);
        resolve({ok:true,ticket:this.ticket(node)});
      };
      const timer=setTimeout(done,1800);
      res.once('close',done);this.waiting.set(node,done);
    });
  }
  exchange(body){
    const r=this.pending.get(body.ticket);
    check(r&&r.node===body.id,'文件请求不存在或已过期',409);
    if(body.step==='take')check(!r.claimed,'此请求已开始传输',409);
    try{
      r.guard();
      if(body.step==='take'){
        r.claimed=true;r.instance=body.instance;
        return {ok:true,task:r.task,poll:true};
      }
      check(r.claimed&&body.step==='finish'&&body.instance===r.instance,'设备进程已变更，请核对',409);
      const {result:v}=body;
      if(body.failed===true){
        const errors={NO_SPACE:'执行机磁盘可用空间不足',CONFLICT:'目标已有同名文件或目录',CHANGED:'文件或目录已变化，请重新选择',CHECKSUM:'文件校验失败，请重新选择',OFFSET:'断点已变化，请继续传输',BUSY:'设备正在处理文件，请稍后继续'};
        const message=Object.hasOwn(errors,body.reason)?errors[body.reason]:'执行机拒绝操作，请检查本机授权、文件类型、大小、同名冲突和目录权限';
        r.finish(Object.assign(Error(message),{status:body.reason==='NO_SPACE'?507:409}));
        return {ok:true};
      }
      let out;
      if(r.task.op==='list'||r.task.op==='scan'){
        const scan=r.task.op==='scan';
        check(Array.isArray(v?.items)&&v.items.length<=(scan?scanLimits.rows:3000),bad);
        const seen=new Set();
        // Older Workers can return names hidden by current policy. Skip
        // only those entries rather than preventing access to the folder.
        const hidden=r.task.hidden===true;
        const items=v.items.filter(f=>!segment(f?.name,true)||shareName(f.name,hidden)&&(f.folder||transferFile(f.name,f.size,r.policy,hidden)));
        out={items:items.map(f=>{
          check(shareName(f?.name,hidden)&&typeof f.folder==='boolean',bad);
          const path=scan?f.path:r.task.path;
          if(scan)check(pathParts(path,hidden)&&r.task.path.every((s,i)=>s===path[i])&&scanMatch(f.name,r.task.query),bad);
          const key=[...path,f.name].join('/');
          check(!seen.has(key),bad);seen.add(key);
          const item={name:f.name,folder:f.folder,...(scan?{path}:{})};
          if(f.folder)return f.browseOnly===true?{...item,browseOnly:true}:item;
          check((r.task.policy||supported(f.name,hidden)&&f.size<=5242880)&&version(f.version)&&Number.isSafeInteger(f.size)&&f.size>0&&f.size<=r.policy.maxBytes&&Number.isSafeInteger(f.updated),bad);
          return {...item,version:f.version,size:f.size,updated:f.updated};
        })};
        if(!scan&&v.skipped!==undefined){
          check(Number.isInteger(v.skipped)&&v.skipped>=0&&v.items.length+v.skipped<=3000,bad);
          out.skipped=v.skipped+v.items.length-items.length;
        }
        if(scan){
          check(typeof v.truncated==='boolean'&&Number.isInteger(v.scanned)&&v.scanned>=v.items.length&&
            v.scanned<=scanLimits.inspected&&Buffer.byteLength(JSON.stringify(out.items))<=scanLimits.bytes+1,bad);
          out.truncated=v.truncated;out.scanned=v.scanned;
        }
      }else if(r.task.op==='read'){
        check(v?.name===r.task.name&&bytes(v.data)&&Buffer.byteLength(v.data,'base64')<=r.policy.maxBytes,bad);
        out={name:v.name,data:v.data};
      }else if(r.task.op==='space'||r.task.op==='chunkOpen'){
        check(Number.isSafeInteger(v?.freeBytes)&&v.freeBytes>=0,bad);
        out={freeBytes:v.freeBytes};
        if(r.task.op==='chunkOpen'){
          check(Number.isSafeInteger(v.offset)&&v.offset>=0&&(v.offset===r.task.size||v.offset<r.task.size&&v.offset%chunkBytes===0),bad);
          out.offset=v.offset;
        }
      }else if(r.task.op==='chunkHash'){
        check(version(v?.sha256),bad);out={sha256:v.sha256};
      }else if(r.task.op==='chunkRead'){
        check(validChunk(v,Math.min(chunkBytes,r.task.size-r.task.offset)),bad);
        out={data:v.data,sha256:v.sha256};
      }else if(r.task.op==='chunkWrite'){
        check(v?.offset===Math.min(r.task.offset+chunkBytes,r.task.size),bad);out={offset:v.offset};
      }else if(r.task.op==='chunkAbort'){
        check(v?.removed===true,bad);out={removed:true};
      }else if(r.task.op==='chunkCommit'){
        check(v?.created===true&&v.sha256===r.task.sha256,bad);out={created:true,sha256:v.sha256};
      }else{check(v?.created===true,bad);out={created:true};}
      this.p.access.audit(r.user,'drive/device/done',body.id+' · '+r.id);
      r.finish(null,out);
      return {ok:true};
    }catch(e){r.finish(e);throw e;}
  }
}
