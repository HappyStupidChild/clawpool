import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {certificateStatus,publicCertificates} from '../lib/certificate-window.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {planListeners} from '../lib/listeners.mjs';

const day=86400_000;
const validFrom=Date.UTC(2028,0,1),validTo=validFrom+90*day;
const worker={kind:'WORKER',validFrom,validTo,scope:'direct',nameMatches:true,sharedWith:[]};

test('leaf validity includes notBefore, excludes notAfter and changes severity at exactly 30 and 7 days',()=>{
  for(const [now,expected] of [
    [validFrom-1,'notYetValid'],[validFrom,'ok'],
    [validTo-30*day-1,'ok'],[validTo-30*day,'warning'],
    [validTo-7*day-1,'warning'],[validTo-7*day,'critical'],
    [validTo-1,'critical'],[validTo,'expired'],[validTo+1,'expired']
  ])assert.equal(certificateStatus(worker,now),expected,String(now));
});

test('public certificate metadata rejects invalid windows, duplicate listeners, scopes and peer references',()=>{
  assert.deepEqual(publicCertificates([]),[]);
  for(const items of [null,{},[null],Array(1),[worker,worker],Array(4).fill(worker)])
    assert.throws(()=>publicCertificates(items),/入口证书/);
  for(const change of [
    {kind:'unknown'},{validFrom:'0'},{validTo:NaN},{validFrom:-Infinity},{validTo:validTo+0.5},
    {validFrom:-8640000000000001},{validTo:8640000000000001},{validTo:validFrom},{validTo:validFrom-1},
    {scope:'proxy'},{nameMatches:null},{nameMatches:1},{scope:'separate'},{scope:'unpublished'},
    {sharedWith:'APP'},{sharedWith:Array(1)},{sharedWith:['WORKER']},{sharedWith:['APP']},{sharedWith:['invalid']}
  ])assert.throws(()=>publicCertificates([{...worker,...change}]),/入口证书/);
});

test('public certificate metadata copies only approved fields and owns its peer lists',()=>{
  const inputs=[
    {...worker,sharedWith:['APP','APP'],status:'expired',path:'private',fingerprint:'private',
      get key(){throw Error('must not read key');}},
    {...worker,kind:'APP',scope:'separate',nameMatches:null,sharedWith:['WORKER']}
  ];
  const copy=publicCertificates(inputs);
  inputs[0].kind='MOBILE';
  inputs[0].sharedWith.length=0;
  assert.deepEqual(copy,[{...worker,sharedWith:['APP']},
    {...worker,kind:'APP',scope:'separate',nameMatches:null,sharedWith:['WORKER']}]);
  copy[1].sharedWith.pop();
  assert.deepEqual(inputs[1].sharedWith,['WORKER']);
});

const project=join(import.meta.dirname,'..');
const ip='192.168.1.50';
function issue(t){
  const temporary=join(project,'.local/tmp');
  mkdirSync(temporary,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(temporary,'certificates-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  copyFileSync(join(project,'ops/lan.mjs'),join(dir,'lan.mjs'));
  execFileSync(process.execPath,['lan.mjs',ip],{cwd:dir,env:{HOME:dir,TMPDIR:dir,PATH:process.env.PATH}});
  return {cert:join(dir,'lan/server.crt'),key:join(dir,'lan/server.key')};
}

test('listener plans match the IP SAN and group identical leaves across paths independently of advertised URLs',t=>{
  // Both leaves have the same IP SAN. Only the worker and phone use the same certificate.
  const a=issue(t),b=issue(t);
  const mobileCert=a.cert+'.copy';
  copyFileSync(a.cert,mobileCert);
  const env={
    WORKER_BIND:ip,WORKER_CERT:a.cert,WORKER_KEY:a.key,WORKER_URL:'https://'+ip+':9443/',
    APP_BIND:ip,APP_CERT:b.cert,APP_KEY:b.key,APP_URL:'https://'+ip+':8443',
    MOBILE_BIND:ip,MOBILE_CERT:mobileCert,MOBILE_KEY:a.key
  };
  const certificates=publicCertificates(planListeners(env).map(entry=>entry.certificate));
  const summaries=certificates.map(({kind,scope,nameMatches,sharedWith})=>[kind,scope,nameMatches,sharedWith]);
  assert.deepEqual(summaries.sort(([a],[b])=>a.localeCompare(b)),[
    ['APP','separate',null,[]],['MOBILE','direct',true,['WORKER']],['WORKER','direct',true,['MOBILE']]
  ]);
  for(const bind of ['0.0.0.0','::','::ffff:0.0.0.0']){
    const config={WORKER_BIND:bind,WORKER_CERT:a.cert,WORKER_KEY:a.key};
    for(const [url,scope] of [[undefined,'unpublished'],['https://worker.example.invalid','separate']]){
      const [{certificate}]=planListeners({...config,WORKER_URL:url});
      assert.equal(certificate.scope,scope);
      assert.equal(certificate.nameMatches,null);
    }
  }
});

async function controller(t,options){
  const admin=randomBytes(32).toString('hex'),metrics=randomBytes(32).toString('hex');
  const {server}=createPoolServer({file:':memory:',admin,metrics,workers:{},accountingEnv:{},recoveryEnv:{},...options});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const get=async(path,token)=>{
    const response=await fetch(base+path,{redirect:'error',headers:{authorization:'Bearer '+token}});
    assert.equal(response.status,200,path);
    return response;
  };
  return async()=>({
    state:await (await get('/api/state',admin)).json(),
    metrics:await (await get('/metrics',metrics)).text()
  });
}

test('administrator state and metrics track controller clock changes on the same running server',async t=>{
  let now=validFrom;
  const input={...worker,sharedWith:[],status:'expired'};
  const read=await controller(t,{clock:()=>now,tlsCertificates:[input]});
  input.validTo=validFrom+1;
  input.sharedWith.push('MOBILE');
  for(const [time,status,valid] of [
    [validFrom,'ok',1],[validTo-30*day,'warning',1],[validTo-7*day,'critical',1],
    [validTo,'expired',0],[validTo+1000,'expired',0],[validFrom-1000,'notYetValid',0]
  ]){
    now=time;
    const {state,metrics}=await read();
    assert.deepEqual(state.tlsCertificates,[{...worker,status}]);
    const samples=metrics.split('\n').filter(line=>line.startsWith('clawpool_tls_certificate_'));
    assert.ok(samples.includes('clawpool_tls_certificate_valid{kind="worker"} '+valid));
    assert.ok(samples.includes('clawpool_tls_certificate_remaining_seconds{kind="worker"} '+(validTo-now)/1000));
  }
});

test('proxy-only deployments and demos report no native certificates or expiry gauges',async t=>{
  for(const options of [
    {appUrl:'https://apps.example.invalid',workerUrl:'https://worker.example.invalid'},
    {demo:true,tlsCertificates:[worker],clock:()=>validTo}
  ]){
    const read=await controller(t,options);
    const {state,metrics}=await read();
    assert.deepEqual(state.tlsCertificates,[]);
    assert.doesNotMatch(metrics,/clawpool_tls_certificate_/);
  }
});
