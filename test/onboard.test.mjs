import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync,
  symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as secureServer } from 'node:https';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { locationStore } from '../lib/worker-network.mjs';

const command = '接入或启动执行机.command';
const shell = {skip:!existsSync('/bin/zsh')};
const code = randomBytes(24).toString('base64url');
const token = randomBytes(32).toString('base64url');
const hello = {service:'ClawPool',purpose:'worker',version:'1.0.0-rc.12'};
const probes = ['--version','agent --help','agents list --json','health --timeout 5000 --json'];
const compatible = '--message-file <path>\n --session-key <name>\n --timeout <seconds>\n --json\n';
const fake = `#!/bin/sh
set -eu
# These probes must have no access to the terminal, credentials or model tasks.
test "$OPENCLAW_CONFIG_READONLY" = 1
test -z "\${WORKER_TOKEN:-}"
if IFS= read -r value; then exit 22; fi
printf '%s\\n' "$*" >> "$HOME/probes"
echo 'private-cli-stderr' >&2
case "$*" in
  '--version') cat "$HOME/version";;
  'agent --help') cat "$HOME/help";;
  'agents list --json') cat "$HOME/list";;
  'health --timeout 5000 --json') cat "$HOME/health";;
  *) exit 23;;
esac
`;

function workspace(t) {
  const temp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(temp,{recursive:true,mode:0o700});
  const root=mkdtempSync(join(temp,'onboard-'));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  const path=name=>join(root,name);
  const write=(name,data,mode=0o600)=>writeFileSync(path(name),data,{mode});
  const read=name=>readFileSync(path(name),'utf8');
  for(const name of ['bin','lib','ops'])mkdirSync(path(name),{mode:0o700});
  for(const name of [command,'lib/machine.mjs','lib/managed-operations.mjs','lib/worker-network.mjs','ops/worker-preflight.mjs','ops/login-agent.mjs','lib/startup.mjs','lib/protocol.mjs','ops/onboard.mjs','ops/enroll.mjs'])
    copyFileSync(join(import.meta.dirname,'..',name),path(name));
  symlinkSync(process.execPath,path('bin/node'));
  write('bin/openclaw',fake,0o700);
  write('version','OpenClaw 2026.12.14');
  write('help',compatible);
  write('list',JSON.stringify({agents:[{id:'main'},{id:'Editor'},{id:'other'}]}));
  write('health','{"ok":true}');
  // Even the launcher exercises a fake Worker that cannot call a real Gateway.
  write('worker.mjs',`import {writeFileSync} from 'node:fs';
    const {WORKER_ID,POOL_URL,AGENTS,TAGS,SLOTS,NODE_EXTRA_CA_CERTS}=process.env;
    writeFileSync('started',JSON.stringify({WORKER_ID,POOL_URL,AGENTS,TAGS,SLOTS,NODE_EXTRA_CA_CERTS}));`);
  const env={HOME:root,TMPDIR:root,PATH:path('bin')+':/usr/bin:/bin',WORKER_TOKEN:'private-inherited-token',
    POOL_URL:'https://unexpected.invalid',AGENTS:'wrong',TAGS:'wrong',SLOTS:'55'};
  function run(text,args=['--check'],launch=false) {
    return new Promise(resolve=>{
      const child=execFile(launch?'/bin/zsh':process.execPath,
        launch?['-f',command,...args]:['ops/onboard.mjs',...args],{cwd:root,env,timeout:10_000},
        (error,out,err)=>resolve({status:error?error.code:0,out,err}));
      child.stdin.on('error',()=>{});
      child.stdin.end(text);
    });
  }
  const calls=()=>existsSync(path('probes'))?read('probes').trim().split('\n'):[];
  return {root,path,write,read,run,calls,env};
}

async function site(t,tls) {
  const requests=[];
  const replies={hello:(req,res)=>res.end(JSON.stringify(hello))};
  const handler=async(req,res)=>{
    let body='';
    for await(const data of req)body+=data;
    requests.push({path:req.url,method:req.method,headers:req.headers,body});
    if(req.url==='/api/worker/hello')return replies.hello(req,res);
    if(req.url==='/api/enroll' && JSON.parse(body).code===code)return res.end(JSON.stringify({token}));
    res.writeHead(400).end();
  };
  const server=tls?secureServer(tls,handler):createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=(tls?'https':'http')+'://127.0.0.1:'+server.address().port;
  const item={format:'clawpool-worker-v1',id:'Mini-01',url,agents:['main','Editor'],tags:['web'],slots:3,internal:!!tls};
  const text=(patch={},tail='yes\n')=>JSON.stringify({...item,...patch})+'\n'+tail;
  const registration={format:'clawpool-worker-v2',id:item.id,url,internal:!!tls};
  return {server,item,text,registration,requests,replies};
}

function safe(result){
  for(const value of [code,token,'private-'])assert.ok(!(result.out+result.err).includes(value),'must not log private values');
}

test('read-only check sends exactly one anonymous empty hello after local approval and four bounded probes',async t=>{
  const w=workspace(t),s=await site(t);
  const result=await w.run(s.text({},'yes\n'+code+'\n'));
  assert.equal(result.status,0,result.err);
  safe(result);
  assert.match(result.out,/预检通过/);
  assert.match(result.err,/Mini-01[\s\S]*127\.0\.0\.1[\s\S]*main、Editor[\s\S]*web[\s\S]*3/);
  assert.deepEqual(w.calls(),probes);
  assert.equal(s.requests.length,1);
  const [{path,method,headers,body}]=s.requests;
  assert.equal(path,'/api/worker/hello');
  assert.equal(method,'POST');
  assert.equal(headers.authorization,undefined);
  assert.equal(headers.cookie,undefined);
  assert.equal(body,'{}');
  assert.doesNotMatch(JSON.stringify(headers),/Mini-01|Editor|private-/);
  assert.ok(!existsSync(w.path('ops/Mini-01.env')));
  assert.ok(!existsSync(w.path('ops/.worker-location')));
});

test('pasted onboarding redeems only through stdin, never overwrites, then starts from ID without a new request',async t=>{
  const w=workspace(t),s=await site(t);
  const data=s.text({},'yes\n'+code+'\n');
  const result=await w.run(data,[]);
  assert.equal(result.status,0,result.err);
  assert.equal(result.out,'Mini-01\n');
  safe(result);
  assert.deepEqual(s.requests.map(r=>r.path),['/api/worker/hello','/api/enroll']);
  assert.deepEqual(JSON.parse(s.requests[1].body),{id:'Mini-01',code});
  const file='ops/Mini-01.env';
  const settings={WORKER_ID:'Mini-01',POOL_URL:s.item.url,AGENTS:'main,Editor',TAGS:'web',SLOTS:'3'};
  assert.deepEqual({...parseEnv(w.read(file))},{...settings,WORKER_TOKEN:token,WORKER_INTERNAL_CA:'0'});
  assert.equal(statSync(w.path(file)).mode&0o777,0o600);
  assert.match(result.err,/每 1 小时.*Apple 地图.*yes-manual/);
  assert.equal(locationStore(w.path('ops'),settings.WORKER_ID,s.item.url,token).nativeState().addressHours,1);
  const again=await w.run(data,[]);
  assert.equal(again.status,1);
  assert.match(again.err,/未覆盖/);
  safe(again);
  if (shell.skip) return;
  const started=await w.run('Mini-01\n',[],true);
  assert.equal(started.status,0,started.err);
  assert.deepEqual(JSON.parse(w.read('started')),settings);
  assert.deepEqual(w.calls(),probes);
  assert.equal(s.requests.length,2);
  assert.equal(parseEnv(w.read(file)).WORKER_TOKEN,token);
});

test('a location preference write failure never loses an already issued credential',async t=>{
  const w=workspace(t),s=await site(t);
  w.write('ops/.worker-location','not a directory');
  const done=await w.run(s.text({},'yes\n'+code+'\n'),[]);
  safe(done);
  assert.equal(done.status,0,done.err);
  assert.match(done.err,/参考地址设置未写入.*无需重新登记/);
  assert.equal(parseEnv(w.read('ops/Mini-01.env')).WORKER_TOKEN,token);
  assert.equal(w.read('ops/.worker-location'),'not a directory');
});

test('bundled onboarding reads its configuration file without asking for a paste or accepting implicit consent',async t=>{
  const w=workspace(t),s=await site(t);
  w.write('接入配置.txt',JSON.stringify(s.item)+'\n');
  const cancel=await w.run('no\n'+code+'\n',['--bundle']);
  safe(cancel);
  assert.equal(cancel.status,1);
  assert.match(cancel.err,/已从安装包读取「接入配置.txt」[\s\S]*单独输入 yes/);
  assert.doesNotMatch(cancel.err,/粘贴单行接入配置|手填节点 ID|隐藏输入/);
  assert.deepEqual(s.requests,[]);
  assert.deepEqual(w.calls(),[]);
  const done=await w.run('yes-manual\n'+code+'\n',['--bundle']);
  assert.equal(locationStore(w.path('ops'),s.item.id,s.item.url,token).nativeState().addressHours,0);
  safe(done);
  assert.equal(done.status,0,done.err);
  assert.equal(done.out,s.item.id+':0\n');
  assert.doesNotMatch(done.err,/粘贴单行接入配置|手填节点 ID/);
  assert.deepEqual(s.requests.map(r=>r.path),['/api/worker/hello','/api/enroll']);
});

test('v2 rejects added scope, secrets, malformed endpoints and duplicate fields before discovery',async t=>{
  const w=workspace(t),s=await site(t);
  const raw=JSON.stringify(s.registration);
  for(const input of [
    ...[{agents:['main']},{tags:[]},{slots:2},{slotCeiling:3},{followAgents:true},{code},
      {id:'../worker'},{internal:1},{url:'http://example.invalid'},{url:s.item.url+'/api'},
      {internal:undefined},{format:'clawpool-worker-v1'}].map(extra=>JSON.stringify({...s.registration,...extra})),
    raw.replace('{','{"id":"other",'),raw.replace('{','{"\\u0069d":"other",')
  ]){
    const failed=await w.run(input+'\nyes\n'+code+'\n',[]);
    safe(failed);
    assert.equal(failed.status,1);
  }
  w.write('接入配置.txt',JSON.stringify(s.registration,null,2));
  assert.equal((await w.run('yes\n'+code+'\n',['--bundle'])).status,1);
  assert.deepEqual(s.requests,[]);
  assert.deepEqual(w.calls(),[]);
  assert.ok(!existsSync(w.path('ops/Mini-01.env')));
});

test('v2 previews a single local default, waits for consent, and checks without spending a code',async t=>{
  const w=workspace(t),s=await site(t);
  const input=JSON.stringify(s.registration)+'\n';
  w.write('list',JSON.stringify([{id:'main'},{id:'qc',identityName:'质量检查',isDefault:true,workspace:'private-workspace'}]));
  const cancel=await w.run(input+'no\n'+code+'\n',[]);
  safe(cancel);
  assert.equal(cancel.status,1);
  assert.match(cancel.err,/质量检查（qc）/);
  assert.match(cancel.err,/智能体 qc\n/);
  assert.match(cancel.err,/调度端勾选智能体并开启接单/);
  assert.doesNotMatch(cancel.err,/32 位/);
  assert.deepEqual(w.calls(),['agents list --json']);
  assert.deepEqual(s.requests,[]);
  const checked=await w.run(input+'yes\n'+code+'\n');
  assert.equal(checked.status,0,checked.err);
  assert.match(checked.out,/未登记，未读取接入码/);
  assert.deepEqual(s.requests.map(r=>r.path),['/api/worker/hello']);
  assert.equal(s.requests[0].body,'{}');
  assert.ok(!existsSync(w.path('ops/Mini-01.env')));
  const done=await w.run(input+'yes\n'+code+'\n',[]);
  safe(done);
  assert.equal(done.status,0,done.err);
  assert.equal(done.out,'Mini-01\n');
  assert.deepEqual(JSON.parse(s.requests.at(-1).body),{id:'Mini-01',code});
  const saved=parseEnv(w.read('ops/Mini-01.env'));
  assert.equal(saved.AGENTS,'qc');
  assert.equal(saved.TAGS,'');
  assert.equal(saved.SLOTS,done.err.match(/轻量任务建议从 (\d+) 并发/)[1]);
  assert.equal(saved.WORKER_FOLLOW_AGENTS,undefined);
  assert.equal(saved.WORKER_SLOT_CEILING,undefined);
});

test('v2 bundled registration supports edited local scope only after a second review',async t=>{
  const w=workspace(t),s=await site(t);
  w.write('接入配置.txt',JSON.stringify(s.registration)+'\n');
  const run=values=>w.run(values+'\n'+code+'\n',['--bundle']);
  for(const input of ['no','edit\nabsent\n\n3\nyes','edit\nmain,Editor\n\n3\nno']){
    const canceled=await run(input);
    safe(canceled);
    assert.equal(canceled.status,1);
  }
  assert.deepEqual(s.requests,[]);
  const done=await run('edit\nmain,Editor\nreview\n5\nyes');
  safe(done);
  assert.equal(done.status,0,done.err);
  assert.equal(done.out,'Mini-01:0\n');
  assert.match(done.err,/智能体 main、Editor[\s\S]*并发上限 5/);
  assert.doesNotMatch(done.err,/粘贴单行接入配置|手填节点 ID/);
  const saved=parseEnv(w.read('ops/Mini-01.env'));
  assert.equal(saved.AGENTS,'main,Editor');
  assert.equal(saved.SLOTS,'5');
  assert.equal(saved.TAGS,'review');
  assert.deepEqual(s.requests.map(r=>r.path),['/api/worker/hello','/api/enroll']);
});

test('v2 launcher requires a local selection if there is no unique suggested agent',shell,async t=>{
  const w=workspace(t),s=await site(t);
  const run=answers=>w.run(JSON.stringify(s.registration)+'\n'+answers+'\n'+code+'\n',[],true);
  for(const inventory of [[],[{id:'a'},{id:'b'}],[{id:'main',isDefault:true},{id:'qc',isDefault:true}]]){
    w.write('list',JSON.stringify(inventory));
    const noSelection=await run('\n\n\nyes');
    assert.equal(noSelection.status,1);
    safe(noSelection);
  }
  assert.deepEqual(s.requests,[]);
  const done=await run('qc\n\n1\nyes');
  assert.equal(done.status,0,done.err);
  assert.equal(JSON.parse(w.read('started')).AGENTS,'qc');
  assert.equal(JSON.parse(w.read('started')).SLOTS,'1');
});

test('manual ID entry retains defaults and also requires consent and a successful preflight',shell,async t=>{
  const w=workspace(t),s=await site(t);
  const prefix='manual\n'+s.item.url+'\n\n\n\n';
  const cancelled=await w.run(prefix+'no\n'+code+'\n',[],true);
  assert.equal(cancelled.status,1);
  assert.deepEqual(w.calls(),[]);
  assert.deepEqual(s.requests,[]);
  const done=await w.run(prefix+'yes\n'+code+'\n',[],true);
  assert.equal(done.status,0,done.err);
  safe(done);
  assert.deepEqual(w.calls(),probes);
  assert.deepEqual(s.requests.map(r=>r.path),['/api/worker/hello','/api/enroll']);
  assert.deepEqual(JSON.parse(w.read('started')),{WORKER_ID:'manual',POOL_URL:s.item.url,AGENTS:'main',TAGS:'',SLOTS:'2'});
});


test('onboarding accepts 512 discovered members while authorizing only the requested 256 and rejects ambiguous or excessive lists before hello',async t=>{
  const w=workspace(t),s=await site(t);
  const rows=Array.from({length:512},(_,i)=>({id:'a'+String(i).padStart(3,'0')+'x'.repeat(60),workspace:'private-unreported'}));
  const agents=rows.slice(-256).map(a=>a.id);
  const tags=agents.map(id=>'t'+id.slice(1));
  const input=s.text({agents,tags},'yes\n'+code+'\n');
  for(const [bad,message] of [
    [[...rows,{id:'extra'}],/513.*512/],
    [[...rows.slice(0,-1),rows[0]],/唯一/],
  ]){
    w.write('list',JSON.stringify({agents:bad}));
    const blocked=await w.run(input,[]);
    safe(blocked);
    assert.equal(blocked.status,1);
    assert.match(blocked.err,message);
    assert.deepEqual(s.requests,[]);
    assert.ok(!existsSync(w.path('ops/Mini-01.env')));
  }
  w.write('list',JSON.stringify(rows));
  const result=await w.run(input,[]);
  safe(result);
  assert.equal(result.status,0,result.err);
  assert.match(result.err,/发现 512.*核对 256/);
  assert.deepEqual(s.requests.map(r=>r.path),['/api/worker/hello','/api/enroll']);
  const settings=parseEnv(w.read('ops/Mini-01.env'));
  assert.deepEqual(settings.AGENTS.split(','),agents);
  assert.deepEqual(settings.TAGS.split(','),tags);
});

test('strict single-line format rejects extra fields, duplicate keys, invalid routing and non-local HTTP',async t=>{
  const w=workspace(t),s=await site(t);
  const invalid=[
    {format:'another'}, {code}, {ca:'ops/root.crt'}, {path:'../worker.mjs'}, {tags:undefined},
    {id:'../escape'}, {id:'Server'}, {id:'prototype'}, {agents:[]}, {agents:['main','main']},
    {tags:['constructor']}, {tags:['foo,bar']}, {agents:['main\nSLOTS=1']}, {slots:'2'}, {slots:65},
    {internal:1}, {internal:true}, {url:s.item.url+'/?'}, {url:s.item.url+'/#'}, {url:s.item.url+'/a/..'},
    {url:s.item.url.replace('://','://user@')}, {url:'http://example.invalid'}, {url:'http://127.1:1280'},
    {url:'https://127.0.0.1:0'}, {tags:Array.from({length:257},(_,i)=>'key'+i)},
    {agents:Array.from({length:257},(_,i)=>'id'+i)},
  ];
  const raw=[...invalid.map(patch=>s.text(patch)),' '.repeat(49_153)+'\n','{}\n',
    s.text().replace('{','{"slots":2,'),s.text().replace('{','{"sl\\u006fts":2,'),
    s.text({},'no\n'),s.text({},'\n'),s.text({},'')];
  for(const input of raw){
    const result=await w.run(input);
    assert.equal(result.status,1);
    safe(result);
  }
  for(const args of [[code],['--check',code],['--code',code]]){
    const result=await w.run(s.text(),args);
    assert.equal(result.status,1);
    safe(result);
  }
  assert.deepEqual(w.calls(),[]);
  assert.deepEqual(s.requests,[]);
  assert.ok(!existsSync(w.path('ops/Mini-01.env')));
});

test('missing, ambiguous or excessive local evidence blocks a code prompt and any controller request',async t=>{
  const w=workspace(t),s=await site(t);
  for(const [file,value,reason] of [
    ['version','private-version',/版本/],
    ['help',compatible.replace('--json','--json-lines'),/--json/],
    ['help','private-help',/--message-file/],
    ['list','[{"id":"main"},{"id":"editor"}]',/Editor/],
    ['list','[{"id":"main"},{"id":"main"},{"id":"Editor"}]',/唯一/],
    ['list','{"ok":false,"agents":[{"id":"main"},{"id":"Editor"}]}',/智能体/],
    ['list','private-malformed',/智能体/],
    ['health','{"ok":false,"detail":"private-health"}',/Gateway/],
    ['health','{"ok":true,"status":"failed"}',/Gateway/],
    ['health','{"ok":true,"error":"private-health"}',/Gateway/],
    ['health','{"ok":true}'+ ' '.repeat(1024*1024),/Gateway/],
  ]){
    const before=w.read(file);
    w.write(file,value);
    const failed=await w.run(s.text({},'yes\ninvalid-code\n'),[]);
    assert.equal(failed.status,1);
    assert.match(failed.err,reason);
    assert.doesNotMatch(failed.err,/32 位/);
    safe(failed);
    w.write(file,before);
  }
  assert.ok(w.calls().every(call=>probes.includes(call)));
  assert.deepEqual(s.requests,[]);
  assert.ok(!existsSync(w.path('ops/Mini-01.env')));
});

test('invalid, excessive or redirecting hello replies fail without redirect, retry or redemption',async t=>{
  const w=workspace(t),s=await site(t);
  const first=s.text({},'yes\n'+code+'\n');
  for(const handler of [
    (req,res)=>res.writeHead(307,{Location:'/redirect'}).end('private-redirect'),
    (req,res)=>res.writeHead(404).end(),
    (req,res)=>res.end('private-proxy-response'),
    (req,res)=>res.end(JSON.stringify({...hello,purpose:'admin'})),
    (req,res)=>res.end(JSON.stringify({...hello,service:'other'})),
    (req,res)=>res.end(JSON.stringify({...hello,version:'private-version'})),
    (req,res)=>res.end(JSON.stringify({...hello,field:' '.repeat(4096)})),
    (req,res)=>res.destroy(),
  ]){
    const before=s.requests.length;
    s.replies.hello=handler;
    const result=await w.run(first,[]);
    assert.equal(result.status,1);
    safe(result);
    assert.match(result.err,/入口|连接/);
    assert.equal(s.requests.length,before+1);
    assert.equal(s.requests.at(-1).path,'/api/worker/hello');
    assert.ok(!existsSync(w.path('ops/Mini-01.env')));
  }
});

test('existing links, invalid stored identities and a file appearing during preflight never launch or overwrite',shell,async t=>{
  const w=workspace(t),s=await site(t);
  const file='ops/Mini-01.env';
  const data=s.text({},'yes\n'+code+'\n');
  const stored='WORKER_ID=Other\nWORKER_TOKEN='+token+'\nPOOL_URL='+s.item.url+'\n';
  w.write('saved',stored);
  symlinkSync(w.path('saved'),w.path(file));
  for(const input of ['Mini-01\n',data]){
    const result=await w.run(input,[],true);
    assert.equal(result.status,1);
    safe(result);
  }
  assert.equal(w.read('saved'),stored);
  assert.deepEqual(s.requests,[]);
  assert.deepEqual(w.calls(),[]);
  rmSync(w.path(file));
  s.replies.hello=(req,res)=>{w.write(file,stored);res.end(JSON.stringify(hello));};
  const cancelled=await w.run(data,[],true);
  assert.equal(cancelled.status,1);
  assert.match(cancelled.err,/未覆盖/);
  assert.equal((await w.run('Mini-01\n',[],true)).status,1);
  assert.equal(w.read(file),stored);
  assert.ok(!existsSync(w.path('started')));
  assert.deepEqual(s.requests.map(r=>r.path),['/api/worker/hello']);
});


test('internal enrollment pins the locally checked PEM for hello and redemption', {skip:!existsSync('/usr/bin/openssl')}, async t=>{
  const w=workspace(t);
  w.write('local.cnf',`[req]
distinguished_name=local
prompt=no
x509_extensions=test
[local]
CN=loopback
[test]
subjectAltName=IP:127.0.0.1
basicConstraints=critical,CA:TRUE
`);
  execFileSync('/usr/bin/openssl',['req','-newkey','rsa:2048','-nodes','-x509','-days','2','-config','local.cnf',
    '-keyout','fixture.key','-out','fixture.crt'],{cwd:w.root,env:w.env,stdio:'ignore'});
  const cert=w.read('fixture.crt');
  const s=await site(t,{cert,key:w.read('fixture.key')});
  const first=()=>w.run(s.text({},'yes\n'+code+'\n'),[]);
  const missing=await first();
  assert.equal(missing.status,1);
  assert.match(missing.err,/root\.crt/);
  w.write('ops/root.crt','private-invalid');
  assert.equal((await first()).status,1);
  assert.deepEqual(w.calls(),[]);
  w.write('ops/root.crt',cert);
  w.env.NODE_EXTRA_CA_CERTS=w.path('fixture.crt');
  const notTrusted=await w.run(s.text({internal:false},'yes\n'+code+'\n'),[]);
  delete w.env.NODE_EXTRA_CA_CERTS;
  assert.equal(notTrusted.status,1);
  assert.deepEqual(s.requests,[]);
  const cancelled=await w.run(s.text({},'cancel\n'+code+'\n'),[]);
  assert.equal(cancelled.status,1);
  assert.ok(cancelled.err.includes(new X509Certificate(cert).fingerprint256));
  assert.deepEqual(s.requests,[]);
  const result=await first();
  safe(result);
  assert.ok(result.err.includes(new X509Certificate(cert).validToDate.toISOString()));
  assert.equal(result.status,0,result.err);
  assert.deepEqual(s.requests.map(r=>r.path),['/api/worker/hello','/api/enroll']);
  assert.equal(parseEnv(w.read('ops/Mini-01.env')).WORKER_INTERNAL_CA,'1');
  if (shell.skip) return;
  const launch=await w.run('Mini-01\n',[],true);
  assert.equal(launch.status,0,launch.err);
  assert.equal(JSON.parse(w.read('started')).NODE_EXTRA_CA_CERTS,w.path('ops/root.crt'));
});

test('a terminal paste longer than the canonical line limit keeps the final Agent and hides the code', {
  skip:!existsSync('/usr/bin/python3')||shell.skip,
}, async t=>{
  const w=workspace(t),s=await site(t);
  const agents=Array.from({length:256},(_,i)=>'Worker'+String(i).padStart(3,'0')+'x'.repeat(55));
  w.write('list',JSON.stringify(agents.map(id=>({id}))));
  const script=`import os, sys, subprocess, time, select, pty
master, slave = pty.openpty()
config, approval, code = sys.stdin.buffer.read().splitlines()
p = subprocess.Popen(['/bin/zsh', '-f', sys.argv[1]], stdin=slave, stdout=slave, stderr=slave)
end = time.monotonic() + 10
out = bytearray()
def expect(text):
    while text.encode('utf-8') not in out:
        if time.monotonic() >= end:
            print('terminal did not reach prompt', text, file=sys.stderr)
            sys.exit(1)
        if select.select([master], [], [], .05)[0]:
            out.extend(os.read(master, 4096))
        elif p.poll() is not None:
            print('terminal closed before prompt', text, file=sys.stderr)
            sys.exit(1)
try:
    for step, prompt, data in [('config','按回车核对',config), ('approval','单独输入 yes',approval), ('code','隐藏输入',code)]:
        expect(prompt)
        if step == 'code':
            assert '请单独粘贴 32 位一次性接入码后回车'.encode() in out
        if sys.argv[2] == step:
            extra = code if step == 'approval' else approval
            os.write(master, data + b'\\r' + extra + b'\\r')
            expect('检测到残留输入')
            assert p.wait(timeout=5) == 1
            assert code not in out
            sys.exit(0)
        packet = data + b'\\r'
        while packet:
            packet = packet[os.write(master,packet):]
    expect('正在连接调度服务器')
    assert p.wait(timeout=5) == 0
    assert code not in out
finally:
    if p.poll() is None:
        p.kill()
    os.close(slave)
    os.close(master)
`;
  const terminal=(mode,patch)=>new Promise(resolve=>{
    const child=execFile('/usr/bin/python3',['-I','-B','-X','utf8','-c',script,command,mode],{
      cwd:w.root,env:w.env,timeout:16_000,
    },(err,stdout,stderr)=>resolve({status:err?err.code:0,stderr}));
    child.stdin.on('error',()=>{});
    child.stdin.end(s.text(patch,'yes\n'+code+'\n'));
  });
  for(const stage of ['config','approval']){
    const combined=await terminal(stage,{});
    assert.equal(combined.status,0,combined.stderr);
  }
  assert.deepEqual(w.calls(),[]);
  assert.deepEqual(s.requests,[]);
  const residual=await terminal('code',{agents});
  assert.equal(residual.status,0,residual.stderr);
  assert.deepEqual(w.calls(),probes);
  assert.deepEqual(s.requests.map(r=>r.path),['/api/worker/hello']);
  assert.ok(!existsSync(w.path('ops/Mini-01.env')));
  const result=await terminal('separate',{agents});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(w.read('started')).AGENTS.split(','),agents);
  assert.deepEqual(w.calls(),[...probes,...probes]);
  assert.deepEqual(s.requests.map(r=>r.path),['/api/worker/hello','/api/worker/hello','/api/enroll']);
});

function localProfile(id) {
  return 'WORKER_ID='+id+'\nWORKER_TOKEN='+token+'\nPOOL_URL=https://private-manager.invalid\nAGENTS=main\nSLOTS=2\n';
}

test('local detection limits output to public device facts, valid profile IDs and sanitized CLI fields',async t=>{
  const w=workspace(t);
  w.write('ops/laptop.env',localProfile('laptop'));
  w.write('ops/badslots.env',localProfile('badslots').replace('SLOTS=2','SLOTS=90'));
  w.write('ops/server.env','ADMIN_TOKEN='+token+'\n');
  w.write('ops/exposed.env',localProfile('exposed'),0o644);
  w.write('ops/not-worker.env','OTHER=private-other\n');
  symlinkSync(w.path('ops/laptop.env'),w.path('ops/link.env'));
  w.write('list',JSON.stringify([{id:'writer',workspace:'private-ws'},{id:'qa',isDefault:true,model:'private-model'}]));
  w.write('health','{"ok":true,"sessions":"private-session"}');
  const result=await w.run('',['--detect','--json']);
  assert.equal(result.status,0,result.err);
  safe(result);
  assert.deepEqual(w.calls(),probes);
  const report=JSON.parse(result.out);
  assert.equal(report.format,'clawpool-worker-detection-v1');
  assert.equal(report.localReady,true);
  assert.deepEqual(report.profiles,['laptop']);
  assert.deepEqual(report.openclaw.agents,['writer','qa']);
  assert.equal(report.openclaw.suggestedAgent,'qa');
  assert.equal(report.openclaw.gateway,true);
  assert.equal(report.openclaw.compatible,true);
  assert.equal(report.openclaw.version,'2026.12.14');
  assert.ok([1,2,4].includes(report.system.suggestedSlots));
  assert.deepEqual(Object.keys(report.startup).sort(),['gateway','remote','worker']);
  assert.equal(w.read('ops/laptop.env'),localProfile('laptop'));
  assert.doesNotMatch(result.out,/badslots|exposed|not-worker|\.env/);
});

test('incomplete discovery still reports the other checks and never selects an arbitrary member',async t=>{
  const w=workspace(t);
  w.write('list','[{"id":"second"},{"id":"third"}]');
  w.write('health','{"ok":false,"error":"private-health"}');
  w.write('version','private-malformed');
  const result=await w.run('',['--detect','--json']);
  assert.equal(result.status,1);
  safe(result);
  const {localReady,openclaw}=JSON.parse(result.out);
  assert.equal(localReady,false);
  assert.equal(openclaw.version,null);
  assert.equal(openclaw.gateway,false);
  assert.equal(openclaw.suggestedAgent,null);
  assert.deepEqual(openclaw.agents,['second','third']);
  assert.equal(openclaw.issues.length,2);
  const invalid=await w.run('',['--detect','--check',code]);
  safe(invalid);
  assert.equal(invalid.status,1);
  assert.deepEqual(w.calls(),probes);
});

test('discovered identity needs confirmation and multiple profiles require an exact choice',async t=>{
  const w=workspace(t);
  w.write('ops/mini-a.env',localProfile('mini-a'));
  const cancelled=await w.run('\nno\n',[]);
  assert.equal(cancelled.status,1);
  assert.equal(cancelled.out,'');
  assert.match(cancelled.err,/检测到已有执行机 mini-a/);
  const confirmed=await w.run('\nyes\n',[]);
  assert.equal(confirmed.status,0,confirmed.err);
  assert.equal(confirmed.out,'mini-a\n');
  w.write('ops/mini-b.env',localProfile('mini-b'));
  const ambiguous=await w.run('\nyes\n',[]);
  assert.equal(ambiguous.status,1);
  assert.match(ambiguous.err,/mini-a、mini-b/);
  const explicit=await w.run('mini-b\n',[]);
  assert.equal(explicit.out,'mini-b\n');
  for(const r of [cancelled,confirmed,ambiguous,explicit])safe(r);
  assert.deepEqual(w.calls(),[]);
  assert.equal(w.read('ops/mini-b.env'),localProfile('mini-b'));
});

test('login service guard never starts another Worker when the job is loaded or its state is unavailable',async()=>{
  const {guardLaunch,suggestedSlots}=await import('../ops/onboard.mjs');
  const home=(await import('node:os')).userInfo().homedir;
  const check=status=>()=>guardLaunch({platform:'darwin',home,run:(bin,args,options)=>{
    assert.equal(bin,'/bin/launchctl');
    assert.deepEqual(args,['print','gui/'+process.getuid()+'/local.clawpool.worker']);
    assert.equal(options.stdio,'ignore');
    return {status};
  }});
  assert.throws(check(0),/未重复启动/);
  assert.throws(check(null),/无法核对/);
  assert.throws(check(1),/无法核对/);
  assert.doesNotThrow(check(113));
  assert.doesNotThrow(check(3));
  assert.equal(suggestedSlots(4,8,120),1);
  assert.equal(suggestedSlots(8,16,100),2);
  assert.equal(suggestedSlots(10,32,20),4);
  assert.equal(suggestedSlots(10,32,2),1);
});

test('macOS interactive login choice uses a single install and never falls through on partial failure',{
  skip:process.platform!=='darwin'||!existsSync('/usr/bin/python3')||shell.skip,
},async t=>{
  const w=workspace(t);
  w.write('ops/mini-a.env',localProfile('mini-a'));
  w.write('ops/worker-service.mjs',`import {appendFileSync,existsSync} from 'node:fs';
    appendFileSync('actions',JSON.stringify(process.argv.slice(2))+'\\n');
    if(existsSync('unavailable'))process.exitCode=1;`);
  const script=`import os,sys,pty,select,subprocess,time
master,slave = pty.openpty()
child = subprocess.Popen(['/bin/zsh','-f',sys.argv[1]],stdin=slave,stdout=slave,stderr=slave)
try:
    end=time.monotonic()+8
    out=bytearray()
    for prompt,reply in [('按回车核对','mini-a'), ('输入 yes 安装登录服务',sys.argv[2])]:
        while prompt.encode() not in out:
            assert time.monotonic()<end and child.poll() is None, prompt
            if select.select([master],[],[],.05)[0]:
                out.extend(os.read(master,4096))
        os.write(master,reply.encode()+b'\\r')
    sys.exit(child.wait(timeout=4))
finally:
    if child.poll() is None: child.kill()
    os.close(master)
    os.close(slave)
`;
  const run=reply=>new Promise(resolve=>{
    execFile('/usr/bin/python3',['-I','-B','-X','utf8','-c',script,command,reply],{
      cwd:w.root,env:w.env,timeout:14000,
    },(err,_,stderr)=>resolve({status:err?err.code:0,stderr}));
  });
  const installed=await run('yes');
  assert.equal(installed.status,0,installed.stderr);
  assert.equal(w.read('actions'),'["install","mini-a"]\n');
  assert.equal(existsSync(w.path('started')),false);
  w.write('unavailable','');
  const failed=await run('yes');
  assert.equal(failed.status,1,failed.stderr);
  assert.equal(existsSync(w.path('started')),false);
  const declined=await run('');
  assert.equal(declined.status,0,declined.stderr);
  assert.equal(JSON.parse(w.read('started')).WORKER_ID,'mini-a');
  assert.equal(w.read('actions'),'["install","mini-a"]\n'.repeat(2));
});
