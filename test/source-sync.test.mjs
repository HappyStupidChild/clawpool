import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {copyFileSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';

const root=resolve(import.meta.dirname,'..');
const src='upstream/src/fixture',url='https://github.com/example/fixture.git';

function fixture(t){
  const base=join(root,'.local/tmp/submodules56');
  mkdirSync(base,{recursive:true});
  const home=mkdtempSync(join(base,'modules-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const origin=join(home,'origin'),main=join(home,'main'),clone=join(home,'clone');
  const env={HOME:home,TMPDIR:home,PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1',
    GIT_ALLOW_PROTOCOL:'file',GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+origin+'.insteadOf',
    GIT_CONFIG_VALUE_0:url,GIT_AUTHOR_NAME:'Test',GIT_COMMITTER_NAME:'Test',
    GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_EMAIL:'test@example.invalid'};
  const run=(cwd,cmd,...args)=>execFileSync(cmd,args,{cwd,env,encoding:'utf8',timeout:30000,stdio:'pipe'}).trim();
  const git=(cwd,...args)=>run(cwd,'git',...args);
  const put=(dir,file,value)=>writeFileSync(join(dir,file),value);
  for(const dir of [origin,main]){
    mkdirSync(dir);
    git(dir,'init','-q','-b','main');
  }
  put(origin,'sample','ready');
  git(origin,'add','sample');
  git(origin,'commit','-qm','upstream');
  git(origin,'tag','v1');
  const commit=git(origin,'rev-parse','HEAD');
  for(const dir of ['ops','qa','upstream'])mkdirSync(join(main,dir));
  for(const file of ['ops/upstream.mjs','qa/source-sync.mjs','ops/env-examples.mjs','ops/server.env.example','ops/worker.env.example']){
    copyFileSync(join(root,file),join(main,file));
  }
  put(main,'upstream/sources.lock.json',JSON.stringify([{id:'fixture',repo:'example/fixture',commit,tag:'v1'}]));
  put(main,'.gitmodules','[submodule "fixture"]\n path = '+src+'\n url = '+url+'\n shallow = true\n');
  git(main,'add','.');
  git(main,'update-index','--add','--cacheinfo','160000,'+commit+','+src);
  git(main,'commit','-qm','release');
  git(home,'clone','--quiet','--no-recurse-submodules',main,clone);
  const qa=(...args)=>run(clone,process.execPath,'qa/source-sync.mjs',...args);
  const upstream=verb=>run(clone,process.execPath,'ops/upstream.mjs',verb,'fixture');
  return {home,main,clone,git,put,qa,upstream};
}

test('a real Gitlink clone supports both submodule initialization and an empty-directory fetch',t=>{
  const {main,clone,git,put,qa,upstream}=fixture(t);
  const work=join(clone,src),dot=join(work,'.git'),meta=join(clone,'.git/modules/fixture');
  assert.match(qa(),/1 个子模块/);
  assert.match(qa('--remote'),/origin\/main 已同步/);
  assert.throws(()=>upstream('verify'),/尚未下载/);
  git(clone,'submodule','update','--init','--',src);
  assert.ok(lstatSync(dot).isFile());
  assert.match(upstream('verify'),/已核对/);
  assert.match(upstream('fetch'),/已核对/);
  put(work,'sample','edits');
  assert.throws(()=>upstream('fetch'),/本地更改/);
  assert.equal(readFileSync(join(work,'sample'),'utf8'),'edits');
  put(work,'sample','ready');
  const pointer=readFileSync(dot,'utf8');
  put(work,'.git','gitdir: '+join(main,'.git')+'\n');
  assert.throws(()=>upstream('verify'),/gitdir/);
  put(work,'.git',pointer);
  renameSync(meta,meta+'-moved');
  symlinkSync(meta+'-moved',meta,'dir');
  assert.throws(()=>upstream('verify'),/符号链接/);
  rmSync(meta);
  renameSync(meta+'-moved',meta);
  const index=join(meta,'index');
  renameSync(index,index+'.backup');
  symlinkSync(index+'.backup',index);
  assert.throws(()=>upstream('verify'),/符号链接/);
  rmSync(index);
  renameSync(index+'.backup',index);
  git(work,'config','core.worktree',main);
  assert.throws(()=>upstream('verify'),/仓库根目录/);
  git(clone,'--git-dir='+meta,'config','core.worktree',work);
  assert.match(upstream('verify'),/已核对/);
  git(clone,'submodule','deinit','-f','--',src);
  assert.match(upstream('fetch'),/已拉取并核对/);
  assert.ok(lstatSync(dot).isDirectory());
  assert.match(upstream('verify'),/已核对/);
});

test('the release check detects stale remotes, bad gitlinks, mismatched URLs, missing examples and private paths',t=>{
  const {clone,git,put,qa}=fixture(t);
  const first=git(clone,'rev-parse','HEAD');
  const change=(file,value,expected)=>{
    git(clone,'reset','--hard',first);
    if(value===null)git(clone,'rm','--',file);
    else{put(clone,file,value);git(clone,'add','--',file)}
    git(clone,'commit','-qm','change');
    assert.throws(()=>qa(),expected);
  };
  put(clone,'README.md','changed');
  git(clone,'add','README.md');
  git(clone,'commit','-qm','unpushed');
  assert.match(qa(),/1 个子模块/);
  assert.throws(()=>qa('--remote'),/不一致/);
  git(clone,'update-index','--cacheinfo','160000,'+first+','+src);
  git(clone,'commit','-qm','stale link');
  assert.throws(()=>qa(),/160000/);
  change('.gitmodules','[submodule "fixture"]\npath = '+src+'\nurl = https://github.com/example/other.git\n',/锁定来源/);
  change('ops/server.env.example',null,/缺少普通文件/);
  change('ops/worker.env.example',"WORKER_TOKEN='unexpected'",/配置模板/);
  change('ops/server.env','token',/敏感/);
  change('.env.local','ignored',/敏感/);
});
