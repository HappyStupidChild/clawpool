import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {checkedConfig,configure} from '../ops/mac-client.mjs';

const host='192.168.30.4';
const server={host,relay:host+':21117',key:Buffer.alloc(32,2).toString('base64'),api:''};
const worker={format:'clawpool-worker-v1',id:'sample',url:'https://'+host+':9443',agents:['main'],tags:[],slots:2,internal:true};
test('private Mac kit requires matching endpoints and accepts no credentials',()=>{
  assert.deepEqual(checkedConfig(worker,server),{host,id:'sample'});
  for(const fields of [{id:'../bad'},{code:'123'},{internal:false},{id:'SERVER'},{slots:8},{url:'https://127.0.0.1:4310'}])
    assert.throws(()=>checkedConfig({...worker,...fields},server));
  for(const fields of [{host:'0.0.0.0'},{relay:'other'},{password:'123'},{api:'https://example.com'},{key:'not a public key'}])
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
  assert.equal(readFileSync(file,'utf8'),config);
  const alias=join(dir,'alias');
  symlinkSync(dest,alias);
  assert.equal(configure(alias,worker,server),false);
});
