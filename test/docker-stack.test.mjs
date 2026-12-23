import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
import {resolve} from 'node:path';
import {localGatewayStatus,plan, running, probe, controllerProbe, checkMounts, startServices, buildHint} from '../ops/docker-stack.mjs';
import {createPoolServer} from '../lib/http.mjs';

test('Docker commands require an explicit deployment target and reject extra options',()=>{
  assert.deepEqual(plan([]),{action:'check',targets:['pool','redis','temporal','monitor','gateway','remote']});
  assert.deepEqual(plan(['build']),{action:'build',targets:['pool']});
  assert.deepEqual(plan(['offline','pool']),{action:'offline',targets:['pool']});
  assert.deepEqual(plan(['up','redis']),{action:'up',targets:['redis']});
  assert.deepEqual(plan(['pull','all']).targets,plan([]).targets);
  for(const args of [['pull'],['status'],['up'],['up','all'],['up','--help'],['up','pool','--force-recreate'],
    ['offline'],['offline','all'],['offline','gateway'],['offline','pool','--build'],
    ['build','monitor'],['down','pool'],['status','constructor']])assert.throws(()=>plan(args),/用法/);
});

const row=(Service,ports=[],Health='')=>({Service,State:'running',Health,Publishers:ports.map(p=>({
  URL:'127.0.0.1',Protocol:p<0?'udp':'tcp',PublishedPort:Math.abs(p),TargetPort:Math.abs(p)
}))});
test('Compose ps requires running singleton services, correct bindings and expected health',()=>{
  const pool=row('pool',[4310],'healthy');
  const db=row('db',[],'healthy'),lite=row('litellm',[4000]);
  running('pool',JSON.stringify([pool]));
  running('gateway',JSON.stringify(db)+'\n'+JSON.stringify(lite));
  running('remote',JSON.stringify([row('hbbs',[21115,21116,-21116]),row('hbbr',[21117])]));
  for(const bad of [[],[pool,pool],[{...pool,State:'exited'}],[{...pool,Health:''}],[{...pool,Health:'starting'}],
    [row('pool',[4311],'healthy')]])assert.throws(()=>running('pool',JSON.stringify(bad)));
  assert.throws(()=>running('gateway',JSON.stringify([lite])),/db/);
  assert.throws(()=>running('remote',JSON.stringify([row('hbbs',[21115,21116]),row('hbbr',[21117])])),/映射/);
  assert.throws(()=>running('redis','not JSON'),/JSON/);
});

test('all and only the expected ports are published, ignoring image-only EXPOSE entries',()=>{
  const temporal=row('temporal',[7233,8233]);
  running('temporal',JSON.stringify([temporal]));
  assert.throws(()=>running('temporal',JSON.stringify([row('temporal',[7233])])),/映射/);
  const grafana=row('grafana',[3000]),prom=row('prometheus');
  prom.Publishers=[{TargetPort:9090,PublishedPort:0,Protocol:'tcp'},{TargetPort:9091}];
  running('monitor',JSON.stringify([prom,grafana]));
  assert.throws(()=>running('monitor',JSON.stringify([row('prometheus',[9090]),grafana])),/映射/);
  grafana.Publishers.push({...grafana.Publishers[0],URL:'0.0.0.0'});
  assert.throws(()=>running('monitor',JSON.stringify([prom,grafana])),/映射/);
});

test('a directory at a file path, a writable config or an absent data volume fails before startup',()=>{
  const file={type:'bind',target:'/app/config.yaml',source:resolve('observability/litellm.yaml'),read_only:true};
  checkMounts('litellm',[file]);
  for(const bad of [{...file,source:resolve('observability')},{...file,read_only:false},{...file,target:'/wrong'}]){
    assert.throws(()=>checkMounts('litellm',[bad]),/只读配置挂载/);
  }
  const volume={type:'volume',source:'database',target:'/app/data'};
  checkMounts('pool',[volume]);
  checkMounts('temporal',[{...volume,target:'/home/temporal'}]);
  assert.throws(()=>checkMounts('temporal',[]),/持久卷/);
  assert.throws(()=>checkMounts('pool',[]),/持久卷/);
  assert.throws(()=>checkMounts('pool',[{...volume,read_only:true}]),/持久卷/);
});

test('explicit up reloads mounted settings without forcing a database recreation',()=>{
  const calls=[];
  startServices('monitor',args=>calls.push(args));
  startServices('gateway',args=>calls.push(args));
  assert.equal(calls.length,3);
  assert.deepEqual(calls[0].slice(-3),['--force-recreate','prometheus','grafana']);
  assert.equal(calls[1].at(-1),'db');
  assert.ok(!calls[1].includes('--force-recreate')&&calls[1].includes('--wait'));
  assert.deepEqual(calls[2].slice(-3),['--no-deps','--force-recreate','litellm']);
  const invoked=[];
  assert.throws(()=>startServices('gateway',args=>{invoked.push(args.at(-1));throw Error('db unavailable')}),/db unavailable/);
  assert.deepEqual(invoked,['db']);
});

test('offline startup checks the local image without credentials, builds, pulls or network access',()=>{
  const {version}=JSON.parse(readFileSync('package.json','utf8'));
  const calls=[];
  const run=args=>{
    calls.push(args);
    if(args[0]==='config')return 'clawpool-pool';
  };
  const launch=args=>{
    calls.push(args);
    return JSON.stringify({name:'clawpool',version,releaseVersion:version});
  };
  startServices('pool',run,{offline:true,launch});
  assert.equal(calls.length,3);
  assert.deepEqual(calls[0],['config','--images','pool']);
  assert.deepEqual(calls[1].slice(0,7),['run','--rm','--pull','never','--network','none','--read-only']);
  assert.ok(!calls[1].some(arg=>['--env','--env-file','--mount','--volume','-v'].includes(arg)));
  assert.ok(calls[1].includes('clawpool-pool'));
  assert.match(calls[1].at(-1),/import '\/app\/lib\/http\.mjs'/);
  assert.ok(calls[2].includes('--wait'));
  assert.deepEqual(calls[2].slice(-4),['--no-build','--pull','never','pool']);
  assert.ok(!calls[2].includes('--build'));
  calls.length=0;
  startServices('pool',run);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].slice(-2),['--build','pool']);
});

test('offline startup refuses stale, foreign, missing or unreadable images before Compose up',()=>{
  const {version}=JSON.parse(readFileSync('package.json','utf8'));
  const executed=[];
  const run=args=>{
    executed.push(args[0]);
    return 'clawpool-pool';
  };
  const valid={name:'clawpool',version,releaseVersion:version};
  for(const replacement of [{name:'other'},{version:'older'},{releaseVersion:'older'},null]){
    const launch=()=>replacement?JSON.stringify({...valid,...replacement}):'invalid';
    assert.throws(()=>startServices('pool',run,{offline:true,launch}),/版本/);
  }
  assert.throws(()=>startServices('pool',run,{offline:true,launch:()=>{throw Error('image missing')}}),/missing/);
  assert.throws(()=>startServices('pool',()=> 'other',{offline:true,launch:()=>assert.fail()}),/clawpool-pool/);
  assert.ok(!executed.includes('up'));
});

test('registry failures suggest explicit offline mode without logging raw credentials or changing defaults',()=>{
  for(const args of [['build'],['compose','up','--build','pool']]){
    const hint=buildHint(args,'failed to resolve source metadata for node:24-bookworm-slim secret-value');
    assert.match(hint,/offline pool/);
    assert.doesNotMatch(hint,/secret-value/);
    assert.equal(buildHint(args,'COPY failed'), '');
  }
  assert.equal(buildHint(['compose','up','redis'],'dial tcp'), '');
});

test('the actual controller probe authenticates to a fresh ClawPool without disclosing tokens or claiming fleet readiness',async t=>{
  const admin=randomBytes(32).toString('hex');
  const {server}=createPoolServer({file:':memory:',admin,workers:{},accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const PORT=String(server.address().port);
  const invoke=ADMIN_TOKEN=>promisify(execFile)(process.execPath,['--input-type=module','-e',controllerProbe],
    {env:{PORT,ADMIN_TOKEN},timeout:12000});
  const {stdout}=await invoke(admin);
  assert.ok(!stdout.includes(admin));
  assert.deepEqual(Object.keys(JSON.parse(stdout)),['version','count','pass']);
  const http=async(port,path)=>{
    assert.equal(port,4310);
    return (await fetch('http://127.0.0.1:'+PORT+path)).json();
  };
  assert.match(await probe('pool',()=>stdout,http),/已登记 0 台。设备自动检查未通过/);
  await assert.rejects(()=>invoke('invalid'));
  await assert.rejects(()=>probe('pool',()=>'{"count":0,"pass":true,"version":"old"}',http),/版本/);
  await assert.rejects(()=>probe('pool',()=>stdout,()=>({ok:false})),/健康/);
});

test('service checks reject deceptive success responses without calling a model or a Worker',async()=>{
  const ok=async()=>{},grafana=()=>({database:'ok'});
  await assert.rejects(()=>probe('gateway',null,()=>({status:'healthy',db:'disconnected'})),/PostgreSQL/);
  assert.match(await probe('gateway',null,()=>({status:'healthy',db:'connected'})),/未调用/);
  await assert.rejects(()=>probe('redis',()=>'ERR',null,ok),/PONG/);
  assert.match(await probe('redis',()=>'PONG',null,ok),/另行启动/);
  const sample=value=>JSON.stringify([{metric:{job:'clawpool'},value:[123,value]}]);
  await assert.rejects(()=>probe('monitor',()=>sample('0'),grafana),/指标/);
  await assert.rejects(()=>probe('monitor',()=>'[]',grafana),/指标/);
  assert.match(await probe('monitor',args=>{
    assert.match(args.at(-1),/timestamp\(clawpool_available_slots/);
    return sample('1');
  },grafana),/已采集/);
  await assert.rejects(()=>probe('temporal',()=>{throw Error('unavailable')},null,ok),/unavailable/);
  await assert.rejects(()=>probe('temporal',ok,null,async p=>{if(p===8233)throw Error('UI offline')}),/UI offline/);
  await assert.rejects(()=>probe('remote',null,null,async p=>{if(p===21117)throw Error('offline')}),/offline/);
});

test('installed Compose validates real templates without deployment secrets and fails on a missing daemon',t=>{
  if(spawnSync('docker',['compose','version'],{stdio:'ignore'}).status!==0)return t.skip('未安装 Compose 插件');
  const env={...process.env,DOCKER_HOST:'unix://'+resolve('.local/tmp/docker55-invalid/no-docker.sock'),
    LITELLM_MASTER_KEY:'never-display-this',RUSTDESK_BIND:'invalid',COMPOSE_PROJECT_NAME:'Invalid Name'};
  delete env.DOCKER_CONTEXT;
  const run=(...args)=>spawnSync(process.execPath,['ops/docker-stack.mjs',...args],{encoding:'utf8',env,timeout:30000});
  const check=run('check');
  assert.equal(check.status,0,check.stderr);
  assert.match(check.stdout,/temporalio\/temporal:1\.11\.0/);
  assert.match(check.stdout,/仅校验模板/);
  assert.doesNotMatch(check.stdout+check.stderr,/never-display-this/);
  const status=run('status','pool');
  assert.equal(status.status,1);
  assert.match(status.stderr,/守护进程/);
  assert.doesNotMatch(status.stdout+status.stderr,/never-display-this|API 正常/);
});

test('local gateway uses the same image and data volume without an upstream model or key',()=>{
  const local=readFileSync('observability/gateway-local.yaml','utf8');
  const upstream=readFileSync('observability/gateway.yaml','utf8');
  const yaml=readFileSync('observability/litellm-local.yaml','utf8');
  assert.equal(local.slice(local.indexOf('name:')),upstream.replace('./litellm.yaml','./litellm-local.yaml').replace(/^ +OPENAI_API_KEY:.*\n/m,''));
  assert.match(yaml,/^model_list: \[\]$/m);
  assert.match(yaml,/store_model_in_db: false/);
  assert.doesNotMatch(yaml+local,/OPENAI_API_KEY/);
});
test('status identifies the active gateway mount without resolving or printing deployment secrets',()=>{
  for(const [name,local] of [['litellm.yaml',false],['litellm-local.yaml',true]]){
    assert.equal(localGatewayStatus(args=>args[0]==='ps'?'a'.repeat(12):resolve('observability',name)),local);
  }
  assert.throws(()=>localGatewayStatus(()=>''),/唯一/);
  assert.throws(()=>localGatewayStatus(args=>args[0]==='ps'?'a'.repeat(12):'/other/litellm.yaml'),/其他配置/);
});
