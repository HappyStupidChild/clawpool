// No API accepts a program, command line, owner, privilege policy or arbitrary flags.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const pmset='/usr/bin/pmset';
const owner='org.clawpool.power';
const scheduled=new Map([
  ['power.schedule','wakeorpoweron'],['power.shutdown','shutdown'],['power.restart','restart']
]);
const allowed=new Set([...scheduled.keys(),'power.autorestart']);
const minute=60_000;
const wakeTypes=new Set(['wake','poweron','wakeorpoweron','wakepoweron']);
const weekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const pad=n=>String(n).padStart(2,'0');

function capabilities(value) {
  const names=(value??'').split(',').map(x=>x.trim());
  if (!names.length || names.some(x=>x!=='status' && !allowed.has('power.'+x))) return [];
  return [...new Set(names)];
}
function formatTime(at) {
  const d=new Date(at);
  return pad(d.getMonth()+1)+'/'+pad(d.getDate())+'/'+pad(d.getFullYear()%100)+' '+
    pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds());
}
function unambiguous(at) {
  if (new Date(at).getFullYear()>2049) return false;
  return [-120,-90,-60,-30,30,60,90,120].every(delta=>formatTime(at+delta*minute)!==formatTime(at));
}
function parseSchedule(text) {
  // Apple's print_scheduled_report returns without printing when there are no entries.
  // A process failure is caught separately. An empty readback can never confirm a write.
  if (text.trim()==='') return [];
  if (!/Scheduled power events:|No scheduled events\.|Repeating power events:/i.test(text)) return null;
  const events=[];
  let repeating=false;
  for (const line of text.trim().split(/\r?\n/).map(s=>s.trim())) {
    if (!line) continue;
    if (line==='Repeating power events:') { repeating=true; continue; }
    if (line==='Scheduled power events:') { repeating=false; continue; }
    if (repeating) {
      // Apple's print_time_of_day_to_buf uses 0:00AM for midnight.
      const r=/^(\w+) at (\d{1,2}):([0-5]\d)(AM|PM) (.+)$/.exec(line);
      if (!r || +r[2]>12) return null;
      events.push({type:r[1],hour:+r[2]%12+(r[4]==='PM'?12:0),minute:+r[3],days:r[5]});
      continue;
    }
    const m=/^\[\d+\]\s+(\w+) at (\d\d)\/(\d\d)\/(\d{4}|\d\d) (\d\d):(\d\d):(\d\d)(?: by '([^']*)')?/.exec(line);
    // Unknown output for one of our own entries is never evidence of success.
    if (!m) { if (line.startsWith('[') || line.includes(owner)) return null; continue; }
    const at=new Date(m[4].length===2?2000+Number(m[4]):Number(m[4]),Number(m[2])-1,
      Number(m[3]),Number(m[5]),Number(m[6]),Number(m[7])).valueOf();
    events.push({type:m[1]==='wakepoweron'?'wakeorpoweron':m[1],at,ours:m[8]===owner});
  }
  return events;
}
function nearby(event,at,now) {
  if (event.at!==undefined) return event.at>now && Math.abs(event.at-at)<3*minute;
  // Repeating events are minute-aligned. Check both sides of midnight in local time.
  for (let delta=-2;delta<=2;delta++) {
    const d=new Date(at+delta*minute);
    if (d<=now || d.getHours()!==event.hour || d.getMinutes()!==event.minute) continue;
    const day=d.getDay(), weekend=day===0 || day===6;
    if (event.days==='weekdays only') return !weekend;
    if (event.days==='weekends only') return weekend;
    // "Some days" loses its weekday mask in pmset output. Conservatively match any day.
    return !weekdays.includes(event.days) || weekdays[day]===event.days;
  }
  return false;
}
function acSetting(text) {
  let ac=false;
  for (const line of text.split('\n')) {
    if (/^\s*[^:]+ Power:\s*$/i.test(line)) ac=/^\s*AC Power:\s*$/i.test(line);
    const value=/^\s*autorestart\s+([01])\s*$/i.exec(line);
    if (ac && value) return value[1]==='1';
  }
  return null;
}
function vaultSetting(text) {
  const state=/^FileVault is (On|Off)\.?$/i.exec(text.trim());
  return state ? state[1].toLowerCase() : 'unknown';
}

export function createPower({id,mock=false,env=process.env,platform=process.platform,uid=process.getuid?.(),
  runFile=promisify(execFile),clock=Date.now}={}) {
  const configured=platform==='darwin' && !mock && uid>0 && env.WORKER_MANAGED==='1' &&
    /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id??'') ? capabilities(env.WORKER_POWER) : [];
  const operations=configured.filter(x=>x!=='status').map(x=>'power.'+x);
  // pmset interprets the argument in the Mac's local timezone, independently of Node's TZ.
  const localTime=()=>env.TZ===undefined;
  async function execute(path,args) {
    const child=runFile(path,args,{
      shell:false,cwd:'/',timeout:8000,maxBuffer:256*1024,
      env:{LC_ALL:'C',LANG:'C',PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}
    });
    child.child?.stdin?.end();
    return (await child).stdout;
  }
  const change=args=>execute('/usr/bin/sudo',['-n','-k','--',pmset,...args]);
  const schedule=()=>execute(pmset,['-g','sched']).then(parseSchedule).catch(()=>null);
  const ac=()=>execute(pmset,['-g','custom']).then(acSetting).catch(()=>null);
  const vault=()=>execute('/usr/bin/fdesetup',['status']).then(vaultSetting).catch(()=>'unknown');
  async function inspect() {
    const [autoRestart,fileVault,events]=configured.length?await Promise.all([ac(),vault(),schedule()]):[null,'unknown',null];
    // With a TZ override, never clear the maintenance lock based on an inferred event time.
    const future=(events??[]).filter(e=>e.ours && (!localTime() || e.at>clock())).sort((a,b)=>a.at-b.at);
    const pending=future.find(e=>e.type==='shutdown'||e.type==='restart');
    const wake=localTime() && future.find(e=>e.type==='wakeorpoweron');
    return {autoRestart,fileVault,operations:operations.filter(kind=>!scheduled.has(kind)||localTime()),
      nextStart:wake?.at??null,
      pendingPower:pending?'power.'+pending.type:null};
  }
  const fail=message=>({ok:false,message});
  const submitted='请求已交给系统，请核实实际结果';
  let inProgress=false;
  async function run({kind,args={},expiresAt}={}) {
    if (!operations.includes(kind)) return fail('执行机未授权此电源操作');
    if (inProgress) return fail('本机已有电源请求正在提交');
    const fresh=()=>{
      const now=clock();
      return expiresAt===undefined || (Number.isSafeInteger(expiresAt) && now<=expiresAt && expiresAt<=now+30_000);
    };
    const expired='电源指令已过期或时钟不同步，未提交请求';
    const timezone='请移除 Worker 的 TZ 环境变量并重启 Worker，使用 Mac 系统时区';
    if (!fresh()) return fail(expired);
    if (scheduled.has(kind) && !localTime()) return fail(timezone);
    const expected=kind==='power.autorestart'?['enabled']:kind==='power.schedule'?['at']:[];
    if (!args || typeof args!=='object' || Array.isArray(args) || Object.keys(args).length!==expected.length ||
        !expected.every(k=>Object.hasOwn(args,k))) return fail('电源操作参数无效');
    inProgress=true;
    try {
      if (kind==='power.autorestart') {
        if (typeof args.enabled!=='boolean') return fail('需指定是否开启停电后自动恢复');
        const original=await ac();
        if (!fresh()) return fail(expired);
        if (original===null) return fail('无法识别此机型的交流电断电恢复设置，请在本机核实');
        if (original===args.enabled) return {ok:true,message:'本机已有目标设置，未修改'};
        await change(['-c','autorestart',args.enabled?'1':'0']);
        return await ac()===args.enabled?{ok:true,message:submitted+'。已读回断电恢复设置'}:
          fail('系统接受了设置请求，但读回值未确认，请在本机核实');
      }
      const events=await schedule();
      if (!fresh()) return fail(expired);
      if (!events) return fail('无法读取系统电源计划，未提交请求');
      const type=scheduled.get(kind), now=clock();
      const wake=kind==='power.schedule';
      const at=wake?args.at:Math.ceil((now+2*minute)/minute)*minute;
      if (!Number.isSafeInteger(at) || at%minute || at<now+5*minute && wake ||
          at>now+30*86400_000 || !unambiguous(at)) return fail('请选择 5 分钟至 30 天内、避开夏令时重复时段的整分钟');
      if (wake && events.some(e=>e.ours && e.type===type && e.at===at))
        return {ok:true,message:'相同开机计划已存在，未重复提交'};
      if (events.some(e=>e.ours && e.at>now && (e.type!=='wakeorpoweron' || wake)))
        return fail('已有相关电源计划，请先在本机核实');
      // A normal macOS wake does not conflict with a planned wake or power-on.
      if (events.some(e=>!(wake && wakeTypes.has(e.type)) && nearby(e,at,now)))
        return fail('计划与其他电源事件相邻，未提交请求');
      if (!localTime()) return fail(timezone);
      if (!fresh()) return fail(expired);
      await change(['schedule',type,formatTime(at),owner]);
      const after=await schedule();
      if (!after?.some(e=>e.ours && e.type===type && e.at===at))
        return fail('电源请求可能已提交，系统计划未核实，请在本机检查，勿重复操作');
      return {ok:true,message:submitted+(wake?'。已读回一次性唤醒或开机计划':
        '。约 2 至 3 分钟后尝试执行，控制台无法撤销')};
    } catch {
      return fail('未确认系统接受请求，请先核查本机权限和电源计划，勿重复操作');
    } finally { inProgress=false; }
  }
  return {inspect,run};
}

// Emit reviewable policy text only. The host administrator decides whether to install it.
export function powerPolicy(user,host,requested) {
  const kinds=capabilities(requested);
  if (!/^[a-z][a-z0-9_-]{0,30}$/.test(user??'') || ['root','all','nobody'].includes(user) ||
      !/^[a-z][a-z0-9-]{0,62}$/.test(host??'') || host==='all' || !kinds.length || kinds.includes('status'))
    throw Error('请提供本机普通用户短名、短主机名和明确的电源操作列表');
  const prefix=user+' '+host+'=(root) NOPASSWD: NOSETENV: '+pmset+' ';
  const date='(0[1-9]|1[0-2])/(0[1-9]|[12][0-9]|3[01])/[0-9][0-9] ([01][0-9]|2[0-3]):[0-5][0-9]:00';
  return kinds.flatMap(action=>action==='autorestart'?
    [prefix+'-c autorestart 1',prefix+'-c autorestart 0']:
    [prefix+'^schedule '+scheduled.get('power.'+action)+' '+date+' org[.]clawpool[.]power$']).join('\n');
}
