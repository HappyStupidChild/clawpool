import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFileSync,copyFileSync,existsSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {workerFixture} from '../qa/worker-fixture.mjs';

// Real panel, auth, enrollment, Worker profile and shared schema. Keep the
// synthetic local policy store inside the disposable Worker's home.
test('local device permission panel scopes writes by both revisions and never returns credential fields',async t=>{
  const {panel,file,home,config,code,read,close}=await workerFixture();
  t.after(close);
  const {origin}=panel,{id}=config;
  const headers={origin,authorization:'Bearer '+new URL(panel.url).hash.slice(1),'content-type':'application/json'};
  const api=async(path,body,expected=200)=>{
    const response=await fetch(origin+'/api/'+path,{method:'POST',headers,body:JSON.stringify(body)});
    const raw=await response.text();
    assert.equal(response.status,expected,path);
    for(const marker of ['private-value','private-path','apiKey','WORKER_TOKEN',code,existsSync(file)&&read().WORKER_TOKEN]){
      if(marker)assert(!raw.includes(marker));
    }
    return JSON.parse(raw);
  };
  for(const name of ['claw-config','mac-settings','device-settings']){
    const relative='lib/'+name+'.mjs';
    copyFileSync(join(import.meta.dirname,'..',relative),join(home,relative));
  }
  const moduleFile=join(home,'lib/device-policy.mjs');
  writeFileSync(moduleFile,[
    'export let count=0;',
    'export const view={revision:"a".repeat(64),reason:"private-value",apiKey:"private-value",',
    'permissions:{runtime:false,mac:false,providers:[]},providers:[',
    '{id:"local",baseUrl:"http://localhost:11434",editable:true},',
    '{id:"cloud",baseUrl:"https://cloud.example/api",editable:true,apiKey:"private-value"},',
    '{id:"old",baseUrl:"https://host.example/v1?token=private-value",editable:true},',
    '{id:"clawpool-team",baseUrl:"",editable:true,create:true},',
    '{id:"bound",baseUrl:"https://bound.example/v1",editable:true,profile:true},',
    '{id:"forged",baseUrl:"",editable:true,create:true}]};',
    'export async function panelPolicy(){return view;}',
    'export async function savePanelPolicy(dir,id,rev,p){',
    'if(rev!==view.revision||id!=="mini-test"||dir!==import.meta.dirname.replace(/lib$/,"ops"))throw Error("private-value");',
    'count++;view.revision=String(count).repeat(64);view.permissions=p;}',
  ].join('\n'),{flag:'wx'});
  const helper=await import(moduleFile);
  const {ticket}=await api('check',{config});
  await api('enroll',{ticket,code});
  const unmanaged=await api('status',{id});
  assert.equal(unmanaged.policy,null);
  const permissions={runtime:true,mac:true,providers:[{id:'cloud',urls:['https://cloud.example/api'],keys:true}]};
  const request={id,revision:unmanaged.config.revision,policyRevision:helper.view.revision,permissions,confirm:id};
  await api('policy',request,400);
  appendFileSync(file,'WORKER_MANAGED=1\n');
  const before=read();
  const data=await api('status',{id});
  assert.equal(data.policy.reason,'');
  assert.equal(data.policy.providers[1].baseUrl,'https://cloud.example/api');
  assert.deepEqual(data.policy.providers[2],{id:'old',baseUrl:'',editable:false});
  await api('policy',request,400);
  request.revision=data.config.revision;
  for(const patch of [{confirm:'another'},{policyRevision:'f'.repeat(64)},{id:'other'},{revision:undefined},
    {permissions:{...permissions,runtime:1}},{permissions:{...permissions,secret:'private-value'}},{extra:true}]){
    await api('policy',{...request,...patch},400);
  }
  for(const bad of [{id:'absent'},{id:'old'},{keys:1},{urls:[]},{urls:['https://bad.example/api?token=private-value']},
    {urls:['https://user:private-value@example.com']},{urls:['http://host.example/api']},
    {id:'local',urls:['http://localhost:11434']},{urls:Array(9).fill('https://x.example')},{apiKey:'private-value'}]){
    const providers=[{...permissions.providers[0],...bad}];
    await api('policy',{...request,permissions:{...permissions,providers}},400);
  }
  assert.equal(data.policy.providers[3].create,true);
  assert.equal(data.policy.providers[3].editable,true);
  assert.equal(data.policy.providers[4].profile,true);
  assert.equal(data.policy.providers[5].editable,false);
  for(const grant of [
    {id:'clawpool-team',urls:['https://cloud.example/api'],keys:false},
    {id:'clawpool-team',urls:['http://localhost:11434'],keys:true},
    {id:'bound',urls:['https://cloud.example/api'],keys:true},
    {id:'bound',urls:['https://bound.example/v1','https://cloud.example/api'],keys:true},
    {id:'forged',urls:['https://cloud.example/api'],keys:true}
  ])await api('policy',{...request,permissions:{...permissions,providers:[grant]}},400);
  permissions.providers.push({id:'clawpool-team',urls:['https://cloud.example/api'],keys:true},
    {id:'bound',urls:['https://bound.example/v1'],keys:true});
  assert.equal(helper.count,0);
  await api('policy',request);
  assert.deepEqual(helper.view.permissions,permissions);
  await api('policy',{...request,permissions:{runtime:false,mac:false,providers:[]}},400);
  helper.view.providers.splice(1,1);
  request.policyRevision=helper.view.revision;
  const changed={id:'cloud',urls:['https://new.example/api'],keys:true};
  await api('policy',{...request,permissions:{...permissions,providers:[changed]}},400);
  await api('policy',{...request,permissions:{runtime:false,mac:false,providers:[]}});
  assert.equal(helper.count,2);
  assert.deepEqual(helper.view.permissions,{runtime:false,mac:false,providers:[]});
  assert.deepEqual(read(),before);
});

test('unavailable local policy module leaves enrollment, profile and upgrade control readable',async t=>{
  const {panel,file,config,code,close}=await workerFixture();
  t.after(close);
  const {origin}=panel;
  const headers={origin,authorization:'Bearer '+new URL(panel.url).hash.slice(1),'content-type':'application/json'};
  const api=(path,body)=>fetch(origin+'/api/'+path,{method:'POST',headers,body:JSON.stringify(body)});
  const {ticket}=await (await api('check',{config})).json();
  assert.equal((await api('enroll',{ticket,code})).status,200);
  appendFileSync(file,'WORKER_MANAGED=1\nWORKER_UPGRADES=2026.12.17\n');
  const {policy,config:current}=await (await api('status',{id:config.id})).json();
  assert.equal(policy,null);
  assert.deepEqual(current.upgradeVersions,['2026.12.17']);
  const denied=await api('policy',{id:config.id,confirm:config.id,revision:current.revision,permissions:{}});
  assert.equal(denied.status,400);
});

test('local editor persists the real scoped policy, detects provider drift and does not edit OpenClaw',async t=>{
  const {panel,file,home,config,code,read,close}=await workerFixture();
  t.after(close);
  const {origin}=panel,{id}=config;
  const headers={origin,authorization:'Bearer '+new URL(panel.url).hash.slice(1),'content-type':'application/json'};
  const api=async(path,body,expected=200)=>{
    const response=await fetch(origin+'/api/'+path,{method:'POST',headers,body:JSON.stringify(body)});
    const text=await response.text();
    assert.equal(response.status,expected,path);
    assert(!text.includes('private-example')&&!text.includes(home));
    return JSON.parse(text);
  };
  const {ticket}=await api('check',{config});
  await api('enroll',{ticket,code});
  appendFileSync(file,'WORKER_MANAGED=1\nWORKER_MODELS=clawpool-local/newmodel\n');
  const before=read();
  for(const name of ['claw-config','mac-settings','device-settings','device-policy']){
    const relative='lib/'+name+'.mjs';
    copyFileSync(join(import.meta.dirname,'..',relative),join(home,relative));
  }
  const bin=join(home,'bin/openclaw'),path=join(home,'test.json');
  const raw=JSON.stringify({models:{providers:{
    existing:{baseUrl:'https://cloud.example/v1',apiKey:'private-example',models:[{id:'first'}]},
  }}});
  writeFileSync(path,raw,{mode:0o600});
  const script=readFileSync(bin,'utf8').replace('set -eu\n',[
    'set -eu',
    'case "$*" in',
    '  "config file --json") printf \'{"path":"%s/test.json"}\\n\' "$HOME";exit 0;;',
    '  "models status --json") echo \'{"auth":{"providers":[{"provider":"existing","profiles":{"count":1}}]}}\';exit 0;;',
    'esac','',
  ].join('\n'));
  writeFileSync(bin,script);
  const view=await api('status',{id});
  assert.equal(view.policy.providers.find(p=>p.id==='existing')?.profile,true);
  assert(view.policy.providers.find(p=>p.id==='clawpool-local')?.create);
  const permissions={runtime:false,mac:true,providers:[{id:'clawpool-local',urls:['https://edge.example/v1'],keys:true}]};
  const request={id,revision:view.config.revision,confirm:id,policyRevision:view.policy.revision,permissions};
  await api('policy',request);
  const stored=join(home,'ops','.device-policy',id+'.json');
  assert.equal(statSync(stored).mode&0o777,0o600);
  assert.deepEqual(JSON.parse(readFileSync(stored,'utf8')).permissions,permissions);
  assert.equal(readFileSync(path,'utf8'),raw);
  const refreshed=await api('status',{id});
  assert.deepEqual(refreshed.policy.permissions,permissions);
  appendFileSync(path,'\n');
  await api('policy',{...request,policyRevision:refreshed.policy.revision,permissions:{...permissions,mac:false}},400);
  assert.deepEqual(JSON.parse(readFileSync(stored,'utf8')).permissions,permissions);
  assert.deepEqual(before,read());
});
