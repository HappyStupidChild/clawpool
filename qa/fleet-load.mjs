// Synthetic transport and scheduler exercise. No OpenClaw processes or model calls.
import {createPoolServer} from '../lib/http.mjs';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {request} from 'node:http';
import {gunzipSync} from 'node:zlib';
import {once} from 'node:events';
import {randomBytes,createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const temp=join(import.meta.dirname,'../.local/tmp');
mkdirSync(temp,{recursive:true,mode:0o700});
const root=mkdtempSync(join(temp,'load-'));
const key=()=>randomBytes(32).toString('hex');
const nodes=Array.from({length:100},(_,i)=>'load-'+i);
const workers=Object.fromEntries(nodes.map(id=>[id,key()]));
const admin=key(), slots=3;
const {server,pool}=createPoolServer({file:join(root,'load.db'),admin,workers});
const all=new Set(),claimed=new Set();
try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  async function post(path,id,params) {
    const resp=await fetch(url+path,{method:'POST',body:JSON.stringify({...(id?{id,instance:id}:{}),...params}),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+(id?workers[id]:admin)}});
    const data=await resp.json();
    assert.ok(resp.ok,path+' '+resp.status+' '+data.error);
    return data;
  }
  const start=Date.now();
  const pulse=async()=>Promise.all(nodes.map(id=>post('worker/heartbeat',id,{
    agents:['main','writer'],slots,tags:[],cpu:5,memory:30,mock:false,running:[],
    machine:{fingerprint:createHash('sha256').update(id).digest('hex'),ready:true,gateway:true,
      agents:[{id:'main'},{id:'writer'}],skills:[],checkedAt:Date.now()}
  })));
  await pulse();
  for(let i=0;i<slots;i++){
    const submits=await Promise.all(nodes.map((_,k)=>post('jobs',null,{agent:k%2?'writer':'main',prompt:'synthetic-'+i+'-'+k})));
    for(const j of submits) all.add(j.id);
  }
  await pulse();
  const running=[];
  for(let i=0;i<slots;i++){
    const jobs=await Promise.all(nodes.map(async id=>({id,...await post('worker/claim',id,{})})));
    for(const {id,job} of jobs){
      assert.ok(job && all.has(job.id) && !claimed.has(job.id));
      claimed.add(job.id); running.push({id,job});
    }
  }
  assert.equal(pool.nodes().filter(n=>n.active===slots).length,nodes.length);
  const extra=await post('jobs',null,{agent:'main',prompt:'capacity guard'});
  assert.equal((await post('worker/claim',nodes[0],{})).job,null);
  await post('jobs/'+extra.id+'/cancel',null,{});
  await Promise.all(running.map(({id,job})=>post('worker/finish',id,{jobId:job.id,lease:job.lease,ok:true,output:'fixture'})));
  assert.equal(claimed.size,nodes.length*slots);
  assert.equal(pool.state().counts.succeeded,claimed.size);
  assert.equal(pool.nodes().filter(n=>n.active).length,0);
  // Measure wire bytes without fetch's implicit decompression.
  const snapshotBytes=(encoding,preview=false)=>new Promise((resolve,reject)=>{
    const body=preview?JSON.stringify({agent:'main'}):undefined;
    const headers={Authorization:'Bearer '+admin,'Accept-Encoding':encoding};
    if(preview)headers['Content-Type']='application/json';
    const req=request(url+(preview?'dispatch/preview':'state'),{headers,method:preview?'POST':'GET'},response=>{
      const chunks=[];
      response.on('error',reject);
      response.on('data',part=>chunks.push(part));
      response.on('end',()=>resolve({headers:response.headers,data:Buffer.concat(chunks)}));
    }).on('error',reject);
    req.end(body);
  });
  const plain=await snapshotBytes('identity',true),zipped=await snapshotBytes('gzip',true);
  assert.equal(plain.headers['content-encoding'],undefined);
  assert.equal(zipped.headers['content-encoding'],'gzip');
  assert.equal(zipped.headers.vary,'Accept-Encoding');
  const route=JSON.parse(gunzipSync(zipped.data));
  assert.deepEqual(route.options,JSON.parse(plain.data).options);
  assert.equal(route.summary.freeSlots,nodes.length*slots);
  assert.ok(zipped.data.length<plain.data.length);
  const raw=await snapshotBytes('gzip;q=0, identity'),small=await snapshotBytes('br, gzip;q=0.8');
  assert.equal(raw.headers['content-encoding'],undefined);
  assert.equal(small.headers['content-encoding'],'gzip');
  assert.equal(small.headers.vary,'Accept-Encoding');
  const snapshot=JSON.parse(gunzipSync(small.data));
  assert.equal(snapshot.nodes.length,nodes.length);
  assert.equal(snapshot.counts.succeeded,claimed.size);
  assert.ok(small.data.length<raw.data.length);
  console.log(JSON.stringify({previewBytes:plain.data.length,previewGzipBytes:zipped.data.length,stateBytes:raw.data.length,stateGzipBytes:small.data.length,syntheticNodes:nodes.length,jobs:claimed.size,duplicateLeases:0,overCapacityPrevented:true,elapsedMs:Date.now()-start}));
} finally {
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(root,{recursive:true,force:true});
}
