import {check,validId} from './pool.mjs';
import {deadline,isOperationKind} from './operation-history.mjs';
import {containsSensitiveText} from './templates.mjs';

const pageSize=10;
const filters=['','active','attention','pending','done'];
const damaged='运维批次记录不完整，请核对各设备的运维记录';
const credential=/cp_[a-z0-9_-]{43}|tk_[a-z0-9_-]{29}|\bbearer\s+\S/i;
const safeId=id=>validId(id)&&!credential.test(id);
const safeSearch=value=>!credential.test(value)&&!containsSensitiveText(value);

// Filter a whole batch, never a subset of its members. The node and text
// searches may match different Macs. Operations with no recorded batch are
// still available in normal history and must not be grouped by timestamp.
export function operationBatches(pool,actor,body){
  check(body&&typeof body==='object'&&!Array.isArray(body),'请提供批次查询条件');
  const {page=1,q='',node='',batchId='',mine=false,filter='',...extra}=body;
  check(!Object.keys(extra).length&&Number.isSafeInteger(page)&&page>0&&page<=1_000_000&&
    [node,batchId].every(id=>id===''||validId(id)&&safeSearch(id))&&typeof mine==='boolean'&&filters.includes(filter),
    '请检查运维批次筛选条件和页码');
  check(typeof q==='string'&&q.isWellFormed()&&q.length<=120&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(q)&&
    safeSearch(q),'搜索词限 120 个字符，请移除凭据和控制字符');
  const args=[],scope=[],match=[];
  if(mine){scope.push('b.actor=?');args.push(actor);}
  if(batchId){scope.push('b.batchId=?');args.push(batchId);}
  if(node){match.push('max(o.node=?)');args.push(node);}
  const term=q.trim();
  if(term){
    const fields=['b.batchId','b.actor','m.operation','o.node'];
    match.push('max('+fields.map(field=>'instr(lower('+field+'),lower(?))>0').join(' OR ')+')');
    args.push(...fields.map(()=>term));
  }

  // One statement keeps totals, page selection and current member states
  // consistent. Only the ten selected batches are expanded into member rows.
  // An incomplete batch must never appear fully successful.
  const now=pool.clock();
  const rows=pool.sql(`WITH grouped AS MATERIALIZED (
      SELECT b.rowid seq,b.batchId,b.actor,o.kind,o.createdAt,max(o.updatedAt) updatedAt,
        max(o.status IN ('pending','queued','running')) active,
        max(o.status IN ('review','failed','rejected','cancelled')) attention,
        max(o.status='pending') pending,min(o.status='done') done,
        count(*) NOT BETWEEN 1 AND 50 OR count(DISTINCT o.node)<>count(*)
          OR b.initialStatus NOT IN ('pending','queued')
          OR (b.memberCount IS NOT NULL AND b.memberCount<>count(*))
          OR min(m.ordinal)<>0 OR max(m.ordinal)<>count(*)-1 OR max(typeof(m.ordinal)<>'integer')
          OR min(o.kind)<>max(o.kind) OR min(o.createdAt)<>max(o.createdAt)
          OR max(typeof(o.createdAt)<>'integer' OR o.createdAt NOT BETWEEN 0 AND 8640000000000000
            OR typeof(o.updatedAt)<>'integer' OR o.updatedAt NOT BETWEEN 0 AND 8640000000000000
            OR o.actor<>b.actor OR o.status NOT IN
            ('pending','queued','running','review','done','failed','rejected','cancelled')) broken
      FROM operation_batches b LEFT JOIN operation_members m ON m.batchId=b.batchId
        LEFT JOIN operations o ON o.id=m.operation
      ${scope.length?'WHERE '+scope.join(' AND '):''}
      GROUP BY b.rowid ${match.length?'HAVING '+match.join(' AND '):''}
    ), visible AS (
      SELECT * FROM grouped ${filter?'WHERE '+filter:''}
      ORDER BY createdAt DESC,seq DESC LIMIT ? OFFSET ?
    ), totals AS (
      SELECT count(*) n,total(active) active,total(attention) attention,
        total(pending) pending,total(done) done,max(broken) broken FROM grouped
    )
    SELECT t.*,v.seq,v.batchId,v.actor,v.kind,v.createdAt,v.updatedAt,
      o.id,o.node,o.status,o.updatedAt memberTime
    FROM totals t LEFT JOIN visible v ON t.broken=0
      LEFT JOIN operation_members m ON m.batchId=v.batchId LEFT JOIN operations o ON o.id=m.operation
    ORDER BY v.createdAt DESC,v.seq DESC,m.ordinal`).all(...args,pageSize,(page-1)*pageSize);
  const {n,active,attention,pending,done,broken}=rows[0];
  check(!broken,damaged,409);
  const counts={all:n,active,attention,pending,done},items=[];
  for(const {seq,batchId,actor,kind,createdAt,updatedAt,id,node,status,memberTime} of rows){
    if(seq===null)break;
    check([batchId,actor,id,node].every(safeId)&&isOperationKind(kind),damaged,409);
    if(items.at(-1)?.batchId!==batchId)items.push({batchId,actor,kind,createdAt,updatedAt,members:[]});
    const deadlineAt=deadline({kind,status,updatedAt:memberTime});
    check(deadlineAt===null||deadlineAt<=8.64e15,damaged,409);
    items.at(-1).members.push({id,node,status,updatedAt:memberTime,deadlineAt});
  }
  return {now,page,pageSize,total:counts[filter||'all'],counts,items};
}
