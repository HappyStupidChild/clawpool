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

import {nativeMonitor,sampleMac} from '../lib/native-location.mjs';
import {primaryAddress} from '../lib/worker-network.mjs';
test('primary address excludes tunnels and virtual adapters and prefers the active LAN',()=>{
  const addresses=()=>({utun3:[{address:'10.1.1.1'}],bridge0:[{address:'192.168.1.1'}],
    en0:[{address:'10.0.0.3'}],en1:[{address:'fd00::6'},{address:'192.168.50.27'}]});
  assert.deepEqual(primaryAddress(addresses,'en1'),['192.168.50.27']);
  assert.deepEqual(primaryAddress(()=>({utun0:[{address:'10.1.2.3'}]})),[]);
  assert.deepEqual(primaryAddress(()=>({en0:[{address:'fd00::2'}]})),['fd00::2']);
});
test('macOS helper starts via LaunchServices without accessing location in self-test mode',{skip:process.platform!=='darwin'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'location-app-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  assert.deepEqual(await sampleMac(dir,'--self-test'),{status:'appReady'});
});
test('schedule, remote refresh, consent revocation and late fix cancellation',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'location-native-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=locationStore(dir,'mini','https://example.org','example');
  let now=Date.now(),calls=0,status='ready',resolve;
  const m=nativeMonitor(store,{clock:()=>now,sample:async()=>{
    calls++;
    if(status==='pending')await new Promise(r=>{resolve=r});
    return {status,at:now,lat:34.000123,lon:108.777,accuracy:15};
  }});
  await m.tick();assert.equal(m.report().fix.lat,34);assert.equal(m.report().fix.accuracy,100);
  await m.tick();assert.equal(calls,1);
  now+=3600000;await m.tick();assert.equal(calls,2);
  const request='01234567-1234-1234-1234-123456789abc';
  status='denied';await m.tick(request);
  assert.equal(m.report().locationAck,request);assert.equal(m.report().fix,null);
  await m.tick(request);assert.equal(calls,3);
  now+=3600000;status='pending';const wait=m.tick();
  store.setNative(false);status='ready';resolve();await wait;
  assert.equal(m.report().native,'off');assert.equal(m.report().fix,null);
  await m.tick();assert.equal(calls,4);
  store.setNative(true);await m.tick();assert.equal(calls,5);
  assert.ok(m.report().fix);
  store.setNative(false);assert.equal(m.report().fix,null);
  const restart=locationStore(dir,'mini','https://example.org','example');
  assert.equal(restart.nativeState(now).enabled,false);
});

test('address lookup is tied to a requested fix, rejects stale samples and honors opt out',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'address-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=locationStore(dir,'mini','https://example.org','example');
  const at=Date.now(),fix={lat:31.23,lon:121.474,accuracy:100,at};
  let calls=0;
  const m=nativeMonitor(store,{clock:()=>at,sample:async()=>({...fix,status:'ready'}),
    resolve:async()=>{calls++;return '上海市黄浦区人民广场附近'}});
  await m.tick();
  assert.equal(calls,0);
  const id='01234567-1234-1234-1234-123456789abc';
  await m.tick(id,at-1);
  assert.equal(calls,0);
  await m.tick(id.replace('0','1'),at);
  assert.equal(m.report().fix.address,'上海市黄浦区人民广场附近');
  assert.equal(calls,1);
  assert.equal(sharedFix({...fix,address:'<img>'},at).address,undefined);
  store.setNative(false);
  assert.equal(m.report().fix,null);
});
