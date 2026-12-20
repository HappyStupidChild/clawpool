import {check,validId} from './pool.mjs';
import {visibleOutages} from './outage-notices.mjs';

const size=10;

// History is a projection of the same bounded window as the staff summary.
// Never advance an incident, mark a message read or contact a device on GET.
export function outageHistory(pool,id,params){
  check(validId(id)&&pool.enabled.has(id),'未找到已登记设备',404);
  check(params.size===0||(params.size===1&&params.has('before')),'未知或重复的中断记录参数');
  const before=params.get('before');
  check(before===null||(/^[1-9]\d{0,15}$/.test(before)&&Number.isSafeInteger(Number(before))),
    '中断记录分页位置无效');
  const now=pool.clock(),rows=visibleOutages(pool,now,id);
  const start=before===null?0:rows.findIndex(row=>row.seq===Number(before))+1;
  check(before===null||start>0,'中断记录已变化，请从最新记录重新查看',409);
  const events=rows.slice(start,start+size).map(({seq,lastSeen,detectedAt,recoveredAt})=>
    ({seq,lastSeen,detectedAt,recoveredAt}));
  return {id,now,total:rows.length,events,nextBefore:start+size<rows.length?events.at(-1).seq:null};
}
