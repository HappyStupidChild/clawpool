import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,copyFileSync,rmSync,readdirSync,symlinkSync} from 'node:fs';
import {select,retryable} from '../ops/upstream.mjs';

const root=resolve(import.meta.dirname,'..');
const json=path=>JSON.parse(readFileSync(join(root,path),'utf8'));
const lock=json('upstream/sources.lock.json');
test('source list and direct npm dependencies stay pinned to corresponding releases',()=>{
  const byId=new Map(select(lock,['--all']).map(e=>[e.id,e.tag]));
  for(const [dir,names] of Object.entries({'upstream/npm/openclaw':{openclaw:'openclaw'},
    'upstream/npm/paperclipai':{paperclipai:'paperclip'},connectors:{bullmq:'bullmq',ioredis:'ioredis',
      '@temporalio/client':'temporal-sdk','@temporalio/worker':'temporal-sdk','@temporalio/workflow':'temporal-sdk'}})){
    const deps=json(dir+'/package.json').dependencies,packages=json(dir+'/package-lock.json').packages;
    for(const [name,id] of Object.entries(names)){
      assert.equal('v'+deps[name],byId.get(id));
      assert.equal(packages['node_modules/'+name].version,deps[name]);
      assert.match(packages['node_modules/'+name].integrity,/^sha512-/);
    }
  }
  for(const args of [[],['../outside'],['--all','redis']])assert.throws(()=>select(lock,args));
  for(const bad of [{id:'../bad'},{repo:'other/../../etc'},{tag:'--help'},{commit:'main'}])
    assert.throws(()=>select([{...lock[0],...bad}],['--all']));
  assert.throws(()=>select([...lock,lock[0]],['--all']));
});
test('real isolated git checkout rejects a moved tag, user changes, a substituted remote and a symlink',()=>{
  const temp=join(root,'.local/tmp/submodules56');
  mkdirSync(temp,{recursive:true});
  const cwd=mkdtempSync(join(temp,'source-check-'));
  try{
    for(const dir of ['ops','upstream','origin'])mkdirSync(join(cwd,dir));
    copyFileSync(join(root,'ops/upstream.mjs'),join(cwd,'ops/upstream.mjs'));
    const env={HOME:cwd,TMPDIR:cwd,PATH:process.env.PATH,GIT_ALLOW_PROTOCOL:'file',
      GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+cwd+'/origin.insteadOf',
      GIT_CONFIG_VALUE_0:'https://github.com/example/fixture.git'};
    const run=(exe,...args)=>execFileSync(exe,args,{cwd,env,encoding:'utf8',stdio:'pipe'}).trim();
    const git=(...args)=>run('git','-C','origin',...args);
    git('init','-q');
    writeFileSync(join(cwd,'origin/sample'),'base');
    git('add','sample');
    git('-c','user.name=Tester','-c','user.email=local@example.invalid','commit','-qm','base');
    git('tag','v1');
    const save=commit=>writeFileSync(join(cwd,'upstream/sources.lock.json'),
      JSON.stringify([{id:'fixture',repo:'example/fixture',tag:'v1',commit}]));
    const cmd=verb=>run(process.execPath,'ops/upstream.mjs',verb,'fixture');
    const src=join(cwd,'upstream/src'),dest=join(src,'fixture');
    save('0'.repeat(40));
    assert.throws(()=>cmd('fetch'),/标签/);
    assert.deepEqual(readdirSync(src),[]);
    save(git('rev-parse','HEAD'));
    mkdirSync(dest);
    assert.throws(()=>cmd('verify'),/尚未下载/);
    writeFileSync(join(dest,'handwritten'),'do not replace');
    assert.throws(()=>cmd('fetch'),/未覆盖原目录/);
    assert.equal(readFileSync(join(dest,'handwritten'),'utf8'),'do not replace');
    rmSync(join(dest,'handwritten'));
    cmd('fetch');
    cmd('verify');
    cmd('fetch');
    writeFileSync(join(dest,'sample'),'edits');
    assert.throws(()=>cmd('fetch'),/本地更改/);
    assert.equal(readFileSync(join(dest,'sample'),'utf8'),'edits');
    run('git','-C',dest,'remote','set-url','origin','other');
    assert.throws(()=>cmd('verify'),/origin/);
    rmSync(dest,{recursive:true});
    symlinkSync(join(cwd,'origin'),dest,'dir');
    assert.throws(()=>cmd('fetch'),/符号链接/);
  }finally{rmSync(cwd,{recursive:true,force:true})}
});

test('source download retries transient empty replies without retrying tag or permission failures',()=>{
  assert.ok(retryable('RPC failed; curl 52 Empty reply from server'));
  assert.ok(retryable('Empty reply from server'));
  assert.ok(!retryable('permission denied'));
  assert.ok(!retryable('remote ref not found'));
});

test('copyright notices identify each locked revision and preserve the bundled QR license',()=>{
  const read=file=>readFileSync(join(root,file),'utf8');
  assert.equal(json('package.json').license,'Apache-2.0');
  assert.match(read('LICENSE'),/Apache License\s+Version 2.0, January 2004/);
  assert.match(read('NOTICE'),/ClawPool contributors/);
  const notices=read('THIRD_PARTY_NOTICES.md');
  for(const {repo,tag,commit} of lock){
    assert.ok(notices.includes('https://github.com/'+repo+'/tree/'+commit+') '+tag),repo);
    assert.ok(notices.includes('https://github.com/'+repo+'/blob/'+commit+'/'),repo);
  }
  for(const file of ['README.md','README_EN.md']){
    assert.ok(read(file).includes('(THIRD_PARTY_NOTICES.md)'));
    for(const text of ['Project Nayuki','(LICENSE)','(NOTICE)'])assert.ok(read(file).includes(text),text);
  }
  const header=read('web/qrcode.js').split('*/')[0]+'*/';
  assert.match(header,/Copyright \(c\) Project Nayuki/);
  assert.ok(notices.includes(header));
});
