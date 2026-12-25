import assert from 'node:assert/strict';
import test from 'node:test';
import {inspectLocal} from '../ops/local-diagnostics.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

const lan='192.168.53.99', local='127.0.0.1';
const ids=['docker','pool','edge','worker','openclaw','remote','monitor','gateway','queues','paperclip'];
function fixture(){
  const ports=(host,...nums)=>Object.fromEntries(nums.map(n=>[n+'/tcp',[{HostIp:host,HostPort:String(n)}]]));
  const rows={
    pool:ports(local,4310),edge:ports(lan,9443),redis:ports(local,6379),temporal:ports(local,7233,8233),
    hbbs:{...ports(lan,21115,21116),'21116/udp':[{HostIp:lan,HostPort:'21116'}]},hbbr:ports(lan,21117),
    prometheus:{},grafana:ports(local,3000),litellm:ports(local,4000),db:{}
  };
  const jobs={};
  for(const key of ['worker','openclaw','paperclip','bullmq','temporal'])jobs[key]={running:true,keep:true};
  const containers=Object.fromEntries(Object.entries(rows).map(([id,ports])=>[id,{
    ports,status:'running',health:['db','pool','redis'].includes(id)?'healthy':'',restart:'unless-stopped',
  }]));
  const hello={purpose:'worker',service:'ClawPool',version:releaseVersion};
  const called=[];
  const io={
    containers:()=>containers,readAgents:()=>jobs,addresses:()=>[local,lan],lan:()=>lan,client:()=> 'running',
    http:(port,path,post=false)=>{
      called.push([port,path,post]);
      switch(port+path){
        case '4310/healthz':return {ok:true};
        case '4310/api/worker/hello':return post?hello:null;
        case '3000/api/health':return {database:'ok'};
        case '3110/api/health':return {status:'ok'};
        case '4000/health/readiness':return {status:'healthy',db:'connected'};
        default:throw Error('unexpected request');
      }
    },
    tcp:(host,port)=>{called.push([host,port]);return true},
    checkWorkerLan:host=>{called.push([host,9443]);return {version:hello.version}},
    modelConfig:()=> 'configured'
  };
  return {io,containers,jobs,hello,called};
}
async function states(io){
  const {checks}=await inspectLocal(io);
  assert.deepEqual(checks.map(x=>x.id),ids);
  for(const row of checks){
    assert.deepEqual(Object.keys(row).sort(),['detail','id','state']);
    assert.ok(['ok','warn','error','unknown'].includes(row.state));
    assert.ok(row.detail.length>0&&row.detail.length<=(row.id==='pool'?120:40));
  }
  assert.doesNotMatch(JSON.stringify(checks),/127\.0\.0\.1|192\.168|\/Users\/|private-token|test-host/);
  return Object.fromEntries(checks.map(row=>[row.id,row.state]));
}
test('dedicated Worker ingress reports its leaf expiry and warns within one hour',async()=>{
  const {io}=fixture();
  for(const [minutes,state] of [[360,'ok'],[55,'warn']]){
    io.checkWorkerLan=()=>({version:releaseVersion,leafExpiresAt:Date.now()+minutes*60000});
    const {checks}=await inspectLocal(io);
    const edge=checks.find(x=>x.id==='edge');
    assert.equal(edge.state,state);
    assert.match(edge.detail,/证书到期 .*UTC/);
    assert.ok(edge.detail.length<=40);
  }
});
test('all ten host checks succeed and use only known local service routes',async()=>{
  const {io,called}=fixture();
  assert.deepEqual(Object.values(await states(io)),Array(10).fill('ok'));
  assert.deepEqual(called.filter(c=>typeof c[0]==='number').sort(),[
    [3000,'/api/health',false],[3110,'/api/health',false],[4000,'/health/readiness',false],
    [4310,'/api/worker/hello',true],[4310,'/healthz',false]
  ]);
  assert.equal(called.filter(c=>c[0]===lan).length,4);
  assert.equal(called.filter(c=>c[0]===local).length,2);
});
test('an address change never triggers probes at a previously owned IP',async()=>{
  const {io,called}=fixture();
  io.addresses=()=>[local,'192.168.53.98'];
  const x=await states(io);
  assert.equal(x.edge,'error');
  assert.equal(x.remote,'error');
  assert.equal(x.pool,'ok');
  assert.ok(!called.some(c=>c[0]===lan));
});
test('missing, unhealthy and misbound containers are not reported ready',async()=>{
  const {io,containers,called}=fixture();
  delete containers.db;
  containers.redis.health='unhealthy';
  containers.edge.status='restarting';
  containers.pool.ports['4310/tcp'][0].HostIp='0.0.0.0';
  containers.hbbs.ports['21116/udp']=null;
  const x=await states(io);
  for(const id of ['docker','gateway','queues','edge','pool','remote'])assert.equal(x[id],'error',id);
  // Redis is unhealthy. Its sibling Temporal still has an independent, valid loopback binding.
  assert.deepEqual(called.sort(),[[local,7233],[3000,'/api/health',false],[3110,'/api/health',false]]);
});
test('a stopped engine preserves the independent macOS results and suppresses affected probes',async()=>{
  const {io,called}=fixture();
  io.containers=()=>null;
  const x=await states(io);
  assert.equal(x.docker,'error');
  for(const id of ['pool','gateway','queues','edge','monitor','remote'])assert.equal(x[id],'unknown');
  for(const id of ['openclaw','worker','paperclip'])assert.equal(x[id],'ok');
  assert.deepEqual(called,[[3110,'/api/health',false]]);
});
test('missing restart policy, older controller, empty model list and inactive client remain visible',async()=>{
  const {io,containers,jobs,hello}=fixture();
  containers.grafana.restart='no';
  jobs.worker.keep=false;
  jobs.openclaw.running=false;
  jobs.temporal.running=false;
  hello.version='0.1.0';
  io.modelConfig=()=> 'empty';
  io.client=()=> 'stopped';
  const x=await states(io);
  for(const id of ['docker','monitor','pool','worker','gateway','remote'])assert.equal(x[id],'warn');
  assert.equal(x.openclaw,'error');
  assert.equal(x.queues,'error');
});
test('blocked discovery and a hung HTTP check expire independently, then the next report recovers',async()=>{
  const {io}=fixture();
  const blocked=()=>new Promise(()=>{});
  const {checks}=await inspectLocal({...io,lan:blocked,http:(port,...args)=>port===3110?blocked():io.http(port,...args)},25);
  const checked=Object.fromEntries(checks.map(c=>[c.id,c.state]));
  assert.equal(checked.paperclip,'error');
  assert.equal(checked.worker,'ok');
  assert.equal(checked.edge,'unknown');
  assert.equal(checked.pool,'ok');
  const recovered=await states(io);
  assert.equal(recovered.paperclip,'ok');
  assert.equal(recovered.edge,'ok');
});
test('failed probes are isolated, and no raw exception or public endpoint reaches the caller',async()=>{
  const {io}=fixture();
  const failed=async()=>{throw Error('test-host 192.168.1.20 /Users/name private-token')};
  io.checkWorkerLan=failed;
  io.http=failed;
  io.tcp=failed;
  io.readAgents=failed;
  const x=await states(io);
  for(const id of ['edge','pool','remote','monitor','gateway','queues','paperclip'])assert.equal(x[id],'error');
  for(const id of ['worker','openclaw'])assert.equal(x[id],'unknown');
  assert.equal(x.docker,'ok');
});

test('separate a staging checkout from proxy drift, invalid handshakes and exposed admin routes',async()=>{
  const {io,hello}=fixture();
  hello.version='1.0.0-rc.87';
  const local=await states(io);
  assert.equal(local.edge,'ok');
  assert.equal(local.pool,'warn');
  const rows=async()=>Object.fromEntries((await inspectLocal(io)).checks.map(c=>[c.id,c]));
  const checks=await rows();
  assert.match(checks.pool.detail,/Docker 1\.0\.0-rc\.87/);
  assert.ok(checks.pool.detail.includes(releaseVersion));
  io.checkWorkerLan=()=>({version:releaseVersion});
  assert.match((await rows()).edge.detail,/代理目标/);
  hello.version='private-token';
  const bad=await states(io);
  assert.equal(bad.pool,'error');assert.equal(bad.edge,'warn');
  io.checkWorkerLan=()=>{throw Object.assign(Error('private'),{ingressStage:'isolation'})};
  const exposed=(await rows()).edge;
  assert.equal(exposed.state,'error');assert.match(exposed.detail,/隔离检查失败/);
});
