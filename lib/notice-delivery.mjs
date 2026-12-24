import {createHash,randomBytes} from 'node:crypto';

export const interval=60_000, maxAge=15*60_000;
export const token=()=>randomBytes(32).toString('hex');
export const version=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
export const exact=(body,keys)=>body&&typeof body==='object'&&!Array.isArray(body)&&
  Object.keys(body).length===keys.length&&keys.every(key=>Object.hasOwn(body,key));
const concurrency=16;

// A channel owns its own delivery slots and cooldowns. A slow provider for
// one group must not delay dispatch, approvals or another channel's timer.
export class NoticeDelivery {
  #pool;
  #transport;
  #salt=token();
  #active=new Map();
  #closed=false;
  #table;

  constructor(pool,transport,table){
    if(!['follow_notices','approval_notices','expiry_notices','outage_notices','message_notices'].includes(table))throw Error('Unknown notice channel');
    this.#table=table;
    this.#pool=pool;
    this.#transport=pool.demo?null:transport;
  }
  get closed(){return this.#closed;}
  binding(owner){
    const value=this.#transport?.binding(owner);
    return version(value)?value:null;
  }
  revision(owner,binding){
    return createHash('sha256').update(this.#salt+owner+binding).digest('hex');
  }

  reconcile(eligible){
    const p=this.#pool;
    p.transaction(()=>{
      const entries=p.sql(`SELECT owner,binding FROM ${this.#table} WHERE owner>? ORDER BY owner LIMIT 256`);
      const forget=p.sql(`DELETE FROM ${this.#table} WHERE owner=?`);
      let cursor='';
      // A later change back to an old topic must not restore consent.
      for(;;){
        const rows=entries.all(cursor);
        for(const row of rows)if(this.binding(row.owner)!==row.binding||
          !eligible(p.access.identity(row.owner)))forget.run(row.owner);
        if(rows.length<256)break;
        cursor=rows.at(-1).owner;
      }
      // The provider may already have accepted a request during shutdown.
      p.sql(`UPDATE ${this.#table} SET lastStatus='unknown',attempt=NULL WHERE lastStatus='sending'`).run();
    });
  }
  async #send(owner,reserve){
    if(this.#closed||this.#active.has(owner)||this.#active.size>=concurrency)return;
    // Selection and reservation are synchronous. Check consent, timing
    // and eligibility again inside reserve before consuming any event.
    const p=this.#pool,item=reserve(owner,p.clock());
    if(!item)return;
    const controller=new AbortController();
    this.#active.set(owner,controller);
    let status='unknown';
    try{
      if(p.ha){
        await p.ha.commit();
        if(this.#closed||controller.signal.aborted)return;
      }
      const result=await this.#transport.publish(owner,item.kind,controller.signal);
      if(result==='accepted'||result==='rejected')status=result;
    }catch{
      // Never log or persist provider errors, which may contain credentials.
    }finally{
      this.#active.delete(owner);
    }
    if(this.#closed)return;
    p.sql(`UPDATE ${this.#table} SET lastStatus=?,lastAt=?,attempt=NULL WHERE owner=? AND attempt=?`)
      .run(status,p.clock(),owner,item.attempt);
  }
  async tick(due,reserve){
    if(this.#closed||!this.#transport||this.#active.size>=concurrency||this.#pool.db.isTransaction)return;
    const owners=due(this.#pool.clock(),concurrency);
    await Promise.all(owners.map(({owner})=>this.#send(owner,reserve)));
  }
  close(){
    this.#closed=true;
    for(const controller of this.#active.values())controller.abort();
    this.#active.clear();
  }
}
