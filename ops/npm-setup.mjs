#!/usr/bin/env node
// Install into a fresh, private runtime directory so npm upgrades never touch its state.
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {basename,dirname,join,resolve,sep} from 'node:path';

const valid=name=>name.split('/').every(part=>/^[a-zA-Z0-9_.\p{Script=Han}-]+$/u.test(part)&&part!=='.'&&part!=='..');

function setup(){
  const [command,target,...rest]=process.argv.slice(2);
  const {commit,version,files}=JSON.parse(readFileSync(join(import.meta.dirname,'release.json')));
  if(command==='--version')return console.log(version,commit);
  if(command!=='setup'||!target||rest.length){
    console.error('用法 clawpool setup <尚不存在的运行目录> 或 clawpool --version');
    process.exitCode=1;
    return;
  }
  // Keep the runtime root private. Docker copies the public code with its modes for USER node.
  process.umask(0o022);
  // npm prunes unlisted children of node_modules, including their DB and credentials.
  const requested=resolve(target);
  const destination=join(realpathSync(dirname(requested)),basename(requested));
  if([requested,destination].some(path=>path.toLowerCase().split(sep).includes('node_modules'))){
    console.error('请在 node_modules 外新建运行目录。重新安装依赖可能清理其中的配置和数据。');
    process.exitCode=1;
    return;
  }
  if(!Array.isArray(files)||!files.length)throw Error('安装清单为空');
  mkdirSync(destination,{mode:0o700});
  try{
    for(const {path,stored,sha256} of files){
      if(!valid(path)||!valid(stored))throw Error('安装清单路径无效');
      const data=readFileSync(join(import.meta.dirname,'runtime',stored));
      if(createHash('sha256').update(data).digest('hex')!==sha256)throw Error('安装资源校验失败');
      const file=join(destination,path);
      mkdirSync(dirname(file),{recursive:true,mode:0o755});
      writeFileSync(file,data,{mode:path.endsWith('.command')?0o700:0o644,flag:'wx'});
    }
  }catch(error){
    rmSync(destination,{recursive:true,force:true});
    throw error;
  }
  console.log('ClawPool',version,commit,'已部署到',destination);
  console.log('请进入该目录，按 docs/npm-package.md 初始化控制端或登记 Worker。');
}

try{setup();}
catch(error){
  console.error(error.code==='EEXIST'?'目录已存在，未覆盖。请选择新的运行目录。':'安装未完成，请核对目录权限和包的 SHA-256。');
  process.exitCode=1;
}
