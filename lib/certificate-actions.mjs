// The controller records intent only. No host paths, commands, credentials or
// Docker API are accepted here. A local agent checks the target again at use.
import {randomUUID} from 'node:crypto';
import {isIPv4} from 'node:net';
import {localReport} from './local-status.mjs';
import {check} from './pool.mjs';

const minute=60000,hour=60*minute;
const results=['ok','failed','changed','unavailable','timeout'];
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const only=(body,...keys)=>Object.keys(body).length===keys.length&&keys.every(k=>Object.hasOwn(body,k));
const active=row=>row?.status==='queued'||row?.status==='running';
const local=ip=>['127.0.0.1','::ffff:127.0.0.1','::1'].includes(ip);

export function directCertificateAgent(req){
  return local(req.socket.remoteAddress)&&local(req.socket.localAddress)&&!req.socket.encrypted&&
    /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host??'')&&
    !Object.keys(req.headers).some(h=>h==='forwarded'||h==='x-real-ip'||h.startsWith('x-forwarded-')||h==='origin');
}

function privateIngress(url){
  const u=URL.parse(url??'');
  if(!u||u.protocol!=='https:'||u.port!=='9443'||!isIPv4(u.hostname))return false;
  const [a,b]=u.hostname.split('.').map(Number);
  return a===10||a===172&&b>=16&&b<=31||a===192&&b===168;
}

function publicRecord(row){
  if(!row)return null;
  const {id,action,status,checkedAt,createdAt,expiresAt,claimedAt,finishedAt,result,pausedUntil}=row;
  return {id,action,status,checkedAt,createdAt,expiresAt,claimedAt,finishedAt,result,pausedUntil};
}

// A new collection during the polling interval is expected. Recheck the
// specific CA/address, mode and leaf rather than pinning a report timestamp.
function eligible(m,action,now){
  if(!m?.scopeKey||!['auto','paused'].includes(m.mode)||!m.root||m.root.from>now||m.root.until<=now)return false;
  const paused=m.mode==='paused';
  if(paused?(!Number.isSafeInteger(m.pausedUntil)||m.pausedUntil<=0):m.pausedUntil!==null)return false;
  if(action==='renew')return m.trusted||m.reason==='expired';
  if(action==='enable')return paused;
  return action==='pause'&&!paused&&m.trusted&&m.leaf.until-now>=2*hour&&m.root.until-now>=2*hour;
}

export class CertificateActions {
  constructor(pool,file,workerUrl){
    this.p=pool;
    this.file=file;
    this.enabled=!pool.demo&&!!file&&privateIngress(workerUrl);
    if(!this.enabled)return;
    pool.db.exec(`CREATE TABLE IF NOT EXISTS certificate_actions (
      id TEXT PRIMARY KEY,actor TEXT NOT NULL,action TEXT NOT NULL CHECK(action IN ('pause','enable','renew')),
      checkedAt INTEGER NOT NULL UNIQUE, createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL,
      claimedAt INTEGER,finishedAt INTEGER,pausedUntil INTEGER,result TEXT,
      status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','failed','expired')),
      scopeKey TEXT NOT NULL,leafFrom INTEGER,leafUntil INTEGER,mode TEXT NOT NULL,restoreMark INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS certificate_single_flight ON certificate_actions((1))
      WHERE status IN ('queued','running');
    CREATE INDEX IF NOT EXISTS certificate_frequency ON certificate_actions(action,createdAt);`);
  }

  // A snapshot can capture a command before its result. Do not authorize it a
  // second time upon restoration, even when both clocks are still in-window.
  restoreMark(){
    return this.p.sql("SELECT coalesce(max(rowid),0) mark FROM events WHERE kind='灾备恢复'").get().mark;
  }
  audit(actor,action,id){
    // The ordinary events stream is also visible to operators. Restrict this
    // trail to the administrator-only audit ledger.
    this.p.sql('INSERT INTO audits(at,actor,action,target) VALUES(?,?,?,?)')
      .run(this.p.clock(),actor,'certificate-actions/'+action,id);
  }
  settle(row,status,result,now){
    this.p.sql('UPDATE certificate_actions SET status=?,result=?,finishedAt=? WHERE id=?')
      .run(status,result,now,row.id);
    this.audit('admin',row.action+'/'+result,row.id);
    return {...row,status,result,finishedAt:now};
  }
  latest(now){
    const row=this.p.sql('SELECT * FROM certificate_actions ORDER BY rowid DESC LIMIT 1').get();
    if(!active(row))return row;
    if(row.expiresAt<=now||row.createdAt>now||this.restoreMark()!==row.restoreMark)
      return this.settle(row,'expired','expired',now);
    return row;
  }
  current(){
    if(!this.enabled)return null;
    return this.p.transaction(()=>publicRecord(this.latest(this.p.clock())));
  }
  cooldowns(){
    if(!this.enabled)return null;
    const next=(action,ms)=>{
      const last=this.p.sql('SELECT max(createdAt) at FROM certificate_actions WHERE action=?').get(action).at;
      return last===null?null:last+ms;
    };
    return {renew:next('renew',5*minute),pause:next('pause',minute)};
  }
  request(user,body){
    const {action,checkedAt}=body;
    check(only(body,'action','checkedAt')&&['pause','enable','renew'].includes(action)&&
      Number.isSafeInteger(checkedAt)&&checkedAt>0,'请指定证书操作和对应报告时间');
    const p=this.p,now=p.clock();
    return p.transaction(()=>{
      const report=localReport(this.file,now,true),m=report.certificateMonitor;
      check(!report.stale&&report.checkedAt===checkedAt,'体检报告已更新或过期，请刷新后重新确认',409);
      check(eligible(m,action,now),'当前证书状态不允许此操作，请核对受管入口、自动续签状态和证书剩余时间',409);
      const last=this.latest(now);
      check(!active(last),'已有证书操作正在处理，请等待结果',409);
      // The bridge publishes the new observation before sending its receipt.
      check(!last||checkedAt>last.checkedAt&&checkedAt>=(last.claimedAt??last.createdAt),
        '请等待此操作的新体检报告',409);
      if(action!=='enable'){
        const delay=action==='renew'?5*minute:minute;
        check(!p.sql('SELECT 1 FROM certificate_actions WHERE action=? AND createdAt>? LIMIT 1').get(action,now-delay),
          action==='renew'?'手动续签间隔至少 5 分钟':'暂停操作间隔至少 1 分钟',429);
      }
      const id=randomUUID();
      p.sql(`INSERT INTO certificate_actions(id,actor,action,status,checkedAt,createdAt,expiresAt,
        scopeKey,leafFrom,leafUntil,mode,restoreMark) VALUES(?,?,?,'queued',?,?,?,?,?,?,?,?)`)
        .run(id,user.id,action,checkedAt,now,now+2*minute,m.scopeKey,m.leaf?.from??null,m.leaf?.until??null,m.mode,this.restoreMark());
      this.audit(user.id,action+'/queued',id);
      return publicRecord(this.latest(now));
    });
  }
  claim(body){
    check(only(body),'领取证书操作仅接受空对象');
    const p=this.p,now=p.clock();
    return p.transaction(()=>{
      const row=this.latest(now);
      if(row?.status!=='queued')return {task:null};
      const {id,action,checkedAt,scopeKey,leafFrom,leafUntil,mode}=row;
      const report=localReport(this.file,now,true),m=report.certificateMonitor;
      if(report.stale||report.checkedAt<checkedAt||!eligible(m,action,now)||m.mode!==mode||
        m.scopeKey!==scopeKey||(m.leaf?.from??null)!==leafFrom||(m.leaf?.until??null)!==leafUntil||
        p.access.identity(row.actor)?.role!=='admin'){
        this.settle(row,'failed','changed',now);
        return {task:null};
      }
      const expiresAt=now+2*minute,pausedUntil=action==='pause'?now+hour:null;
      p.sql("UPDATE certificate_actions SET status='running',claimedAt=?,expiresAt=?,pausedUntil=? WHERE id=?")
        .run(now,expiresAt,pausedUntil,id);
      this.audit('admin',action+'/running',id);
      return {task:{id,action,checkedAt,expiresAt,pausedUntil,scopeKey,leafFrom,leafUntil}};
    });
  }
  finish(body){
    const {id,result}=body;
    check(only(body,'id','result')&&typeof id==='string'&&uuid.test(id)&&results.includes(result),
      '请核对证书操作编号和结果');
    const now=this.p.clock();
    return this.p.transaction(()=>{
      const row=this.latest(now);
      check(row?.status==='running'&&row.id===id,'证书操作未领取、已完成或已过期',409);
      this.settle(row,result==='ok'?'succeeded':'failed',result,now);
      return {ok:true};
    });
  }
}
