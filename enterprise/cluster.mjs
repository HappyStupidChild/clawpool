import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {configuration,connect,acquire,persist,report} from './postgres.mjs';
import {check} from '../lib/pool.mjs';
import {Pages,materialize} from './pages.mjs';

export class CommitQueue{
  constructor(client,meta,pages,fatal){
    this.client=client;
    this.meta=meta;
    this.pages=pages;
    this.fatal=fatal;
    this.failed=false;
    this.waiting=[];
    this.pending=false;
    this.lastReport=0;
    this.views={members:[],history:[]};
  }
  busy(){
    const db=this.pages.db;
    if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='rehearsals'").get()&&
      db.prepare("SELECT 1 FROM rehearsals WHERE stage='running'").get())return true;
    return !!db.prepare(`SELECT 1 WHERE EXISTS(SELECT 1 FROM jobs WHERE status IN ('running','queued'))
      OR EXISTS(SELECT 1 FROM operations WHERE status IN ('queued','running'))
      OR EXISTS(SELECT 1 FROM workflows WHERE status='running')
      OR EXISTS(SELECT 1 FROM update_plans WHERE state IN ('applying','observing'))`).get();
  }
  handoff(pool,user,body){
    const {target,epoch,confirm}=body;
    check(!this.transfer&&!this.failed&&epoch===this.meta.epoch,'主节点已变化，请刷新后核对',409);
    check(target&&target===confirm&&target!==this.meta.owner&&Date.now()-this.lastReport<7500&&
      this.views.members.some(m=>m.recent&&m.node===target),'请输入近期在线的备用节点名称确认',409);
    check(!this.busy(),'请先排空任务、工作流、运维和恢复演练',409);
    pool.ensureIntake();
    pool.transaction(()=>pool.access.audit(user,'主备切换申请',this.meta.owner+' → '+target+' · '+epoch));
    this.transfer={target,actor:user.id};
    return {requested:target,epoch};
  }
  info(){
    const {cluster,owner,epoch,revision,committed_at,activated_at,pages,bytes}=this.meta;
    return {cluster,owner,epoch,revision,committed:committed_at,activated:activated_at,
      busy:this.busy(),size:pages*bytes,latency:this.latency,...this.views};
  }
  async start(){
    await this.commit();
    this.timer=setInterval(()=>{if(!this.pending&&!this.waiting.length)this.commit().catch(()=>{});},1500);
  }
  commit(){
    if(this.failed||this.retiring)return Promise.reject(Error('共享数据库不可用'));
    return new Promise((resolve,reject)=>{
      this.waiting.push({resolve,reject});
      if(!this.pending&&this.waiting.length===1)this.wakeup=setTimeout(()=>void this.flush(),5);
    });
  }
  async flush(){
    if(this.failed||this.pending)return;
    this.pending=true;
    const tickets=this.waiting.splice(0);
    const clock=Date.now(),start=performance.now();
    try{
      const image=this.pages.capture(),handoff=this.transfer;
      await persist(this.client,this.meta,image,handoff);
      if(clock-this.lastReport>=3000){
        const {cluster,owner}=this.meta;
        await this.client.query('UPDATE cp_ha_member SET seen=clock_timestamp() WHERE cluster=$1 AND node=$2',[cluster,owner]);
        this.views=await report(this.client,cluster);
        this.lastReport=clock;
      }
      this.latency=Math.round(performance.now()-start);
      // A suspended host must not publish old decisions when it wakes up.
      if(this.failed||this.latency>6000||Math.abs(Date.now()-clock)>6000)throw Error('提交确认超时');
      if(handoff){
        this.retiring=true;
        for(const t of this.waiting.splice(0))t.reject(Error('主节点正在切换'));
        clearInterval(this.timer);
        setTimeout(()=>process.exit(75),200);
      }
      this.lastCommitted=clock;
      for(const t of tickets)t.resolve();
    }catch(e){
      this.failed=true;
      for(const t of [...tickets,...this.waiting.splice(0)])t.reject(e);
      this.fatal(e);
    }finally{
      this.pending=false;
      if(!this.failed&&this.waiting.length)this.wakeup=setTimeout(()=>void this.flush(),5);
    }
  }
  async stop(){
    clearInterval(this.timer);
    await this.commit();
  }
}

// Election and write fencing share a dedicated PostgreSQL backend. The server
// binds only after checking every page and publishing startup migrations.
export async function joinCluster(){
  const cfg=configuration();
  const base=process.env.CLAWPOOL_HA_DIR;
  if(!base)throw Error('请指定独立的 CLAWPOOL_HA_DIR 工作目录');
  mkdirSync(base,{mode:0o700,recursive:true});
  const fatal=e=>{
    console.error('共享状态连接或提交中断，停止本节点并等待重新选主',e?.code||e?.name||'error');
    process.exit(75);
  };
  let client,dir;
  try{
    client=await connect(cfg,fatal);
    let waiting=false;
    const meta=await acquire(client,cfg,()=>{
      if(!waiting)console.log('等待主节点任期结束',cfg.cluster,cfg.node);
      waiting=true;
    });
    dir=mkdtempSync(join(base,'term-'));
    const file=join(dir,'pool.db');
    const hashes=await materialize(client,meta,file);
    console.log('已取得主节点任期',cfg.node,meta.epoch,'恢复提交',meta.revision);
    let queue;
    return {
      file,
      async start(pool){
        queue=pool.ha=new CommitQueue(client,meta,new Pages(file,pool.db,hashes),fatal);
        await queue.start();
      },
      async stop(){if(queue)await queue.stop();},
      async close(){
        await client.end();
        rmSync(dir,{recursive:true,force:true});
      }
    };
  }catch(e){
    await client?.end().catch(()=>{});
    if(dir)rmSync(dir,{recursive:true,force:true});
    fatal(e);
  }
}
