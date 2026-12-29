import {check} from './pool.mjs';
import {transferExtensions} from './worker-share.mjs';

const MiB=2**20;
export const chunkBytes=4*MiB;
const defaults=Object.freeze({maxBytes:10*2**30,storageBytes:10*2**30,attachmentBytes:5*MiB,
  concurrency:2,uploadKiB:0,downloadKiB:0,extensions:transferExtensions.slice(0,12)});
export function transferPolicy(p){
  const r=p.resourcePolicy?.read('transfer');
  const current=r?.revision?r.values:defaults;
  return {...current,extensions:[...current.extensions],revision:r?.revision||0,chunkBytes};
}

export function policyReport(p){
  return {...transferPolicy(p),availableExtensions:transferExtensions,defaults};
}

export function changeTransferPolicy(p,u,d){
  check(!p.demo&&u.role==='admin','仅正式管理员可设置文件传输策略',403);
  const range=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
  const v=d?.values;
  check(v&&Object.keys(v).length===Object.keys(defaults).length&&
    [v.maxBytes,v.storageBytes].every(n=>range(n,MiB,2**40)&&n%MiB===0)&&
    range(v.attachmentBytes,MiB,5*MiB)&&v.attachmentBytes%MiB===0&&range(v.concurrency,1,6)&&
    [v.uploadKiB,v.downloadKiB].every(n=>n===0||range(n,64,1048576))&&
    Array.isArray(v.extensions)&&range(v.extensions.length,1,transferExtensions.length)&&
    v.extensions.every(e=>transferExtensions.includes(e))&&new Set(v.extensions).size===v.extensions.length,
    '请核对大小、并发、限速及允许的文件类型');
  const values=Object.fromEntries(Object.keys(defaults).map(k=>[k,v[k]]));
  values.extensions=transferExtensions.filter(e=>v.extensions.includes(e));
  p.ensureIntake();
  return p.transaction(()=>{
    const current=transferPolicy(p);
    check(current.revision===d.revision,'策略已被其他管理员修改，请重新载入',409);
    p.sql(`INSERT INTO resource_policy VALUES(?,?,?,?,?)
      ON CONFLICT(section) DO UPDATE SET revision=excluded.revision,actor=excluded.actor,
      updatedAt=excluded.updatedAt,settings=excluded.settings`)
      .run('transfer',d.revision+1,u.id,p.clock(),JSON.stringify(values));
    p.access.audit(u,'drive/transfer-policy',JSON.stringify({revision:d.revision+1,...values}));
    return policyReport(p);
  });
}

// Pace the two directions independently across tabs. One block may start
// immediately. Count actual decoded bytes and never hold an unbounded queue.
export class TransferGate{
  #next={uploadKiB:0,downloadKiB:0};
  #sleepers={uploadKiB:new Set(),downloadKiB:new Set()};
  #active=0;
  #revision=-1;
  async run(d,policy,res,guard,work){
    const direction=d.op==='chunkRead'?'downloadKiB':d.op==='chunkWrite'?'uploadKiB':null;
    if(!direction)return work();
    check(Number.isSafeInteger(d.size)&&Number.isSafeInteger(d.offset)&&d.offset>=0&&
      d.offset<d.size&&d.offset%chunkBytes===0,'文件分块参数无效');
    check(this.#active<12,'并发传输已满，请稍后继续',429);
    const rate=policy[direction]*1024;
    guard();
    this.#active++;
    const waiting=this.#sleepers[direction];
    const wake=()=>{for(const done of waiting)done();};
    let until;
    try{
      if(this.#revision!==policy.revision){
        this.#revision=policy.revision;
        this.#next={uploadKiB:0,downloadKiB:0};
        for(const group of Object.values(this.#sleepers))for(const done of group)done();
      }
      if(rate){
        // A waiting request owns no bandwidth. Re-check the clock after
        // wakeup so cancellations and failures never leave holes in the queue.
        const deadline=performance.now()+400000;
        while(this.#next[direction]>performance.now()){
          const due=this.#next[direction];
          check(due<=deadline,'限速队列已满，请稍后继续',429);
          await new Promise(resolve=>{
            const done=()=>{waiting.delete(done);clearTimeout(timer);res.off('close',done);resolve();};
            const timer=setTimeout(done,Math.max(1,due-performance.now()));
            waiting.add(done);
            res.once('close',done);
          });
          guard();
          check(!res.destroyed&&this.#revision===policy.revision,'请求或传输策略已变化，请重试',409);
        }
        until=performance.now()+Math.min(chunkBytes,d.size-d.offset)*1000/rate;
        this.#next[direction]=until;
      }
      return await work();
    }catch(err){
      if(until!==undefined&&this.#next[direction]===until){
        this.#next[direction]=0;
        wake();
      }
      throw err;
    }finally{this.#active--;}
  }
}
