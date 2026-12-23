import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash,X509Certificate} from 'node:crypto';
import {chmodSync,copyFileSync,existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,
  renameSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {configureAccess} from '../ops/access.mjs';
import {inspectLan} from '../ops/lan-status.mjs';

const project=join(import.meta.dirname,'..');
const base=join(project,'.local/tmp/rc40-cli');
const ip='192.168.22.55';
const day=86400000;

function fixture(t,initialize=true) {
  mkdirSync(base,{recursive:true,mode:0o700});
  const cwd=mkdtempSync(join(base,'status-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  for(const folder of ['ops','lib']) mkdirSync(join(cwd,folder));
  for(const file of ['ops/lan.mjs','ops/access.mjs','ops/lan-status.mjs','lib/certificate-window.mjs'])
    copyFileSync(join(project,file),join(cwd,file));
  const dir=join(cwd,'ops/lan');
  const path=name=>join(dir,name);
  const read=name=>readFileSync(path(name),'utf8');
  const env={HOME:cwd,TMPDIR:cwd,PATH:process.env.PATH,WORKER_BIND:'10.1.1.1',ADMIN_TOKEN:'never-display'};
  if(initialize) execFileSync(process.execPath,['ops/lan.mjs',ip],{cwd,env});
  function run(code,args=['--json'],now) {
    const clock=now===undefined?[]:['--import','data:text/javascript,Date.now=()=>'+now];
    const {status,stdout,stderr}=spawnSync(process.execPath,[...clock,'ops/lan-status.mjs',...args],
      {cwd,env,encoding:'utf8',timeout:10000});
    assert.equal(status,code);
    assert.equal(stderr,'');
    assert.ok(!stdout.includes(cwd)&&!/never-display|-----BEGIN|10\.1\.1\.1|ADMIN_TOKEN/.test(stdout));
    if(!args.includes('--json')) return stdout;
    assert.equal(stdout.trimEnd().split('\n').length,1);
    return JSON.parse(stdout);
  }
  function snapshot(){
    return readdirSync(dir).sort().map(name=>{
      const {ino,mode,mtimeNs}=statSync(path(name),{bigint:true});
      return [name,ino,mode,mtimeNs,createHash('sha256').update(read(name)).digest('hex')];
    });
  }
  return {dir,path,read,run,snapshot};
}

test('offline LAN status reports only native planned entries and the verified root fingerprint without writes',async t=>{
  const {dir,read,run,snapshot}=fixture(t);
  const root=new X509Certificate(read('root.crt'));
  const server=new X509Certificate(read('server.crt'));
  for(const mode of [undefined,1,2,3,0]){
    if(mode!==undefined) {
      const answers=[String(mode),'保存'];
      await configureAccess({dir,ask:async()=>answers.shift(),print:()=>{}});
    }
    const original=snapshot();
    const report=run(0);
    assert.equal(report.status,'ok');
    assert.equal(report.root.fingerprint256,root.fingerprint256);
    assert.ok(!JSON.stringify(report).includes(server.fingerprint256));
    assert.deepEqual(report.checks,{rootSelfSigned:true,serverSigned:true,ipMatch:true,keyMatch:true,serverAuth:true});
    const entries=[['WORKER',9443]];
    if(mode&2) entries.push(['APP',9444]);
    if(mode&1) entries.push(['MOBILE',9445]);
    assert.deepEqual(report.entries,entries.map(([kind,port])=>({kind,port,url:'https://'+ip+':'+port})));
    const text=run(0,[]);
    assert.match(text,/仅核对 ops\/lan/);
    assert.match(text,/计划启用 · 执行机/);
    assert.ok(text.includes(root.fingerprint256)&&!text.includes(server.fingerprint256));
    assert.deepEqual(snapshot(),original);
  }
});

test('LAN report and CLI exit codes use exact certificate windows even with the server stopped',t=>{
  const {dir,read,run,snapshot}=fixture(t);
  const original=snapshot();
  const root=new X509Certificate(read('root.crt'));
  const server=new X509Certificate(read('server.crt'));
  const start=Date.parse(server.validFrom),end=Date.parse(server.validTo);
  const rootEnd=Date.parse(root.validTo);
  for(const [now,status,code] of [[start-1,'notYetValid',2],[start,'ok',0],
    [end-30*day-1,'ok',0],[end-30*day,'warning',1],[end-7*day-1,'warning',1],
    [end-7*day,'critical',1],[end-1,'critical',1],[end,'expired',2],[rootEnd,'expired',2]]){
    const report=run(code,['--json'],now);
    assert.equal(report.checkedAt,now);
    assert.equal(report.status,status);
    assert.deepEqual(report.server,{validFrom:start,validTo:end,status});
    assert.equal(report.root.validFrom,Date.parse(root.validFrom));
    assert.equal(report.root.validTo,rootEnd);
    assert.equal(report.root.fingerprint256,code===2?undefined:root.fingerprint256);
    if(now===end) assert.equal(report.root.status,'critical');
    if(now===rootEnd) assert.equal(report.root.status,'expired');
  }
  assert.equal(inspectLan({dir,now:rootEnd-30*day}).root.status,'warning');
  assert.match(run(1,[],end-7*day),/紧急/);
  assert.match(run(2,[],end),/已过期[\s\S]*轮换/);
  assert.deepEqual(snapshot(),original);
});

test('IP drift, unrelated signing root or private key block distribution and identify the failed check',t=>{
  const {dir,path,read,run}=fixture(t);
  const other=fixture(t);
  for(const [name,check] of [['listener.env','ipMatch'],['root.crt','serverSigned'],['server.key','keyMatch']]){
    const saved=read(name);
    writeFileSync(path(name),name==='listener.env'?saved.replaceAll(ip,'10.20.30.40'):other.read(name));
    const report=run(2);
    assert.equal(report.status,'invalid');
    assert.equal(report.checks[check],false);
    assert.equal(report.root.fingerprint256,undefined);
    assert.equal(report.server.status,'ok');
    writeFileSync(path(name),saved);
  }
  assert.equal(inspectLan({dir}).status,'ok');
});

test('LAN status rejects unsafe paths, permissions, extra material and malformed configs without exposing input',t=>{
  const {dir,path,read,run}=fixture(t);
  function invalid(){
    const report=run(2);
    assert.equal(report.status,'invalid');
    assert.equal(report.root?.fingerprint256,undefined);
    return report;
  }
  for(const name of ['listener.env','root.crt','server.crt','server.key']){
    const saved=read(name);
    writeFileSync(path(name),saved+'ADMIN_TOKEN=never-display\n');
    invalid();
    writeFileSync(path(name),saved);
  }
  writeFileSync(path('access.env'),'MOBILE_BIND=never-display\n',{mode:0o600});
  assert.deepEqual(invalid().entries,[]);
  rmSync(path('access.env'));
  const key=path('server.key');
  chmodSync(key,0o644);
  assert.equal(invalid().checks.keyMatch,null);
  chmodSync(key,0o600);
  linkSync(key,path('copy'));
  invalid();
  rmSync(path('copy'));
  renameSync(key,path('original'));
  symlinkSync('original',key);
  invalid();
  rmSync(key);
  assert.equal(invalid().server.status,'ok');
  renameSync(path('original'),key);
  chmodSync(dir,0o755);
  invalid();
  chmodSync(dir,0o700);
  renameSync(dir,dir+'-original');
  symlinkSync(dir+'-original',dir);
  invalid();
});

test('missing LAN setup, help and rejected arguments do not initialize files or echo supplied values',t=>{
  const {dir,run}=fixture(t,false);
  assert.match(run(2).advice,/初始化/);
  assert.match(run(0,['--help']),/lan-status\.mjs/);
  assert.match(run(2,['--json','--dir=never-display']).advice,/用法/);
  assert.ok(!existsSync(dir));
});
test('Docker-only deployment gets the correct verification command without reading credentials or reporting native success',t=>{
  const {dir,run}=fixture(t,false);
  for(const name of ['worker-lan.env','worker-lan-root.crt'])writeFileSync(join(dir,'..',name),'never-display');
  const report=run(2);
  assert.equal(report.status,'invalid');
  assert.match(report.advice,/check-worker-lan/);
});
