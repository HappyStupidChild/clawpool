// Real Worker polling, SQLite, authenticated HTTP and encrypted outbox.
// Only the agent is synthetic. The test interrupts its loopback relay, never a host interface.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {createServer,request} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createPoolServer} from '../lib/http.mjs';
import {startWorker} from '../lib/worker.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

const mode=process.argv[2];
assert(['--30m','--smoke'].includes(mode),'Choose --30m or --smoke');
const duration=mode==='--30m'?1800000:52000;
const base=join(import.meta.dirname,'../.local/tmp');
mkdirSync(base,{recursive:true,mode:0o700});
const dir=mkdtempSync(join(base,'reconnect-')),file=join(dir,'controller.db');
const key=()=>randomBytes(32).toString('hex'),admin=key(),token=key();
const id='relay-test',agent='main',marker='outage-'+key();
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return s.address().port;};
const close=async s=>{if(s?.listening){s.closeAllConnections();await new Promise(r=>s.close(r));}};
const wait=async(fn,ms,name)=>{
  const start=performance.now();
  while(!fn()){
    if(performance.now()-start>=ms)throw Error(name+' timed out');
    await sleep(200);
  }
};
let controller,port,worker,offline=false,started=0,dropped=0,calls=0,restoreAfterMs=0;
async function open(){
  controller=createPoolServer({file,admin,workers:{[id]:token},demo:true,recoveryEnv:{},accountingEnv:{}});
  port=await listen(controller.server);
}
const relay=createServer((req,res)=>{
  if(!started&&req.url==='/api/worker/finish'){started=performance.now();offline=true;}
  if(offline){dropped++;req.socket.destroy();return;}
  const upstream=request({host:'127.0.0.1',port,path:req.url,method:req.method,headers:req.headers},r=>{
    res.writeHead(r.statusCode,r.headers);
    r.pipe(res);
  });
  upstream.on('error',()=>res.destroy());
  req.pipe(upstream);
});
try{
  await open();
  const url='http://127.0.0.1:'+await listen(relay);
  const job=controller.pool.create({agent,prompt:marker,safeToReplay:false,maxAttempts:1});
  const read=()=>controller.pool.sql('SELECT status,attempts FROM jobs WHERE id=?').get(job.id);
  const report=()=>controller.pool.sql('SELECT outcome,output FROM late_reports WHERE jobId=?').all(job.id);
  worker=startWorker({url,id,token,slots:1,agents:[agent],mock:true,mockDelayMs:100,
    mockFailure(){calls++;return false;},intervalMs:500,heartbeatMs:2000,outboxDirectory:dir,
    log:msg=>{if(!offline&&calls===0)console.log(msg);}});
  await wait(()=>offline,25000,'first result');
  assert.equal(calls,1);
  assert.equal(read().status,'running');
  console.log(releaseVersion,mode,dir,'relay disconnected before first finish');
  await close(controller.server);
  await sleep(2000);
  await open();
  assert.equal(read().attempts,1);
  // Do not adjust either clock. The scheduler must see real lease expiry.
  await wait(()=>{controller.pool.expire();return read().status==='review';},70000,'uncertain outcome');
  assert.equal(report().length,0);
  console.log('controller reopened, lease expired into review');
  while(performance.now()-started<duration)await sleep(Math.min(30000,duration-(performance.now()-started)));
  restoreAfterMs=Math.floor(performance.now()-started);
  offline=false;
  await wait(()=>report().length===1,120000,'late result');
  await wait(()=>{const n=controller.pool.nodes()[0];return n.online&&n.delivery?.pending===0&&!n.delivery?.blocked;},60000,'outbox drain');
  const records=report();
  assert.equal(records.length,1);
  assert.equal(records[0].outcome,'succeeded');
  assert.ok(records[0].output.includes(marker));
  assert.equal(calls,1);assert.equal(read().attempts,1);assert.equal(read().status,'review');
  assert.ok(dropped>=2&&restoreAfterMs>=duration);
  const result={releaseVersion,mode,restoreAfterMs,dropped,calls,attempts:read().attempts,status:read().status,
    recoveredReports:records.length,outboxDrained:true,controllerRestarted:true,endedAt:new Date().toISOString()};
  writeFileSync(join(dir,'result.json'),JSON.stringify(result)+'\n',{mode:0o600});
  console.log('PASS',JSON.stringify(result));
}finally{
  await worker?.stop();
  await close(relay);
  await close(controller?.server);
}
