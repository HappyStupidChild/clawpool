// Release checks only use local fixtures. Do not forward deployment secrets to tests.
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join,dirname,delimiter} from 'node:path';
const root=join(import.meta.dirname,'..');
const temp=join(root,'.local/tmp');
mkdirSync(temp,{recursive:true,mode:0o700});
const runDir=mkdtempSync(join(temp,'check-'));
const env={
  HOME:runDir,TMPDIR:runDir,TEMP:runDir,TMP:runDir,XDG_CACHE_HOME:runDir,XDG_CONFIG_HOME:runDir,
  PATH:[dirname(process.execPath),process.env.PATH].join(delimiter),PYTHONDONTWRITEBYTECODE:'1',
  ...(process.env.CHROME_PATH?{CHROME_PATH:process.env.CHROME_PATH}:{})
};
function run(args,cwd=root){
  console.log('\n▶ node '+args.join(' '));
  execFileSync(process.execPath,args,{cwd,env,stdio:'inherit'});
}
function head(){
  const git=(...args)=>execFileSync('git',args,{cwd:root,env,encoding:'utf8'}).trim();
  if(git('status','--porcelain'))throw Error('请在干净的提交上生成发布包，工作区中仍有改动');
  return git('rev-parse','HEAD');
}
try{
  const args=process.argv.slice(2);
  if(args.length && (args.length!==1||args[0]!=='--release')) throw Error('用法 npm run verify [-- --release]');
  const revision=args.length?head():null;
  run(['--test']);
  run(['--test','checks/*.spec.mjs'],join(root,'connectors'));
  for(const script of ['browser','node-console','portal','mobile','audit','duty','history','batch','dispatch','policy-conflicts','blueprints','attempts','impact','late','readiness','fleet-load','blueprint-load'])run(['qa/'+script+'.mjs']);
  if(process.env.PROMTOOL_PATH){
    console.log('▶ promtool check metrics');
    const {Pool}=await import('../lib/pool.mjs');
    const pool=new Pool({demo:true});
    try{
      pool.heartbeat({id:'mini',agents:['main'],tags:[],cpu:1,memory:8,slots:2,running:[],mock:true});
      execFileSync(process.env.PROMTOOL_PATH,['check','metrics'],{cwd:root,env,input:pool.metrics(),stdio:['pipe','inherit','inherit']});
    }finally{pool.close();}
    for(const [action,rule] of [['check','clawpool.rules.yml'],['test','clawpool.rules.test.yml']]){
      console.log('▶ promtool '+action+' rules '+rule);
      execFileSync(process.env.PROMTOOL_PATH,[action,'rules','observability/'+rule],{cwd:root,env,stdio:'inherit'});
    }
  }
  if(revision){
    if(revision!==head())throw Error('验证期间提交有变动，请重新运行');
    run(['ops/distribute.mjs']);
    run(['qa/release.mjs']);
    if(revision!==head())throw Error('打包期间提交有变动，请重新运行');
  }
  console.log('本地验证通过'+(revision?' · '+revision:''));
} catch(e){
  console.error(e.message);
  process.exitCode=1;
} finally {
  rmSync(runDir,{recursive:true,force:true});
}
