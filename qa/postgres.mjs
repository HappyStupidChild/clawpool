// Dedicated throwaway PostgreSQL. Never use an operator's DSN, DB_PATH, identities or ports.
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync,chmodSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {randomBytes,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

const root=join(import.meta.dirname,'..'),tmp=join(root,'.local/tmp');
mkdirSync(tmp,{recursive:true,mode:0o700});
const dir=mkdtempSync(join(tmp,'pg-lab-')),db='clawpool-qa-'+randomBytes(6).toString('hex');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',timeout:20000}).trim();
const sql=q=>docker('exec',db,'psql','-U','isolated','-v','ON_ERROR_STOP=1','-Atqc',q);
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workers=Object.fromEntries(Array.from({length:100},(_,i)=>['mini-'+i,key()]));
const env={HOME:dir,PATH:process.env.PATH,TMPDIR:dir,PGHOST:'127.0.0.1',PGPASSWORD:key(),PGDATABASE:'isolated',
  PGUSER:'isolated',SNAPSHOT_KEY:randomBytes(32).toString('hex'),CLAWPOOL_HA_CLUSTER:'qa',ADMIN_TOKEN:admin,WORKER_TOKENS:JSON.stringify(workers),
  CLAWPOOL_WORKER_RELEASE_OFFLINE:'1',HOST:'127.0.0.1'};
const openPort=async()=>{
  const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');
  const port=s.address().port;
  await new Promise(resolve=>s.close(resolve));return port;
};
const list=[];
async function start(name,extra={}){
  const port=await openPort();
  const proc=spawn(process.execPath,['server.mjs'],{env:{...env,CLAWPOOL_HA_DIR:join(dir,name),CLAWPOOL_HA_NODE:name,
    PORT:String(port),...extra},cwd:root,stdio:['ignore','pipe','pipe']});
  const item={name,proc,url:'http://127.0.0.1:'+port,ended:once(proc,'exit'),logs:''};
  for(const s of [proc.stdout,proc.stderr])s.on('data',b=>{item.logs+=b;});
  list.push(item);return item;
}
async function wait(test,title,timeout=24000){
  const start=Date.now();
  do{
    if(await test())return Date.now()-start;
    await delay(120);
  }while(Date.now()-start<timeout);
  throw Error(title);
}
async function ready(n){
  return fetch(n.url+'/healthz',{signal:AbortSignal.timeout(800)}).then(r=>r.ok,()=>false);
}
async function call(n,path,body,id){
  const res=await fetch(n.url+'/api/'+path,{signal:AbortSignal.timeout(8500),
    method:body?'POST':'GET',headers:{authorization:'Bearer '+(id?workers[id]:admin),'content-type':'application/json'},
    body:body?JSON.stringify(id?{id,instance:id,...body}:body):undefined});
  const value=await res.json();
  assert.ok(res.ok,path+' HTTP '+res.status+' '+(value.error??''));return value;
}
const node='mini-0';
const beat=(n,id=node,running=[])=>call(n,'worker/heartbeat',{workerVersion:releaseVersion,agents:['main'],tags:[],slots:2,
  mock:false,running,cpu:10,memory:25,machine:{ready:true,gateway:true,checkedAt:Date.now(),
    fingerprint:createHash('sha256').update(id).digest('hex'),agents:[{id:'main'}],skills:[]}},id);
const claim=async n=>(await call(n,'worker/claim',{},node)).job;
const post=(n,prompt)=>call(n,'jobs',{agent:'main',pin:node,prompt});
const finish=(n,j)=>call(n,'worker/finish',{jobId:j.id,lease:j.lease,ok:true,output:'QA result'},node);
const init=()=>execFileSync(process.execPath,['enterprise/init.mjs','--empty'],{cwd:root,
  env:{...env,CLAWPOOL_HA_NODE:'init'},stdio:'pipe'});
async function ended(n,expected){
  await wait(()=>n.proc.exitCode!==null||n.proc.signalCode!==null,'process failed to exit');
  const [code]=await n.ended;
  if(expected!==undefined)assert.equal(code,expected);
}
let launched=false;
try{
  const secret=join(dir,'pg.env');
  writeFileSync(secret,'POSTGRES_USER=isolated\nPOSTGRES_PASSWORD='+env.PGPASSWORD+'\n',{mode:0o600});
  docker('run','--rm','--name',db,'-d','--pull','never','--tmpfs','/var/lib/postgresql/data:size=512m',
    '--env-file',secret,'-p','127.0.0.1::5432','postgres:16-alpine');
  launched=true;
  env.PGPORT=docker('port',db,'5432/tcp').split(':').at(-1);
  await wait(()=>{try{return docker('exec',db,'pg_isready','-h','127.0.0.1','-U','isolated').includes('accepting');}catch{return false;}},'Postgres startup');
  init();assert.throws(init);
  const a=await start('alpha');
  await wait(()=>ready(a),'alpha readiness');
  const b=await start('bravo');
  await wait(()=>b.logs.includes('等待主节点'),'standby not waiting');
  assert.equal(await ready(b),false);
  const duplicate=await start('alpha');await ended(duplicate,75);
  const foreign=await start('wrong',{ADMIN_TOKEN:key()});await ended(foreign,75);
  const firstState=await call(a,'state');
  assert.equal(firstState.ha.owner,'alpha');
  const load=Date.now();
  await Promise.all(Object.keys(workers).map(id=>beat(a,id)));
  assert.equal((await call(a,'state')).nodes.length,100);
  console.log('PASS 100 HTTP heartbeats in',Date.now()-load,'ms');
  const ids=Object.keys(workers);
  const jobs=await Promise.all(ids.map(pin=>call(a,'jobs',{agent:'main',pin,prompt:'qa-'+pin})));
  const claims=await Promise.all(ids.map(id=>call(a,'worker/claim',{},id)));
  assert.equal(new Set(claims.map(c=>c.job?.id)).size,100);
  await Promise.all(ids.map((id,i)=>{
    const j=claims[i].job;
    assert.equal(j.id,jobs[i].id);
    return call(a,'worker/finish',{jobId:j.id,lease:j.lease,ok:true,output:'completed'},id);
  }));
  console.log('PASS 100 pinned jobs, 100 different leases and 100 successful results in',Date.now()-load,'ms including registration');
  await wait(async()=> (await call(a,'state')).ha.members.some(m=>m.node==='bravo'&&m.recent),'bravo not visible');
  const submitted=await post(a,'do once'),job=await claim(a);
  assert.equal(job.id,submitted.id);
  await assert.rejects(call(a,'ha/handoff',{epoch:firstState.ha.epoch,target:'bravo',confirm:'bravo'}),/409/);
  a.proc.kill('SIGKILL');await ended(a);
  const elapsed=await wait(()=>ready(b),'bravo did not take over');
  await beat(b,node,[{id:job.id,lease:job.lease}]);
  assert.equal(await claim(b),null);
  assert.equal((await finish(b,job)).ok,true);
  const recovered=await call(b,'state');
  assert.equal(recovered.nodes.length,100);
  assert.equal(recovered.ha.owner,'bravo');
  assert.ok(+recovered.ha.epoch>+firstState.ha.epoch);
  const row=recovered.jobs.find(j=>j.id===job.id);
  assert.equal(row.attempts,1);assert.equal(row.status,'succeeded');
  console.log('PASS process crash, takeover',elapsed,'ms, original lease accepted exactly once');
  const c=await start('charlie');
  await wait(()=>c.logs.includes('等待主节点'),'second standby missing');
  const second=await post(b,'no duplicate after freeze');
  b.proc.kill('SIGSTOP');
  const paused=await wait(()=>ready(c),'frozen session did not expire',27000);
  b.proc.kill('SIGCONT');await ended(b,75);
  await beat(c);
  const next=await claim(c);assert.equal(next.id,second.id);await finish(c,next);
  console.log('PASS frozen leader session expires in',paused,'ms, resumed process fenced');
  const d=await start('delta');
  await wait(()=>d.logs.includes('等待主节点'),'third standby missing');
  // Abort the SQL transaction after the head write but before page publication.
  sql("CREATE FUNCTION stop_qa() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'offline'; END $$; CREATE TRIGGER stop_qa BEFORE UPDATE OR INSERT ON cp_ha_page FOR EACH ROW EXECUTE FUNCTION stop_qa()");
  await assert.rejects(post(c,'must not be acknowledged'));
  await ended(c,75);
  sql('DROP TRIGGER stop_qa ON cp_ha_page');
  await wait(()=>ready(d),'database fault recovery');
  const stable=await call(d,'state');
  assert.equal(stable.counts.succeeded,102);
  assert.deepEqual(stable.counts,{succeeded:102});
  console.log('PASS transaction fault, no premature receipt and no partial job');
  const previous='1.0.0-rc.107';
  const upgrade=()=>execFileSync(process.execPath,['enterprise/upgrade.mjs','--from',previous,'qa'],{
    cwd:root,env:{...env,CLAWPOOL_HA_NODE:'upgrade',CLAWPOOL_HA_DIR:dir,SNAPSHOT_DIR:join(dir,'snapshots')},stdio:'pipe'});
  assert.throws(upgrade);
  d.proc.kill('SIGTERM');await ended(d,0);
  sql("UPDATE cp_ha_cluster SET version='1.0.0-rc.107' WHERE cluster='qa'");
  const blocked=await start('blocked');await ended(blocked,75);
  upgrade();
  assert.equal(sql("SELECT version FROM cp_ha_cluster WHERE cluster='qa'"),releaseVersion);
  const upgraded=await start('upgraded');
  await wait(()=>ready(upgraded),'after upgrade');
  assert.deepEqual((await call(upgraded,'state')).counts,{succeeded:102});
  upgraded.proc.kill('SIGTERM');await ended(upgraded,0);
  console.log('PASS version mismatch blocked, offline version change with verified snapshot and 102 retained results');
  sql("UPDATE cp_ha_page SET body=set_byte(body,0,0) WHERE id=1");
  const corrupt=await start('echo');await ended(corrupt,75);
  assert.equal(await ready(corrupt),false);
  console.log('PASS corrupted page rejected, no empty fallback');
  const source=join(dir,'source');mkdirSync(source);
  const file=join(source,'stopped.db');
  const {server,pool}=createPoolServer({file,admin,workers,recoveryEnv:{},accountingEnv:{},workerReleases:{}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const saved=pool.create({agent:'main',prompt:'original job'});
  env.CLAWPOOL_HA_CLUSTER='migration';
  const migrate=()=>execFileSync(process.execPath,['enterprise/init.mjs','--from-stopped',file],{
    cwd:root,env:{...env,CLAWPOOL_HA_DIR:dir,CLAWPOOL_HA_NODE:'init'},stdio:'pipe'});
  try{assert.throws(migrate);}finally{await new Promise(r=>server.close(r));}
  const before=readFileSync(file);
  chmodSync(file,0o400);chmodSync(source,0o500);
  try{migrate();}finally{chmodSync(source,0o700);}
  assert.deepEqual(readdirSync(source),['stopped.db']);
  assert.deepEqual(readFileSync(file),before);
  const migrated=await start('migrated');
  await wait(()=>ready(migrated),'offline migration');
  const imported=await call(migrated,'state');
  assert.equal(imported.jobs[0].id,saved.id);
  assert.equal(imported.jobs[0].status,'queued');
  console.log('PASS live migration refused and read-only stopped database imported with original queued job ID');
}catch(e){
  for(const c of list)console.error(c.name,c.logs.slice(-300));
  throw e;
}finally{
  for(const c of list)if(c.proc.exitCode===null&&c.proc.signalCode===null)c.proc.kill('SIGKILL');
  await Promise.all(list.map(n=>n.ended));
  if(launched)docker('rm','-f',db);
  rmSync(dir,{recursive:true,force:true,maxRetries:5});
}
