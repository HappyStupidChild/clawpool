// Build only from a committed tree. Never let npm walk a deployed checkout.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join,posix,resolve} from 'node:path';
import {verifyIngressTemplate} from './verify-ingress.mjs';
import {envExamples,verifyExample} from './env-examples.mjs';

const root=resolve(import.meta.dirname,'..');
const required=new Set([
  ...envExamples,
  '.gitignore','ops/.gitignore','observability/.gitignore',
  'ops/onboard.mjs','ops/worker-settings.mjs','接入或启动执行机.command','配置执行机.command',
  'fleet/manage.mjs','fleet/manage.test.mjs','fleet/README.md','fleet/templates/analyst/AGENTS.md',
  'fleet/templates/analyst/skills/brief-review/SKILL.md','observability/clawpool.rules.test.yml',
  'integrations/examples/clawpool.py','integrations/examples/dify_result.py','integrations/examples/dify_submit.py',
  'integrations/examples/langchain_tools.py','integrations/examples/n8n.json',
  'integrations/examples/openclaw/clawpool/SKILL.md','integrations/examples/openclaw/mcp.example.json',
  'CHANGELOG.md','docs/acceptance.md','docs/access.md','docs/accounting.md','docs/apps.md','docs/blueprints.md',
  'docs/managed-services.md','docs/managed-backups.md','docs/device-config.md','docs/openclaw-upgrades.md','docs/worker-updates.md','ops/worker-bootstrap.mjs','ops/worker-permission.mjs','ops/upgrade-trust.mjs','lib/upgrade-access.mjs','启用远程升级.command',
  'docs/dispatch.md','docs/ledger.md','docs/lom.md','docs/mcp.md','docs/notifications.md','docs/operations.md','docs/usability-review.md','docs/operations-agent.md','docs/conversations.md','docs/drive.md','docs/models.md','docs/teams.md','docs/staff.md',
  'docs/platforms.md','docs/recovery.md','docs/schedules.md','docs/start-and-unlock.md','docs/tracking.md','docs/worker.md',
  'docs/availability.md',
  'enterprise/Caddyfile','enterprise/Dockerfile','enterprise/Dockerfile.dockerignore','enterprise/cluster.mjs','enterprise/compose.yaml','enterprise/edge.yaml','enterprise/init.mjs','enterprise/member.yaml','enterprise/package-lock.json','enterprise/package.json','enterprise/pages.mjs','enterprise/postgres.mjs','enterprise/role.sql','enterprise/setup.mjs','enterprise/upgrade.mjs','enterprise/watch.mjs',
  'package.json','LICENSE','NOTICE','THIRD_PARTY_NOTICES.md','server.mjs','worker.mjs','.dockerignore','Dockerfile',
  'lib/http.mjs','lib/oncall.mjs','lib/oncall-actions.mjs','lib/oncall-bridge.mjs','lib/oncall-models.mjs','web/oncall.js','lib/worker.mjs','web/index.html',
  'ops/init.mjs','ops/enroll.mjs','ops/recovery.mjs','ops/upstream.mjs','ops/docker-stack.mjs',
  'integrations/openapi.json','docs/npm-package.md','docs/opensource.md',
  'ops/packages.mjs','qa/official-packages.mjs',
  'connectors/package.json','connectors/package-lock.json','connectors/bull.mjs',
  'connectors/verify-services.mjs','connectors/temporal.mjs','connectors/workflow.cjs','connectors/pool.mjs',
  'connectors/checks/connectors.spec.mjs','connectors/README.md','connectors/compose.yaml',
  'upstream/sources.lock.json',
  ...['openclaw','paperclipai'].flatMap(name=>
    ['package.json','package-lock.json'].map(file=>'upstream/npm/'+name+'/'+file))
]);
const optional=new Set([
  // Only reviewed illustrations linked from the bundled operating guides.
  ...[
    'agent-slots-mobile','app-binding-mobile','app-checks','app-checks-mobile','app-expiry-mobile',
    'app-settings','app-settings-mobile','certificate-monitor','certificate-monitor-mobile',
    'app-orders','app-orders-mobile','approval-notices-mobile','attempts-mobile','budgets',
    'capacity','capacity-mobile','coverage-mobile','device-config','configuration-check','configuration-check-mobile','fleet-verification','healing','healing-mobile','reliability','reliability-mobile','rollouts','rollouts-mobile','workflow-groups','workflow-groups-mobile','openclaw-center','openclaw-center-mobile','oncall','oncall-mobile','oncall-model','oncall-model-mobile','oncall-modes','oncall-modes-mobile','availability','availability-mobile','elastic','elastic-mobile','recovery-drill','recovery-drill-mobile',
    'openclaw-upgrade','openclaw-upgrade-mobile','worker-upgrade','device-location','device-location-mobile','dispatch-policy','draft-review-mobile','drafts',
    'drafts-mobile','enroll-readiness-mobile','enrollment-cleanup-mobile','enrollment-inbox-mobile','enrollment-overview-mobile',
    'expiry-notices-mobile','flow-canvas','flow-canvas-mobile','flows','flows-mobile','following','following-mobile',
    'impact-mobile','ledger','ledger-mobile','library','library-mobile',
    'load','load-mobile','node-list','node-list-mobile','notices-mobile',
    'operation-batches','operation-batches-mobile','outage-history-mobile','outage-notices-mobile','outages',
    'outages-mobile','passage','passage-mobile','preflight','pricing-mobile',
    'progress-attention-mobile','results-attention-mobile','reuse','reuse-mobile','sent',
    'sent-mobile','storage-policy-mobile','target-guides','target-picker-mobile','trial-coverage','trial-coverage-mobile','worker-panel'
  ].map(name=>'docs/images/'+name+'.png'),
  'docs/images/studio-wires.png','docs/images/studio-settings.png','docs/images/device-volumes.png','docs/images/device-root.png','docs/images/worker-files.png','docs/images/drive-devices.png','docs/images/transfer-policy.png','docs/images/workspace-share.png','docs/releases.md','docs/knowledge-center.md','docs/studio.md',
  'lib/marketplace.mjs','web/marketplace.js','web/marketplace.css','docs/marketplace.md',
  'lib/analytics.mjs','web/analytics.js','web/analytics.css','docs/analytics.md',
  'lib/messages.mjs','web/messages.js','web/messages.css','docs/messages.md',
  'lib/automation.mjs','web/automation.js','web/automation.css','docs/automation.md',
  'lib/workbench.mjs','web/workbench.js','web/workbench.css','docs/workbench.md',
  'lib/skill-bundle.mjs','lib/skill-worker.mjs','lib/skill-market.mjs','web/skill-market.js','web/skill-market.css','docs/skill-market.md',
  'docs/remote-center.md','docs/images/remote-permissions.png','web/remote.js','web/remote.css','lib/remote-center.mjs',
  'docs/api-center.md','web/api-center.js','web/api-center.css','lib/app-forms.mjs',
  ...['upgrade-delegation','worker-retry','openclaw-batch','access-review','marketplace','marketplace-form','analytics','analytics-cost','analytics-staff','messages','automation','workbench','skill-market','skill-distribution','api-center','api-center-form','remote-center','studio','studio-targets','flow-targets','knowledge-center','staff','staff-transfer','group-chat','projects','teams','models','model-alignment','drive','conversations','oncall','oncall-model','oncall-modes','oncall-observer'].flatMap(name=>
    ['','-mobile'].map(suffix=>'docs/images/'+name+suffix+'.png')),
  '启动局域网控制台.command','配置手机提醒.command','配置远程入口.command',
  'ops/README.md','ops/Caddyfile','ops/Caddyfile.apps','ops/Caddyfile.mixed','ops/Caddyfile.wan',
  'ops/Caddyfile.worker-lan','ops/worker-lan.yaml','ops/check-worker-lan.mjs',
  'ops/offline-images.mjs','ops/mac-start.command','ops/mac-client.mjs','ops/install-rustdesk.command',
  '执行机控制台.command','ops/build-locator.mjs','ops/ClawPoolLocation.m','ops/ClawPoolAddress.m','ops/worker-panel.mjs','ops/worker-preflight.mjs','ops/worker-ui/app.js','ops/worker-ui/index.html','ops/worker-ui/style.css',
  'ops/worker-service.mjs','ops/local-diagnostics.mjs','ops/certificate-monitor.mjs','ops/caddy-control.mjs','ops/certificate-bridge.mjs','ops/local-watch.mjs','ops/login-agent.mjs','管理自启.command',
  'ops/apps.yaml','ops/compose.yaml','ops/replica.yaml','ops/mixed.yaml','ops/prometheus.yml','ops/rustdesk.yaml',
  'ops/tls.yaml','ops/wan.yaml','ops/acceptance.mjs','ops/access.mjs','ops/lan-status.mjs',
  'ops/lan.mjs','ops/launchd.mjs','ops/ntfy.mjs','ops/power-policy.mjs','integrations/Caddyfile.callbacks',
  'integrations/agent-cli.mjs','integrations/agent-client.mjs','integrations/channels.mjs',
  'integrations/chat.mjs','integrations/mcp.mjs','integrations/paperclip.mjs',
  'observability/README.md','observability/compose.yaml','observability/gateway.yaml',
  'observability/gateway-local.yaml','observability/litellm-local.yaml',
  'observability/grafana/dashboards/clawpool.yaml','observability/grafana/datasources/prometheus.yaml',
  'observability/grafana/fleet.json','observability/litellm.yaml','observability/openclaw.example.json','observability/observer.example.json',
  'observability/prometheus.yml','observability/clawpool.rules.yml','observability/setup.mjs',
  'docs/api.md','docs/business.md','docs/worker-quickstart.md','docs/worker-management.md',
  'docs/docker-stack.md','docs/remote.md','docs/lan.md','docs/power.md','docs/delivery.md','docs/network.md','docs/mixed.md'
]);

export function runtimeFile(path){
  return required.has(path)||optional.has(path)||/^lib\/[a-z][a-z0-9-]*\.mjs$/.test(path)||
    /^web\/[a-z][a-z0-9-]*\.(css|js|html|png|svg|webmanifest)$/.test(path);
}

const sha256=data=>createHash('sha256').update(data).digest('hex');
export function isolatedEnv(home){
  return {PATH:process.env.PATH,HOME:home,TMPDIR:home,XDG_CACHE_HOME:join(home,'cache'),
    npm_config_cache:join(home,'npm-cache'),npm_config_update_notifier:'false',COPYFILE_DISABLE:'1'};
}

export function packPrivate(cwd=root){
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'});
  const commit=git('rev-parse','--verify','HEAD^{commit}').trim();
  const files=[];
  const cli='ops/npm-setup.mjs';
  for(const line of git('ls-tree','-rz',commit).split('\0')){
    const [meta,file]=line.split('\t');
    if(!runtimeFile(file)&&file!==cli)continue;
    if(!/^100(644|755) blob /.test(meta)||line!==meta+'\t'+file)throw Error('请核对打包文件类型 '+file);
    files.push(file);
  }
  for(const file of [...required,cli])if(!files.includes(file))throw Error('当前 Git 提交缺少 '+file);
  const tmp=join(cwd,'.local/tmp/npm56');
  mkdirSync(tmp,{recursive:true,mode:0o700});
  const home=mkdtempSync(join(tmp,'pack-'));
  try{
    const stage=join(home,'package'),runtime=join(stage,'runtime'),archive=join(home,'source.tar');
    const env=isolatedEnv(home);
    mkdirSync(runtime,{recursive:true});
    git('archive','--format=tar','--output='+archive,commit,'--',...files);
    execFileSync('tar',['-xf',archive],{cwd:runtime,env});
    verifyIngressTemplate(path=>readFileSync(join(runtime,path)));
    for(const file of envExamples)verifyExample(file,readFileSync(join(runtime,file),'utf8'));
    const {name,version,description,engines,type,scripts,license}=JSON.parse(readFileSync(join(runtime,'package.json')));
    if(name!=='clawpool'||!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version))throw Error('无效的名称或版本');
    const meta={name,version,private:true,type,description,engines,license};
    // Keep the original notices intact and their two local source links usable before setup.
    const notices=['LICENSE','NOTICE','THIRD_PARTY_NOTICES.md','web/qrcode.js','upstream/sources.lock.json'];
    for(const file of notices){
      mkdirSync(dirname(join(stage,file)),{recursive:true});
      writeFileSync(join(stage,file),readFileSync(join(runtime,file)));
    }
    const json=(path,value)=>writeFileSync(path,JSON.stringify(value,null,2)+'\n');
    const scriptNames=['start','worker','prepack','upstream','deps','verify:official','docker:stack','doctor'];
    json(join(runtime,'package.json'),{...meta,files:[],
      scripts:Object.fromEntries(scriptNames.map(key=>[key,scripts[key]]))});
    json(join(stage,'package.json'),{...meta,files:['runtime','clawpool.mjs','release.json',...notices],
      bin:{clawpool:'clawpool.mjs'}});
    renameSync(join(runtime,cli),join(stage,'clawpool.mjs'));
    const readme=readFileSync(join(runtime,'docs/npm-package.md'),'utf8')
      .replace(/\]\((?![a-z]+:|#)([^)]+)\)/gi,(_,ref)=>']('+posix.join('runtime/docs',ref)+')');
    writeFileSync(join(stage,'README.md'),readme);
    // The full browser QA suite belongs to the source checkout.
    const acceptance=join(runtime,'docs/acceptance.md');
    writeFileSync(acceptance,readFileSync(acceptance,'utf8').replace('](../qa/trial-coverage.mjs)',
      '](https://github.com/HappyStupidChild/clawpool/blob/'+commit+'/qa/trial-coverage.mjs)'));
    const manifest=[];
    for(const path of files){
      if(path===cli)continue;
      // Keep npm from dropping package-lock.json or interpreting .gitignore while packing.
      const stored=/(^|\/)(package-lock\.json|\.gitignore)$/.test(path)?path+'.payload':path;
      if(path!==stored)renameSync(join(runtime,path),join(runtime,stored));
      manifest.push({path,stored,sha256:sha256(readFileSync(join(runtime,stored)))});
    }
    json(join(stage,'release.json'),{commit,version,files:manifest});
    const [result]=JSON.parse(execFileSync('npm',['pack','--offline','--ignore-scripts','--json',
      '--pack-destination',home],{cwd:stage,env,encoding:'utf8',timeout:60_000}));
    const expected=[...notices,'README.md','package.json','clawpool.mjs','release.json',...manifest.map(f=>'runtime/'+f.stored)];
    const filename=name+'-'+version+'.tgz';
    if(result.filename!==filename||result.files.map(f=>f.path).sort().join('\n')!==expected.sort().join('\n'))
      throw Error('npm 实际打包文件与清单不一致');
    const digest=sha256(readFileSync(join(home,filename)));
    const dest=join(cwd,'dist',filename);
    mkdirSync(join(cwd,'dist'),{recursive:true});
    writeFileSync(join(home,'checksum'),digest+'  '+filename+'\n');
    renameSync(join(home,filename),dest);
    renameSync(join(home,'checksum'),dest+'.sha256');
    console.log(commit+'\n'+digest+'  dist/'+filename);
    return dest;
  }finally{
    rmSync(home,{recursive:true,force:true});
  }
}

if(import.meta.main)packPrivate();
