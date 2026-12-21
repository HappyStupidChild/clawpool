import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
import {resolve} from 'node:path';
import {plan, running, probe, controllerProbe} from '../ops/docker-stack.mjs';
import {createPoolServer} from '../lib/http.mjs';

test('Docker commands require an explicit deployment target and reject extra options',()=>{
  assert.deepEqual(plan([]),{action:'check',targets:['pool','redis','temporal','monitor','gateway','remote']});
  assert.deepEqual(plan(['build']),{action:'build',targets:['pool']});
  assert.deepEqual(plan(['up','redis']),{action:'up',targets:['redis']});
  assert.deepEqual(plan(['pull','all']).targets,plan([]).targets);
  for(const args of [['pull'],['status'],['up'],['up','all'],['up','--help'],['up','pool','--force-recreate'],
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
