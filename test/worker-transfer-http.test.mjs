import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {master} from '../lib/access.mjs';
import {DeviceShares} from '../lib/device-shares.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {localShare} from '../lib/worker-share.mjs';

const key=()=>randomBytes(32).toString('hex');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const MiB=2**20;

// Keep the worker loop, transport and filesystem intact. Isolate discovery,
// host metrics and OS commands so neither test node probes a real Mac.
async function isolatedWorker(){
  const entry=new URL('../lib/worker.mjs?transfer-http',import.meta.url);
  const adapters=new Map([
    ['./machine.mjs',`
      export const cliEnvironment=()=>({});
      export const createMachine=({id,agents})=>({
        roster:agents,setDispatch(){},
        get snapshot(){return {managed:true,ready:true,gateway:true,hostname:id,checkedAt:Date.now(),
          fingerprint:id[0].repeat(64),agents:agents.map(id=>({id})),skills:[]};}
      });
    `],
    ['./power.mjs','export const createPower=()=>({});'],
    ['node:os','export default {cpus:()=>[],freemem:()=>128,totalmem:()=>256};'],
    ['node:child_process',`
      export function spawn(){throw Error('unexpected process');}
      export function execFile(file,args,options,done){done(Error('no host probes'));}
    `],
  ]);
  const hook=registerHooks({resolve(specifier,context,next){
    if(context.parentURL===entry.href&&adapters.has(specifier))
      return {url:'data:text/javascript,'+encodeURIComponent(adapters.get(specifier)),shortCircuit:true};
    return next(specifier,context);
  }});
  try{return (await import(entry.href)).startWorker;}finally{hook.deregister();}
}

for(const disks of [false,true])test('real Worker heartbeat and fast poll exchange two opposite multi-block HTTP transfers via '+(disks?'disks':'legacy folders'),
  {timeout:30000},async t=>{
  const startWorker=await isolatedWorker(),admin=key(),workers={alpha:key(),beta:key()};
  const tmp=join(import.meta.dirname,'../.local/tmp/rc113');
  mkdirSync(tmp,{recursive:true,mode:0o700});
  const area=mkdtempSync(join(tmp,'worker-http-')),clients=[],roots={},logs=[];
  const {server,pool}=createPoolServer({file:':memory:',admin,workers,workerReleases:{current:()=>null},
    accountingEnv:{},recoveryEnv:{}});
  t.after(async()=>{
    try{await Promise.all(clients.map(client=>client.stop()));}
    finally{
      const closed=once(server,'close');
      server.close();server.closeAllConnections();await closed;
      rmSync(area,{recursive:true,force:true});
    }
  });
  const env={WORKER_MANAGED:'1',WORKER_REPORT_IP:'0'};
  for(const [k,v] of Object.entries(env)){
    const before=process.env[k];
    process.env[k]=v;
    t.after(()=>{if(before===undefined)delete process.env[k];else process.env[k]=before;});
  }
  const operator=pool.access.issue({id:'staff',role:'operator'},master).token;
  // Observe actual replies, never supply tickets or call exchange by hand.
  const polls=new Set(),poll=DeviceShares.prototype.poll;
  t.mock.method(DeviceShares.prototype,'poll',async function(id,res){
    const reply=await poll.call(this,id,res);
    if(reply.ticket)polls.add(id);
    return reply;
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  async function post(route,body,status=200,token=admin){
    const response=await fetch(url+'/api/'+route,{method:'POST',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
    const result=await response.json();
    assert.equal(response.status,status,route+' '+(body.op||'')+' '+(result.error||''));
    return result;
  }
  const policy=await post('drive/transfer-policy',{});
  const {chunkBytes,maxBytes}=await post('drive/transfer-policy',{revision:policy.revision,
    values:{...policy.defaults,maxBytes:7*MiB,concurrency:2}});
  assert.equal(chunkBytes,4*MiB);assert.equal(maxBytes,7*MiB);
  const sources={alpha:{name:'甲方.pdf',data:randomBytes(5*MiB+71)},beta:{name:'乙方.xlsx',data:randomBytes(6*MiB+23)}};
  for(const [id,token] of Object.entries(workers)){
    const directory=join(area,id),ops=join(directory,'ops');
    mkdirSync(ops,{recursive:true,mode:0o700});
    if(disks){
      roots[id]=join(area,'volume-'+id);
      mkdirSync(roots[id],{mode:0o700});
      localShare(ops,id,url,token).save('initial','off',[],'off',[],'write');
    }else{
      localShare(ops,id,url,token).save('initial','write');
      roots[id]=join(directory,'ClawPool-Shared-'+id);
    }
    writeFileSync(join(roots[id],sources[id].name),sources[id].data);
    clients.push(startWorker({id,token,url,directory,volumeSource:()=>disks?[{path:roots[id],label:'本机磁盘',home:true}]:[],agents:['main'],slots:1,
      intervalMs:50,heartbeatMs:350,log:line=>logs.push(line)}));
  }
  const devices={op:'devices'};
  await post('drive/device',devices,403,operator);
  await post('worker/drive',{step:'poll',id:'alpha'},401,workers.beta);
  const routes={};
  for(let i=0;i<100&&Object.keys(routes).length<2;i++){
    const result=await post('drive/device',devices);
    for(const entry of result.devices)if(entry.online&&entry.chunks)
      routes[entry.id]={node:entry.id,identity:entry.identity,path:[],...(disks?{folder:entry.folders.find(f=>f.volume&&f.mode==='write').id}:{})};
    if(Object.keys(routes).length<2)await sleep(30);
  }
  assert.deepEqual(Object.keys(routes).sort(),['alpha','beta'],logs.join('\n'));
  const call=(id,op,args={},status=200)=>post('drive/device',{...routes[id],op,...args},status);
  await call('alpha','list',{identity:routes.beta.identity},409);
  await call('alpha','list',{agent:'not-granted',folder:undefined},403);
  await call('beta','chunkOpen',{name:'large.pdf',size:maxBytes+1,transfer:key()},400);
  async function copy(from,to){
    const {name,data}=sources[from],final=join(roots[to],name);
    const {items}=await call(from,'list');
    const item=items.find(row=>row.name===name);
    assert.equal(item.size,data.length);
    const target={name,size:item.size,transfer:key()},source={...target,version:item.version};
    const [{sha256},opened]=await Promise.all([call(from,'chunkHash',source),call(to,'chunkOpen',target)]);
    assert.equal(sha256,sha(data));assert.equal(opened.offset,0);
    assert.ok(opened.freeBytes>=data.length);
    for(let offset=0;offset<item.size;offset+=chunkBytes){
      const part=await call(from,'chunkRead',{...source,offset});
      assert.equal(part.sha256,sha(data.subarray(offset,offset+chunkBytes)));
      const packet={...target,offset,...part};
      if(offset===0)await call(to,'chunkWrite',{...packet,sha256:key()},409);
      const written=await call(to,'chunkWrite',packet);
      assert.equal(written.offset,Math.min(item.size,offset+chunkBytes));
      if(offset===0)assert.equal((await call(to,'chunkOpen',target)).offset,chunkBytes);
      assert(!existsSync(final));
    }
    const mismatch=await call(to,'chunkCommit',{...target,sha256:key()},409);
    assert.match(mismatch.error,/校验/);assert(!existsSync(final));
    assert.deepEqual(await call(to,'chunkCommit',{...target,sha256}),{created:true,sha256});
    const conflict=await call(to,'chunkOpen',{...target,transfer:key()},409);
    assert.match(conflict.error,/同名/);
    assert.equal(sha(readFileSync(final)),sha256);
  }
  await Promise.all([copy('alpha','beta'),copy('beta','alpha')]);
  assert.deepEqual([...polls].sort(),['alpha','beta']);
  assert.deepEqual(logs,[]);
});
