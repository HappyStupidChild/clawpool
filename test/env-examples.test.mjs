import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join,matchesGlob,resolve} from 'node:path';
import test from 'node:test';
import {parseEnv} from 'node:util';
import {envExamples,verifyExample,verifyTrackedExample} from '../ops/env-examples.mjs';
import {runtimeFile} from '../ops/npm-pack.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {startWorker} from '../lib/worker.mjs';

const root=resolve(import.meta.dirname,'..');
const read=path=>readFileSync(join(root,path),'utf8');
const server='ops/server.env.example',worker='ops/worker.env.example';

function isolatedGit(t){
  const temp=join(root,'.local/tmp');
  mkdirSync(temp,{recursive:true,mode:0o700});
  const cwd=mkdtempSync(join(temp,'env-example-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const env={HOME:cwd,TMPDIR:cwd,PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1'};
  const git=(args,input)=>execFileSync('git',args,{cwd,env,input,encoding:'utf8'}).trim();
  git(['init','--quiet']);
  mkdirSync(join(cwd,'ops'));
  for(const file of ['.gitignore','ops/.gitignore'])copyFileSync(join(root,file),join(cwd,file));
  return {cwd,git};
}

test('only two exact env template paths are shared and both fail before serving or probing a host',()=>{
  assert.deepEqual(envExamples,[server,worker]);
  for(const name of envExamples)verifyExample(name,read(name));
  const control=parseEnv(read(server)),node=parseEnv(read(worker));
  assert.equal(control.ADMIN_TOKEN,'');
  assert.equal(control.SNAPSHOT_KEY,'');
  assert.deepEqual(JSON.parse(control.WORKER_TOKENS),{});
  assert.equal(node.WORKER_TOKEN,'');
  assert.equal(node.POOL_URL,control.WORKER_URL);
  assert.throws(()=>createPoolServer({file:':memory:',admin:control.ADMIN_TOKEN,
    workers:JSON.parse(control.WORKER_TOKENS)}),/强随机令牌/);
  assert.throws(()=>startWorker({url:node.POOL_URL,id:node.WORKER_ID,token:node.WORKER_TOKEN,
    agents:['main'],tags:[],slots:2}),/WORKER_TOKEN/);
});

test('Git and npm omit real credentials and arbitrary templates, Docker omits both kinds',t=>{
  const {git}=isolatedGit(t);
  const privateFiles=['ops/server.env','ops/mini-01.env','ops/server.env.bak','ops/server.env.example.tmp',
    'ops/lan/listener.env','ops/dev.env.example','ops/nested/server.env.example','worker.env.example',
    'ops/.env','connectors/connector.env','observability/monitor.env'];
  const all=[...envExamples,...privateFiles];
  const ignored=git(['check-ignore','--no-index','--',...all]).split('\n');
  assert.deepEqual(ignored,privateFiles);
  assert.deepEqual(all.filter(runtimeFile),envExamples);
  const rules=read('.dockerignore').trim().split(/\r?\n/);
  assert.equal(rules[0],'**');
  const included=rules.filter(rule=>rule.startsWith('!')&&!rule.endsWith('/')).map(rule=>rule.slice(1));
  for(const path of all)assert(!included.some(rule=>matchesGlob(path,rule)),path);
});

test('release templates reject injected secrets, extra fields, symlinks and unexpected names',t=>{
  const {cwd,git}=isolatedGit(t);
  // Construct Git objects directly in an isolated repo. No index or user configuration is read.
  function tree(content,mode='100644'){
    const blob=git(['hash-object','-w','--stdin'],content);
    const ops=git(['mktree'],mode+' blob '+blob+'\tworker.env.example\n');
    return git(['mktree'],'040000 tree '+ops+'\tops\n');
  }
  const text=read(worker);
  verifyTrackedExample(cwd,tree(text),worker);
  const sample='X'.repeat(42);
  for(const changed of [text.replace("WORKER_TOKEN=''","WORKER_TOKEN="+sample),text+'# '+sample,text+'OTHER=x']){
    assert.throws(()=>verifyTrackedExample(cwd,tree(changed),worker),
      e=>e.message.includes('非预期')&&!e.message.includes(sample));
  }
  assert.throws(()=>verifyTrackedExample(cwd,tree(text,'120000'),worker),/普通文件/);
  assert.throws(()=>verifyExample('ops/test.env.example',text),/非预期/);
});
