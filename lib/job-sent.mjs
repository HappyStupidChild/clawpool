import {check,validId} from './pool.mjs';
import {containsSensitiveText} from './templates.mjs';

const pageSize=20;
const periods={'24h':1,'7d':7,'30d':30};
const statuses=['queued','running','review','succeeded','failed','cancelled'];

function cleanText(value,max,message){
  check(typeof value==='string'&&value.length<=max&&value.isWellFormed()&&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value),message);
  check(!containsSensitiveText(value),'请移除账号、邮箱或凭据信息');
  return value.trim();
}

export function jobTitle(value=''){
  return cleanText(value,40,'个人标题限 40 个字符，请使用单行文字');
}

// A user grant is necessary, but scheduled runs and trials also have one.
// Include older manual submissions even without a request key or job_inputs.
// Never project a prompt, a result, routing internals or another user's title.
const from=' FROM grants g JOIN jobs j ON j.id=g.job';
const titles=' LEFT JOIN job_titles t ON t.job=j.id AND t.owner=g.owner';
const manual=` WHERE g.owner=? AND g.department IS ?
  AND j.status IN ('${statuses.join("','")}')
  AND NOT EXISTS(SELECT 1 FROM schedule_runs WHERE jobId=j.id)
  AND NOT EXISTS(SELECT 1 FROM trial_items WHERE jobId=j.id)
  AND NOT EXISTS(SELECT 1 FROM workflow_jobs WHERE jobId=j.id)
  AND NOT EXISTS(SELECT 1 FROM market_jobs WHERE jobId=j.id)
      AND NOT EXISTS(SELECT 1 FROM studio_jobs WHERE jobId=j.id)
  AND NOT EXISTS(SELECT 1 FROM app_jobs WHERE job=j.id)`;

export function sentJobs(pool,user,{page=1,status='',period='',anchor='',q='',...extra}){
  const employee=user?.role==='employee';
  check((employee?!!user.department:['admin','operator'].includes(user?.role))&&validId(user.id)&&pool.access.active(user.id),
    '当前账号无权查看个人派单',403);
  check(!Object.keys(extra).length&&Number.isSafeInteger(page)&&page>=1&&page<=1_000_000&&
    (status===''||statuses.includes(status))&&typeof period==='string'&&(!period||Object.hasOwn(periods,period))&&
    (anchor===''||validId(anchor)),'请核对个人派单筛选条件和页码');
  q=cleanText(q,64,'查找内容最多 64 个字符，请使用单行文字');
  const now=pool.clock();
  const args=['user:'+user.id,employee?user.department:null];
  // Anchor by insertion order even if a later submission has the same date
  // or the controller clock moved backwards. Status and availability stay live.
  const point=pool.sql('SELECT j.id,j.rowid seq'+from+manual+
    (anchor?' AND j.id=?':' ORDER BY j.rowid DESC LIMIT 1')).get(...args,...(anchor?[anchor]:[]));
  check(!anchor||point,'个人派单分页位置已失效，请刷新列表',409);
  const counts={all:0,queued:0,running:0,review:0,succeeded:0,failed:0,cancelled:0};
  const items=[];
  if(point){
    let filter=manual+' AND j.rowid<=?';
    args.push(point.seq);
    if(period){
      filter+=' AND j.createdAt>=?';
      args.push(now-periods[period]*86400000);
    }
    if(q){
      filter+=' AND (instr(lower(j.id),lower(?)) OR instr(lower(j.agent),lower(?)) OR instr(lower(t.title),lower(?)))';
      args.push(q,q,q);
    }
    for(const row of pool.sql('SELECT j.status,count(*) n'+from+(q?titles:'')+filter+' GROUP BY j.status').iterate(...args)){
      counts[row.status]=row.n;
      counts.all+=row.n;
    }
    const offset=(page-1)*pageSize;
    if(offset<counts[status||'all']){
      if(status){filter+=' AND j.status=?';args.push(status);}
      const rows=pool.sql(`SELECT j.id,j.agent,coalesce(t.title,'') title,j.status,j.createdAt,j.updatedAt,
        j.attempts,j.maxAttempts,EXISTS(SELECT 1 FROM routing WHERE job=j.id) byRole,
        (SELECT warning FROM result_warnings WHERE job=j.id) outputWarning,
        EXISTS(SELECT 1 FROM resolutions WHERE job=j.id) resolved`+from+titles+filter+
        ' ORDER BY j.createdAt DESC,j.rowid DESC LIMIT ? OFFSET ?');
      for(const {outputWarning,...row} of rows.iterate(...args,pageSize,offset)){
        items.push({...row,byRole:!!row.byRole,resolved:!!row.resolved,...(outputWarning?{outputWarning}:{})});
      }
    }
  }
  return {now,page,pageSize,total:counts[status||'all'],counts,anchor:point?.id??'',items};
}
