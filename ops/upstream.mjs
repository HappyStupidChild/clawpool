// Fetch editable checkouts without installing or executing the upstream projects.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join,resolve} from 'node:path';
import {mkdir,mkdtemp,readFile,lstat,rename,rm,realpath} from 'node:fs/promises';

const root=resolve(import.meta.dirname,'..');
const exec=promisify(execFile);
const url=entry=>'https://github.com/'+entry.repo+'.git';
const location=join(root,'upstream','src');
const stat=path=>lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e});
async function directory(path){
  const info=await stat(path);
  if(!info?.isDirectory()||await realpath(path)!==path)throw Error('目录缺失或含符号链接 '+path);
}
async function git(cwd,...args){
  const env={...process.env,GIT_TERMINAL_PROMPT:'0',GIT_LFS_SKIP_SMUDGE:'1'};
  for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY','GIT_COMMON_DIR'])delete env[key];
  return (await exec('git',['-c','core.hooksPath=/dev/null','-c','submodule.recurse=false',...args],
    {cwd,env,timeout:900000,maxBuffer:1024*1024})).stdout.trim();
}
async function verify(path,entry){
  await directory(path);
  await directory(join(path,'.git'));
  if(await git(path,'config','--local','--get','remote.origin.url')!==url(entry))throw Error('origin 与锁定仓库不符');
  const head=await git(path,'rev-parse','HEAD');
  if(head!==entry.commit)throw Error('HEAD '+head+' 与锁定提交不符');
  if(await git(path,'status','--porcelain','--untracked-files=normal'))throw Error('含本地更改');
}
async function checkout(entry,fetch){
  const dest=join(location,entry.id);
  if(await stat(dest)){
    await verify(dest,entry);
    return '已核对';
  }
  if(!fetch)throw Error('尚未下载');
  const tmp=await mkdtemp(join(location,'.'+entry.id+'-'));
  try{
    console.log('拉取',entry.repo,entry.tag);
    await git(tmp,'init','-q');
    await git(tmp,'remote','add','origin',url(entry));
    const tag='refs/tags/'+entry.tag;
    const args=['fetch','--quiet','--depth=1','--no-tags','origin',tag+':'+tag];
    try{await git(tmp,...args)}
    catch(e){
      if(!/timed out|Failed to connect|HTTP\/2|connection reset|early EOF/i.test(e.message))throw e;
      console.log('重试',entry.repo);
      await git(tmp,'-c','http.version=HTTP/1.1',...args);
    }
    if(await git(tmp,'rev-parse',tag+'^{commit}')!==entry.commit)throw Error('上游标签与锁定提交不符');
    await git(tmp,'checkout','--quiet','--detach',entry.commit);
    await verify(tmp,entry);
    if(await stat(dest))throw Error('目标目录已存在');
    await rename(tmp,dest);
    return '已拉取并核对';
  }finally{await rm(tmp,{recursive:true,force:true})}
}
export function select(entries,ids){
  if(!Array.isArray(entries)||!entries.length)throw Error('空清单');
  const byId=new Map();
  for(const e of entries){
    if(typeof e?.id!=='string'||typeof e.tag!=='string'||!/^[a-z][a-z0-9-]*$/.test(e.id)||byId.has(e.id)||!/^[\w-]+\/[\w-]+$/.test(e.repo)||
      !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(e.tag)||!/^[0-9a-f]{40}$/.test(e.commit))throw Error('无效源码锁');
    byId.set(e.id,e);
  }
  if(ids.length===1&&ids[0]==='--all')return entries;
  if(!ids.length||ids.some(id=>!byId.has(id)))throw Error('请用 list 查看名称，再指定项目或 --all');
  return [...new Set(ids)].map(id=>byId.get(id));
}
async function main([command='list',...ids]){
  const entries=JSON.parse(await readFile(join(root,'upstream','sources.lock.json'),'utf8'));
  if(command==='list'&&!ids.length)ids=['--all'];
  const queue=select(entries,ids);
  if(command==='list'){
    for(const e of queue)console.log(e.id.padEnd(16),e.tag.padEnd(21),e.commit,url(e));
    return;
  }
  if(!['fetch','verify'].includes(command))throw Error('用法 node ops/upstream.mjs list | fetch | verify <项目名... 或 --all>');
  await directory(join(root,'upstream'));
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
