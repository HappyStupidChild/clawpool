import assert from 'node:assert/strict';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {existsSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {parseEnv} from 'node:util';
import {isolatedEnv,packPrivate} from '../ops/npm-pack.mjs';

const root=resolve(import.meta.dirname,'..');
const archive=packPrivate();
const digest=createHash('sha256').update(readFileSync(archive)).digest('hex');
assert.equal(readFileSync(archive+'.sha256','utf8').split(' ')[0],digest);
const temp=mkdtempSync(join(root,'.local/tmp/npm55/install-'));
const env=isolatedEnv(temp);
const prefix=join(temp,'prefix');
const cli=join(prefix,'node_modules/.bin/clawpool');
const controller=join(temp,'controller'),worker=join(temp,'worker');
const run=(cmd,args,cwd=temp,input)=>execFileSync(cmd,args,
  {env,cwd,encoding:'utf8',timeout:30_000,input,stdio:['pipe','pipe','pipe']});

async function verifyController(){
  const host='127.0.0.1';
  const listener=createServer().listen(0,host);
  await once(listener,'listening');
  const port=String(listener.address().port);
  await new Promise(done=>listener.close(done));
  const url='http://'+host+':'+port;
  run(process.execPath,['ops/init.mjs',url],controller);
  const config=join(controller,'ops/server.env');
  assert.equal(statSync(config).mode&0o777,0o600);
  const token=parseEnv(readFileSync(config,'utf8')).ADMIN_TOKEN;
  const child=spawn(process.execPath,['--env-file=ops/server.env','server.mjs'],{
    cwd:controller,env:{...env,HOST:host,PORT:port},stdio:['ignore','pipe','inherit']
  });
  const stopped=once(child,'close');
  let ready=false;
  child.stdout.on('data',data=>{if(data.toString().includes('ClawPool 管理端已启动'))ready=true;});
  try{
    for(let i=0;i<150&&!ready&&child.exitCode===null;i++)await sleep(100);
    assert(ready,'生产控制端启动失败');
    const request=(path,options)=>fetch(url+path,{...options,redirect:'error',signal:AbortSignal.timeout(5000)});
    assert.deepEqual(await (await request('/healthz')).json(),{ok:true});
    for(const asset of ['/','/mobile.js','/manifest.webmanifest']){
      const response=await request(asset);
      assert.equal(response.status,200);
      assert.ok((await response.text()).length>0);
    }
    const headers={authorization:'Bearer '+token,'content-type':'application/json'};
    assert.equal((await request('/api/state')).status,401);
    const state=await (await request('/api/state',{headers})).json();
    assert.equal(state.demo,false);
    assert.deepEqual(state.nodes,[]);
    const id='npm-worker';
    const invite=await request('/api/invitations',{method:'POST',headers,body:JSON.stringify({ids:[id]})});
    assert.equal(invite.status,201);
    const [{code}]=(await invite.json()).invitations;
    const log=run(process.execPath,['ops/enroll.mjs','--url',url,'--id',id,'--agents','main,research'],worker,code+'\n');
    const path=join(worker,'ops',id+'.env');
    assert.equal(statSync(path).mode&0o777,0o600);
    const settings=parseEnv(readFileSync(path,'utf8'));
    assert.equal(settings.AGENTS,'main,research');
    assert.equal(settings.POOL_URL,url);
    assert.ok(settings.WORKER_TOKEN&&!log.includes(code)&&!log.includes(settings.WORKER_TOKEN));
    assert(!existsSync(join(worker,'ops/server.env')));
    assert(existsSync(join(controller,'data/clawpool.db')));
    // Exercise the real Worker import and validation. Stop before any host probing.
    const invalid=spawnSync(process.execPath,['worker.mjs'],{cwd:worker,env,encoding:'utf8',timeout:5000});
    assert.equal(invalid.status,1);
    assert.match(invalid.stderr,/POOL_URL/);
  }finally{
    child.kill('SIGTERM');
    const timer=setTimeout(()=>child.kill('SIGKILL'),5000);
    try{await stopped;}finally{clearTimeout(timer);}
  }
}

try{
  run('npm',['install','--prefix',prefix,'--ignore-scripts','--offline','--no-audit','--no-fund',archive]);
  assert.match(run(cli,['--version']),/ [a-f0-9]{40}/);
  for(const dir of [controller,worker])run(cli,['setup',dir]);
  assert.equal(statSync(controller).mode&0o777,0o700);
  assert.equal(statSync(join(controller,'server.mjs')).mode&0o777,0o644);
  assert.equal(statSync(join(controller,'lib')).mode&0o777,0o755);
  assert.equal(statSync(join(worker,'接入或启动执行机.command')).mode&0o777,0o700);
  const reserved=join(worker,'keep');
  writeFileSync(reserved,'keep');
  assert.throws(()=>run(cli,['setup',worker]));
  assert.equal(readFileSync(reserved,'utf8'),'keep');
  for(const dir of ['upstream/npm/openclaw','upstream/npm/paperclipai','connectors']){
    const json=file=>JSON.parse(readFileSync(join(worker,dir,file)));
    const lock=json('package-lock.json');
    assert.deepEqual(lock.packages[''].dependencies,json('package.json').dependencies);
    assert(!existsSync(join(worker,dir,'node_modules')));
  }
  for(const dir of [join(prefix,'node_modules/clawpool'),controller,worker]){
    assert.equal(JSON.parse(readFileSync(join(dir,'package.json'))).license,'Apache-2.0');
    for(const file of ['LICENSE','NOTICE','THIRD_PARTY_NOTICES.md']){
      assert.deepEqual(readFileSync(join(dir,file)),readFileSync(join(root,file)));
    }
  }
  assert.match(run(process.execPath,['ops/upstream.mjs','list'],controller),/openclaw/);
  await verifyController();
  const damaged=join(temp,'damaged');
  writeFileSync(join(prefix,'node_modules/clawpool/runtime/worker.mjs'),'damaged');
  assert.throws(()=>run(cli,['setup',damaged]));
  assert(!existsSync(damaged));
  console.log('已完成 npm 离线安装、双目录部署、锁文件、生产控制端、鉴权和一次性登记检查。未连接真实 Mac 或模型。');
}finally{
  rmSync(temp,{recursive:true,force:true});
}
