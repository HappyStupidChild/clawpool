import {randomUUID,createHash} from 'node:crypto';
import {segment,shareName,supported,scanQuery,scanMatch,scanLimits,folderId,validFolders} from './worker-share.mjs';
import {check} from './pool.mjs';

const identity=n=>createHash('sha256').update(JSON.stringify([n.id,n.department,n.machine.fingerprint,n.machine.share])).digest('hex');
const pathParts=path=>Array.isArray(path)&&path.length<=16&&path.every(shareName);
const version=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const bytes=s=>typeof s==='string'&&s.length>0&&s.length<=6990508&&Buffer.byteLength(s,'base64')<=5242880&&Buffer.from(s,'base64').toString('base64')===s;
const bad='设备文件应答不完整，请重新读取目录';
export function shareReport(s){
  if(!['off','read','write'].includes(s?.mode)||!version(s.revision))return;
  const spaces=s.spaces??[],folders=s.folders??[];
  if(!validFolders(folders)||folders.length&&s.scan!==true)return;
  if(!Array.isArray(spaces)||spaces.length>16||!spaces.every(x=>typeof x?.agent==='string'&&
    /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(x.agent)&&['read','write'].includes(x.mode))||
    spaces.length!==new Set(spaces.map(x=>x.agent)).size||s.mode==='off'&&!spaces.length&&!folders.length)return;
  return {mode:s.mode,revision:s.revision,...(s.scan===true?{scan:true}:{}),
    ...(folders.length?{folders:folders.map(({id,label,mode})=>({id,label,mode}))}:{}),
    ...(spaces.length?{spaces:spaces.map(({agent,mode})=>({agent,mode}))}:{})};
}

// Requests are single-use, in memory, bound to a live admin and to the exact
// grant and device. No file bodies are placed in inventory, audit or job logs.
export class DeviceShares{
  pending=new Map();
  constructor(p){this.p=p;}
  devices(){
    return this.p.nodes({readOnly:true}).filter(n=>!n.mock&&n.machine?.share&&n.machine.managed&&n.machine.fingerprint&&
      this.p.enabled.has(n.id)&&!n.setupPending).map(n=>({id:n.id,name:n.name,mode:n.machine.share.mode,online:n.online,
        identity:identity(n),scan:n.machine.share.scan===true,folders:n.machine.share.folders||[],
        spaces:(n.machine.share.spaces||[]).filter(s=>n.machine.agents.some(a=>a.id===s.agent)),agents:n.machine.agents.map(a=>({id:a.id,name:a.name})),revision:n.machine.share.revision}));
  }
  request(user,d,authenticate,res){
    check(d&&user.role==='admin'&&!this.p.demo,'仅管理员可查看设备共享目录',403);
    if(d.op==='devices')return {devices:this.devices()};
    const {node,op,path,name,agent,folder,query=''}=d;
    const scan=op==='scan',listing=op==='list'||scan;
    check(folder===undefined||folderId(folder)&&agent===undefined,'请仅选择一个共享目录');
    check(['list','scan','read','put','mkdir'].includes(op)&&pathParts(path)&&
      (!scan||scanQuery(query))&&(listing||shareName(name))&&(op!=='read'||version(d.version))&&
      (op!=='put'||bytes(d.data))&&(listing||op==='mkdir'||supported(name)),'请核对文件名、路径、搜索内容、版本和大小');
    const guard=()=>{
      const actor=authenticate();
      check(actor?.id===user.id&&actor.role==='admin','登录状态已变更',403);
      const target=this.devices().find(n=>n.id===node&&n.identity===d.identity&&n.online);
      check(target,'设备离线、授权或身份已变化，请刷新',409);
      check(!scan||target.scan,'请先升级执行机再扫描子目录',409);
      const mode=folder?target.folders.find(x=>x.id===folder)?.mode:agent===undefined?target.mode:target.spaces.find(s=>s.agent===agent)?.mode;
      check(['read','write'].includes(mode),'目录未获授权或智能体已变化',403);
      check(listing||op==='read'||mode==='write','设备只允许读取',403);
      this.p.ensureIntake();
      return target;
    };
    const target=guard();
    check(!this.pending.has(node)&&this.pending.size<12,'设备正在传输或系统繁忙，请稍后再试',429);
    const id=randomUUID();
    this.p.access.audit(user,'drive/device/'+op,node+(folder?'/'+folder:agent?'/'+agent:'')+' · '+id);
    return new Promise((resolve,reject)=>{
      const finish=(err,value)=>{
        if(this.pending.get(node)?.id!==id)return;
        clearTimeout(timer);this.pending.delete(node);res.off('close',cancel);
        if(err)reject(err);else resolve(value);
      };
      const cancel=()=>finish(Object.assign(Error('未收到完整回执。写入后请先刷新目录再决定是否重试。'),{status:504}));
      const timer=setTimeout(cancel,45000);
      res.once('close',cancel);
      const task={op,path,...(listing?{}:{name}),...(agent?{agent}:{}),...(folder?{folder}:{}),...(scan?{query}:{}),
        revision:target.revision,...(op==='read'?{version:d.version}:op==='put'?{data:d.data}:{})};
      this.pending.set(node,{id,user,task,guard,finish,claimed:false});
    });
  }
  ticket(node){
    const r=this.pending.get(node);
    return r&&!r.claimed?r.id:undefined;
  }
  exchange(body){
    const r=this.pending.get(body.id);
    check(r&&r.id===body.ticket,'文件请求不存在或已过期',409);
    if(body.step==='take')check(!r.claimed,'此请求已开始传输',409);
    try{
      r.guard();
      if(body.step==='take'){
        r.claimed=true;r.instance=body.instance;
        return {ok:true,task:r.task};
      }
      check(r.claimed&&body.step==='finish'&&body.instance===r.instance,'设备进程已变更，请核对',409);
      const {result:v}=body;
      if(body.failed===true){
        r.finish(Object.assign(Error('执行机拒绝操作，请检查本机授权、文件类型、大小、同名冲突和目录权限'),{status:409}));
        return {ok:true};
      }
      let out;
      if(r.task.op==='list'||r.task.op==='scan'){
        const scan=r.task.op==='scan';
        check(Array.isArray(v?.items)&&v.items.length<=(scan?scanLimits.rows:3000),bad);
        const seen=new Set();
        // Older Workers can return names hidden by current policy. Skip
        // only those entries rather than preventing access to the folder.
        const items=scan?v.items:v.items.filter(f=>!segment(f?.name)||shareName(f.name));
        out={items:items.map(f=>{
          check(shareName(f?.name)&&typeof f.folder==='boolean',bad);
          const path=scan?f.path:r.task.path;
          if(scan)check(pathParts(path)&&r.task.path.every((s,i)=>s===path[i])&&scanMatch(f.name,r.task.query),bad);
          const key=[...path,f.name].join('/');
          check(!seen.has(key),bad);seen.add(key);
          const item={name:f.name,folder:f.folder,...(scan?{path}:{})};
          if(f.folder)return item;
          check(supported(f.name)&&version(f.version)&&Number.isSafeInteger(f.size)&&f.size>0&&f.size<=5242880&&Number.isSafeInteger(f.updated),bad);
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
        check(v?.name===r.task.name&&bytes(v.data),bad);
        out={name:v.name,data:v.data};
      }else{check(v?.created===true,bad);out={created:true};}
      this.p.access.audit(r.user,'drive/device/done',body.id+' · '+r.id);
      r.finish(null,out);
      return {ok:true};
    }catch(e){r.finish(e);throw e;}
  }
}
