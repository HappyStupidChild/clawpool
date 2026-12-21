import {execFileSync} from 'node:child_process';
import {dirname,join,resolve,delimiter} from 'node:path';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';

const root=resolve(import.meta.dirname,'..');
const targets={connectors:'connectors',openclaw:'upstream/npm/openclaw',paperclipai:'upstream/npm/paperclipai'};

// npm marks these platform choices optional. A missing binary can still leave
// --version working, even though default local operation will fail.
export function platformPackages(id,platform=process.platform,arch=process.arch,libc){
  if(id==='paperclipai')return ['@embedded-postgres/'+(platform==='win32'?'windows':platform)+'-'+arch];
  if(id!=='openclaw')return [];
  if(platform==='linux')libc??=process.report.getReport().header.glibcVersionRuntime?'gnu':'musl';
  const suffix=platform+'-'+arch+(platform==='linux'?'-'+libc:platform==='win32'?'-msvc':'');
  return ['@openclaw/fs-safe-'+suffix,'@openclaw/proc-safe-'+suffix];
}

export function validatePackage(lock,name,installed,version){
  const row=lock['node_modules/'+name];
  if(!row?.integrity||!row.version||(version!==undefined&&row.version!==version)||
    installed?.name!==name||installed?.version!==row.version)
    throw Error(name+' 缺失或与锁文件不匹配，请确认平台与 npm 可选依赖后重新安装');
  return row.version;
}

function main(){
  const [cmd,...ids]=process.argv.slice(2);
  const selected=ids.length===1&&ids[0]==='--all'?Object.keys(targets):[...new Set(ids)];
  if(!['install','verify'].includes(cmd)||!selected.length||selected.some(k=>!Object.hasOwn(targets,k))){
    console.error('用法 node ops/packages.mjs install|verify <connectors openclaw paperclipai 或 --all>');
    process.exitCode=2;
    return;
  }
  const tmp=join(root,'.local','tmp');
  mkdirSync(tmp,{recursive:true,mode:0o700});
  const env={...process.env,TMPDIR:tmp,TEMP:tmp,TMP:tmp,npm_config_cache:join(root,'.local','npm-cache'),
    PATH:[dirname(process.execPath),process.env.PATH].join(delimiter)};
  for(const id of selected){
    const cwd=join(root,targets[id]);
    if(realpathSync(cwd)!==cwd)throw Error('安装目录不可通过符号链接指定');
    const json=file=>JSON.parse(readFileSync(join(cwd,file),'utf8'));
    const deps=json('package.json').dependencies,lock=json('package-lock.json').packages;
    const native=platformPackages(id);
    for(const pkg of native)if(!lock['node_modules/'+pkg]?.integrity)
      throw Error('锁文件不含当前平台组件 '+pkg+'，请检查系统和架构');
    const opts={cwd,env,stdio:'inherit'};
    if(cmd==='install'){
      console.log('按锁文件重建',targets[id]+'/node_modules');
      execFileSync('npm',['ci','--engine-strict','--include=optional','--bin-links','--ignore-scripts','--no-audit','--no-fund'],opts);
    }
    for(const name of [...Object.keys(deps),...native]){
      let installed;
      try{installed=json('node_modules/'+name+'/package.json');}
      catch(error){if(error.code!=='ENOENT')throw error;}
      console.log(name,validatePackage(lock,name,installed,deps[name]));
    }
    if(id==='connectors'){
      execFileSync(process.execPath,['--test','checks/*.spec.mjs'],opts);
      continue;
    }
    const home=mkdtempSync(join(tmp,'version-'+id+'-'));
    const probe={cwd:home,encoding:'utf8',timeout:30000,
      env:{HOME:home,TMPDIR:home,PATH:[dirname(process.execPath),'/usr/bin','/bin'].join(delimiter),
        OPENCLAW_INTERNAL_WORKER_TMPDIR:join(home,'tmp'),PAPERCLIP_UPDATE_CHECK:'0',PAPERCLIP_TELEMETRY_DISABLED:'1'}};
    try{
      if(id==='paperclipai'){
        const [pg]=native;
        // Only this locked native module restores shared-library symlinks.
        if(cmd==='install')execFileSync('npm',['rebuild','--include=optional','--ignore-scripts=false','--no-audit','--no-fund',pg],opts);
        for(const bin of ['initdb','postgres'])
          console.log(execFileSync(join(cwd,'node_modules',pg,'native','bin',bin),['--version'],probe).trim());
      }
      const version=execFileSync(join(cwd,'node_modules','.bin',id),['--version'],probe).trim();
      if(!version.split(/\s+/).includes(deps[id]))throw Error(id+' CLI 与锁定版本不符');
      console.log(version);
    }finally{rmSync(home,{recursive:true,force:true});}
  }
}

if(import.meta.main)main();
