// Poll the scheduler from inside its container. The token never leaves pool.
// No general command, URL, path, Caddy option or container name comes from HTTP.
import {execFileSync} from 'node:child_process';
import {existsSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const hostAgent=`
import {readFileSync} from 'node:fs';
const op=process.argv[1];
if(!['claim','finish'].includes(op)||!process.env.ADMIN_TOKEN)process.exit(1);
const response=await fetch('http://127.0.0.1:4310/api/certificate-actions/'+op,{
  method:'POST',signal:AbortSignal.timeout(3500),redirect:'error',
  headers:{authorization:'Bearer '+process.env.ADMIN_TOKEN,'content-type':'application/json'},
  body:readFileSync(0,'utf8')
});
if(!response.ok)process.exit(1);
process.stdout.write(JSON.stringify(await response.json()));
`;

function callPool(operation,body){
  const home=homedir();
  const socket=[join(home,'.docker/run/docker.sock'),'/var/run/docker.sock']
    .find(p=>statSync(p,{throwIfNoEntry:false})?.isSocket());
  const cli=['/Applications/Docker.app/Contents/Resources/bin/docker','/usr/local/bin/docker',
    '/opt/homebrew/bin/docker','/usr/bin/docker'].find(existsSync);
  if(!socket||!cli)throw Error('Docker unavailable');
  const result=execFileSync(cli,['--host','unix://'+socket,'exec','-i','clawpool-pool-1',
    'node','--input-type=module','-e',hostAgent,'--',operation],{
    input:JSON.stringify(body),stdio:['pipe','pipe','pipe'],encoding:'utf8',
    timeout:6000,killSignal:'SIGKILL',maxBuffer:8192,
    env:{HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C'}
  });
  return JSON.parse(result);
}

const validId=id=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
const actions={pause:'pause',enable:'resume',renew:'renew'};
const hour=3600000;
function matches(task,report,now){
  const m=report?.certificateMonitor;
  if(!m||typeof task.action!=='string'||!Object.hasOwn(actions,task.action)||
    !Number.isSafeInteger(task.expiresAt)||task.expiresAt<=now||task.expiresAt>now+125000||
    !Number.isSafeInteger(task.checkedAt)||task.checkedAt>report.checkedAt||
    !Number.isSafeInteger(report.checkedAt)||now-report.checkedAt>=180000||report.checkedAt>now+5000||
    !['auto','paused'].includes(m.mode)||!m.scopeKey||m.scopeKey!==task.scopeKey||
    (m.leaf?.from??null)!==task.leafFrom||(m.leaf?.until??null)!==task.leafUntil)return false;
  if(task.action==='pause')return m.mode==='auto'&&m.trusted&&m.leaf?.until-now>=2*hour&&m.root?.until-now>=2*hour;
  if(task.action==='enable')return m.mode==='paused';
  return (m.trusted||m.reason==='expired')&&m.root?.until>now;
}

function verified(action,before,after){
  if(!after||after.scopeKey!==before.scopeKey||!after.trusted)return false;
  if(action==='pause')return after.mode==='paused'&&after.pausedUntil>0&&before.leaf?.from===after.leaf?.from;
  if(after.mode!=='auto')return false;
  if(action==='enable')return true;
  return after.leaf?.from>(before.leaf?.from??0)&&after.leaf.until>(before.leaf?.until??0);
}

// One claim per minute. On any ambiguous outcome do not repeat the operation.
// A later heartbeat can show the actual mode even if the result was lost.
export async function processCertificateAction(report,{control,refresh,api=callPool,now=Date.now}){
  const before=report.certificateMonitor;
  if(!before?.scopeKey||!['auto','paused'].includes(before.mode))return;
  if(before.mode==='paused'&&(!before.pausedUntil||before.pausedUntil<=now()||before.leaf?.until-now()<=hour)){
    await control('resume');
    return refresh();
  }
  const {task}=await api('claim',{});
  if(!task||!validId(task.id))return;
  let result='changed';
  if(matches(task,report,now())){
    try{
      const change=await control(actions[task.action]);
      const after=(await refresh()).certificateMonitor;
      result=change.ok&&verified(task.action,before,after)?'ok':
        ['unavailable','unsupported'].includes(change.code)?'unavailable':'failed';
    }catch{
      result='failed';
    }
  }
  return api('finish',{id:task.id,result});
}
