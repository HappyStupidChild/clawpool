import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,statSync,appendFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {writeDispatchNotice} from '../lib/dispatch-settings.mjs';
import {workerFixture} from '../qa/worker-fixture.mjs';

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
  await api('enroll',{ticket,code});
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
  const confirmed=await api('enroll',{ticket,code});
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
