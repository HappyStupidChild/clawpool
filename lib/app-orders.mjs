import {check,validId} from './pool.mjs';
import {effectiveAppStatus} from './approvals.mjs';

const pageSize=20;
const periods={'24h':86400000,'7d':604800000,'30d':2592000000};
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const credential=/cp_[a-z0-9_-]{43}|tk_[a-z0-9_-]{29}|^(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]{16,}/i;
// Existing application request IDs follow the receipt contract. Apply stricter
// paste checks only to new queries, so a valid older ID cannot block a page.
const identifier=id=>validId(id)&&!/cp_[A-Za-z0-9_-]{43}/.test(id);
const instant=ms=>Number.isSafeInteger(ms)&&ms>=0&&ms<=8640000000000000;
const filters={
  pending:"status='pending'",
  active:"status IN ('queued','running')",
  attention:"status IN ('failed','review') OR (status='cancelled' AND resolved) OR warning<>''",
  done:"status='succeeded'",
  cancelled:"status='cancelled'"
};
const buckets=Object.entries(filters).map(([key,condition])=>
  'count(*) FILTER (WHERE '+condition+') AS '+key).join(', ');
const decisionJoin='LEFT JOIN app_decisions d ON d.job=x.job AND d.appId=x.appId';
const damaged='应用记录不完整，请核对原申请及审批记录';

// No action can be inferred from a job's eventual status. In particular a
// cancellation may follow an approval, expiry, revocation or manual review.
export function appOrders(pool,actor,body){
  check(body&&typeof body==='object'&&!Array.isArray(body),'请提供应用查询条件');
  const {page=1,appId='',capability='',requestId='',decisionId='',actor:by='',mine=false,
    filter='',action='',period='',...extra}=body;
  check(!Object.keys(extra).length&&Number.isSafeInteger(page)&&page>0&&page<=1000000&&
    [appId,capability,requestId,by].every(id=>id===''||validId(id)&&!credential.test(id))&&
    typeof decisionId==='string'&&(!decisionId||uuid.test(decisionId))&&typeof mine==='boolean'&&
    typeof filter==='string'&&(!filter||Object.hasOwn(filters,filter))&&
    typeof period==='string'&&(!period||Object.hasOwn(periods,period))&&['','approve','reject','none'].includes(action),
    '请检查应用筛选条件和页码，请勿包含凭据');
  const now=pool.clock(),clauses=[],args=[];
  for(const [field,value] of [['x.appId',appId],['x.capability',capability],['x.requestId',requestId],
    ['d.decisionId',decisionId],['d.actor',by]]){
    if(value){clauses.push(field+'=?');args.push(value);}
  }
  if(mine){clauses.push('d.actor=?');args.push(actor);}
  if(action==='none')clauses.push('d.job IS NULL');
  else if(action){clauses.push('d.action=?');args.push(action);}
  if(period){clauses.push('j.createdAt BETWEEN ? AND :now');args.push(now-periods[period]);}

  // One SQLite snapshot covers counts, pagination and decision details. Keep
  // the intermediate rows narrow and load IDs and actors only for this page.
  // The original decision ID column uses NOCASE. All other IDs are binary.
  const rows=pool.sql(`WITH scoped AS MATERIALIZED (
      SELECT j.rowid seq,j.createdAt,${effectiveAppStatus} status,
        CASE WHEN j.status='cancelled' THEN EXISTS(SELECT 1 FROM resolutions WHERE job=x.job) ELSE 0 END resolved,
        coalesce(CASE WHEN j.status='succeeded' THEN (SELECT warning FROM result_warnings WHERE job=x.job) END,'') warning
      FROM app_jobs x JOIN jobs j ON j.id=x.job JOIN apps a ON a.id=x.appId
      ${decisionId||by||mine||action?decisionJoin:''}
      ${clauses.length?'WHERE '+clauses.join(' AND '):''}
    ), totals AS (
      SELECT count(*) n,${buckets} FROM scoped
    ), visible AS (
      SELECT * FROM scoped ${filter?'WHERE '+filters[filter]:''}
      ORDER BY createdAt DESC,seq DESC LIMIT ? OFFSET ?
    )
    SELECT t.*,v.seq,j.id,x.appId,x.capability,x.requestId,v.status,v.createdAt,j.updatedAt,v.resolved,v.warning,
      d.actor,d.action,d.at,d.decisionId
    FROM totals t LEFT JOIN visible v ON true LEFT JOIN jobs j ON j.rowid=v.seq
      LEFT JOIN app_jobs x ON x.job=j.id ${decisionJoin}
    ORDER BY v.createdAt DESC,v.seq DESC`).all({now},...args,pageSize,(page-1)*pageSize);
  const {n,pending,active,attention,done,cancelled}=rows[0];
  const counts={all:n,pending,active,attention,done,cancelled},items=[];
  for(const {seq,id,appId,capability,requestId,status,createdAt,updatedAt,resolved,warning,actor,action,at,decisionId} of rows){
    if(seq===null)break;
    check([id,appId,capability,requestId].every(identifier)&&instant(createdAt)&&instant(updatedAt)&&
      ['pending','queued','running','succeeded','failed','review','cancelled'].includes(status)&&
      ['','empty','invalid','truncated','omitted'].includes(warning)&&
      (action===null||['approve','reject'].includes(action)&&identifier(actor)&&instant(at)&&
        (decisionId===null||uuid.test(decisionId))),damaged,409);
    items.push({id,appId,capability,requestId,status,createdAt,updatedAt,needsReview:status==='review'||!!resolved,
      outputWarning:warning,decision:action===null?null:{action,actor,at,decisionId}});
  }
  return {now,page,pageSize,total:counts[filter||'all'],counts,items};
}
