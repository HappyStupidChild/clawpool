import {createHash} from 'node:crypto';
import {check,validId} from './pool.mjs';

const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const fields=['description','nodes','agent','byRole','tag','skill','desktop','approval','timeoutSec'];
const limits=({dailyLimit,maxActive})=>({dailyLimit,maxActive});
const sameNodes=(a,b)=>a.length===b.length && a.every(id=>b.includes(id));
const compare=(a,b)=>a.id<b.id?-1:a.id>b.id?1:0;
const normalize=items=>items.map(c=>({...c,nodes:[...c.nodes].sort()})).sort(compare);

function diff(current,next){
  const original=new Map(current.map(c=>[c.id,c]));
  const proposed=new Map(next.map(c=>[c.id,c]));
  const changes=[];
  for(const [id,before] of original){
    const after=proposed.get(id);
    if(!after){
      changes.push({id,kind:'remove',fields:[],before,after:null});
      continue;
    }
    const changed=fields.filter(k=>k==='nodes'?!sameNodes(before.nodes,after.nodes):before[k]!==after[k]);
    if(changed.length)changes.push({id,kind:'update',fields:changed,before,after});
  }
  for(const [id,after] of proposed)if(!original.has(id))changes.push({id,kind:'add',fields:[],before:null,after});
  return changes;
}

const conflict='授权、额度或相关任务已变化，请刷新应用并重新预览';
const pageSize=20;

export class ApplicationGrants {
  constructor(apps){
    this.apps=apps;
    const p=this.p=apps.p;
    // An old application starts at revision zero. Retries can look up an
    // exact change without storing drafts, credentials or job contents.
    p.db.exec(`CREATE TABLE IF NOT EXISTS app_grant_changes (
      appId TEXT NOT NULL,revision INTEGER NOT NULL,changeId TEXT NOT NULL,actor TEXT NOT NULL,
      at INTEGER NOT NULL,summary TEXT NOT NULL,PRIMARY KEY(appId,revision),UNIQUE(appId,changeId)
    ) WITHOUT ROWID;`);
    this.latest=p.sql('SELECT coalesce(max(revision),0) revision FROM app_grant_changes WHERE appId=?');
    this.lookup=p.sql('SELECT revision,changeId,actor,at,summary FROM app_grant_changes WHERE appId=? AND changeId=?');
  }

  history(user,id,params){
    check(user?.role==='admin','仅管理员可查看应用授权记录',403);
    check(validId(id)&&this.p.sql('SELECT 1 FROM apps WHERE id=? COLLATE BINARY').get(id),'未找到应用',404);
    const raw=params.get('page')??'1',page=Number(raw),changeId=params.get('changeId');
    check(params.size<=1 && [...params.keys()].every(k=>['page','changeId'].includes(k)) &&
      /^[1-9]\d{0,8}$/.test(raw) && (changeId===null||uuid(changeId)),'请指定有效页码或单个变更编号');
    const {revision}=this.latest.get(id);
    const rows=changeId?this.lookup.all(id,changeId):
      this.p.sql(`SELECT revision,changeId,actor,at,summary FROM app_grant_changes
        WHERE appId=? ORDER BY revision DESC LIMIT ? OFFSET ?`).all(id,pageSize,(page-1)*pageSize);
    const items=rows.map(({summary,...row})=>({...row,...JSON.parse(summary)}));
    return {id,revision,total:changeId?items.length:revision,page,items};
  }

  change(user,id,body,apply){
    check(user?.role==='admin','仅管理员可修改应用授权',403);
    const names=['revision','dailyLimit','maxActive','capabilities'];
    if(apply)names.push('confirmation','confirmId','confirm','changeId');
    check(validId(id)&&names.length===Object.keys(body).length&&names.every(k=>Object.hasOwn(body,k))&&
      Number.isSafeInteger(body.revision)&&body.revision>=0,'请提交完整授权、额度和版本');
    if(apply)check(body.confirm===true && body.confirmId===id && uuid(body.changeId)&&
      typeof body.confirmation==='string' && /^[a-f0-9]{64}$/.test(body.confirmation),
      '请核对变更编号、影响和完整应用 ID 后确认');
    const p=this.p;
    return p.transaction(()=>{
      const now=p.clock();
      const app=p.sql(`SELECT id,capabilities,dailyLimit,maxActive,secret,expiresAt,revokedAt,tokenVersion,settingsVersion,submissionsPaused
        FROM apps WHERE id=? COLLATE BINARY`).get(id);
      check(app,'未找到应用',404);
      check(app.secret && app.revokedAt===null && app.expiresAt>now,'应用已过期或撤销，请先核对应用状态',409);
      const {revision}=this.latest.get(id);
      check(body.revision===revision,conflict,409);
      const previous=JSON.parse(app.capabilities);
      const next=this.apps.validateGrant(body,previous);
      const changes=diff(previous,next);
      const proposed=limits(body);
      const usage=this.apps.limits(app,now);
      const quotasChanged=proposed.dailyLimit!==app.dailyLimit || proposed.maxActive!==app.maxActive;
      const changed=changes.filter(c=>c.before).map(c=>c.id);
      const impact={pending:0,queued:0,running:0};
      const affected=changed.length?this.apps.outstandingJobs(id,now).filter(row=>changed.includes(row.capability)):[];
      for(const row of affected)impact[row.status]++;
      // Include the credential generation, even when rotated twice with the
      // same expiry. Only the comparison digest ever leaves the controller.
      const confirmation=quotasChanged||changes.length?createHash('sha256').update(app.secret)
        .update(JSON.stringify([id,user.id,revision,app.expiresAt,app.settingsVersion,limits(app),proposed,normalize(next),
          quotasChanged?usage:null,affected])).digest('hex'):null;
      if(!apply)return {id,revision,now,confirmation,limits:usage,proposed,changes,impact,
        settingsVersion:app.settingsVersion,tokenVersion:app.tokenVersion,
        ...(app.submissionsPaused?{submissionsPaused:true}:{})};
      check(confirmation && confirmation===body.confirmation,conflict,409);
      check(!this.lookup.get(id,body.changeId),'变更编号已使用，请先查阅变更记录',409);
      this.apps.expireWaiting(now,id);
      // Never reroute a request that was submitted under another contract.
      // Existing running leases, other capabilities and all receipts survive.
      if(impact.pending||impact.queued){
        const cancelled=p.sql(`UPDATE jobs SET status='cancelled',updatedAt=?,output='应用授权已变更，未执行'
          WHERE status IN ('pending','queued') AND id IN
          (SELECT job FROM app_jobs WHERE appId=? AND capability IN (SELECT value FROM json_each(?)))`)
          .run(now,id,JSON.stringify(changed));
        check(cancelled.changes===impact.pending+impact.queued,conflict,409);
      }
      const saved=p.sql(`UPDATE apps SET dailyLimit=?,maxActive=?,capabilities=?,catalogReadAt=NULL WHERE id=? COLLATE BINARY
        AND revokedAt IS NULL AND secret IS NOT NULL AND expiresAt>?`)
        .run(proposed.dailyLimit,proposed.maxActive,JSON.stringify(next),id,p.clock());
      check(saved.changes===1,conflict,409);
      const summary={limits:limits(app),proposed,impact,changes:changes.map(({id,kind,fields})=>({id,kind,fields}))};
      p.sql(`INSERT INTO app_grant_changes(appId,revision,changeId,actor,at,summary) VALUES(?,?,?,?,?,?)`)
        .run(id,revision+1,body.changeId,user.id,now,JSON.stringify(summary));
      this.apps.access.audit(user,'修改应用授权',id);
      return {id,revision:revision+1,changeId:body.changeId,impact};
    });
  }
}
