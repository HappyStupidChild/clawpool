import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,symlinkSync,readdirSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {rootCertificates} from 'node:tls';
import {startupRisk,checkLocation,backgroundProbe,helloDetails,preflight} from '../ops/worker-preflight.mjs';
import {waitForWorkerOutput} from '../ops/worker-service.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

const temp=t=>{
  const location=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(location,{recursive:true});
  const folder=mkdtempSync(join(location,'preflight-'));
  t.after(()=>rmSync(folder,{force:true,recursive:true}));
  return folder;
};
test('macOS protected paths include aliases but not similarly named safe directories',t=>{
  const home=temp(t), risk=path=>startupRisk(join(home,path),home,'darwin');
  for(const folder of ['Desktop','Documents','Downloads']){
    mkdirSync(join(home,folder,'worker'),{recursive:true});
    assert.match(risk(folder+'/worker'),/受|macOS/);
    assert.match(risk(folder.toLowerCase()),/ClawPool/);
    assert.equal(risk(folder+'-archive/worker'),'');
    assert.equal(startupRisk(join(home,folder),home,'linux'),'');
  }
  symlinkSync(join(home,'Desktop','worker'),join(home,'alias'));
  assert.ok(risk('alias'));
  for(const folder of ['ClawPool/mini','Library/Application Support/ClawPool','dev/Desktop'])assert.equal(risk(folder),'');
  assert.throws(()=>checkLocation({risk:risk('alias')}),/未修改启动项/);
  assert.doesNotThrow(()=>checkLocation({risk:risk('alias'),existing:true}));
});
test('Node handshake uses a single anonymous POST, detects response timeout and allows foreground-only CLI',async t=>{
  let count=0;
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await(const c of req)chunks.push(c);
    assert.equal(Buffer.concat(chunks).toString(),'{}');
    assert.equal(req.method,'POST');
    assert.equal(req.url,'/api/worker/hello');
    assert.equal(req.headers.authorization,undefined);
    if(++count===1)res.end(JSON.stringify({service:'ClawPool',purpose:'worker',version:releaseVersion}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  const result=await preflight(origin,rootCertificates,{background:false});
  assert.deepEqual(result,{version:releaseVersion,background:false,certificateExpiresAt:null});
  await assert.rejects(helloDetails(origin,rootCertificates,{timeout:250}),/超时/);
  assert.equal(count,2);
});
test('one-shot LaunchAgent uses no credentials, times out separately before JS, and is unloaded after errors',async t=>{
  const base=temp(t);
  for(const mode of ['loaded','network','no-start','timeout','bootstrap']){
    let clock=0,folder,label;
    const calls=[];
    async function ctl(action,domain,plist){
      calls.push(action);
      if(action==='bootout'){
        assert.equal(domain,'gui/'+process.getuid()+'/'+label);
        return;
      }
      const content=readFileSync(plist,'utf8');
      label=content.match(/<key>Label<\/key><string>(.+?)<\/string>/)[1];
      folder=dirname(plist);
      assert.match(label,/^local\.clawpool\.preflight\./);
      assert.match(content,/<key>KeepAlive<\/key><false\/>/);
      assert.doesNotMatch(content,/\.env|TOKEN|\.crt|https:|worker\.mjs/);
      assert.deepEqual(JSON.parse(readFileSync(join(folder,'target'),'utf8')),{endpoint:'https://localhost:9443',pem:null});
      if(mode==='bootstrap')throw Error('launch error');
      if(mode==='no-start')return;
      writeFileSync(join(folder,'started'),'');
      if(mode==='timeout')return;
      writeFileSync(join(folder,'result'),JSON.stringify(mode==='network'?{error:'EHOSTUNREACH'}:
        {version:releaseVersion,certificateExpiresAt:'2031-01-01T00:00:00.000Z'}));
    }
    const attempt=backgroundProbe('https://localhost:9443',rootCertificates,
      {ctl,base,clock:()=>clock,sleep:async()=>{clock+=2000}});
    if(mode==='loaded')assert.ok((await attempt).background);
    else await assert.rejects(attempt,({network:/EHOSTUNREACH/,'no-start':/未能读取/,timeout:/握手超时/,bootstrap:/未能启动/})[mode]);
    assert.deepEqual(calls,mode==='bootstrap'?['bootstrap']:['bootstrap','bootout']);
    assert.deepEqual(readdirSync(base),[]);
  }
});
test('unchanged or empty log is not evidence of a successful restart',async()=>{
  let now=0;
  const delay=async ms=>{now+=ms};
  assert.equal(await waitForWorkerOutput('',{stamp:()=>'',delay}),false);
  assert.equal(now,5000);
  assert.equal(await waitForWorkerOutput('old',{stamp:()=>'old',delay}),false);
  assert.equal(await waitForWorkerOutput('old',{stamp:()=>now<10200?'old':'fresh',delay}),true);
});
