// Check the committed release tree without checking out any third-party repository.
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import {select,sourceUrl} from '../ops/upstream.mjs';
import {envExamples,verifyTrackedExample} from '../ops/env-examples.mjs';

const root=resolve(import.meta.dirname,'..');
const lock='upstream/sources.lock.json';
const privatePath=/(^|\/)(?:ClawPool-Shared-[^/]*|\.git|\.worker-location|\.local|\.DS_Store|\.env[^/]*|data|coverage|secrets|node_modules|dist|ntfy\.json(?:\.[^/]*)?)(?:\/|$)|^ops\/(?:[^/]+\.share\.json|\.status\/|lan\/|remote-server\.pub$)|\.(?:key|crt|p12|pfx|db|sqlite3?|pem|log|env|cps|plist)(?:[.-].*)?$/i;

export function verifySourceSync(cwd,remote=false){
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8',timeout:60000,maxBuffer:16*1024*1024,
    env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'},stdio:'pipe'});
  if(git('rev-parse','--show-toplevel').trimEnd()!==cwd)throw Error('请在完整 ClawPool Git 仓库中核对源码');
  const revision=git('rev-parse','--verify','HEAD^{commit}').trim();
  const links=new Map(),files=new Set();
  for(const row of git('ls-tree','-rz',revision).split('\0')){
    if(!row)continue;
    const i=row.indexOf('\t'),file=row.slice(i+1);
    const [mode,type,id]=row.slice(0,i).split(' ');
    if(!envExamples.includes(file)&&privatePath.test(file))throw Error('提交含敏感或本地产物路径 '+file);
    if(mode==='160000'||file==='upstream/src'||file.startsWith('upstream/src/')){
      if(mode!=='160000'||type!=='commit'||!/^upstream\/src\/[a-z][a-z0-9-]*$/.test(file)){
        throw Error('非预期的子模块路径或上游源码文件 '+file);
      }
      links.set(file,id);
    }
    if(type==='blob'&&mode==='100644')files.add(file);
  }
  for(const file of ['.gitmodules',lock,...envExamples]){
    if(!files.has(file))throw Error('提交中缺少普通文件 '+file);
  }
  for(const file of envExamples)verifyTrackedExample(cwd,revision,file);
  const entries=select(JSON.parse(git('cat-file','blob',revision+':'+lock)),['--all']);
  const modules=new Map();
  const raw=git('config','--no-includes','--blob',revision+':.gitmodules','--null','--list');
  for(const row of raw.split('\0')){
    if(!row)continue;
    const pair=/^submodule\.([a-z][a-z0-9-]*)\.(path|url|shallow)\n([^\n]+)$/.exec(row);
    if(!pair)throw Error('.gitmodules 含非预期配置');
    const [,id,field,value]=pair;
    const item=modules.get(id)??{};
    if(Object.hasOwn(item,field))throw Error('.gitmodules 重复字段 '+id+' '+field);
    item[field]=value;
    modules.set(id,item);
  }
  for(const e of entries){
    const path='upstream/src/'+e.id,item=modules.get(e.id);
    if(item?.path!==path||item.url!==sourceUrl(e)||(item.shallow!==undefined&&item.shallow!=='true')){
      throw Error('.gitmodules 与锁定来源不符 '+e.id);
    }
    if(links.get(path)!==e.commit)throw Error('HEAD 的 160000 子模块提交与源码锁不符 '+e.id);
  }
  if(modules.size!==entries.length||links.size!==entries.length)throw Error('存在未锁定的子模块');
  if(remote){
    let ref;
    try{ref=git('ls-remote','--exit-code','origin','refs/heads/main').trimEnd()}
    catch{throw Error('无法核对 origin 的 main 分支，请检查网络、Git 配置和读取权限')}
    if(ref!==revision+'\trefs/heads/main')throw Error('origin 的 main 与本地 HEAD 不一致');
  }
  if(revision!==git('rev-parse','HEAD').trim())throw Error('核对期间 HEAD 发生变化，请重新运行');
  return {revision,count:entries.length,remote};
}

if(import.meta.main){
  try{
    const args=process.argv.slice(2);
    if(args.length&&!(args.length===1&&args[0]==='--remote'))throw Error('用法 node qa/source-sync.mjs [--remote]');
    const {revision,count,remote}=verifySourceSync(root,args.length===1);
    console.log('HEAD '+revision+' · '+count+' 个子模块与源码锁一致，敏感路径和两个配置模板检查通过'+(remote?'，origin/main 已同步':''));
  }catch(e){
    console.error(e.status!==undefined?'Git 核对失败，请检查仓库和已提交的 .gitmodules 配置':e.message);
    process.exitCode=1;
  }
}
