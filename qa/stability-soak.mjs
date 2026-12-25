// Real HTTP + SQLite, synthetic Worker protocol clients. No models, remote apps or production DB.
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {randomBytes,createHash} from 'node:crypto';
import {appendFileSync,mkdirSync,mkdtempSync,statSync,statfsSync,writeFileSync} from 'node:fs';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';

const mode=process.argv[2];
assert(['--smoke','--72h'].includes(mode),'Choose --smoke or --72h');
const full=mode==='--72h',duration=full?72*3600_000:15_000;
const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const dir=mkdtempSync(join(root,'soak-')),file=join(dir,'pool.db');
console.log(dir);
const key=()=>randomBytes(32).toString('hex');
const ids=Array.from({length:100},(_,i)=>'soak-'+i),admin=key();
const workers=Object.fromEntries(ids.map(id=>[id,key()]));
const {server,pool}=createPoolServer({file,admin,workers,accountingEnv:{},recoveryEnv:{},workerReleases:{}});
const log=report=>appendFileSync(join(dir,'samples.jsonl'),JSON.stringify(report)+'\n',{mode:0o600});
let beats=0,jobs=0,cycles=0,maxCycleMs=0;
const started=performance.now(),window=full?60_000:3500,first=[],last=[];
let sampleDue=0,jobDue=0;
const elapsed=()=>Math.floor(performance.now()-started);
const bytes=path=>statSync(path,{throwIfNoEntry:false})?.size??0;
const disk=()=>bytes(file)+bytes(file+'-wal')+bytes(file+'-shm');
const startBytes=disk(),startCPU=process.cpuUsage();
let peakBytes=startBytes,peakRss=0;
function metrics(){
  const memory=process.memoryUsage(),dbBytes=disk(),cpu=process.cpuUsage(startCPU);
  peakBytes=Math.max(peakBytes,dbBytes);peakRss=Math.max(peakRss,memory.rss);
  return {releaseVersion,mode,at:new Date().toISOString(),elapsedMs:elapsed(),beats,jobs,cycles,maxCycleMs,
    ...memory,peakRss,dbBytes,dbGrowthBytes:dbBytes-startBytes,peakBytes,cpuMs:Math.round((cpu.user+cpu.system)/1000)};
}
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  async function post(path,id,body){
    const response=await fetch(url+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
      headers:{authorization:'Bearer '+(id?workers[id]:admin),'content-type':'application/json'},
      body:JSON.stringify(id?{id,instance:id,...body}:body)});
    const result=await response.json();
    assert(response.ok,path+' HTTP '+response.status);
    return result;
  }
  while(elapsed()<duration){
    const t=elapsed();
    await Promise.all(ids.map(async id=>{
      await post('worker/heartbeat',id,{workerVersion:releaseVersion,agents:['main','writer'],slots:2,tags:[],cpu:20,memory:35,
        mock:false,running:[],machine:{ready:true,gateway:true,checkedAt:Date.now(),
          fingerprint:createHash('sha256').update(id).digest('hex'),agents:[{id:'main'},{id:'writer'}],skills:[]}});
      beats++;
    }));
    if(t>=jobDue){
      // Rotate through every client and exercise the actual scheduler and receipt path.
      const id=ids[jobs%ids.length];
      const submitted=await post('jobs',null,{agent:jobs%2?'main':'writer',pin:id,prompt:'soak-'+jobs});
      const {job}=await post('worker/claim',id,{});
      assert.equal(job?.id,submitted.id);
      await post('worker/finish',id,{jobId:job.id,lease:job.lease,ok:true,output:'done'});
      const row=pool.sql('SELECT node,status,attempts FROM jobs WHERE id=?').get(job.id);
      assert(row.node===id&&row.status==='succeeded'&&row.attempts===1);
      jobs++;jobDue=t+(full?30000:0);
    }
    cycles++;
    maxCycleMs=Math.max(maxCycleMs,elapsed()-t);
    assert(elapsed()-t<15000,'Heartbeat cycle exceeded 15 s');
    if(t>=sampleDue){
      const fs=statfsSync(dir);
      assert(fs.bavail*fs.bsize>2*1024**3,'Under 2 GiB free');
      assert.equal(pool.nodes().filter(n=>n.online).length,ids.length);
      const sample=metrics();
      log({...sample,freeBytes:fs.bavail*fs.bsize});
      if(t>=3600_000&&first.length<60)first.push(sample.rss);
      last.push(sample.rss);
      if(last.length>60)last.shift();
      sampleDue=t+window;
    }
    await sleep(Math.max(0,Math.min(duration-elapsed(),4000-(elapsed()-t))));
  }
  assert.equal(pool.sql("SELECT count(*) AS n FROM jobs WHERE status='succeeded' AND attempts=1").get().n,jobs);
  assert.equal(pool.sql('PRAGMA integrity_check').get().integrity_check,'ok');
  const mean=a=>a.reduce((n,x)=>n+x,0)/a.length;
  if(full){
    assert(cycles>=0.95*duration/4000&&jobs>=0.90*duration/30000,'Insufficient coverage');
    assert(first.length===60&&last.length===60&&mean(last)<mean(first)+64*1024**2,'RSS growth needs review');
  }
  const result={...metrics(),firstHourAfterWarmup:first.length?mean(first):null,lastHour:full?mean(last):null,
    scope:'synthetic HTTP clients',outcome:full?'completed-72h':'smoke-only'};
  writeFileSync(join(dir,'result.json'),JSON.stringify(result,null,2)+'\n');
  console.log(result);
}catch(error){
  log({...metrics(),failure:error.message});
  throw error;
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
