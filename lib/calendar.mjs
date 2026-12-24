import {check} from './pool.mjs';

const day=86_400_000;
const firstDate=Date.parse('0000-01-01T00:00:00Z');
const lastDate=Date.parse('9999-12-31T23:59:59.999Z');
const formatters=new Map();

// Intl accepts both fixed numeric offsets and ambiguous abbreviations on
// some runtimes. Require a named region (including Etc/*) or UTC explicitly.
function zoneInfo(zone) {
  check(typeof zone==='string' && zone.length<=64 &&
    /^(?:UTC|[a-z]+(?:\/[a-z][a-z0-9_+.-]*)+)$/i.test(zone) && !/^SystemV\//i.test(zone),
    '请使用 UTC 或有效的 IANA 时区，例如 Asia/Shanghai');
  const key=zone.toLowerCase();
  let info=formatters.get(key);
  if(info) formatters.delete(key);
  else {
    let formatter;
    try {
      formatter=new Intl.DateTimeFormat('en-US-u-ca-iso8601-nu-latn',{
        timeZone:zone,era:'short',year:'numeric',month:'2-digit',day:'2-digit',
        hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'
      });
    } catch { check(false,'无法识别时区，请使用 UTC 或有效的 IANA 时区'); }
    info={zone:formatter.resolvedOptions().timeZone,formatter};
    if(formatters.size>=64) formatters.delete(formatters.keys().next().value);
  }
  formatters.set(key,info);
  return info;
}

export function normalizeCalendar(input) {
  check(input && typeof input==='object' && !Array.isArray(input) && Object.keys(input).length===3 &&
    ['zone','time','days'].every(k=>Object.hasOwn(input,k)),'日历只允许时区、时间和星期');
  const {zone,time,days}=input;
  check(typeof time==='string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time),'请使用 24 小时制 HH:mm，例如 09:00');
  check(Array.isArray(days) && days.length>=1 && days.length<=7 &&
    [...days].every(d=>Number.isInteger(d) && d>=1 && d<=7) && new Set(days).size===days.length,
    '请选择不重复的星期，周一为 1，周日为 7');
  return {zone:zoneInfo(zone).zone,time,days:[...days].sort((a,b)=>a-b)};
}

// Represent civil fields on a UTC axis for calendar arithmetic, without
// consulting the process time zone. Offset probes always use whole seconds.
function wallTime({zone,formatter},instant) {
  if(zone==='UTC') return instant;
  const p={};
  for(const {type,value} of formatter.formatToParts(instant)) if(type!=='literal') p[type]=value;
  const date=new Date(0);
  date.setUTCFullYear(p.era==='BC'?1-p.year:+p.year,p.month-1,+p.day);
  return date.setUTCHours(+p.hour,+p.minute,+p.second);
}

function localDay(info,ms) {
  // A four-digit local year may fall just outside that year range in UTC.
  check(Number.isSafeInteger(ms) && ms>=firstDate-day && ms<=lastDate+day,'时间戳需为有效的 Unix 毫秒数');
  const start=Math.floor(wallTime(info,ms)/day)*day;
  check(start>=firstDate && start<=lastDate,'当地日期超出可用范围');
  return start;
}

export function localDate(calendar,ms) {
  return new Date(localDay(zoneInfo(calendar?.zone),ms)).toISOString().slice(0,10);
}

export function currentMonth(zone,ms) {
  return localDate({zone},ms).slice(0,7);
}

// The predicate changes once from false to true inside this offset transition.
function transition(lo,hi,changed) {
  while(hi-lo>1) {
    const mid=Math.floor((lo+hi)/2);
    if(changed(mid)) hi=mid;
    else lo=mid;
  }
  return hi;
}

// Return the UTC instants where local month membership changes. Resolve each
// boundary independently: the offsets on either side of a month may differ.
function monthEdges(info,wall) {
  const before=wall-day,after=wall+day;
  const first=wall-(wallTime(info,before)-before);
  const second=wall-(wallTime(info,after)-after);
  if(first===second) return [first];
  if(wallTime(info,first)!==wall) {
    if(wallTime(info,second)===wall) return [second];
    // Midnight is inside a gap. Include the first actual instant of the month.
    return [transition(second,first,ms=>wallTime(info,ms)>=wall)];
  }
  // An ordinary repeated midnight starts the month only once. In a few
  // historical zones the clock crossed back into the preceding month after
  // midnight (St. John's, November 2009). Include both fragments exactly.
  if(first<second && wallTime(info,second)===wall && wallTime(info,second-1)<wall)
    return [first,transition(first,second-1,ms=>wallTime(info,ms)<wall),second];
  return [first];
}

export function monthRange(month,zone) {
  check(typeof month==='string' && /^20\d\d-(?:0[1-9]|1[0-2])$/.test(month),
    '月份应为 2000-01 至 2099-12 之间的 YYYY-MM');
  const info=zoneInfo(zone);
  const [year,number]=month.split('-').map(Number);
  const edges=[...monthEdges(info,Date.UTC(year,number-1,1)),...monthEdges(info,Date.UTC(year,number,1))];
  const range={month,zone:info.zone,from:edges[0],until:edges.at(-1)};
  if(edges.length>2) {
    range.segments=[];
    for(let i=0;i<edges.length;i+=2)range.segments.push({from:edges[i],until:edges[i+1]});
  }
  return range;
}

function firstInstant(info,wall) {
  // Probe on the early side of any IANA offset change, independently of
  // the caller's cursor. During a fold the old offset gives the first hit.
  const before=wall-day;
  const first=wall-(wallTime(info,before)-before);
  const actual=wallTime(info,first);
  if(actual===wall) return first;
  // Try the new offset and round-trip it. A gap (including a skipped
  // date) has no exact hit and must never be shifted to a later time.
  const other=wall-(actual-first);
  return wallTime(info,other)===wall?other:null;
}

export function nextSlots(calendar,afterMs,count=5) {
  check(Number.isInteger(count) && count>=1 && count<=10,'预览次数应为 1 至 10 的整数');
  const {zone,time,days}=normalizeCalendar({zone:calendar?.zone,time:calendar?.time,days:calendar?.days});
  const info=zoneInfo(zone);
  const [hour,minute]=time.split(':').map(Number);
  const start=localDay(info,afterMs)+(hour*60+minute)*60_000;
  const slots=[];
  // Advance by civil dates, never by elapsed 24-hour intervals. Leave two
  // extra weeks for transitions even when only one weekday is selected.
  for(let i=0;i<=(count+2)*7;i++) {
    const wall=start+i*day;
    check(wall<=lastDate,'下次派单日期超出可用范围');
    if(!days.includes(new Date(wall).getUTCDay()||7)) continue;
    const instant=firstInstant(info,wall);
    if(instant===null || instant<=(slots.at(-1)??afterMs)) continue;
    slots.push(instant);
    if(slots.length===count) return slots;
  }
  check(false,'无法计算下次派单时间');
}

export function workMoment(zone,ms){
  const stamp=new Date(wallTime(zoneInfo(zone),ms));
  return {weekday:stamp.getUTCDay()||7,time:stamp.toISOString().slice(11,16)};
}
