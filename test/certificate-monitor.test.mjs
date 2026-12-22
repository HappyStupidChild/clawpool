import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,X509Certificate} from 'node:crypto';
import {EventEmitter,once} from 'node:events';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {connect,createServer} from 'node:tls';
import {collectCertificates} from '../ops/certificate-monitor.mjs';

const ip='192.168.33.42',hour=3600_000;
function fixture(t){
  const root=join(import.meta.dirname,'..'),temp=join(root,'.local/tmp');
  mkdirSync(temp,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(temp,'cert-monitor-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  copyFileSync(join(root,'ops/lan.mjs'),join(dir,'lan.mjs'));
  execFileSync(process.execPath,['lan.mjs',ip],{cwd:dir,env:{HOME:dir,TMPDIR:dir,PATH:process.env.PATH},stdio:'pipe'});
  copyFileSync(join(dir,'lan/root.crt'),join(dir,'worker-lan-root.crt'));
  writeFileSync(join(dir,'worker-lan.env'),'CLAWPOOL_PRIVATE_IP='+ip,{mode:0o600});
  return dir;
}

test('certificate observer refuses unconfigured, nonlocal or non-private targets before Docker or TLS',async()=>{
  let probes=0;
  const io={addresses:()=>[ip,'127.0.0.1','203.0.113.1'],logs:()=>probes++,dial:()=>probes++};
  const absent=await collectCertificates({...io,read:()=>{throw Object.assign(Error(),{code:'ENOENT'})}});
  assert.equal(absent.state,'unknown');
  assert.equal(absent.reason,'unconfigured');
  for(const value of ['','192.168.33.99','gateway.local','127.0.0.1','203.0.113.1','::1']){
    const report=await collectCertificates({...io,read:()=> 'CLAWPOOL_PRIVATE_IP='+value});
    assert.equal(report.state,'error');
    assert.equal(report.reason,'badConfig');
    assert.equal(report.scopeKey,null);
  }
  assert.equal(probes,0);
});

test('real loopback TLS probe pins the local CA and verifies the configured IP without sending data',async t=>{
  const dir=fixture(t);
  const cert=readFileSync(join(dir,'lan/server.crt')),ca=readFileSync(join(dir,'lan/root.crt'));
  const root=new X509Certificate(ca),leaf=new X509Certificate(cert);
  let bytes=0;
  const server=createServer({cert,key:readFileSync(join(dir,'lan/server.key'))},
    socket=>socket.on('data',chunk=>{bytes+=chunk.length}));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const observed=[];
  const io={dir,addresses:()=>[ip,'192.168.33.41'],logs:()=>'',dial(options){
    observed.push(options);
    return connect({...options,host:'127.0.0.1',port:server.address().port});
  }};
  const report=await collectCertificates(io);
  assert.equal(report.trusted,true);
  assert.equal(report.scopeKey,createHash('sha256').update(ip+'\n'+root.fingerprint256).digest('hex'));
  assert.equal(report.leaf.until,leaf.validToDate.getTime());
  assert.equal(report.root.until,root.validToDate.getTime());
  assert.equal(report.intermediate,null);
  assert.equal(observed[0].host,ip);
  assert.equal(observed[0].port,9443);
  assert.equal(observed[0].rejectUnauthorized,true);
  assert.equal(observed[0].ca,root.toString());
  writeFileSync(join(dir,'worker-lan.env'),'CLAWPOOL_PRIVATE_IP=192.168.33.41');
  const mismatch=await collectCertificates(io);
  assert.equal(mismatch.reason,'untrusted');
  assert.equal(mismatch.trusted,false);
  assert.equal(mismatch.leaf,null);
  assert.notEqual(mismatch.scopeKey,report.scopeKey);
  assert.equal(bytes,0);
  const path=join(dir,'worker-lan-root.crt');
  rmSync(path);
  symlinkSync(join(dir,'lan/root.crt'),path);
  assert.equal((await collectCertificates(io)).reason,'missingRoot');
  rmSync(path);
  writeFileSync(path,Buffer.concat([ca,ca]),{mode:0o600});
  const badRoot=await collectCertificates(io);
  assert.equal(badRoot.reason,'missingRoot');
  assert.equal(badRoot.scopeKey,null);
  assert.equal(observed.length,2);
});

test('trusted short-lived Caddy chain, renewal evidence, alerts and bounded history',async t=>{
  const dir=fixture(t);
  const root=new X509Certificate(readFileSync(join(dir,'lan/root.crt')));
  const start=root.validFromDate.getTime(),from=start+2*24*hour;
  const now=from+6*hour,until=from+12*hour;
  const line=(at,overrides={})=>JSON.stringify({identifier:ip,logger:'tls.renew',issuer:'local',
    ts:at/1000,msg:'certificate renewed successfully',level:'info',extra:'private-diagnostic',...overrides});
  const issued=line(from-8*hour,{logger:'tls.obtain',msg:'certificate obtained successfully'});
  const renewed=line(from+922),failed=line(from+hour,{msg:'could not get certificate from issuer',
    level:'error',error:'private-exception'});
  const dial=(caEnd=from+7*24*hour)=>()=>{
    const cert={ca:false,checkIP:host=>host===ip,validFromDate:new Date(from),validToDate:new Date(until),
      issuerCertificate:{ca:true,validFromDate:new Date(start),validToDate:new Date(caEnd)}};
    const socket=Object.assign(new EventEmitter(),{authorized:true,getPeerX509Certificate:()=>cert,destroy(){}});
    queueMicrotask(()=>socket.emit('secureConnect'));
    return socket;
  };
  const collect=(changes={})=>collectCertificates({dir,addresses:()=>[ip],now:()=>now,
    logs:()=>renewed,dial:dial(),...changes});
  const healthy=await collect({logs:()=>[
    'malformed','{',"{}",renewed,issued,renewed,line(from-3*24*hour),line(now+hour),line(now,{ts:'123'}),
    line(now,{logger:'http'}),line(now,{msg:'renewing certificate'}),line(now,{issuer:'other'}),
    line(now,{identifier:'192.168.33.43'}),line(now,{extra:'x'.repeat(8192)})
  ].join('\n')});
  assert.equal(healthy.state,'ok');
  assert.equal(healthy.reason,'healthy');
  assert.equal(healthy.logsAvailable,true);
  assert.equal(healthy.trusted,true);
  assert.deepEqual(healthy.leaf,{from,until});
  assert.deepEqual(healthy.intermediate,{from:start,until:from+7*24*hour});
  assert.equal(healthy.expectedRenewAt,from+8*hour);
  assert.deepEqual(healthy.events,[{at:from+922,kind:'renewed'},{at:from-8*hour,kind:'issued'}]);
  const bounded=await collect({logs:()=>Array.from({length:60},(_,i)=>line(from+i)).join('\n')});
  assert.equal(bounded.events.length,32);
  assert.equal(bounded.events.at(-1).at,from+28);
  for(const [state,reason,opts] of [
    ['unknown','noLogs',{logs:()=>{throw Error('private-exception')}}],
    ['unknown','pending',{logs:()=>issued}],
    ['unknown','pending',{logs:()=>''}],
    ['unknown','pending',{logs:()=>line(from-8*hour)}],
    ['ok','healthy',{logs:()=>[renewed,line(from-1000,{level:'error'})].join('\n')}],
    ['warn','renewFailed',{logs:()=>[failed,renewed].join('\n')}],
    ['warn','expiring',{now:()=>until-hour,logs:()=>null}],
    ['warn','caExpiring',{dial:dial(now+hour)}],
    ['error','expired',{now:()=>until}],
    ['error','expired',{dial:dial(now)}],
    ['error','expired',{now:()=>root.validToDate.getTime()}],
    ['error','untrusted',{now:()=>start-1000}],
    ['error','untrusted',{dial:()=>{throw Object.assign(Error(),{code:'UNABLE_TO_VERIFY_LEAF_SIGNATURE'})}}],
    ['error','expired',{dial:()=>{throw Object.assign(Error(),{code:'CERT_HAS_EXPIRED'})}}],
    ['error','offline',{dial:()=>{throw Error('private-exception')}}]
  ]){
    const r=await collect(opts);
    assert.equal(r.reason,reason);
    assert.equal(r.state,state);
    if(state==='error'){
      assert.equal(r.trusted,false);
      assert.equal(r.leaf,null);
      assert.equal(r.intermediate,null);
    }
    if(reason==='noLogs')assert.equal(r.logsAvailable,false);
    for(const secret of [ip,dir,'private-diagnostic','private-exception',root.fingerprint256,'BEGIN CERTIFICATE'])
      assert.ok(!JSON.stringify(r).includes(secret));
  }
});
