import {createHash} from 'node:crypto';
import {check} from './pool.mjs';
import {validRates} from './accounting.mjs';

const names=['input','output','cacheRead','cacheWrite'];
const validModel=model=>typeof model==='string' && validRates(model,{input:0,output:0});
const normalized=rate=>Object.fromEntries(names.filter(k=>Object.hasOwn(rate,k)).map(k=>[k,rate[k]]));
const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pageSize=20;

// Environment values stay read-only. Changes only replace the active rate
// map after the corresponding override and administrator audit have committed.
export class Pricing {
  constructor(pool,accounting,access){
    this.pool=pool;
    this.accounting=accounting;
    this.access=access;
    this.base=new Map(accounting.rates);
    pool.db.exec(`CREATE TABLE IF NOT EXISTS pricing_changes(
      seq INTEGER PRIMARY KEY, model TEXT NOT NULL, action TEXT NOT NULL, actor TEXT NOT NULL,
      at INTEGER NOT NULL, previous TEXT, rate TEXT
    );
    CREATE INDEX IF NOT EXISTS pricing_history ON pricing_changes(model,seq);
    CREATE TABLE IF NOT EXISTS pricing_overrides(
      model TEXT PRIMARY KEY, rate TEXT NOT NULL, seq INTEGER NOT NULL REFERENCES pricing_changes(seq)
    );
    CREATE INDEX IF NOT EXISTS usage_models ON usage_runs(provider,model,recordedAt,cacheRead,cacheWrite) WHERE provider IS NOT NULL;`);
    const stats=`count(*) reports,max(recordedAt) lastAt,max(cacheRead) cacheRead,max(cacheWrite) cacheWrite`;
    this.observed=pool.sql(`SELECT provider||'/'||model model,${stats}
      FROM usage_runs WHERE provider IS NOT NULL AND model IS NOT NULL GROUP BY provider,model`);
    this.byModel=pool.sql(`SELECT ${stats} FROM usage_runs WHERE provider=? AND model=?`);
    this.reload();
  }
  reload(){
    this.overrides=new Map(this.pool.sql('SELECT model,rate FROM pricing_overrides ORDER BY model').all()
      .map(row=>[row.model,JSON.parse(row.rate)]));
    this.accounting.rates=new Map([...this.base,...this.overrides]);
    this.sequence=this.pool.sql('SELECT coalesce(max(seq),0) seq FROM pricing_changes').get().seq;
    this.revision=fingerprint([this.sequence,[...this.base],[...this.overrides]]);
  }
  #admin(user){
    check(user?.role==='admin' && this.access.identity(user.id)?.role==='admin','仅管理员能维护模型单价',403);
  }
  #missing(model,usage){
    const rate=this.accounting.rates.get(model);
    return names.filter(k=>rate?.[k]===undefined && (k==='input'||k==='output'||usage?.[k]>0));
  }
  #info(model){
    return {model,rate:this.accounting.rates.get(model)??null,base:this.base.get(model)??null,
      origin:this.overrides.has(model)?'override':this.base.has(model)?'config':'unknown'};
  }
  list(user,params=new URLSearchParams()){
    this.#admin(user);
    for(const k of params.keys())check(['page','q','model'].includes(k)&&params.getAll(k).length===1,'未知或重复的单价查询条件');
    if(params.has('model')){
      const model=params.get('model');
      check(params.size===1 && validModel(model),'请使用 provider/model 格式的模型标识');
      const history=this.pool.sql(`SELECT seq,at,actor,action,previous,rate FROM pricing_changes
        WHERE model=? ORDER BY seq DESC LIMIT 10`).all(model).map(r=>({...r,previous:JSON.parse(r.previous),rate:JSON.parse(r.rate)}));
      const slash=model.indexOf('/');
      const usage=this.byModel.get(model.slice(0,slash),model.slice(slash+1));
      return {revision:this.revision,...this.#info(model),history,missing:this.#missing(model,usage)};
    }
    const q=params.get('q')??'',page=params.get('page')??'1';
    check(q.length<=301 && !/[\p{Cc}\p{Cf}]/u.test(q) && /^[1-9]\d{0,7}$/.test(page),'请输入有效的页码或模型关键词');
    const term=q.trim().toLowerCase(),observed=new Map();
    for(const row of this.observed.iterate())if(validModel(row.model))observed.set(row.model,row);
    const models=[...new Set([...observed.keys(),...this.accounting.rates.keys()])].filter(m=>m.toLowerCase().includes(term));
    const missing=new Map(models.map(m=>[m,this.#missing(m,observed.get(m))]));
    models.sort((a,b)=>Number(!!missing.get(b).length)-Number(!!missing.get(a).length) ||
      Number(this.accounting.rates.has(a))-Number(this.accounting.rates.has(b)) ||
      (observed.get(b)?.lastAt??0)-(observed.get(a)?.lastAt??0) || (a<b?-1:a>b?1:0));
    const items=models.slice((page-1)*pageSize,page*pageSize).map(model=>({
      ...this.#info(model),missing:missing.get(model),reports:observed.get(model)?.reports??0,lastAt:observed.get(model)?.lastAt??null
    }));
    const unconfigured=models.filter(m=>!this.accounting.rates.has(m)).length;
    const incomplete=models.filter(m=>this.accounting.rates.has(m)&&missing.get(m).length>0).length;
    return {items,page:Number(page),total:models.length,unconfigured,incomplete,
      revision:this.revision};
  }
  change(user,body){
    this.#admin(user);
    const {model,revision,confirm,action,rate}=body??{};
    check(['set','reset'].includes(action) && confirm===true && typeof revision==='string' && validModel(model) &&
      Object.keys(body).every(k=>['model','revision','action','confirm',...(action==='set'?['rate']:[])].includes(k)),
      '请核对模型标识和变更并明确确认');
    if(action==='set')check(validRates(model,rate),'单价需为非负数，输入与输出必填，缓存单价未知时请留空');
    const p=this.pool;
    // This method is the transaction owner. No in-memory state is updated on rollback.
    check(!p.db.isTransaction,'单价变更需要独立事务',409);
    const seq=p.transaction(()=>{
      check(this.sequence===p.sql('SELECT coalesce(max(seq),0) seq FROM pricing_changes').get().seq &&
        this.revision===revision,'当前价格表已变化，请刷新后再核对',409);
      const original=this.accounting.rates.get(model)??null;
      const next=action==='set'?normalized(rate):this.base.get(model)??null;
      if(action==='reset')check(this.overrides.has(model),'该模型没有控制台单价可撤回',409);
      else check(!this.overrides.has(model)||JSON.stringify(next)!==JSON.stringify(original),'相同单价已经保存',409);
      const {seq}=p.sql(`INSERT INTO pricing_changes(model,action,actor,at,previous,rate)
        VALUES(?,?,?,?,?,?) RETURNING seq`).get(model,action,user.id,p.clock(),JSON.stringify(original),JSON.stringify(next));
      if(action==='reset')p.sql('DELETE FROM pricing_overrides WHERE model=?').run(model);
      else p.sql(`INSERT INTO pricing_overrides(model,rate,seq) VALUES(?,?,?)
        ON CONFLICT(model) DO UPDATE SET rate=excluded.rate,seq=excluded.seq`).run(model,JSON.stringify(next),seq);
      this.access.audit(user,action==='set'?'设置模型单价':'撤回模型单价','pricing/'+seq);
      return seq;
    });
    this.reload();
    return {seq,revision:this.revision,...this.#info(model)};
  }
}
