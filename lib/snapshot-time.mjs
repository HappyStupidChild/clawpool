import {normalizeCalendar,nextSlots} from './calendar.mjs';
import {check} from './pool.mjs';

const fields=['revision','enabled','mode','minutes','at','timeZone'];
const daily=s=>({zone:s.timeZone,time:s.at,days:[1,2,3,4,5,6,7]});

// Validate inactive fields too, so switching modes never activates an
// unvalidated time zone, local minute or interval from an older revision.
export function validSnapshotSchedule(value){
  try{
    if(!value||typeof value!=='object'||Array.isArray(value))return false;
    const proto=Object.getPrototypeOf(value);
    if((proto!==Object.prototype&&proto!==null)||Reflect.ownKeys(value).length!==fields.length||
      !fields.every(key=>Object.hasOwn(value,key)&&Object.hasOwn(Object.getOwnPropertyDescriptor(value,key),'value')))return false;
    if(!Number.isSafeInteger(value.revision)||value.revision<0||typeof value.enabled!=='boolean'||
      !['interval','daily'].includes(value.mode)||!Number.isInteger(value.minutes)||value.minutes<1||value.minutes>10080)
      return false;
    normalizeCalendar(daily(value));
    return true;
  }catch{return false}
}

export function nextSnapshotAt(schedule,now){
  check(validSnapshotSchedule(schedule),'请核对快照计划、时间与时区');
  if(!schedule.enabled)return null;
  check(Number.isSafeInteger(now)&&Number.isFinite(new Date(now).getTime()),'快照计划需要有效的 Unix 毫秒时间戳');
  // Use the same civil-time rules as scheduled jobs. A gap skips one local
  // occurrence, and a fold contributes only its first instant.
  if(schedule.mode==='daily')return nextSlots(daily(schedule),now,1)[0];
  const next=now+schedule.minutes*60000;
  check(Number.isFinite(new Date(next).getTime()),'下次快照时间超出可用范围');
  return next;
}
