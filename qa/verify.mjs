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
  ...(process.env.PLAYWRIGHT_BROWSERS_PATH?{PLAYWRIGHT_BROWSERS_PATH:process.env.PLAYWRIGHT_BROWSERS_PATH}:{}),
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
  // Validate the final archive test before starting the browser matrix.
  if(revision)run(['--check','qa/release.mjs']);
  run(['qa/doc-images.mjs']);
  run(['qa/device-location.mjs']);
  run(['qa/api-center-static.mjs']);
  run(['qa/module-tour.mjs']);
  run(['qa/ui-consistency.mjs']);
  run(['--test','test/*.test.mjs','fleet/*.test.mjs']);
  run(['--test','checks/*.spec.mjs'],join(root,'connectors'));
  for(const script of ['browser','flow-canvas','workflow-groups','flow-settings','studio-board','studio-settings','studio-targets','studio-wires','studio-delete','studio-edit','node-console','portal','auto-detect','worker-panel','dispatch-settings','discovery-enrollment','first-setup','management','navigation-access','openclaw','oncall','conversations','drive','models','teams','staff','elastic','staged-updates','upgrade-versions','device-config','worker-updates','managed-services','resource-policy','managed-backups','node-enrollment','managed-operations','remote-launch','onboard','certificates','certificate-monitor','enroll-history','enroll-readiness','enrollment-inbox','enrollment-overview','members','organization','employee','target-guides','target-picker','schedule-exit','resume-review','app-quota','app-binding','account','mobile','audit','duty','history','batch','dispatch','policy-conflicts','blueprints','blueprint-lifecycle','attempts','impact','late','readiness','trial-coverage','schedules','ledger','app-ledger','budgets','preflight','maintenance','app-grants','approvals','app-orders','directory','flows','flow-handoff','operations','operation-batches','queue','receipts','progress','executions','load','results','task-handoff','reuse','knowledge-budget','library','passage','node-list','sent','follows','notices','approval-notices','expiry-notices','outages','outage-history','outage-notices','roster','drafts','resolve','connections','capacity','coverage','quick','approval-demo','pricing','approval-load','app-orders-load','target-guides-load','trial-coverage-load','directory-load','flows-load','operations-load','operation-batches-load','queue-load','receipts-load','progress-load','executions-load','connections-load','coverage-load','lookup-load','library-load','sent-load','follows-load','results-load','fleet-load','blueprint-load','employee-load','schedule-load','ledger-load','app-ledger-load','load-scale'])run(['qa/'+script+'.mjs']);
  if(process.env.CLAWPOOL_TEST_WEBKIT==='1'){
    run(['qa/module-tour.mjs','--webkit','--touch']);
    for(const script of ['flow-canvas','workflow-groups','studio-settings','studio-edit','trial-coverage','mobile','auto-detect','worker-panel','dispatch-settings','discovery-enrollment','first-setup','management','navigation-access','openclaw','oncall','conversations','drive','models','teams','staff','elastic','staged-updates','upgrade-versions','device-config','worker-updates','managed-services','resource-policy','managed-backups','node-enrollment','managed-operations','remote-launch','onboard','certificates','certificate-monitor','enroll-history','enroll-readiness','enrollment-inbox','enrollment-overview','members','organization','employee','target-guides','target-picker','schedule-exit','resume-review','app-quota','app-binding','account','schedules','ledger','app-ledger','budgets','preflight','maintenance','app-grants','approvals','app-orders','directory','flows','flow-handoff','operations','operation-batches','queue','receipts','progress','executions','load','results','task-handoff','reuse','knowledge-budget','library','passage','node-list','sent','follows','notices','approval-notices','expiry-notices','outages','outage-history','outage-notices','roster','drafts','resolve','connections','capacity','coverage','quick','approval-demo','pricing'])run(['qa/'+script+'.mjs','--webkit']);
  }
  if(process.env.NTFY_PATH)run(['qa/ntfy.mjs',process.env.NTFY_PATH]);
  if(process.env.CADDY_PATH){
    run(['qa/apps-ingress.mjs',process.env.CADDY_PATH]);
    run(['qa/worker-ingress.mjs',process.env.CADDY_PATH]);
  }
  if(process.env.PROMTOOL_PATH){
    console.log('▶ promtool check metrics');
    const {createPoolServer}=await import('../lib/http.mjs');
    const {pool,server}=createPoolServer({demo:true,admin:'m'.repeat(32),workers:{mini:'w'.repeat(32)},recoveryEnv:{}});
    try{
      pool.heartbeat({id:'mini',agents:['main'],tags:[],cpu:1,memory:8,slots:2,running:[],mock:true});
      execFileSync(process.env.PROMTOOL_PATH,['check','metrics'],{cwd:root,env,input:pool.metrics(),stdio:['pipe','inherit','inherit']});
    }finally{server.close();}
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
