import { ResultOutbox } from './outbox.mjs';

// The live attempt owns the first upload. Recovery owns only durable records
// without a live sender, and starts only after an authenticated heartbeat.
export class ReturnQueue {
  #store;
  #active = new Set();
  #busy;
  #storageError = false;
  #incompatible = false;
  #rejected = false;
  #recovering = false;
  #next = 0;
  #last = {pending:0, oldestAt:null, expired:0};

  constructor({directory,id,origin,token,log,signal,post}) {
    this.log = message => log('[' + id + '] ' + message);
    this.signal = signal;
    this.post = post;
    try {
      this.#store = new ResultOutbox({directory,id,origin,token});
      this.report();
    } catch { this.#fault(); }
  }
  #fault() {
    if (!this.#storageError) this.log('本地回传队列不可用，暂停接单。请保留原文件并核对存储、权限和密钥，再重启执行机');
    this.#storageError = true;
  }
  get blocked() {
    return this.#storageError || this.#incompatible || this.#rejected || this.#recovering || !!this.#busy;
  }
  report() {
    if (!this.#storageError) {
      try {
        const stats = this.#store.stats();
        if (stats.expired > this.#last.expired) this.log('本机有超过 24 小时的未确认结果已清理，请核对执行记录');
        this.#last = stats;
        this.#recovering = stats.pending > this.#active.size;
        if (!this.#recovering) this.#rejected = false;
      } catch { this.#fault(); }
    }
    return {...this.#last,blocked:this.blocked,fault:this.#storageError||this.#incompatible||this.#rejected};
  }
  save(body) {
    try {
      const key = this.#store.put(body);
      this.#active.add(key);
      return key;
    } catch { this.#fault(); }
  }
  release(key,confirmed) {
    if (!key) return;
    this.#active.delete(key);
    if (confirmed) {
      try { this.#store.remove(key); } catch { this.#fault(); }
    } else this.#recovering = true;
  }
  connected(protocol) {
    if (protocol !== 1) {
      if (!this.#incompatible) this.log('调度器不支持结果补传，请先升级控制端。此节点暂停接单');
      this.#incompatible = true;
      return;
    }
    this.#incompatible = false;
    if (this.signal.aborted || this.#storageError || this.#busy || !this.#recovering || Date.now()<this.#next) return;
    this.#busy = this.#drain().catch(()=>this.#fault()).finally(()=>{ this.#busy = undefined; });
  }
  async #drain() {
    // Decode at most one upload batch at a time. A backlog of files could
    // otherwise keep hundreds of MiB of serialized results in memory.
    const seen = new Set(this.#active);
    let failed = false, refused = false;
    while (!this.signal.aborted) {
      const group = this.#store.page(4,seen);
      if (!group.length) break;
      for (const {key} of group) seen.add(key);
      let stopBatch = false;
      await Promise.all(group.map(async entry=>{
        if (this.#storageError || this.#active.has(entry.key)) return;
        const age=Date.now()-entry.at;
        if (age<0 || age>=86400_000) return;
        try {
          await this.post('finish',{...entry.body,durable:true});
        } catch (err) {
          failed = true;
          // Data conflicts can be specific to a single attempt. Loss of
          // transport, rate limits or a rejected identity affect the whole Mac.
          if (![400,409].includes(err.status)) stopBatch = true;
          if ([400,401,403,409].includes(err.status)) refused = true;
          return;
        }
        try { this.#store.remove(entry.key); } catch { this.#fault(); }
      }));
      // A transport outage shouldn't fan out to the rest of the local queue.
      if (stopBatch || this.#storageError) break;
    }
    if (refused && !this.#rejected) this.log('补传未获确认，已暂停接单。请核查控制端版本、节点身份和执行记录');
    this.#rejected = refused;
    this.#next = failed ? Date.now()+(refused?60000:5000) : 0;
    this.report();
  }
  async close() {
    await this.#busy;
    try { this.#store?.close(); } catch { this.#fault(); }
  }
}
