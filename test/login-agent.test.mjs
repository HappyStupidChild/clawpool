import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {changeAgent,loginFile,launchLabel} from '../ops/login-agent.mjs';
import {diagnosticPlist,startupCheck,collectOnce} from '../ops/local-watch.mjs';
import {components,localReport,reportOf} from '../lib/local-status.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {createPoolServer} from '../lib/http.mjs';

function fixture(t){
  const dir=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(dir,{recursive:true});
  const home=mkdtempSync(join(dir,'login-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const file=loginFile('worker',home),label=launchLabel('worker');
  const entry=join(home,'sample & spaces/worker.mjs'),identity='--env-file='+join(home,'ops/mini.env');
  const state={active:false,disabled:false,calls:[],fail:false};
  const run=(bin,[action])=>{
    if(bin==='/usr/bin/plutil'){
      if(action==='-lint')return '';
      return JSON.stringify({Label:label,ProgramArguments:['node',identity,entry]});
    }
    assert.equal(bin,'/bin/launchctl');
    state.calls.push(action);
    if(action==='list'){
      if(state.draining>0){ state.draining--;return '42 0 '+label; }
      return state.active?'42 0 '+label:'';
    }
    if(action==='print-disabled')return state.disabled?'"'+label+'" => disabled':'';
    if(action==='enable')state.disabled=false;
    if(action==='disable')state.disabled=true;
    if(action==='bootout'){state.active=false;state.draining=state.delay??0}
    if(action==='bootstrap'){
      if(state.draining>0)throw Error('old service still active');
      if(state.busy){state.busy=false;throw Object.assign(Error('busy'),{status:5})}
      if(state.fail){state.fail=false;throw Error('failed')}
      state.active=true;
    }
    return '';
  };
  const execute=(action,overrides={})=>changeAgent({name:'worker',action,home,entry,identity,run,plist:'original',...overrides});
  return {home,file,state,execute};
}

test('per-user install is idempotent, repair reloads and uninstall leaves device records untouched',t=>{
  const {file,state,execute}=fixture(t);
  assert.equal(execute('install'),'loaded');
  assert.equal(statSync(file).mode&0o777,0o600);
  assert.equal(execute('install'),'unchanged');
  assert.equal(state.calls.filter(x=>x==='bootstrap').length,1);
  assert.throws(()=>execute('repair',{identity:'--env-file=another'}),/其他目录或节点/);
  assert.throws(()=>execute('install',{plist:'new'}),/已加载/);
  assert.equal(execute('repair',{plist:'new'}),'loaded');
  assert.equal(readFileSync(file,'utf8'),'new');
  assert.equal(execute('uninstall'),'removed');
  assert(!state.active&&!existsSync(file));
  assert.equal(execute('uninstall'),'absent');
});
test('repair waits for launchd to release the old job and retries a transient bootstrap failure',t=>{
  const {state,execute}=fixture(t);
  execute('install');
  state.delay=2;
  state.busy=true;
  assert.equal(execute('repair',{plist:'updated'}),'loaded');
  assert.equal(state.draining,0);
  assert.equal(state.calls.filter(c=>c==='bootstrap').length,3);
  assert.equal(state.active,true);
});
test('failed replacement restores original file and running instance, repair can enable a disabled label',t=>{
  const {file,state,execute}=fixture(t);
  execute('install');
  state.fail=true;
  assert.throws(()=>execute('repair',{plist:'changed'}),/已回退/);
  assert.equal(state.active,true);
  assert.equal(readFileSync(file,'utf8'),'original');
  state.disabled=true;state.active=false;
  assert.throws(()=>execute('install'),/已停用/);
  assert.equal(execute('repair'),'loaded');
  assert.equal(state.disabled,false);
  assert.equal(state.active,true);
});
test('refuse unmanaged services and linked plists before touching launchd',t=>{
  const {home,file,state,execute}=fixture(t);
  state.active=true;
  assert.throws(()=>execute('repair'),/其他位置/);
  state.active=false;
  mkdirSync(join(home,'Library/LaunchAgents'),{recursive:true});
  symlinkSync(join(home,'target'),file);
  assert.throws(()=>execute('install'),/权限/);
  assert(!state.calls.includes('bootstrap')&&!state.calls.includes('bootout'));
  assert.doesNotMatch(diagnosticPlist(),/env-file|TOKEN|password/i);
});
test('the scheduler checks its own login job without opening Docker Desktop preferences',t=>{
  const {home}=fixture(t);
  const path=loginFile('diagnostics',home);
  mkdirSync(join(home,'Library/LaunchAgents'),{recursive:true});
  writeFileSync(path,diagnosticPlist(),{mode:0o600});
  const run=()=>'123 0 '+launchLabel('diagnostics');
  assert.equal(startupCheck(home,run).state,'ok');
  assert.equal(startupCheck(home,run,true).state,'unknown');
  const dir=join(home,'Library/Group Containers/group.com.docker');
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'settings-store.json'),'{"AutoStart":false}');
  assert.equal(startupCheck(home,run,true).state,'warn');
  writeFileSync(join(dir,'settings-store.json'),'{"AutoStart":true}');
  assert.equal(startupCheck(home,run,true).state,'ok');
  assert.equal(startupCheck(home,()=>'' ).state,'warn');
});
test('a stuck diagnostic subprocess has a hard deadline shorter than one schedule interval',()=>{
  const result=collectOnce((bin,args,options)=>{
    assert.equal(bin,process.execPath);
    assert.equal(args.at(-1),'collect');
    assert.equal(options.timeout,15000);
    assert.equal(options.killSignal,'SIGKILL');
    return '{"checks":[]}';
  });
  assert.deepEqual(result,{checks:[]});
  assert.throws(()=>collectOnce(()=>{throw Error('timeout')}),/timeout/);
});
const now=Date.now();
const data={checkedAt:now,version:releaseVersion,additional:'sensitive',checks:components.map(id=>({id,state:'ok',detail:'检测通过',additional:'sensitive'}))};
test('reports are bounded, redacted and expire after 3 minutes',t=>{
  const {home}=fixture(t),file=join(home,'report.json');
  assert.equal(localReport(file,now).checkedAt,null);
  writeFileSync(file,JSON.stringify(data),{mode:0o600});
  assert(!localReport(file,now).stale);
  assert(!JSON.stringify(localReport(file,now)).includes('sensitive'));
  assert.equal(localReport(file,now+180000).stale,true);
  assert.equal(reportOf({...data,checkedAt:now+30000},now).checkedAt,null);
  assert.equal(reportOf({...data,version:'old'},now).checkedAt,null);
  assert.equal(reportOf({...data,checks:data.checks.slice(1)},now).checkedAt,null);
  chmodSync(file,0o666);
  assert.equal(localReport(file,now).checkedAt,null);
  const link=join(home,'link');symlinkSync(file,link);
  assert.equal(localReport(link,now).checkedAt,null);
});
test('GET diagnostics is authenticated and rejects writes and query parameters',async t=>{
  const {home}=fixture(t),file=join(home,'report.json');
  writeFileSync(file,JSON.stringify(data),{mode:0o600});
  const admin=randomBytes(32).toString('hex');
  const {server}=createPoolServer({admin,workers:{},clock:()=>now,localStatusFile:file,file:':memory:'});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/local-diagnostics';
  const headers={authorization:'Bearer '+admin};
  assert.equal((await fetch(url)).status,401);
  assert.equal((await fetch(url+'?file=a',{headers})).status,400);
  assert.equal((await fetch(url,{headers,method:'POST'})).status,405);
  assert.deepEqual(await (await fetch(url,{headers})).json(),reportOf(data,now));
});

test('macOS login service keeps the real-time Worker responsive without putting secrets in its property list',async t=>{
  const {renderWorker}=await import('../ops/launchd.mjs');
  const {home}=fixture(t),env=join(home,'worker.env'),key=randomBytes(32).toString('hex');
  const prev=process.env.PATH;
  writeFileSync(env,'WORKER_TOKEN='+key+'\n',{mode:0o600});
  writeFileSync(join(home,'openclaw'),'#!/bin/sh\nexit 1\n',{mode:0o700});
  try{
    process.env.PATH=home+':'+prev;
    const xml=renderWorker(env);
    assert.match(xml,/<key>ProcessType<\/key><string>Interactive<\/string>/);
    assert.match(xml,/<key>KeepAlive<\/key><true\/>/);
    assert(!xml.includes(key));
  }finally{process.env.PATH=prev;}
});
