import {check,validId} from './pool.mjs';

const pageSize=20;

// Quick search is intentionally separate from the job history query. Search
// only IDs visible to this caller, without even reading prompts or outputs.
export function lookupJobs(pool,user,{q,mode='job',page=1,...other}){
  check(['admin','operator','employee'].includes(user?.role),'当前角色不能查找历史任务',403);
  check(!Object.keys(other).length && ['job','request'].includes(mode) &&
    Number.isSafeInteger(page) && page>=1 && page<=1_000_000,'请核对查找方式和页码');
  const request=mode==='request',personal=user.role==='employee';
  check(!request||user.role==='admin','仅管理员可按应用请求号查找',403);
  check(typeof q==='string' && q.length<=64 && !/[\x00-\x1f\x7f]/.test(q),'请输入有效的查找内容，最多 64 位');
  q=q.trim();
  check(request?validId(q):/^[a-zA-Z0-9_-]+$/.test(q),
    request?'请填写完整的应用请求号':'请填写任务、智能体或岗位 ID，可用字母、数字、短横线和下划线');

  // Scope first. In particular, matching an ID can't change the count or
  // rank of somebody else's jobs on any employee page.
  const source=request?'FROM app_jobs a JOIN jobs j ON j.id=a.job WHERE a.requestId=?':
    (personal?'FROM grants g JOIN jobs j ON j.id=g.job WHERE g.owner=? AND ':'FROM jobs j WHERE ')+
    "(j.id LIKE ? ESCAPE '!' OR j.agent LIKE ? ESCAPE '!')";
  // LIKE folds ASCII only, which is the entire ID alphabet. The allowlist
  // excludes '%' and the escape character. Preserve a literal underscore.
  const pattern='%'+q.replaceAll('_','!_')+'%';
  const args=request?[q]:[...(personal?['user:'+user.id]:[]),pattern,pattern];
  const {n:total,exact}=request?pool.sql('SELECT count(*) n '+source).get(...args):
    pool.sql('SELECT count(*) n, max(j.id=? COLLATE NOCASE) exact '+source).get(q,...args);
  const offset=(page-1)*pageSize;
  const items=[];
  if(offset<total){
    const extra=request?',a.appId,a.capability':'';
    // For ordinary fragments let SQLite stream in creation order. Sorting
    // the whole history by a computed rank is only needed on an exact ID hit.
    const rank=exact?'(j.id=? COLLATE NOCASE) DESC,':'';
    // Same creation timestamp is common for multi-agent batches. Keep ties
    // stable by insertion order.
    const rows=pool.sql(`SELECT j.id,j.agent,j.status,j.createdAt${extra},
      EXISTS(SELECT 1 FROM routing WHERE job=j.id) byRole
      ${source} ORDER BY ${rank}j.createdAt DESC,j.rowid DESC LIMIT ? OFFSET ?`);
    for(const row of rows.iterate(...args,...(exact?[q]:[]),pageSize,offset))
      items.push({...row,byRole:!!row.byRole});
  }
  return {now:pool.clock(),demo:pool.demo,mode,page,pageSize,total,items};
}
