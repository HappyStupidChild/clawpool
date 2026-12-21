// Fetch editable checkouts without installing or executing the upstream projects.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join,resolve} from 'node:path';
import {mkdir,mkdtemp,readFile,readdir,lstat,rename,rm,realpath} from 'node:fs/promises';

const root=resolve(import.meta.dirname,'..');
const exec=promisify(execFile);
export const sourceUrl=entry=>'https://github.com/'+entry.repo+'.git';
const location=join(root,'upstream','src');
const stat=path=>lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e});
async function directory(path){
  const info=await stat(path);
  if(!info?.isDirectory()||await realpath(path)!==path)throw Error('目录缺失或含符号链接 '+path);
}
async function git(cwd,...args){
  const env={...process.env,GIT_TERMINAL_PROMPT:'0',GIT_LFS_SKIP_SMUDGE:'1',GIT_OPTIONAL_LOCKS:'0'};
  for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY','GIT_COMMON_DIR','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_NAMESPACE'])delete env[key];
  return (await exec('git',['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','-c','submodule.recurse=false',...args],
    {cwd,env,timeout:900000,maxBuffer:1024*1024})).stdout.trim();
}
// A normal checkout owns .git. An initialized submodule has a text pointer
// to the Superproject's .git/modules/<name>. Never follow arbitrary pointers.
async function gitDirectory(path,entry){
  const dot=join(path,'.git'),info=await stat(dot);
  let dir=dot;
  if(info?.isFile()){
    if(info.size>4096)throw Error('子模块 .git 文件异常');
    const pointer=/^gitdir: ([^\r\n]+)\r?\n?$/.exec(await readFile(dot,'utf8'))?.[1];
    dir=join(root,'.git','modules',entry.id);
    if(!pointer||resolve(path,pointer)!==dir)throw Error('子模块 gitdir 不在预期位置');
    await directory(dir);
    // Compare the exact filesystem traversal too, before invoking Git.
    if(await realpath(pointer.startsWith('/')?pointer:path+'/'+pointer)!==dir)throw Error('子模块 gitdir 含符号链接');
  }else await directory(dot);
  for(const file of ['HEAD','config','index']){
    if(!(await stat(join(dir,file)))?.isFile())throw Error('Git 元数据缺失或含符号链接 '+file);
  }
  for(const sub of ['objects','refs'])await directory(join(dir,sub));
  if(await stat(join(dir,'commondir')))throw Error('不支持重定向的 Git 公共目录');
  return dir;
}
async function verify(path,entry){
  await directory(path);
  const dir=await gitDirectory(path,entry);
  const layout=await git(path,'rev-parse','--show-toplevel','--absolute-git-dir','--path-format=absolute','--git-common-dir');
  if(layout!==[path,dir,dir].join('\n'))throw Error('仓库根目录或 gitdir 与预期不符');
  if(await git(path,'config','--local','--no-includes','--get-all','remote.origin.url')!==sourceUrl(entry))throw Error('origin 与锁定仓库不符');
  const head=await git(path,'rev-parse','HEAD');
  if(head!==entry.commit)throw Error('HEAD '+head+' 与锁定提交不符');
  if(await git(path,'status','--porcelain','--untracked-files=normal','--ignore-submodules=none'))throw Error('含本地更改');
}
export function retryable(message){
  return /timed out|Failed to connect|HTTP\/2|connection reset|early EOF|curl 52\b|Empty reply from server/i.test(message);
}
async function occupied(dest){
  if(!await stat(dest))return false;
  await directory(dest);
  return (await readdir(dest)).length>0;
}
async function checkout(entry,fetch){
  const dest=join(location,entry.id);
  if(await occupied(dest)){
    await verify(dest,entry);
    return '已核对';
  }
  if(!fetch)throw Error('尚未下载');
  const tmp=await mkdtemp(join(location,'.'+entry.id+'-'));
  try{
    console.log('拉取',entry.repo,entry.tag);
    await git(tmp,'init','-q');
    await git(tmp,'remote','add','origin',sourceUrl(entry));
    const tag='refs/tags/'+entry.tag;
    const args=['fetch','--quiet','--depth=1','--no-tags','origin',tag+':'+tag];
    try{await git(tmp,...args)}
    catch(e){
      if(!retryable(e.message))throw e;
      console.log('重试',entry.repo);
      await git(tmp,'-c','http.version=HTTP/1.1',...args);
    }
    if(await git(tmp,'rev-parse',tag+'^{commit}')!==entry.commit)throw Error('上游标签与锁定提交不符');
    await git(tmp,'checkout','--quiet','--detach',entry.commit);
    await verify(tmp,entry);
    // Git clones and archives can contain empty Gitlink directories. POSIX
    // rename replaces only an empty directory and fails if a file appears.
    await directory(location);
    if(await occupied(dest))throw Error('目标目录含有文件');
    await rename(tmp,dest);
    return '已拉取并核对';
  }finally{await rm(tmp,{recursive:true,force:true})}
}
export function select(entries,ids){
  if(!Array.isArray(entries)||!entries.length)throw Error('空清单');
  const byId=new Map();
  for(const e of entries){
    if(typeof e?.id!=='string'||typeof e.tag!=='string'||typeof e.repo!=='string'||typeof e.commit!=='string'||
      !/^[a-z][a-z0-9-]*$/.test(e.id)||byId.has(e.id)||!/^[\w-]+\/[\w-]+$/.test(e.repo)||
      !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(e.tag)||!/^[0-9a-f]{40}$/.test(e.commit))throw Error('无效源码锁');
    byId.set(e.id,e);
  }
  if(ids.length===1&&ids[0]==='--all')return entries;
  if(!ids.length||ids.some(id=>!byId.has(id)))throw Error('请用 list 查看名称，再指定项目或 --all');
  return [...new Set(ids)].map(id=>byId.get(id));
}
async function main([command='list',...ids]){
  await directory(join(root,'upstream'));
  const file=join(root,'upstream','sources.lock.json');
  if(!(await stat(file))?.isFile())throw Error('源码锁文件缺失或含符号链接');
  const entries=JSON.parse(await readFile(file,'utf8'));
  if(command==='list'&&!ids.length)ids=['--all'];
  const queue=select(entries,ids);
  if(command==='list'){
    for(const e of queue)console.log(e.id.padEnd(16),e.tag.padEnd(21),e.commit,sourceUrl(e));
    return;
  }
  if(!['fetch','verify'].includes(command))throw Error('用法 node ops/upstream.mjs list | fetch | verify <项目名... 或 --all>');
  if(command==='fetch')await mkdir(location,{recursive:true});
  await directory(location);
  async function work(){
    while(queue.length){
      const e=queue.shift();
      try{console.log(await checkout(e,command==='fetch'),e.id,e.commit)}
      catch(err){console.error(e.id,err.message,'未覆盖原目录');process.exitCode=1}
    }
  }
  await Promise.all([work(),work(),work()]);
}
if(import.meta.main)main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1});
