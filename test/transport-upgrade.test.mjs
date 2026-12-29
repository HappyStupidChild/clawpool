// Real controller HTTP routes and SQLite, synthetic heartbeat inventory.
// No OpenClaw binary, actual Mac endpoint, Docker instance or package registry.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {request} from 'node:http';
import {createPoolServer,describeTransport} from '../lib/http.mjs';
import {workerTransport} from '../lib/worker-network.mjs';
import {master} from '../lib/access.mjs';
import {newerOpenClaw,openClawRelease,upgradeList} from '../lib/protocol.mjs';

const token=()=>randomBytes(32).toString('base64url');
const endpoint='192.168.53.42:9443',workerUrl='https://'+endpoint;
const now=Date.UTC(2027,0,1),current='2026.9.30',target='2026.10.1',next='2026.10.1-2';
const command=(nodes,version=target,requestId='upgrade-1')=>({nodes,kind:'upgrade',args:{version},requestId});
async function fixture(t){
  const admin=token(),workers={mac1:token(),mac2:token(),mac3:token()};
  const {server,pool}=createPoolServer({admin,workers,file:':memory:',workerUrl,
    clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const issue=role=>pool.access.issue({id:'member-'+role,role,department:'North',agents:['main']},master).token;
  const operator=issue('operator'),employee=issue('employee'),viewer=issue('viewer');
  // Explicit Host headers test the listener's own routing category without
  // sending any traffic to those addresses or resolving their names.
  async function api(path,body,who=admin,status=200,headers={}){
    const result=await new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:server.address().port,path:'/api/'+path,
        agent:false,method:body===undefined?'GET':'POST',signal:AbortSignal.timeout(5000),
        headers:{authorization:'Bearer '+who,'content-type':'application/json',...headers}},res=>{
        let raw='';
        res.setEncoding('utf8');
        res.on('data',text=>{raw+=text});
        res.on('end',()=>resolve({status:res.statusCode,raw}));
        res.on('error',reject);
      });
      req.on('error',reject);
      req.end(JSON.stringify(body));
    });
    assert.equal(result.status,status,path+' expected '+status+', received '+result.status);
    assert.ok(!result.raw.includes(who));
    return JSON.parse(result.raw);
  }
  const beat=(id,overrides={},headers={},extra={},status=200)=>api('worker/heartbeat',{
    id,instance:'worker-'+id,agents:['main'],tags:[],cpu:1,memory:2,slots:2,running:[],mock:false,
    machine:{ready:true,gateway:true,managed:true,version:current,checkedAt:now,skills:[],agents:[{id:'main'}],
      fingerprint:createHash('sha256').update(id).digest('hex'),...overrides},...extra
  },workers[id],status,headers);
  const state=who=>api('state',undefined,who);
  const machine=async(id,who)=>(await state(who)).nodes.find(n=>n.id===id).machine;
  const counts=()=>['operations','operation_batches','operation_members','audits']
    .map(table=>pool.sql('SELECT count(*) n FROM '+table).get().n);
  const operation=id=>pool.sql('SELECT status,message FROM operations WHERE id=?').get(id);
  return {api,beat,state,machine,admin,workers,operator,employee,viewer,counts,operation};
}

test('Worker reports categories only for supported credential-free control origins',()=>{
  for(const [expected,origins] of [
    ['loopback',['http://localhost:4310','http://127.0.0.1:4310','http://[::1]']],
    ['loopback-tls',['https://localhost','https://[::1]:8443','https://127.0.0.1']],
    ['private-tls',[workerUrl,'https://10.0.0.2','https://172.16.0.9','https://172.31.255.1',
      'https://169.254.14.5','https://scheduler.local','https://[fd00::1]']],
    ['https',['https://scheduler.example.org','https://172.15.0.1','https://172.32.1.1','https://[2001:db8::1]']],
    [undefined,['invalid','ftp://localhost','http://192.168.53.42','http://insecure.example.org',
      'https://user:pass@example.org','https://user@localhost','https://example.org/path','https://example.org/?query=1',
      'https://example.org/#invalid']]
  ])for(const input of origins)assert.equal(workerTransport(input),expected,input);
});

test('the ingress label requires a matching private HTTPS host and port, with explicit and inferred paths separated',()=>{
  function read(host,transport,{secure=true,headers={},published=workerUrl}={}){
    const machine={transport,transportInferred:true};
    describeTransport({headers:{host,...headers},socket:{encrypted:secure}},machine,published);
    return machine;
  }
  assert.deepEqual(read(endpoint,'private-tls'),{transport:'worker-lan'});
  assert.deepEqual(read(endpoint,'private-tls',{secure:false,headers:{'x-forwarded-proto':'https'}}),
    {transport:'worker-lan'});
  assert.deepEqual(read(endpoint,undefined),{transport:'worker-lan',transportInferred:true});
  assert.deepEqual(read(endpoint,'loopback'),{transport:'loopback'});
  assert.deepEqual(read(endpoint,'https'),{transport:'https'});
  assert.deepEqual(read(endpoint,'private-tls',{secure:false}),{transport:'private-tls'});
  for(const host of ['192.168.53.42:443','192.168.53.43:9443','example.org:9443']){
    assert.deepEqual(read(host,'private-tls'),{transport:'private-tls'});
    assert.deepEqual(read(host,undefined),{transport:'https',transportInferred:true});
  }
  assert.deepEqual(read('example.org:9443',undefined,{published:'https://example.org:9443'}),
    {transport:'https',transportInferred:true});
  for(const invalid of ['worker-lan','unknown',{},null,7,'http://private/']){
    assert.deepEqual(read('example.org',invalid,{secure:false}),{});
    assert.deepEqual(read('127.0.0.1:4310',invalid,{secure:false}),{transport:'loopback',transportInferred:true});
  }
  assert.deepEqual(read('localhost:4310',undefined,{secure:false,headers:{'x-forwarded-for':'192.168.53.22'}}),{});
});

test('accepted heartbeats update transport, rejected ones keep the prior category, and staff-only upgrade grants stay scoped',async t=>{
  const {beat,state,machine,operator,viewer,employee}=await fixture(t);
  const lan={host:endpoint,'x-forwarded-proto':'https'};
  await beat('mac1',{transport:'private-tls',transportInferred:true,upgradeVersions:[target,next,target]},lan);
  await beat('mac2',{},lan);
  await beat('mac3',{transport:'loopback',upgradeVersions:[target]});
  for(const actor of [undefined,operator]){
    const m=await machine('mac1',actor);
    assert.equal(m.transport,'worker-lan');
    assert.equal(m.transportInferred,false);
    assert.deepEqual(m.upgradeVersions,[target,next]);
    assert.ok(!JSON.stringify(m).includes(endpoint));
    const old=await machine('mac2',actor);
    assert.equal(old.transport,'worker-lan');
    assert.equal(old.transportInferred,true);
    assert.ok(!Object.hasOwn(old,'upgradeVersions'));
    assert.equal((await machine('mac3',actor)).transport,'loopback');
  }
  assert.ok(!Object.hasOwn(await machine('mac1',viewer),'upgradeVersions'));
  assert.deepEqual((await state(employee)).nodes,[]);
  await beat('mac1',{transport:'loopback'},{},{instance:'different-instance'},409);
  assert.equal((await machine('mac1')).transport,'worker-lan');
  await beat('mac2',{transport:'https',transportInferred:true},{host:'example.org','x-forwarded-proto':'https'});
  const other=await machine('mac2');
  assert.equal(other.transport,'https');
  assert.equal(other.transportInferred,false);
  await beat('mac3',{transport:'private-url-value',managed:false,upgradeVersions:[target]},{host:'example.org'});
  const safe=await machine('mac3');
  assert.ok(!Object.hasOwn(safe,'transport'));
  assert.deepEqual(safe.upgradeVersions,[]);
  assert.ok(!JSON.stringify(safe).includes('private-url-value'));
});

test('OpenClaw version comparison is numeric and the fixed upgrade allowlist fails closed',()=>{
  for(const [a,b] of [[current,target],[target,next],['2026.9.30-9','2026.9.30-10'],['2026.12.31','2027.1.1']]){
    assert.ok(newerOpenClaw(a,b));
    assert.ok(!newerOpenClaw(b,a));
  }
  for(const same of [current,'2026.09.30','2026.9.30-0'])assert.ok(!newerOpenClaw(current,same));
  for(const invalid of ['latest','v2026.10.1','2026.10.1-beta','2026.10.1-00000','1.0.0',null,{},123]){
    assert.equal(openClawRelease(invalid),false);
    assert.ok(!newerOpenClaw(current,invalid));
    assert.deepEqual(upgradeList([target,invalid]),[]);
  }
  assert.deepEqual(upgradeList([target,target,next]),[target,next]);
  assert.deepEqual(upgradeList(Array(129).fill(target)),[]);
});

test('HTTP preflight rejects invalid upgrades atomically including an ineligible last member, then deduplicates the valid request',async t=>{
  const {beat,api,admin,operator,employee,viewer,counts,machine,operation}=await fixture(t);
  const body=command(['mac1','mac2']);
  await beat('mac1',{upgradeVersions:[target,next]});
  await beat('mac2');
  const before=counts();
  for(const user of [viewer,employee])await api('commands',body,user,403);
  for(const args of [{},{version:'latest'},{version:target,force:true},{version:[target]}])
    await api('commands',{...body,args},admin,400);
  await api('commands',command(['mac1','mac1']),admin,400);
  assert.match((await api('commands',body,admin,409)).error,/未上报升级授权/);
  for(const invalid of [[],[target,'latest'],Array(129).fill(target),target,null]){
    await beat('mac2',{upgradeVersions:invalid});
    assert.deepEqual((await machine('mac2')).upgradeVersions,[]);
    assert.match((await api('commands',body,operator,409)).error,/WORKER_UPGRADES/);
  }
  for(const entry of [{upgradeVersions:[next]},{managed:false},{version:'unknown'},
    {version:target},{version:'2026.11.12'}]){
    await beat('mac2',{upgradeVersions:[target],...entry});
    await api('commands',body,admin,409);
  }
  assert.deepEqual(counts(),before);
  await beat('mac2',{upgradeVersions:[target,next]});
  const batch=await api('commands',body,admin,201);
  assert.equal(batch.status,'queued');
  assert.equal(batch.ids.length,2);
  const saved=counts();
  const repeated=await api('commands',body,admin);
  assert.equal(repeated.duplicate,true);
  assert.deepEqual(repeated.ids,batch.ids);
  assert.equal(repeated.batchId,batch.batchId);
  await api('commands',command(body.nodes,next),admin,409);
  await api('commands',command(['mac2','mac1']),admin,409);
  await api('commands',command(['mac1'],target,'new-request'),admin,409);
  assert.deepEqual(counts(),saved);
  const first=await beat('mac1',{upgradeVersions:[target]});
  assert.deepEqual(first.command,{id:batch.ids[0],kind:'upgrade',args:{version:target}});
  assert.equal((await beat('mac1',{upgradeVersions:[target]})).command,undefined);
  const ack=await beat('mac1',{version:target,upgradeVersions:[]},{},{receipt:{id:batch.ids[0],ok:true}});
  assert.equal(ack.ack,batch.ids[0]);
  assert.equal(operation(batch.ids[0]).status,'done');
  assert.equal((await beat('mac2',{upgradeVersions:[next]})).command,undefined);
  assert.equal(operation(batch.ids[1]).status,'cancelled');
  assert.equal((await api('commands',body,admin)).batchId,batch.batchId);
  assert.deepEqual(counts(),saved);
});

test('operator upgrades require approval and recheck actual local authorization and version on delivery',async t=>{
  const {beat,api,admin,operator,operation}=await fixture(t);
  const nodes=['mac1','mac2','mac3'];
  for(const id of nodes)await beat(id,{upgradeVersions:[target]});
  const batch=await api('commands',command(nodes),operator,201);
  assert.equal(batch.status,'pending');
  assert.equal((await beat('mac1',{upgradeVersions:[target]})).command,undefined);
  for(const id of batch.ids){
    const approve='commands/'+id+'/approve';
    await api(approve,{},operator,403);
    await api(approve,{expectedStatus:'pending'},admin);
    await api(approve,{},admin,409);
  }
  const changes=[{managed:false,upgradeVersions:[target]},{version:target,upgradeVersions:[target]},{}];
  for(const [index,id] of nodes.entries()){
    assert.equal((await beat(id,changes[index])).command,undefined);
    assert.equal(operation(batch.ids[index]).status,'cancelled');
    assert.match(operation(batch.ids[index]).message,/升级授权|管理权限|版本/);
    assert.equal((await beat(id,{upgradeVersions:[target]})).command,undefined);
  }
});

test('network observations are admin-only, scoped to accepted heartbeats and kept separate from site labels', async t=>{
  const {api,beat,state,operator,employee,viewer}=await fixture(t);
  const headers={'x-forwarded-proto':'https','x-forwarded-for':'192.168.50.27'};
  const fix={at:now,lat:31.214277,lon:121.478721,accuracy:34,extra:'ignore'};
  const presence={native:'ready',automatic:true,panel:'current',addresses:['192.168.50.27','127.0.0.1','10.90.0.3','::1','2001:db8::1','fe80::2%en1','not-IP','192.168.50.27'],fix};
  await beat('mac1',{},headers,{presence});
  const node=async()=> (await state()).nodes.find(n=>n.id==='mac1');
  const first=await node();
  assert.deepEqual(first.presence.addresses,['192.168.50.27']);
  assert.deepEqual(first.presence.fix,{at:now,lat:31.214,lon:121.479,accuracy:100});
  assert.equal(first.presence.forwarded,undefined);
  await beat('mac1',{},headers,{instance:'other',presence:{}},409);
  assert.deepEqual((await node()).presence,first.presence);
  await api('network-regions',{revision:0,rules:['192.168.0.0/16 中国','192.168.50.0/24 上海 1 区']});
  assert.equal((await node()).presence.region,'上海 1 区');
  await api('network-regions',{revision:1,rules:['192.168.50.1/24 invalid']},undefined,400);
  await api('network-regions',{revision:0,rules:[]},undefined,409);
  await api('nodes/mac1/locate',{});
  await api('nodes/mac1/locate',{},undefined,409);
  const requested=await beat('mac1',{},headers,{presence});
  assert.equal(requested.locationRequest.length,36);
  assert.equal((await node()).presence.requested,true);
  await beat('mac1',{},headers,{presence:{...presence,locationAck:requested.locationRequest}});
  assert.equal((await node()).presence.requested,false);
  await beat('mac1',{},headers,{presence:{...presence,addressLookup:true,addressBusy:true,addressHours:6}});
  assert.equal((await node()).presence.resolving,true);
  assert.equal((await node()).presence.addressHours,6);
  await api('nodes/mac1/locate',{addressAt:now},undefined,409);
  await beat('mac1',{},headers,{presence:{...presence,addressLookup:true,addressHours:-99}});
  assert.equal((await node()).presence.addressHours,null);
  await beat('mac1',{},headers,{presence:{...presence,addressLookup:true,addressHours:1,
    fix:{...fix,address:'示例街道',addressUpdated:now}}});
  assert.equal((await node()).presence.fix.addressUpdated,now);
  const data={site:'上海办公室 A 区',revision:0};
  const path='nodes/mac1/site';
  await api(path,data);
  assert.equal((await node()).site,data.site);
  await api(path,data,undefined,409);
  for(const who of [operator,employee,viewer]){
    const visible=await state(who);
    assert.doesNotMatch(JSON.stringify(visible),/192\.168\.50\.27|上海办公室 A 区|示例街道|121\.479/);
    await api(path,{site:'',revision:1},who,403);
    await api('nodes/mac1/locate',{},who,403);
    await api('network-regions',{revision:1,rules:[]},who,403);
    assert.equal(visible.networkRegions,undefined);
  }
  await beat('mac1',{}, {...headers,'x-forwarded-for':'1.2.3.4, 5.6.7.8'});
  assert.equal((await node()).presence.fix,null);
  assert.equal((await node()).presence.forwarded,undefined);
  assert.equal((await node()).site,data.site);
  await api(path,{site:'',revision:1});
  assert.equal((await node()).site,'');
});

test('a verified stable candidate preserves every fixed permission, hidden from viewers',async t=>{
  const {beat,machine,viewer}=await fixture(t);
  const fixedUpgradeVersions=Array.from({length:128},(_,i)=>'2026.10.2-'+(i+1));
  const upgradeVersions=[target,...fixedUpgradeVersions];
  const report={fixedUpgradeVersions,upgradeVersions,managedStable:target,
    delegation:{create:false,agents:false,slots:false,models:false,skills:false,upgrades:true,
      allowedAgents:[],allowedModels:[],availableModels:[],allowedSkills:[],removable:[]},
    upgradeCheck:{cliVersion:current,gatewayVersion:current,latestVersion:target,checkedAt:now,healthy:true,pending:false,split:false}};
  await beat('mac1',report);
  const m=await machine('mac1');
  assert.deepEqual(m.fixedUpgradeVersions,fixedUpgradeVersions);
  assert.deepEqual(m.upgradeVersions,upgradeVersions);
  const visible=await machine('mac1',viewer);
  for(const key of ['fixedUpgradeVersions','managedStable','upgradeVersions'])assert.ok(!Object.hasOwn(visible,key));
  await beat('mac1',{...report,managedStable:next});
  assert.deepEqual((await machine('mac1')).upgradeVersions,[]);
});
