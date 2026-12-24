import {createHmac} from 'node:crypto';
import {canRead,canWrite,validAction,validInventory,topics} from './remote-contract.mjs';
import {marketCommand} from './skill-worker.mjs';
import {macInventory} from './remote-mac.mjs';
import {clawInventory} from './remote-claw.mjs';
import {ensure} from './remote-config.mjs';

// Rebuild local candidates on every write. The selector only has meaning for
// this device, exact enrollment, permission revision, resource and input state.
export async function remoteCommand(command,context){
  const {kind,id,args:d}=command;
  if(d?.topic==='market')return marketCommand(command,context);
  let changed=false;
  try{
    ensure(validAction(d)&&kind===(d.op==='scan'?'remote.scan':'remote.apply'));
    const {topic,op,query}=d;
    const guard=()=>{
      context.checkCurrent();
      const grant=context.grant();
      ensure(grant?.protocol===1&&grant.revision===d.revision&&d.fingerprint===context.fingerprint&&canRead(grant.scopes,topic));
      if(op!=='scan')ensure(canWrite(grant.scopes,topic,op));
      return grant;
    };
    const {scopes}=guard();
    const rows=[],actions=new Map();
    const c={...context,topic,query,value:d.value,
      add(key,title,detail,state='',operations={}){
        const ref=createHmac('sha256',context.env.WORKER_TOKEN)
          .update(JSON.stringify([context.id,d.fingerprint,d.revision,topic,query,key])).digest('hex');
        const ops=Object.keys(operations).filter(a=>canWrite(scopes,topic,a));
        ensure(!actions.has(ref));
        actions.set(ref,operations);
        rows.push({ref,title,detail,state,ops});
      },
      mutate(){guard();changed=true;},
      backup(current){
        guard();ensure(context.readLocal(current.path).equals(current.bytes));
        return context.save(current);
      }
    };
    const note=await (topics[topic][1]==='mac'?macInventory(c):clawInventory(c));
    const inventory={rows,note,...(c.text===undefined?{}:{text:c.text})};
    ensure(validInventory(topic,inventory));guard();
    if(op==='scan')return {id,ok:true,message:'已读取'+topics[topic][0]+' · '+rows.length+' 项',inventory};
    ensure(rows.some(r=>r.ref===d.ref&&r.ops.includes(op)));
    const message=await actions.get(d.ref)[op]();
    ensure(changed);
    return {id,ok:true,message};
  }catch{
    const hint={startup:'请核对 Mac 上的自动化权限和登录项。',workspace:'请核对对应智能体的本机共享授权、文件是否存在、权限、内容和大小。',
      updates:'请核对软件更新服务和 Mac 管理员授权。',sessions:'请核对 CLI 的会话清单与归档支持。',config:'只支持可直接读取的 JSON 主配置与对应备份。'};
    return {id,ok:false,...(changed?{uncertain:true}:{}),message:changed?'已发出本机操作，结果未核实。请先核查，勿重复提交。':
      '本机未执行变更。'+(hint[d?.topic]||'请核对授权、设备和 CLI 版本，再重新读取清单。')};
  }
}
