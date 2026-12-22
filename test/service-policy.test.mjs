import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {Pool} from '../lib/pool.mjs';
import {Access,master} from '../lib/access.mjs';
import {components,containerRoster,localReport} from '../lib/local-status.mjs';
import {ServicePolicy} from '../lib/service-policy.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {inspectLocal} from '../ops/local-diagnostics.mjs';

function fixture(t,workerUrl){
  const parent=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(parent,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(parent,'service-policy-'));
  const now=Date.now(),file=join(dir,'report.json');
  const p=new Pool({clock:()=>now,enabled:new Set()});
  new Access(p);
  const policy=new ServicePolicy(p,file,workerUrl);
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})});
  const inventory={
    engine:true,edgeConfigured:false,hosts:[],
    containers:containerRoster.map(({id})=>({id,status:'missing',health:'unknown',restart:'unknown'})),
    queues:[{id:'redis',state:'ok'},{id:'temporal',state:'error'}]
  };
  const up=id=>Object.assign(inventory.containers.find(c=>c.id===id),{status:'running',
    health:['pool','redis','db'].includes(id)?'healthy':'none',restart:'unless-stopped'});
  up('pool');
  const report={checkedAt:now,version:releaseVersion,inventory,checks:components.map(id=>({
    id,state:['startup','pool'].includes(id)?'ok':'error',detail:'本机检查'
  }))};
  const save=()=>writeFileSync(file,JSON.stringify(report),{mode:0o600});
  save();
  return {policy,report,file,save,p,now,inventory,up};
}
const row=(report,id)=>report.checks.find(c=>c.id===id);

test('the automatic policy counts detected deployment groups and checks each queue independently',t=>{
  const {policy,up,save,inventory}=fixture(t);
  let view=policy.read(master);
  assert.deepEqual(view.locked,['pool']);
  assert.deepEqual(view.required,['pool']);
  assert.equal(view.available,true);
  assert.equal(view.containers.length,10);
  assert.equal(new Set(view.containers.map(c=>c.project)).size,6);
  assert.equal(view.checks.length,12);
  assert.equal(row(view,'docker').state,'ok');
  assert.equal(row(view,'startup').required,true);
  assert.equal(row(view,'gateway').required,false);
  assert.equal(view.containers.find(c=>c.id==='db').status,'missing');
  up('redis');
  inventory.hosts.push('worker');
  save();
  view=policy.read(master);
  assert.deepEqual(view.required,['pool','redis','worker']);
  assert.equal(row(view,'redis').state,'ok');
  assert.equal(row(view,'temporal').required,false);
  const summary=policy.diagnostics(master);
  assert.equal(summary.checks.length,11);
  assert.equal(row(summary,'queues').state,'ok');
  assert.equal(row(summary,'queues').required,true);
  up('grafana');
  save();
  view=policy.read(master);
  assert.ok(view.required.includes('monitor'));
  assert.equal(row(view,'docker').state,'error');
  up('prometheus').restart='no';
  save();
  assert.equal(row(policy.read(master),'docker').state,'warn');
});

test('saved scope persists, includes mandatory ingress and preserves actual optional state',t=>{
  const {policy,up,save,inventory,p,file}=fixture(t);
  up('redis').status='exited';
  save();
  assert.equal(row(policy.read(master),'docker').state,'error');
  const body={required:['pool','worker'],revision:0};
  const result=policy.change(master,body);
  assert.equal(result.revision,1);
  assert.equal(row(result,'docker').state,'ok');
  const redis=result.containers.find(c=>c.id==='redis');
  assert.equal(redis.required,false);
  assert.equal(redis.status,'exited');
  assert.deepEqual(new ServicePolicy(p,file).read(master),result);
  assert.equal(p.sql('SELECT count(*) n FROM audits').get().n,1);
  assert.throws(()=>policy.change(master,body),{status:409});
  inventory.edgeConfigured=true;
  save();
  assert.deepEqual(policy.read(master).locked,['pool','edge']);
  assert.throws(()=>policy.change(master,{...body,revision:1}),{status:409});
  inventory.edgeConfigured=false;
  up('edge').status='exited';
  save();
  assert.deepEqual(policy.read(master).locked,['pool','edge']);
  assert.ok(policy.read(master).required.includes('edge'));
  assert.equal(row(policy.read(master),'docker').state,'error');
  assert.equal(p.sql('SELECT count(*) n FROM audits').get().n,1);
});
test('configured private Worker endpoint keeps ingress in scope when its container is absent',t=>{
  const {policy}=fixture(t,'https://192.168.42.12:9443');
  assert.deepEqual(policy.read(master).locked,['pool','edge']);
  assert.equal(row(policy.read(master),'docker').state,'error');
});

test('scope writes reject unauthorized users, old revisions, stale reports and invalid IDs',t=>{
  const {policy,report,save}=fixture(t);
  const valid={required:['pool'],revision:0};
  for(const user of [null,{id:'operator',role:'operator'},{id:'disabled',role:'admin'}]){
    assert.throws(()=>policy.read(user),{status:403});
    assert.throws(()=>policy.change(user,valid),{status:403});
    assert.throws(()=>policy.diagnostics(user),{status:403});
  }
  for(const invalid of [null,{},[],{...valid,extra:'args'},...[
    [],['worker'],['pool','pool'],['pool','queues'],['pool','__proto__'],['pool',null]
  ].map(required=>({required,revision:0}))])
    assert.throws(()=>policy.change(master,invalid),{status:400});
  report.inventory.engine=false;
  save();
  assert.equal(policy.read(master).available,false);
  assert.throws(()=>policy.change(master,valid),{status:409});
  report.inventory.engine=true;
  report.checkedAt-=180000;
  save();
  assert.equal(policy.read(master).stale,true);
  assert.throws(()=>policy.change(master,valid),{status:409});
});
test('legacy and malformed inventory cannot inject details or interfere with existing diagnostics',t=>{
  const {policy,report,inventory,save,file,now}=fixture(t);
  const secret='private-wire-path';
  inventory.containers[0].name=secret;
  inventory.containers[0].ports=secret;
  inventory.queues[0].detail=secret;
  inventory.hosts.push(secret);
  report.certificateMonitor={reason:'unconfigured',state:'unknown',trusted:false,
    logsAvailable:false,root:null,leaf:null,intermediate:null,events:[],scopeKey:'a'.repeat(64)};
  save();
  assert.ok(!JSON.stringify(policy.read(master)).includes(secret));
  assert.ok(!JSON.stringify(policy.diagnostics(master)).includes('scopeKey'));
  assert.equal(policy.diagnostics(master).certificateMonitor.reason,'unconfigured');
  assert.equal(policy.read(master).containers[0].name,'clawpool-pool-1');
  inventory.containers[0].health=secret;
  save();
  assert.equal(policy.read(master).available,false);
  assert.equal(policy.diagnostics(master).checks.length,11);
  delete report.inventory;
  save();
  assert.deepEqual(policy.diagnostics(master),localReport(file,now));
  assert.throws(()=>policy.change(master,{required:['pool'],revision:0}),{status:409});
});
test('the Mac observer limits inventory to status enums and never reports raw Docker metadata',async()=>{
  const loop='127.0.0.1',secret='private-wire-path';
  const io={containers:()=>({
    pool:{status:'running',health:'healthy',restart:'unless-stopped',ports:{'4310/tcp':[{HostIp:loop,HostPort:'4310'}]}},
    redis:{status:'running',health:'healthy',restart:'always',ports:{'6379/tcp':[{HostIp:loop,HostPort:'6379'}]}},
    hbbs:{status:secret,health:secret,restart:secret,ports:{},source:secret}
  }),readAgents:()=>({worker:{configured:true,running:false},bullmq:{running:true,keep:true}}),
  lan:()=>null,addresses:()=>[loop],http:()=>null,tcp:()=>true};
  const {inventory}=await inspectLocal(io);
  assert.ok(!JSON.stringify(inventory).includes(secret));
  assert.ok(!JSON.stringify(inventory).includes(loop));
  assert.deepEqual(inventory.hosts,['worker']);
  assert.deepEqual(inventory.queues,[{id:'redis',state:'ok'},{id:'temporal',state:'error'}]);
  assert.equal(inventory.containers.find(c=>c.id==='hbbs').status,'unknown');
  const unknown=await inspectLocal({...io,containers:()=>null});
  assert.equal(unknown.inventory.engine,false);
  assert.ok(unknown.inventory.containers.every(c=>c.status==='unknown'));
});
