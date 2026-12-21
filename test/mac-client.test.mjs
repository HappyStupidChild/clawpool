import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {checkedConfig,chooseAccess,configure} from '../ops/mac-client.mjs';

const host='192.168.30.4';
const server={host,relay:host+':21117',key:Buffer.alloc(32,2).toString('base64'),api:''};
const worker={format:'clawpool-worker-v1',id:'sample',url:'https://'+host+':9443',agents:['main'],tags:[],slots:2,internal:true};
test('private Mac kit requires matching endpoints and accepts no credentials',()=>{
  assert.deepEqual(checkedConfig(worker,server),{host,id:'sample'});
  const registration={format:'clawpool-worker-v2',id:worker.id,url:worker.url,internal:true};
  assert.deepEqual(checkedConfig(registration,server),{host,id:'sample'});
  for(const fields of [{agents:['main']},{tags:[]},{slots:2},{internal:1},{code:'123'},{url:'https://192.168.30.8:9443'}])
    assert.throws(()=>checkedConfig({...registration,...fields},server));
  for(const fields of [{id:'../bad'},{code:'123'},{internal:false},{id:'SERVER'},{slots:8},{url:'https://127.0.0.1:4310'}])
    assert.throws(()=>checkedConfig({...worker,...fields},server));
  for(const fields of [{host:'0.0.0.0'},{relay:'other'},{password:'123'},{'approve-mode':'password'},{api:'https://example.com'},{key:'not a public key'}])
    assert.throws(()=>checkedConfig(worker,{...server,...fields}));
});
test('initial client setup requires click approval and preserves every existing directory',t=>{
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true});
  const dir=mkdtempSync(join(tmp,'rd-setup-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const dest=join(dir,'new'),file=join(dest,'RustDesk2.toml');
  assert.ok(configure(dest,worker,server));
  const config=readFileSync(file,'utf8');
  assert.match(config,/approve-mode = "click"/);
  assert.doesNotMatch(config,/password|trusted_devices/);
  assert.equal(statSync(file).mode&0o777,0o600);
  assert.equal(configure(dest,worker,{...server,key:Buffer.alloc(32,5).toString('base64')}),false);
  assert.equal(configure(dest,worker,server,'password'),false);
  assert.equal(readFileSync(file,'utf8'),config);
  const alias=join(dir,'alias');
  symlinkSync(dest,alias);
  assert.equal(configure(alias,worker,server),false);
});
test('only an interactive local approval for the exact node can select password verification',async()=>{
  const ask=(answer,ttyIn=true,ttyOut=true)=>{
    const input=new PassThrough(),output=new PassThrough();
    input.isTTY=ttyIn;output.isTTY=ttyOut;
    const result=chooseAccess(worker.id,input,output);
    input.end(answer+'\n');
    return result;
  };
  assert.equal(await ask(''),'click');
  assert.equal(await ask('授权 sample',false),'click');
  assert.equal(await ask('授权 sample',true,false),'click');
  await assert.rejects(ask('yes'),/未确认访问方式/);
  await assert.rejects(ask('授权 other'),/未确认访问方式/);
  assert.equal(await ask('授权 sample'),'password');
});
test('unattended setup selects only permanent authentication without provisioning any secrets',t=>{
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true});
  const dir=mkdtempSync(join(tmp,'rd-approved-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const dest=join(dir,'new'),file=join(dest,'RustDesk2.toml');
  assert.throws(()=>configure(dest,worker,server,'password-click'),/未知远控方式/);
  assert.ok(configure(dest,worker,server,'password'));
  const config=readFileSync(file,'utf8');
  assert.match(config,/^approve-mode = "password"$/m);
  assert.match(config,/^verification-method = "use-permanent-password"$/m);
  assert.doesNotMatch(config,/password\s*=|trusted_devices|allow-logon-screen-password/);
  for(const key of ['file-transfer','tunnel','terminal','clipboard'])
    assert.ok(config.includes('enable-'+key+' = "N"'));
  assert.equal(statSync(file).mode&0o777,0o600);
  assert.equal(configure(dest,worker,server),false);
  assert.equal(readFileSync(file,'utf8'),config);
});
