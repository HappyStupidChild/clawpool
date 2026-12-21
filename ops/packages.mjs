import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {mkdirSync,readFileSync,lstatSync,realpathSync} from 'node:fs';

const root=resolve(import.meta.dirname,'..');
const targets={connectors:'connectors',openclaw:'upstream/npm/openclaw',paperclipai:'upstream/npm/paperclipai'};
const [cmd,...ids]=process.argv.slice(2);
const selected=ids.length===1&&ids[0]==='--all'?Object.keys(targets):[...new Set(ids)];
if(!['install','verify'].includes(cmd)||!selected.length||selected.some(k=>!Object.hasOwn(targets,k))){
  console.error('用法 node ops/packages.mjs install|verify <connectors openclaw paperclipai 或 --all>');
  process.exit(2);
}
const tmp=join(root,'.local','tmp');
mkdirSync(tmp,{recursive:true,mode:0o700});
const env={...process.env,TMPDIR:tmp,TEMP:tmp,TMP:tmp,npm_config_cache:join(root,'.local','npm-cache')};
for(const id of selected){
  const cwd=join(root,targets[id]);
  if(realpathSync(cwd)!==cwd)throw Error('安装目录不可通过符号链接指定');
  const json=file=>JSON.parse(readFileSync(join(cwd,file),'utf8'));
  const deps=json('package.json').dependencies,lock=json('package-lock.json').packages;
  const opts={cwd,env,stdio:'inherit'};
  if(cmd==='install'){
    console.log('按锁文件重建',targets[id]+'/node_modules');
    execFileSync('npm',['ci','--engine-strict','--ignore-scripts','--no-audit','--no-fund'],opts);
    if(id==='paperclipai'){
      // Only the native embedded Postgres distribution needs to restore its relative symlinks.
      const pg='@embedded-postgres/'+process.platform+'-'+process.arch;
      if(lock['node_modules/'+pg]&&lstatSync(join(cwd,'node_modules',pg),{throwIfNoEntry:false})){
        execFileSync('npm',['rebuild','--ignore-scripts=false','--no-audit','--no-fund',pg],opts);
      }
    }
  }
  for(const [name,version] of Object.entries(deps)){
    const path='node_modules/'+name;
    if(!lock[path]?.integrity||lock[path].version!==version||json(path+'/package.json').version!==version)
      throw Error(name+' 与锁文件不匹配，请重新安装');
    console.log(name,version);
  }
  if(id==='connectors')execFileSync(process.execPath,['--test','checks/*.spec.mjs'],opts);
  else{
    const home=join(root,'.local','tmp','version-'+id);
    mkdirSync(home,{recursive:true,mode:0o700});
    execFileSync(join(cwd,'node_modules','.bin',id),['--version'],{cwd:home,stdio:'inherit',
      env:{HOME:home,TMPDIR:home,PATH:process.env.PATH},timeout:30000});
  }
}
