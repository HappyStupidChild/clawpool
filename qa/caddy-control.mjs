// Run directly with node qa/caddy-control.mjs. Requires an existing caddy:2-alpine
// image. No pull, no real ingress, no mounted real data or controller credentials.
import {execFile,execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {request} from 'node:https';
import {join} from 'node:path';
import {checkServerIdentity,connect} from 'node:tls';
import {setTimeout as wait} from 'node:timers/promises';
import {promisify} from 'node:util';
import {controlManagedEdge} from '../ops/caddy-control.mjs';

const home=join(import.meta.dirname,'..'),temp=join(home,'.local/tmp');
mkdirSync(temp,{mode:0o700,recursive:true});
const dir=mkdtempSync(join(temp,'caddy-qa-'));
const ip='192.168.33.42',lab='clawpool-test-'+randomUUID();
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',timeout:15000,
  maxBuffer:64*1024,stdio:['ignore','pipe','pipe']}).trim();
const run=promisify(execFile);
const active=async args=>(await run('docker',args,{timeout:5000,maxBuffer:64*1024})).stdout.trim();
let id,volumes=[],port,ca;
const file=join(dir,'Caddyfile.worker-lan');
const rootFile=join(dir,'worker-lan-root.crt');
const query=()=>new Promise((resolve,reject)=>{
  const req=request({host:'127.0.0.1',port,servername:'',ca,rejectUnauthorized:true,
    checkServerIdentity:(_,cert)=>checkServerIdentity(ip,cert),agent:false,
    method:'GET',path:'/api/state',headers:{host:ip+':9443'},signal:AbortSignal.timeout(2500)},
    res=>{
      res.resume();
      if(res.statusCode!==404)return reject(Error('unexpected management route'));
      const leaf=res.socket.getPeerX509Certificate();
      resolve({id:leaf.fingerprint256,from:leaf.validFromDate.getTime(),until:leaf.validToDate.getTime()});
    });
  req.on('error',reject);
  req.end();
});
try{
  copyFileSync(join(home,'ops/Caddyfile.worker-lan'),file);
  writeFileSync(join(dir,'worker-lan.env'),'CLAWPOOL_PRIVATE_IP='+ip,{mode:0o600});
  id=docker('run','-d','--name',lab,'--pull','never','--dns','127.0.0.1','--add-host','pool:127.0.0.1',
    '-p','127.0.0.1::9443/tcp','--volume',file+':/etc/caddy/Caddyfile:ro',
    '--volume','/data','--volume','/config','--env','PRIVATE_NAME='+ip,'caddy:2-alpine');
  assert.match(id,/^[a-f0-9]{64}$/);
  volumes=JSON.parse(docker('inspect','--format','{{json .Mounts}}',id))
    .filter(m=>m.Type==='volume').map(m=>m.Name);
  assert.equal(volumes.length,2);
  const endpoint=()=>Number(/^127\.0\.0\.1:(\d+)$/.exec(docker('port',id,'9443/tcp'))[1]);
  port=endpoint();
  await wait(500);
  docker('cp',id+':/data/caddy/pki/authorities/local/root.crt',rootFile);
  ca=readFileSync(rootFile);
  let shorten=false,failOnce=false,reload=null;
  const io={dir,addresses:[ip],
    dial:options=>connect({...options,host:'127.0.0.1',port}),
    openssl:(bin,args,opts)=>{
      assert.equal(bin,'/usr/bin/openssl');
      assert.equal(args[2],ip+':9443');
      args[2]='127.0.0.1:'+port;
      if(failOnce){failOnce=false;throw Error('simulated interrupted control')}
      execFileSync(bin,args,opts);
    },
    docker:async args=>{
      // Adapt only Docker identity metadata and the laboratory's loopback port.
      // Every real container operation is pinned to the freshly created ID.
      if(args[0]==='inspect'){
        const fields=(await active([...args.slice(0,-1),id])).split('\t').map(x=>JSON.parse(x));
        assert.equal(fields[0],id);
        assert.deepEqual(fields[8],{'9443/tcp':[{HostIp:'127.0.0.1',HostPort:String(port)}]});
        fields[6]='clawpool-worker-lan';fields[7]='edge';
        fields[8]={'9443/tcp':[{HostIp:ip,HostPort:'9443'}]};
        for(const m of fields[9])if(m.Type==='volume'){
          assert.ok(volumes.includes(m.Name));
          m.Name=fields[6]+(m.Destination==='/data'?'_certificates':'_config');
        }
        return fields.map(f=>JSON.stringify(f)).join('\t');
      }
      assert.equal(args[0],'exec');
      assert.equal(args[args[1]==='-d'?2:1],id);
      if(args[1]==='-d'&&shorten){
        assert.equal(args.at(-3),'3600');
        args[args.length-3]='2'; // accelerate only the test container's sleep
      }

      if(args[2]==='sh'&&args[5]==='update'){
        // Only actual in-container Caddy reloads qualify for a brief reconnect.
        const transition=reload={until:Infinity,reset:false};
        try{return await active(args)}
        finally{transition.until=performance.now()+250}
      }
      return active(args);
    }};
  let probes=0,reconnects=0;
  const act=async(action,mode)=>{
    let complete=false;
    reload=null;
    const monitor=async()=>{
      while(!complete){
        const start=performance.now();
        try{await query()}
        catch(error){
          // A listener handoff can reset one in-flight socket. Do not retry a
          // control action or tolerate TLS verification, HTTP or steady-state
          // failures. The very next connection must pass the full check.
          if(error.code!=='ECONNRESET'||!reload||reload.reset||performance.now()>reload.until)
            throw Error(action+' TLS/route check failed ('+(error.code||error.message)+')',{cause:error});
          reload.reset=true;
          await wait(25);
          await query();
          const elapsed=Math.ceil(performance.now()-start);
          assert.ok(elapsed<=500,action+' reconnect exceeded 500 ms ('+elapsed+' ms)');
          reconnects++;
          console.warn(action+' hot reload reset a connection (ECONNRESET). TLS and 404 verified again after '+elapsed+' ms.');
        }
        probes++;
        await wait(15);
      }
    };
    // Let the controller finish its restore path before removing the test edge,
    // including when a probe fails.
    const [checks,operation]=await Promise.allSettled([
      monitor(),controlManagedEdge(action,io).finally(()=>{complete=true})
    ]);
    if(checks.status==='rejected')throw checks.reason;
    if(operation.status==='rejected')throw operation.reason;
    const result=operation.value;
    assert.equal(result.code,'ok',action+' returned '+JSON.stringify(result));
    assert.equal(result.mode,mode);
    return result;
  };
  const initial=await query();
  await act('status','auto');
  const paused=await act('pause','paused');
  assert.ok(paused.pauseUntil>Date.now()+3590000);
  assert.equal((await act('pause','paused')).pauseUntil,paused.pauseUntil);
  assert.deepEqual(await query(),initial);
  await act('resume','auto');
  assert.deepEqual(await query(),initial);
  await act('pause','paused');
  docker('restart','-t','2',id);
  port=endpoint();
  await wait(500);
  await act('status','auto');
  assert.deepEqual(await query(),initial);
  console.log('Pause and resume preserved the TLS leaf and protected routes. Restart loaded the original Caddyfile.');
  shorten=true;
  await act('pause','paused');
  await wait(2750);
  await act('status','auto');
  assert.deepEqual(await query(),initial);
  shorten=false;
  console.log('The detached recovery timer restored automation without a host command.');
  await wait(Math.max(0,initial.from+6500-Date.now()));
  failOnce=true;
  assert.equal((await controlManagedEdge('renew',io)).code,'failed');
  await act('status','auto');
  assert.deepEqual(await query(),initial);
  await act('pause','paused');
  await act('renew','auto');
  const replaced=await query();
  assert.notEqual(replaced.id,initial.id);
  assert.ok(replaced.until>initial.until&&replaced.from>initial.from);
  await act('status','auto');
  assert.equal((await controlManagedEdge('renew',io)).code,'unchanged');
  assert.deepEqual(await query(),replaced);
  console.log('A failed transition recovered. Renew from paused installed a newer leaf trusted by the same CA.');
  await wait(Math.max(0,replaced.from+6500-Date.now()));
  await act('renew','auto');
  const final=await query();
  assert.notEqual(final.id,replaced.id);
  assert.ok(final.until>replaced.until);
  const logs=await run('docker',['logs','--tail','500',id],{timeout:3000,maxBuffer:256*1024});
  const renewals=(logs.stdout+'\n'+logs.stderr).split('\n').filter(l=>l.includes('certificate renewed successfully'));
  assert.equal(renewals.length,2);
  assert.equal(readFileSync(file,'utf8'),readFileSync(join(home,'ops/Caddyfile.worker-lan'),'utf8'));
  console.log('Direct renewal replaced the leaf with the same trust chain. The mounted file was unchanged.');
  const api='http://127.0.0.1:2019/config/';
  const live=()=>docker('exec',id,'wget','-qO-',api);
  const custom=JSON.parse(live());
  custom.apps.http.servers.srv0.read_header_timeout='10s';
  docker('exec',id,'wget','-qO-','--header=Content-Type: application/json','--post-data='+JSON.stringify(custom),api);
  const before=live();
  for(const action of ['pause','resume','renew','status'])
    assert.equal((await controlManagedEdge(action,io)).code,'unsupported');
  assert.equal(live(),before);
  console.log('Custom runtime configuration was left intact.');
  assert.ok(probes>20);
  console.log(probes+' verified TLS and route responses during control operations, '+reconnects+' transient resets requiring reconnection.');
}finally{
  try{
    if(id){
      docker('rm','-fv',id);
      const remaining=new Set(docker('volume','ls','-q').split('\n'));
      assert.ok(volumes.every(v=>!remaining.has(v)));
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
}
