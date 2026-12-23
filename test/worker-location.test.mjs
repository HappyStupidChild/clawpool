import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {localAddresses,addressLiteral,sharedFix,locationStore} from '../lib/worker-network.mjs';
test('bounded local IPs without OS identifiers, duplicate, link-local or loopback addresses',()=>{
  assert.equal(addressLiteral('::ffff:10.1.1.1'),'10.1.1.1');
  assert.deepEqual(localAddresses(()=>({lo0:[{address:'127.0.0.1'}],en1:[
    {address:'10.0.0.9',mac:'hidden'},{address:'::1'},{address:'169.254.1.2'},
    {address:'fd00::ab'},{address:'fe80::ab'},{address:'::ffff:10.0.0.9'}],
    docker0:[{address:'172.17.0.1'}]})),['10.0.0.9','fd00::ab']);
  assert.deepEqual(localAddresses(()=>{throw Error()}),[]);
});
test('local location defaults on, expires, binds to enrollment and stays off across restarts',t=>{
  const dir=mkdtempSync(join(tmpdir(),'location-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=(key='sample')=>locationStore(dir,'mini-01','https://office.example',key);
  const now=Date.now(),fix={lat:0,lon:0,accuracy:130,at:now};
  assert.equal(store().enabled(),true);
  assert.equal(store().read(),null);
  store().save(fix);
  const folder=join(dir,'.worker-location');
  assert.equal(statSync(join(folder,readdirSync(folder)[0])).mode&0o777,0o600);
  assert.equal(store('another').read(),null);
  assert.deepEqual(store().read(),fix);
  assert.equal(store().read(now+86400000),null);
  assert.equal(store().enabled(),true);
  store().save(null);
  assert.equal(store().enabled(),false);
  assert.equal(store().read(),null);
  store().save(true);
  assert.equal(store().enabled(),true);
  for(const bad of [{lat:91},{lon:-181},{at:now-86400000},{at:now+61000},{accuracy:-1},{lat:'9'}])
    assert.equal(sharedFix({...fix,...bad},now),null);
});
