import {isReleaseVersion} from './protocol.mjs';

// Stable wire codes are independent of the translated message in the existing
// JSON error response. No identifiers, remote error text or tokens in headers.
const reasons={
  instance_busy:[409,'重复运行的 Worker'],
  device_duplicate:[409,'同一台设备不可重复注册'],
  fingerprint_changed:[409,'设备指纹已变化，请重新注册新 ID'],
  protocol_old:[409,'不允许降级到旧版协议'],
  agent_mismatch:[400,'授权 Agent 与执行机清单不一致'],
  receipt_mismatch:[409,'管理操作不匹配'],
  mock_mismatch:[403,'演示节点与真实节点不能混用']
};
class HeartbeatError extends Error {
  constructor(code,retryAt,deviceMatch){
    const [status,message]=reasons[code];
    super(message);
    Object.assign(this,{status,code,retryAt,deviceMatch});
  }
}
export function rejectHeartbeat(code,retryAt=null,deviceMatch=false){
  throw new HeartbeatError(code,retryAt,deviceMatch);
}

const retentionMs=30*60_000;

// One episode per authenticated registration, local to this controller process.
// Never let an old, still-running Worker "recover" a different instance.
// An instance ID is used only as a bounded, private correlation key.
export class WorkerConnections {
  #recent=new Map();
  forget(id){ this.#recent.delete(id); }
  #get(id,now){
    const event=this.#recent.get(id);
    if(!event)return;
    const row=event.row;
    if(now < (row.recoveredAt??row.lastAt) || now-row.lastAt>=retentionMs){
      this.forget(id);
      return;
    }
    return event;
  }
  // Called only after authentication, and after the transaction has rolled back.
  rejected({id,workerVersion},instance,error,now,res){
    const reason=error instanceof HeartbeatError;
    if(!reason && error.status!==400)return;
    const {code,retryAt}=reason?error:{code:'invalid_report',retryAt:null};
    res.setHeader('X-ClawPool-Heartbeat',code);
    // A matching fingerprint is a diagnostic hint only. Never echo either identifier.
    if(code==='instance_busy' && error.deviceMatch===true)
      res.setHeader('X-ClawPool-Device-Match','1');
    if(retryAt!==null && retryAt>now && retryAt-now<=21_000)
      res.setHeader('Retry-After',String(Math.ceil((retryAt-now)/1000)));
    const previous=this.#get(id,now);
    const prior=previous?.row;
    // A lone retry minutes later is a new observation, not evidence of a
    // continuous conflict. Missing or invalid instance IDs cannot be matched.
    const continuing=instance && prior && prior.recoveredAt===null && now-prior.lastAt<=30_000 &&
      previous.instance===instance && prior.code===code;
    const row={id,code,firstAt:continuing?prior.firstAt:now,lastAt:now,count:continuing?prior.count+1:1,
      recoveredAt:null,retryAt,version:isReleaseVersion(workerVersion)?workerVersion:null};
    this.#recent.set(id,{instance,row});
  }
  accepted(id,instance,now){
    const event=this.#get(id,now);
    if(instance && event?.instance===instance && event.row.recoveredAt===null)
      event.row.recoveredAt=now;
  }
  expire(now){
    for(const id of this.#recent.keys())this.#get(id,now);
  }
  snapshot(enabled,now){
    const rows=[];
    for(const id of this.#recent.keys()){
      if(!enabled.has(id)){this.forget(id);continue;}
      const event=this.#get(id,now);
      if(event)rows.push({...event.row});
    }
    return rows.sort((a,b)=>b.lastAt-a.lastAt || a.id.localeCompare(b.id));
  }
}
