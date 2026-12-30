import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,statSync,appendFileSync,writeFileSync,mkdirSync,unlinkSync,copyFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {releaseVersion} from '../lib/protocol.mjs';
import {locationStore} from '../lib/worker-network.mjs';
import {localShare} from '../lib/worker-share.mjs';
import {dirname,join} from 'node:path';
import {writeDispatchNotice,writeAccessRequest,readAccessRequest} from '../lib/dispatch-settings.mjs';
import {workerFixture} from '../qa/worker-fixture.mjs';
import {setPermission} from '../ops/worker-permission.mjs';

test('local Worker UI verifies the launch and preflight, redeems once and edits only the current revision',async t=>{
  let now=Date.now();
  const {panel,close,file,config,code,read}=await workerFixture({clock:()=>now});
  t.after(close);
  const {origin}=panel;
  assert.equal(panel.server.address().address,'127.0.0.1');
  const key=new URL(panel.url).hash.slice(1);
  const api=async(path,data={},status=200,headers={})=>{
    const r=await fetch(origin+'/api/'+path,{method:'POST',
      headers:{origin,authorization:'Bearer '+key,'content-type':'application/json',...headers},body:JSON.stringify(data)});
    const raw=await r.text();
    assert.ok(![code,key,'private-path','WORKER_TOKEN',...(existsSync(file)?[read().WORKER_TOKEN]:[])].some(s=>s&&raw.includes(s)));
    assert.equal(r.status,status,path+' '+(r.ok?'':JSON.parse(raw).error));
    assert.equal(r.headers.get('cache-control'),'no-store');
    return JSON.parse(raw);
  };
  await api('status',{},403,{authorization:''});
  await api('status',{},403,{origin:'https://example.invalid'});
  assert.equal((await fetch(origin+'/ops/server.env')).status,404);
  assert.equal((await fetch(origin+'/app.js')).status,200);
  const data=await api('status');
  assert.equal(data.localReady,true,JSON.stringify(data.openclaw.issues));
  assert.equal(data.config,null);
  assert.equal(data.openclaw.inventory[1].model,'example/quality');
  assert.deepEqual(data.openclaw.inventory.map(x=>x.name),['主助理','质量检查']);
  await api('check',{config:{...config,agents:['missing']}},400);
  await api('check',{config:{...config,url:'https://localhost',internal:true},ca:'invalid'},400);
  await api('check',{config:{...config,followAgents:true}},400);
  await api('check',{config,slotCeiling:1},400);
  await api('check',{config,followAgents:1},400);
  const first=await api('check',{config});
  now+=300001;
  await api('enroll',{ticket:first.ticket,code},400);
  assert.ok(!existsSync(file));
  const {ticket}=await api('check',{config});
  await api('enroll',{ticket,code,addressHours:2},400);
  await api('enroll',{ticket,code,addressHours:null},400);
  await api('enroll',{ticket,code});
  assert.equal((await api('status',{id:config.id})).network.addressHours,1);
  await api('enroll',{ticket,code},400);
  assert.equal(statSync(file).mode&0o777,0o600);
  await api('check',{config},400);
  const old=read(),id=config.id;
  const {config:saved}=await api('status',{id});
  assert.deepEqual(saved.tags,config.tags);
  assert.equal(saved.slotCeiling,null);
  assert.equal(saved.followAgents,false);
  const edit={id,revision:saved.revision,agents:['main','qc'],tags:['writing'],slots:4};
  await api('save',{...edit,url:'https://example.invalid'},400);
  await api('save',{...edit,tags:['invalid,tag']},400);
  await api('save',{...edit,agents:['main','missing']},400);
  for(const bad of [{slotCeiling:3},{slotCeiling:65},{slotCeiling:5.5},{slotCeiling:'8'},{followAgents:'1'},{followAgents:null}]){
    await api('save',{...edit,...bad},400);
  }
  assert.equal(read().AGENTS,'main');
  writeDispatchNotice(dirname(file),id,{slots:6,agents:['qc']});
  const {dispatchNotice:proposal}=await api('status',{id});
  assert.deepEqual(proposal.agents,['qc']);
  assert.equal(proposal.slots,6);
  writeDispatchNotice(dirname(file),id,null);
  const suggested={...edit,noticeRevision:proposal.revision,slotCeiling:6};
  await api('save',suggested,400);
  writeDispatchNotice(dirname(file),id,{slots:7,agents:['qc']});
  await api('save',suggested,400);
  assert.equal(read().AGENTS,'main');
  writeDispatchNotice(dirname(file),id,{slots:6,agents:['qc']});
  await api('save',suggested);
  assert.equal(read().WORKER_SLOT_CEILING,'6');
  assert.equal(read().WORKER_FOLLOW_AGENTS,'0');
  assert.equal(read().AGENTS,'main,qc');
  assert.equal(read().SLOTS,'4');
  assert.ok(read().WORKER_TOKEN===old.WORKER_TOKEN);
  await api('save',{...edit,slots:2},400);
  const {config:modified}=await api('status',{id});
  assert.equal(modified.slotCeiling,6);
  await api('save',{...edit,revision:modified.revision,followAgents:true,slotCeiling:64});
  const {config:following}=await api('status',{id});
  assert.equal(following.followAgents,true);
  assert.equal(following.slotCeiling,64);
  assert.deepEqual(following.agents,edit.agents);
  await api('save',{...edit,revision:following.revision,followAgents:false,slotCeiling:null});
  const {config:current}=await api('status',{id});
  assert.equal(current.followAgents,false);
  assert.equal(current.slotCeiling,null);
  assert.ok(read().WORKER_TOKEN===old.WORKER_TOKEN);
  appendFileSync(file,'# external change\n');
  await api('save',{...edit,revision:current.revision,slots:3},400);
  assert.equal(read().SLOTS,'4');
  await api('probe',{id});
  await api('service',{id,action:'repair',confirm:'wrong'},400);
  await api('service',{id,action:'unsupported',confirm:id},400);
  await api('close');
  assert.equal(panel.server.listening,false);
});

test('local upgrade authorization is managed-only, scoped to one profile and checked against its complete revision',async t=>{
  const {panel,file,config,code,close,read}=await workerFixture();
  t.after(close);
  const {origin}=panel,id=config.id,headers={origin,authorization:'Bearer '+new URL(panel.url).hash.slice(1),'content-type':'application/json'};
  async function api(action,body={},status=200){
    const response=await fetch(origin+'/api/'+action,{method:'POST',headers,body:JSON.stringify(body)});
    const raw=await response.text();
    assert.equal(response.status,status,action);
    for(const hidden of ['invalid-value','unrelated-value',code,existsSync(file)?read().WORKER_TOKEN:null]){
      if(hidden)assert.equal(raw.includes(hidden),false);
    }
    return JSON.parse(raw);
  }
  const profile=async()=>(await api('status',{id})).config;
  const {ticket}=await api('check',{config});
  await api('enroll',{ticket,code});
  const first=await profile();
  const request={id,confirm:id,versions:['2026.12.17','2026.12.17-2'],revision:first.revision};
  await api('upgrades',request,400);
  assert.equal(read().WORKER_MANAGED,undefined);
  appendFileSync(file,'WORKER_MANAGED=1\nWORKER_UPGRADES=invalid-value\nWORKER_SKILLS=unrelated-value\n');
  const before=read(),actual=await profile();
  assert.equal(actual.upgradeVersions,null);
  await api('upgrades',request,400);
  request.revision=actual.revision;
  for(const changes of [{confirm:'other'},{id:'other'},{revision:undefined},{versions:null},{versions:'2026.12.17'},
    {versions:['latest']},{versions:['2026.12.17','2026.12.17']},{versions:['2026.12.17\nWORKER_MANAGED=1']},
    {versions:Array.from({length:129},(_,i)=>'2026.12.17-'+i)},{managed:true},{action:'repair'}]){
    await api('upgrades',{...request,...changes},400);
  }
  assert.ok(JSON.stringify(read())===JSON.stringify(before));
  const saved=await api('upgrades',request);
  assert.match(saved.message,/未执行升级/);
  assert.equal(read().WORKER_UPGRADES,request.versions.join(','));
  assert.equal(statSync(file).mode&0o777,0o600);
  const modified=await profile();
  assert.deepEqual(modified.upgradeVersions,request.versions);
  await api('upgrades',{...request,versions:[]},400);
  await api('upgrades',{...request,revision:modified.revision,versions:[]});
  const after=read();
  assert.equal(after.WORKER_UPGRADES,'');
  for(const key of Object.keys(before))if(key!=='WORKER_UPGRADES')assert.ok(after[key]===before[key],key);
});

test('v2 bundle keeps the invitation separate from locally confirmed settings',async t=>{
  const {panel,home,close,file,config,code,read}=await workerFixture();
  t.after(close);
  const {origin}=panel;
  const api=async(path,body={},status=200)=>{
    const r=await fetch(origin+'/api/'+path,{method:'POST',headers:{origin,'content-type':'application/json',
      authorization:'Bearer '+new URL(panel.url).hash.slice(1)},body:JSON.stringify(body)});
    assert.equal(r.status,status);
    return r.json();
  };
  const preset=join(home,'接入配置.txt');
  const invitation={format:'clawpool-worker-v2',id:config.id,url:config.url,internal:false};
  const scope={agents:['qc'],tags:['review'],slots:3};
  const request={config:invitation,scope};
  writeFileSync(preset,JSON.stringify({...invitation,agents:['main','qc']}),{mode:0o600});
  const rejected=await api('status');
  assert.equal(rejected.preset,null);
  assert.match(rejected.presetIssue,/接入配置.txt/);
  writeFileSync(preset,JSON.stringify(invitation)+'\n');
  const before=await api('status');
  assert.deepEqual(before.preset,invitation);
  assert.equal(before.presetIssue,'');
  assert.equal(before.config,null);
  assert.deepEqual(before.openclaw.agents,['main','qc']);
  for(const invalid of [{config:invitation},{config:{...invitation,slots:2},scope},{config,scope},
    {...request,scope:{...scope,id:'other'}},{...request,scope:{...scope,agents:['missing']}},
    {...request,scope:{...scope,followAgents:true}},{...request,scope:{...scope,agents:[]}}]){
    await api('check',invalid,400);
  }
  const {ticket}=await api('check',request);
  assert.ok(!existsSync(file));
  const confirmed=await api('enroll',{ticket,code,addressHours:0});
  assert.equal((await api('status')).network.addressHours,0);
  assert.match(confirmed.message,/调度端勾选智能体并开启接单/);
  assert.equal(read().AGENTS,'qc');
  assert.equal(read().TAGS,'review');
  assert.equal(read().SLOTS,'3');
  assert.equal(read().WORKER_FOLLOW_AGENTS,undefined);
  assert.equal(read().WORKER_SLOT_CEILING,undefined);
  assert.equal((await api('status')).preset,null);
});

test('new enrollment records explicit dispatch consent with the original private credential',async t=>{
  const {panel,close,config,code,read}=await workerFixture();
  t.after(close);
  const {origin}=panel;
  const api=async(path,body)=>{
    const r=await fetch(origin+'/api/'+path,{method:'POST',headers:{origin,'content-type':'application/json',
      authorization:'Bearer '+new URL(panel.url).hash.slice(1)},body:JSON.stringify(body)});
    assert.equal(r.status,200);
    return r.json();
  };
  const {ticket}=await api('check',{config,followAgents:true,slotCeiling:8});
  await api('enroll',{ticket,code});
  const stored=read();
  assert.equal(stored.WORKER_FOLLOW_AGENTS,'1');
  assert.equal(stored.WORKER_SLOT_CEILING,'8');
  assert.equal(stored.SLOTS,'2');
  assert.equal(stored.AGENTS,'main');
  const {config:saved}=await api('status',{id:config.id});
  assert.equal(saved.followAgents,true);
  assert.equal(saved.slotCeiling,8);
});

async function requestFixture(t,withPolicy=true){
  const {panel,file,config,code,close,read,home}=await workerFixture({withPolicy});
  t.after(close);
  const {origin}=panel,id=config.id,dir=dirname(file);
  const headers={origin,authorization:'Bearer '+new URL(panel.url).hash.slice(1),'content-type':'application/json'};
  const api=async(action,body={},status=200)=>{
    const r=await fetch(origin+'/api/'+action,{method:'POST',headers,body:JSON.stringify(body)});
    const value=await r.json();
    assert.equal(r.status,status,action+' '+(value.error??''));
    if(existsSync(file))assert(!JSON.stringify(value).includes(read().WORKER_TOKEN));
    return value;
  };
  const {ticket}=await api('check',{config});
  await api('enroll',{ticket,code,addressHours:0});
  const args=[dir,id,config.url,read().WORKER_TOKEN];
  const propose=(version=releaseVersion)=>writeAccessRequest(...args,{version,operation:randomUUID(),expiresAt:Date.now()+3600000});
  const decision=()=>readAccessRequest(...args)?.decision;
  const prepare=async()=>{
    const {config,accessRequest}=await api('status',{id});
    return {id,revision:config.revision,operation:accessRequest.operation,preview:accessRequest.preview,
      confirm:id,decision:'accepted',hourly:false};
  };
  return {api,dir,id,home,file,read,args,propose,decision,prepare};
}

test('standing upgrade delegation requires local consent, never replays a proposal and can be revoked independently',async t=>{
  const {api,home,dir,id,file,read,propose,decision,prepare}=await requestFixture(t);
  copyFileSync(new URL('../lib/worker-installer.mjs',import.meta.url),join(home,'lib/worker-installer.mjs'));
  const select=({config,upgradeAccess},enabled=true)=>({id,confirm:id,enabled,
    revision:config.revision,accessRevision:upgradeAccess?.revision});
  const first=await api('status');
  assert.equal(first.upgradeAccess,null);
  setPermission(dir,id,true);
  await api('upgradeAccess',select(first),400);
  setPermission(dir,id,false);
  appendFileSync(file,'WORKER_MANAGED=1\n');
  const off=await api('status');
  assert.equal(off.upgradeAccess,null);
  await api('upgradeAccess',select(off),400);
  setPermission(dir,id,true);
  propose();
  const ready=await api('status'),request=select(ready),before=read();
  assert.equal(ready.upgradeAccess.enabled,false);
  for(const malformed of [{id:'other'},{confirm:'other'},{enabled:'1'},{hourly:true},{grants:{profileV1:true}},
    {accessRevision:null},{revision:undefined},{enabled:false}]){
    await api('upgradeAccess',{...request,...malformed},400);
  }
  await api('upgradeAccess',request);
  const on=await api('status');
  assert.equal(on.upgradeAccess.enabled,true);
  assert.equal(decision(),'pending');
  assert.equal(on.accessRequest.operation,ready.accessRequest.operation);
  assert.deepEqual(on.delegation,ready.delegation);
  assert.deepEqual(on.remote,ready.remote);
  assert.deepEqual(on.share,ready.share);
  assert.deepEqual(on.policy.permissions,ready.policy.permissions);
  assert.deepEqual(on.network,ready.network);
  await api('upgradeAccess',{...request,enabled:false},400);
  await api('access',await prepare());
  assert.equal(decision(),'accepted');
  await api('upgradeAccess',select(on,false));
  const revoked=await api('status');
  assert.equal(revoked.upgradeAccess.enabled,false);
  assert.equal(revoked.remoteUpdate.enabled,true);
  assert.equal(revoked.share.volumeMode,'write');
  assert.equal(revoked.delegation.grants.upgrades,true);
  assert.equal(revoked.network.addressHours,0);
  assert.deepEqual(read(),before);
  await api('upgradeAccess',select(revoked));
  const active=await api('status');
  setPermission(dir,id,false);
  await api('upgradeAccess',select(active,false),400);
  assert.equal((await api('status')).upgradeAccess,null);
  setPermission(dir,id,true);
  const restored=await api('status');
  assert.equal(restored.upgradeAccess.enabled,false);
  assert.notEqual(restored.upgradeAccess.revision,active.upgradeAccess.revision);
  await api('upgradeAccess',select(active),400);
  appendFileSync(file,'# configuration revision changed\n');
  await api('upgradeAccess',select(restored),400);
  appendFileSync(file,'WORKER_OUTBOX=0\n');
  const paused=await api('status');
  assert.equal(paused.config.outbox,false);
  await api('upgradeAccess',select(paused),400);
});

test('a missing upgrade delegation module leaves other local controls available',async t=>{
  const {api,home,dir,id,file}=await requestFixture(t,false);
  copyFileSync(new URL('../lib/worker-installer.mjs',import.meta.url),join(home,'lib/worker-installer.mjs'));
  unlinkSync(join(home,'lib/worker-delegation.mjs'));
  appendFileSync(file,'WORKER_MANAGED=1\n');
  setPermission(dir,id,true);
  const {config,remoteUpdate,upgradeAccess}=await api('status');
  assert.equal(remoteUpdate.enabled,true);
  assert.equal(upgradeAccess,null);
  await api('upgradeAccess',{id,confirm:id,enabled:true,revision:config.revision},400);
  await api('upgrades',{id,confirm:id,versions:['2026.12.17'],revision:config.revision});
});

test('local approval requires a fresh matching upgrade request and never grants on its own',async t=>{
  const {api,file,id,read,args,propose,decision,prepare}=await requestFixture(t);
  assert.equal((await api('status')).accessRequest,null);
  propose();
  const initial=await prepare();
  await api('access',initial,400);
  assert.equal(decision(),'pending');
  appendFileSync(file,'WORKER_MANAGED=1\nWORKER_UPGRADES=2026.12.17\n');
  const env=read();
  await api('access',initial,400);
  const active=await prepare();
  for(const changes of [{confirm:'other'},{operation:randomUUID()},{preview:null},{decision:'custom'},
    {hourly:1},{grants:{mac:true}},{confirm:undefined},{revision:'wrong'}]){
    await api('access',{...active,...changes},400);
  }
  const location=locationStore(...args);
  location.setNative(false);
  await api('access',active,400);
  const disabled=await prepare();
  await api('access',{...disabled,hourly:true},400);
  const unchanged=await api('status');
  assert(!Object.values(unchanged.delegation.grants).some(Boolean));
  assert(!Object.values(unchanged.remote.grants).some(Boolean));
  assert.equal(unchanged.share.volumeMode,'off');
  assert.equal(unchanged.policy.permissions.mac,false);
  assert.equal(unchanged.network.enabled,false);
  await api('access',{...disabled,decision:'declined'});
  await api('access',disabled,400);
  assert.equal(decision(),'declined');
  assert.equal((await api('status')).accessRequest,null);
  propose('2.0.0');
  const mismatch=await prepare();
  await api('access',mismatch,400);
  assert.deepEqual(read(),env);
});

test('scoped approval preserves custom shares and permits deliberate recovery after a partial save',async t=>{
  const {api,dir,id,home,file,read,args,propose,decision,prepare}=await requestFixture(t);
  appendFileSync(file,'WORKER_MANAGED=1\nWORKER_UPGRADES=2026.12.17\n');
  const env=read();
  propose();
  const old=await prepare();
  const disk=localShare(...args,()=>[{id:'main',workspace:join(home,'workspace')}]);
  const before=disk.save('initial','read',['main'],'read',[],'read');
  await api('access',old,400);
  const fresh=await prepare();
  const lock=join(dir,'.worker-delegation',id+'.remote.json.pending');
  mkdirSync(dirname(lock),{mode:0o700,recursive:true});
  writeFileSync(lock,'busy',{mode:0o600});
  const partial=await api('access',fresh,400);
  assert.match(partial.error,/已保存.*设备配置.*智能体托管.*远程管理.*未确认/);
  assert.equal(decision(),'pending');
  assert.deepEqual(disk.state(),before);
  unlinkSync(lock);
  await api('access',fresh,400);
  const retry=await prepare();
  await api('access',{...retry,hourly:true});
  const after=await api('status');
  assert.equal(decision(),'accepted');
  assert.equal(after.accessRequest,null);
  assert(Object.values(after.delegation.grants).every(Boolean));
  assert(Object.values(after.remote.grants).every(Boolean));
  assert.deepEqual(after.policy.permissions,{runtime:true,mac:true,providers:[]});
  assert.equal(after.network.addressHours,1);
  const saved=disk.state();
  assert.deepEqual(saved,{...before,revision:saved.revision,volumeMode:'write'});
  assert.throws(()=>disk.setVolumeMode(before.revision,'off'));
  assert.deepEqual(read(),env);
  await api('access',retry,400);
});

test('missing device policy skips that scope and approval leaves manual addresses unchanged',async t=>{
  const {api,file,propose,prepare,decision}=await requestFixture(t,false);
  appendFileSync(file,'WORKER_MANAGED=1\n');
  propose();
  const request=await prepare();
  await api('access',request);
  assert.equal(decision(),'accepted');
  const status=await api('status');
  assert.equal(status.network.addressHours,0);
  assert.equal(status.policy,null);
  assert.equal(status.share.volumeMode,'write');
  assert.equal(status.delegation.grants.upgrades,true);
});
