import { createServer as createSecureServer } from 'node:https';
import { recoveryAccess } from './recovery-access.mjs';
import {Workbench} from './workbench.mjs';
import { Applications } from './apps.mjs';
import {manageForm} from './app-forms.mjs';
import {appOrders} from './app-orders.mjs';
import {approvalPage,readApproval} from './approvals.mjs';
import {applicationUrl,handleApps,isExternalPath,boundDocument} from './app-http.mjs';
import {reconcileIntegrationJobs} from './integration-scope.mjs';
import {capacity} from './monitoring.mjs';
import {certificateStatus,publicCertificates} from './certificate-window.mjs';
import {CertificateActions,directCertificateAgent} from './certificate-actions.mjs';
import {executionLoad} from './load.mjs';
import {prepareExecutions,executionHistory} from './executions.mjs';
import {prepareImpact,affected,impact,impactSummary} from './impact.mjs';
import {attempts} from './attempts.mjs';
import {evaluateConsole} from './readiness.mjs';
import {attachTrialCoverage} from './trial-coverage.mjs';
import {prepareTrials,startTrials,listTrials,getTrial} from './trials.mjs';
import {ServicePolicy} from './service-policy.mjs';
import {ResourcePolicy,dispatchLimits,storageLimits,underPressure,lowDisk} from './resource-policy.mjs';
import {workerTransport,privateIPv4,deviceAddresses,sharedFix} from './worker-network.mjs';
import {controllerHost,localReport} from './local-status.mjs';
import {snapshotDashboard,snapshotCommand} from './snapshot-admin.mjs';
import {releaseVersion} from './protocol.mjs';
import {prepareDeliveries,trackClaim,finishDelivery,lateResult,lateList,lateSummary} from './deliveries.mjs';
import {attention,waiting,diagnose} from './queue.mjs';
import {Handoffs} from './handoff.mjs';
import {prepareResults,listResults,getResult,starResult} from './results.mjs';
import {JobInputs} from './job-inputs.mjs';
import {knowledgeBudget,passage,reference} from './knowledge.mjs';
import {searchFiles} from './library.mjs';
import {lookupJobs} from './job-lookup.mjs';
import {sentJobs} from './job-sent.mjs';
import {prepareFollows,followList,changeFollows,canFollow} from './follows.mjs';
import {TargetGuides} from './target-guides.mjs';
import {OutageNotices} from './outage-notices.mjs';
import {outageHistory} from './outage-history.mjs';
import {ExpiryNotices} from './expiry-notices.mjs';
import {ApprovalNotices} from './approval-notices.mjs';
import {FollowNotices} from './follow-notices.mjs';
import {personalProgress,personalDetail} from './personal-progress.mjs';
import {queueAnalysis,queueInspection} from './queue-analysis.mjs';
import {desktopLocks} from './routing.mjs';
import {assessNode} from './preflight.mjs';
import {grantCoverage} from './coverage.mjs';
import {previewDispatch} from './dispatch-preview.mjs';
import {DeviceShares} from './device-shares.mjs';
import {Staff} from './staff.mjs';
import {analytics,exportAnalytics} from './analytics.mjs';
import {Marketplace} from './marketplace.mjs';
import {Messages} from './messages.mjs';
import {Automation} from './automation.mjs';
import {Studio} from './studio.mjs';
import {Teams} from './teams.mjs';
import {Library} from './knowledge-center.mjs';
import {Drive} from './drive.mjs';
import {transferPolicy,policyReport,changeTransferPolicy,TransferGate} from './transfer-policy.mjs';
import {Conversations} from './conversations.mjs';
import {directory} from './directory.mjs';
import {auditWrite,auditHistory,prepareAudit} from './audit.mjs';
import {WorkerConnections} from './worker-connections.mjs';
import { Fleet } from './fleet.mjs';
import {Blueprints} from './blueprints.mjs';
import {Organization} from './organization.mjs';
import {setIntake} from './batch.mjs';
import {checkMaintenance} from './maintenance.mjs';
import { Schedules } from './schedules.mjs';
import { Templates } from './templates.mjs';
import { WorkflowTemplates } from './workflow-templates.mjs';
import {transfer} from './agent-transfer.mjs';
import {prepareTemplates,templates as runtimeTemplates} from './runtime-templates.mjs';
import {StagedUpdates} from './staged-updates.mjs';
import {OnCall} from './oncall.mjs';
import {ModelCenter} from './model-center.mjs';
import {DutyModels} from './oncall-models.mjs';
import {legacyConfig} from './oncall-bridge.mjs';
import {configureElastic,elasticOverview} from './elastic.mjs';
import {healingOverview,saveHealing} from './healing.mjs';
import {readConfiguration,submitConfiguration,reconcileConfiguration,verificationOverview} from './device-config.mjs';
import {WorkerCatalog} from './worker-catalog.mjs';
import { Access,master } from './access.mjs';
import {employeeScope} from './employee-scopes.mjs';
import { Workflows } from './business.mjs';
import {flowHistory,flowReceipt,flowDetail} from './flow-history.mjs';
import {operationBatches} from './operation-batches.mjs';
import {operationCounts,operationHistory,operationReceipt,operationDetail} from './operation-history.mjs';
import { Budgets } from './budgets.mjs';
import { Ledger } from './ledger.mjs';
import { exportLedger } from './ledger-export.mjs';
import { Pricing } from './pricing.mjs';
import { Accounting } from './accounting.mjs';
import { Devices } from './devices.mjs';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { gzip } from 'node:zlib';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import { check, Pool, validId } from './pool.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/stack.svg', ['stack.svg', 'image/svg+xml']],
  ['/style.css', ['style.css', 'text/css']],
  ['/device-config.js',['device-config.js','text/javascript']],
  ['/device-config.css',['device-config.css','text/css']],
  ['/account.js',['account.js','text/javascript']],
  ['/account.css',['account.css','text/css']],
  ['/members.js',['members.js','text/javascript']],
  ['/members.css',['members.css','text/css']],
  ['/organization.css',['organization.css','text/css']],
  ['/organization.js',['organization.js','text/javascript']],
  ['/target-guides.js',['target-guides.js','text/javascript']],
  ['/target-guides.css',['target-guides.css','text/css']],
  ['/target-picker.js',['target-picker.js','text/javascript']],
  ['/target-picker.css',['target-picker.css','text/css']],
  ['/workbench.js',['workbench.js','text/javascript']],
  ['/workbench.css',['workbench.css','text/css']],
  ['/employee.js',['employee.js','text/javascript']],
  ['/employee.css',['employee.css','text/css']],
  ['/enrollment-inbox.js',['enrollment-inbox.js','text/javascript']],
  ['/enrollment-inbox.css',['enrollment-inbox.css','text/css']],
  ['/enroll-history.js',['enroll-history.js','text/javascript']],
  ['/enroll-history.css',['enroll-history.css','text/css']],
  ['/onboard.js',['onboard.js','text/javascript']],
  ['/onboard.css',['onboard.css','text/css']],
  ['/preflight.js',['preflight.js','text/javascript']],
  ['/preflight.css',['preflight.css','text/css']],
  ['/maintenance.js',['maintenance.js','text/javascript']],
  ['/maintenance.css',['maintenance.css','text/css']],
  ['/queue.js',['queue.js','text/javascript']],
  ['/queue.css',['queue.css','text/css']],
  ['/operation-batches.js',['operation-batches.js','text/javascript']],
  ['/operation-batches.css',['operation-batches.css','text/css']],
  ['/operations.js',['operations.js','text/javascript']],
  ['/operations.css',['operations.css','text/css']],
  ['/flow-canvas.js',['flow-canvas.js','text/javascript']],
  ['/flow-canvas.css',['flow-canvas.css','text/css']],
  ['/handoff.js',['handoff.js','text/javascript']],
  ['/handoff.css',['handoff.css','text/css']],
  ['/flows.js',['flows.js','text/javascript']],
  ['/flows.css',['flows.css','text/css']],
  ['/staff.js',['staff.js','text/javascript']],
  ['/staff.css',['staff.css','text/css']],
  ['/skill-market.js',['skill-market.js','text/javascript']],
  ['/skill-market.css',['skill-market.css','text/css']],
  ['/remote.js',['remote.js','text/javascript']],
  ['/remote.css',['remote.css','text/css']],
  ['/marketplace.js',['marketplace.js','text/javascript']],
  ['/marketplace.css',['marketplace.css','text/css']],
  ['/analytics.js',['analytics.js','text/javascript']],
  ['/analytics.css',['analytics.css','text/css']],
  ['/messages.js',['messages.js','text/javascript']],
  ['/messages.css',['messages.css','text/css']],
  ['/automation.js',['automation.js','text/javascript']],
  ['/automation.css',['automation.css','text/css']],
  ['/studio.js',['studio.js','text/javascript']],
  ['/studio.css',['studio.css','text/css']],
  ['/teams.js',['teams.js','text/javascript']],
  ['/teams.css',['teams.css','text/css']],
  ['/models.js',['models.js','text/javascript']],
  ['/models.css',['models.css','text/css']],
  ['/knowledge-center.js',['knowledge-center.js','text/javascript']],
  ['/knowledge-center.css',['knowledge-center.css','text/css']],
  ['/sha256.js',['sha256.js','text/javascript']],
  ['/transfer.js',['transfer.js','text/javascript']],
  ['/drive.js',['drive.js','text/javascript']],
  ['/drive.css',['drive.css','text/css']],
  ['/conversations.js',['conversations.js','text/javascript']],
  ['/conversations.css',['conversations.css','text/css']],
  ['/directory.js',['directory.js','text/javascript']],
  ['/directory.css',['directory.css','text/css']],
  ['/coverage.js',['coverage.js','text/javascript']],
  ['/coverage.css',['coverage.css','text/css']],
  ['/outage-history.js',['outage-history.js','text/javascript']],
  ['/connections.js',['connections.js','text/javascript']],
  ['/connections.css',['connections.css','text/css']],
  ['/passage.js',['passage.js','text/javascript']],
  ['/passage.css',['passage.css','text/css']],
  ['/library.js',['library.js','text/javascript']],
  ['/library.css',['library.css','text/css']],
  ['/reuse.js',['reuse.js','text/javascript']],
  ['/reuse.css',['reuse.css','text/css']],
  ['/knowledge-budget.js',['knowledge-budget.js','text/javascript']],
  ['/knowledge-budget.css',['knowledge-budget.css','text/css']],
  ['/result-text.js',['result-text.js','text/javascript']],
  ['/result-text.css',['result-text.css','text/css']],
  ['/results.js',['results.js','text/javascript']],
  ['/results.css',['results.css','text/css']],
  ['/load.js',['load.js','text/javascript']],
  ['/load.css',['load.css','text/css']],
  ['/executions.js',['executions.js','text/javascript']],
  ['/executions.css',['executions.css','text/css']],
  ['/progress.js',['progress.js','text/javascript']],
  ['/progress.css',['progress.css','text/css']],
  ['/receipts.js',['receipts.js','text/javascript']],
  ['/receipts.css',['receipts.css','text/css']],
  ['/app-orders.js',['app-orders.js','text/javascript']],
  ['/app-orders.css',['app-orders.css','text/css']],
  ['/approvals.js',['approvals.js','text/javascript']],
  ['/approvals.css',['approvals.css','text/css']],
  ['/api-center.js',['api-center.js','text/javascript']],
  ['/api-center.css',['api-center.css','text/css']],
  ['/app-grants.js',['app-grants.js','text/javascript']],
  ['/app-grants.css',['app-grants.css','text/css']],
  ['/pricing.js',['pricing.js','text/javascript']],
  ['/pricing.css',['pricing.css','text/css']],
  ['/budgets.js',['budgets.js','text/javascript']],
  ['/budgets.css',['budgets.css','text/css']],
  ['/ledger.js',['ledger.js','text/javascript']],
  ['/ledger.css',['ledger.css','text/css']],
  ['/schedules.js',['schedules.js','text/javascript']],
  ['/schedules.css',['schedules.css','text/css']],
  ['/trial-coverage.js',['trial-coverage.js','text/javascript']],
  ['/trial-coverage.css',['trial-coverage.css','text/css']],
  ['/readiness.js',['readiness.js','text/javascript']],
  ['/readiness.css',['readiness.css','text/css']],
  ['/late.js',['late.js','text/javascript']],
  ['/late.css',['late.css','text/css']],
  ['/attempts.js',['attempts.js','text/javascript']],
  ['/attempts.css',['attempts.css','text/css']],
  ['/impact.js',['impact.js','text/javascript']],
  ['/impact.css',['impact.css','text/css']],
  ['/blueprints.js',['blueprints.js','text/javascript']],
  ['/blueprints.css',['blueprints.css','text/css']],
  ['/follows.js',['follows.js','text/javascript']],
  ['/follows.css',['follows.css','text/css']],
  ['/approval-notices.js',['approval-notices.js','text/javascript']],
  ['/approval-notices.css',['approval-notices.css','text/css']],
  ['/notices.js',['notices.js','text/javascript']],
  ['/notices.css',['notices.css','text/css']],
  ['/sent.js',['sent.js','text/javascript']],
  ['/sent.css',['sent.css','text/css']],
  ['/dispatch.js',['dispatch.js','text/javascript']],
  ['/dispatch.css',['dispatch.css','text/css']],
  ['/duty.js',['duty.js','text/javascript']],
  ['/duty.css',['duty.css','text/css']],
  ['/audit.js',['audit.js','text/javascript']],
  ['/audit.css',['audit.css','text/css']],
  ['/navigation.css',['navigation.css','text/css']],
  ['/navigation.js',['navigation.js','text/javascript']],
  ['/mobile.js',['mobile.js','text/javascript']],
  ['/mobile.css',['mobile.css','text/css']],
  ['/touch.png',['touch.png','image/png']],
  ['/manifest.webmanifest',['manifest.webmanifest','application/manifest+json']],
  ['/qrcode.js',['qrcode.js','text/javascript']],
  ['/management.js',['management.js','text/javascript']],
  ['/management.css',['management.css','text/css']],
  ['/manage-backups.js',['manage-backups.js','text/javascript']],
  ['/manage-backups.css',['manage-backups.css','text/css']],
  ['/staged-updates.js',['staged-updates.js','text/javascript']],
  ['/reliability.js',['reliability.js','text/javascript']],
  ['/openclaw.js',['openclaw.js','text/javascript']],
  ['/oncall.js',['oncall.js','text/javascript']],
  ['/elastic.js',['elastic.js','text/javascript']],
  ['/healing.js',['healing.js','text/javascript']],
  ['/resource-policy.js',['resource-policy.js','text/javascript']],
  ['/resource-policy.css',['resource-policy.css','text/css']],
  ['/manage-services.js',['manage-services.js','text/javascript']],
  ['/manage-services.css',['manage-services.css','text/css']],
  ['/certificates.js',['certificates.js','text/javascript']],
  ['/certificates.css',['certificates.css','text/css']],
  ['/portal.js', ['portal.js','text/javascript']],
  ['/portal.css', ['portal.css','text/css']],
  ['/node.js', ['node.js','text/javascript']],
  ['/roster.js',['roster.js','text/javascript']],
  ['/roster.css',['roster.css','text/css']],
  ['/node-filter.js',['node-filter.js','text/javascript']],
  ['/node-list.js',['node-list.js','text/javascript']],
  ['/node-list.css',['node-list.css','text/css']],
  ['/admin.js', ['admin.js','text/javascript']],
  ['/admin.css', ['admin.css','text/css']],
  ['/quick.css',['quick.css','text/css']],
  ['/quick-items.js',['quick-items.js','text/javascript']],
  ['/quick.js',['quick.js','text/javascript']],
  ['/drafts.js',['drafts.js','text/javascript']],
  ['/drafts.css',['drafts.css','text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
].map(([url, [file, type]]) => [url, [readFileSync(new URL('../web/'+file,import.meta.url)),type]]));

export const assetPaths=new Set(assets.keys());

function auth(request, token) {
  if (!token) return false;
  const actual = Buffer.from(request.headers.authorization || '');
  const expected = Buffer.from('Bearer ' + token);
  return actual.length === expected.length && timingSafeEqual(actual,expected);
}

async function payload(req,max=512*1024) {
  check(req.headers['content-type']?.split(';')[0].trim() === 'application/json', '需要 application/json', 415);
  check(!req.headers['content-length'] || +req.headers['content-length']<=max,'请求体过大',413);
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    check(size<=max,'请求体过大',413);
    chunks.push(chunk);
  }

  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString()); }
  catch { check(false, 'JSON 格式错误'); }
  check(body && typeof body === 'object' && !Array.isArray(body), '需要 JSON 对象');
  return body;
}

function readinessOptions(params) {
  const flags=new Set(['trialDetails','allAgents','requireVersion','requireOutbox','requireAttempts',
    'requireTrials','requirePowerStatus','requireBlueprints']);
  const options={};
  for(const [key,value] of params){
    check(!Object.hasOwn(options,key),'请勿重复指定投产检查条件');
    if(flags.has(key)){
      check(value==='1'||value==='0','检查选项只能填写 1 或 0');
      options[key]=value==='1';
    }else if(key==='nodes'){
      const ids=value.split(',');
      check(ids.length<=100 && ids.every(validId),'单次最多指定 100 台 Mac，请核对节点 ID');
      options.nodes=ids;
    }else if(key==='sourceBatch'){
      check(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value),'请核对接入批次编号');
      options.sourceBatch=value;
    }else if(key==='hours'){
      check(/^[1-9]\d{0,3}$/.test(value),'请填写有效的检查时段');
      options.hours=Number(value);
    }else if(key==='agent')options.agent=value;
    else check(false,'未知投产检查条件');
  }
  return options;
}

// Descriptive only. Neither Host nor proxy headers are authentication evidence.
// Persist the category only. Network observations are separate, volatile admin data.
export function describeTransport(req,machine,workerUrl){
  if(!machine||typeof machine!=='object'||Array.isArray(machine))return;
  const report=['loopback','loopback-tls','private-tls','https'].includes(machine.transport)?machine.transport:null;
  delete machine.transport;
  delete machine.transportInferred;
  const host=req.headers.host;
  const proxy=req.headers['x-forwarded-proto'];
  const secure=req.socket.encrypted===true||proxy==='https';
  const published=workerUrl&&URL.parse(workerUrl);
  const viaLan=secure&&published?.port==='9443'&&published.protocol==='https:'&&
    host===published.host&&workerTransport(workerUrl)==='private-tls';
  if(report){
    machine.transport=viaLan&&report==='private-tls'?'worker-lan':report;
    return;
  }
  if(viaLan)machine.transport='worker-lan';
  else if(secure)machine.transport='https';
  else if(!proxy&&!req.headers.forwarded&&!req.headers['x-forwarded-for']&&
    /^(?:localhost|127[.]0[.]0[.]1|\[::1\])(?::\d{1,5})?$/.test(host??''))machine.transport='loopback';
  if(machine.transport)machine.transportInferred=true;
}

export function createPoolServer({ file, observerKey, observerUrl, observerToken, workerReleases, localStatusFile, admin, workers, metrics, integration, integrations=[], workerUrl, appUrl, mobileUrl, tlsCertificates=[], demo = false, clock, accountingEnv, recoveryEnv, recoveryRequest, approvalDemo, executionDemo, noticeTransport }) {
  check(workers && typeof workers === 'object' && !Array.isArray(workers) &&
    Object.keys(workers).every(validId), '检查 WORKER_TOKENS');
  const legacy=legacyConfig(observerUrl,observerToken);
  const tokens = [admin,...(legacy?[observerToken]:[]), ...Object.values(workers), ...(metrics !== undefined ? [metrics] : [])];
  if (integration) {
    check(validId(integration.agent) && validId(integration.pin), '外部集成必须限定 Agent 和节点');

    tokens.push(integration.token);
  }
  check(Array.isArray(integrations),'INTEGRATIONS 必须是数组');
  const external=new Map();
  for(const item of integrations){
    check(validId(item?.id)&&item.id!=='legacy'&&!external.has(item.id)&&validId(item.agent) &&
      Array.isArray(item.nodes)&&item.nodes.length>0&&item.nodes.every(validId)&&
      (item.pin===undefined||validId(item.pin)&&item.nodes.includes(item.pin))&&
      (item.tag===undefined||validId(item.tag))&&
      (item.replay===undefined||typeof item.replay==='boolean'),'请限定集成名称、Agent 和设备列表');
    external.set(item.id,item);
    tokens.push(item.token);
  }
  check(tokens.every(t => typeof t === 'string' && /^[A-Za-z0-9_-]{32,256}$/.test(t)) &&
    new Set(tokens).size === tokens.length, '请为管理员及每个节点配置不同的强随机令牌，至少 32 位');
  if (workerUrl) {
    const u = URL.parse(workerUrl);
    check(u && !u.username && !u.password && u.pathname==='/' && !u.search && !u.hash &&
      (u.protocol==='https:' || (u.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(u.hostname))),
      '请检查 WORKER_URL');
    workerUrl = u.origin;
  }
  appUrl=applicationUrl(appUrl);
  if(mobileUrl){
    const u=URL.parse(mobileUrl);
    check(u&&u.protocol==='https:'&&u.port!=='0'&&/^https:\/\/[^/?#@\\\s]+\/?$/i.test(mobileUrl),
      '请检查手机管理入口');
    mobileUrl=u.origin;
  }
  const certificates=demo?[]:publicCertificates(tlsCertificates);
  const pool = new Pool({file, demo, clock, enabled:new Set(Object.keys(workers))});
  pool.workerReleases=workerReleases??new WorkerCatalog({file:demo?undefined:file});
  pool.tlsCertificates=certificates.map(({kind,validFrom,validTo})=>({kind,validFrom,validTo}));
  const localDemo=demo && (!file||file===':memory:');
  const practice=localDemo && typeof approvalDemo==='function';
  const retryDemo=localDemo && typeof executionDemo==='function';
  let executionDemoId='';
  prepareImpact(pool);
  prepareExecutions(pool);
  prepareResults(pool);
  const fleet=new Fleet(pool);
  const access=new Access(pool);
  const stages=new StagedUpdates(pool);
  prepareTemplates(pool);
  const organization=new Organization(pool);
  const certificateActions=new CertificateActions(pool,localStatusFile,workerUrl);
  const services=new ServicePolicy(pool,demo?undefined:localStatusFile,workerUrl);
  const resourcePolicy=new ResourcePolicy(pool,localStatusFile);
  const targetGuides=new TargetGuides(pool);
  prepareTrials(pool);
  const templates=new Templates(pool,access);
  const schedules=new Schedules(pool,access);
  const blueprints=new Blueprints(pool);
  prepareAudit(pool);
  const workflows=new Workflows(pool);
  const flowTemplates=new WorkflowTemplates(pool);
  const devices = new Devices(pool,workers);
  const connections = new WorkerConnections();
  const presence=new Map();
  pool.db.exec('CREATE TABLE IF NOT EXISTS network_regions (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, rules TEXT NOT NULL)');
  function networkRegions(){
    const row=pool.sql('SELECT revision,rules FROM network_regions WHERE id=1').get();
    return row?{revision:row.revision,rules:JSON.parse(row.rules)}:{revision:0,rules:[]};
  }
  function updateRegions(body){
    check(Object.keys(body).length===2&&Array.isArray(body.rules)&&body.rules.length<=128,'最多配置 128 个网段');
    check(body.revision===networkRegions().revision,'网段配置已变更，请刷新后重试',409);
    const seen=new Set();
    const rules=body.rules.map(row=>{
      check(typeof row==='string'&&row.length<=120,'每行应为 IPv4 网段和地区名称');
      const parts=/^(\S+)\s+(.+)$/u.exec(row.trim());
      check(parts&&parts[2].length<=80&&!/[\p{Cc}\p{Cf}<>]/u.test(parts[2]),'请填写网段和地区，如 192.168.50.0/24 上海办公室');
      const [cidr,name]=parts.slice(1),[ip,bits,...extra]=cidr.split('/'),prefix=Number(bits);
      check(!extra.length&&privateIPv4(ip)&&String(prefix)===bits&&Number.isInteger(prefix)&&
        prefix>=(ip.startsWith('10.')?8:ip.startsWith('172.')?12:16)&&prefix<=30&&
        ipNumber(ip)%2**(32-prefix)===0&&!seen.has(cidr),'请核对私网网段、前缀和重复项，如 192.168.50.0/24');
      seen.add(cidr);
      return cidr+' '+name;
    });
    pool.sql('INSERT INTO network_regions VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,rules=excluded.rules')
      .run(body.revision+1,JSON.stringify(rules));
    return {revision:body.revision+1};
  }
  function ipNumber(ip){return ip.split('.').reduce((v,n)=>v*256+Number(n),0)}
  function regionFor(ip,rules){
    if(!privateIPv4(ip))return;
    let matched=0,result;
    for(const row of rules){
      const [network,bits]=row.split(' ')[0].split('/');
      const size=2**(32-Number(bits));
      if(+bits>matched&&Math.floor(ipNumber(ip)/size)===ipNumber(network)/size){
        matched=+bits;result=row.slice(row.indexOf(' ')+1);
      }
    }
    return result;
  }
  pool.db.exec('CREATE TABLE IF NOT EXISTS device_sites(node TEXT PRIMARY KEY,site TEXT NOT NULL,revision INTEGER NOT NULL);'+
    'CREATE TRIGGER IF NOT EXISTS device_site_forget AFTER DELETE ON nodes BEGIN DELETE FROM device_sites WHERE node=OLD.id; END;');
  const nativeStates=new Set(['waiting','locating','ready','denied','restricted','permission','timeout','unavailable','servicesOff','helperError','storage','off']);
  function recordPresence(body,reply){
    const {id,machine}=body,now=pool.clock();
    if(demo||!machine){presence.delete(id);return}
    const raw=body.presence,old=presence.get(id);
    const native=nativeStates.has(raw?.native)?raw.native:null;
    const automatic=typeof raw?.automatic==='boolean'?raw.automatic:null;
    const ips=deviceAddresses(raw?.addresses);
    const primary=ips.find(privateIPv4)||ips[0];
    const addresses=Array.isArray(raw?.addresses)?(primary?[primary]:[]):null;
    const lastRequest=old?.lastRequest;
    const addressLookup=raw?.addressLookup===true;
    const canShare=automatic!==false&&!['off','denied','restricted','permission','servicesOff','storage'].includes(native);
    const fix=canShare?sharedFix(raw?.fix,now):null;
    const stillValid=!old?.addressAt||(addressLookup&&fix?.at===old.addressAt);
    const pending=automatic&&native&&stillValid&&old?.pending&&raw.locationAck!==old.pending&&now-lastRequest<90000?old.pending:null;
    const addressAt=pending?old.addressAt:undefined;
    if(pending)reply.locationRequest=pending;
    if(addressAt)reply.addressAt=addressAt;
    const panel=['current','pending','syncing','manual'].includes(raw?.panel)?raw.panel:null;
    presence.set(id,{at:now,addresses,hidden:raw?.addresses===null,automatic,native,panel,pending,lastRequest,
      addressLookup,addressAt,addressFailed:raw?.addressFailed===true,fix,
      addressHours:automatic&&addressLookup&&[0,1,6,12].includes(raw?.addressHours)?raw.addressHours:null,
      addressBusy:!!fix&&addressLookup&&raw?.addressBusy===true,
      lastLookup:old?.lastLookup,lastRefresh:old?.lastRefresh});
  }
  function locate(id,body){
    const address=Object.hasOwn(body,'addressAt');
    check(!Object.keys(body).length||(address&&Object.keys(body).length===1&&Number.isSafeInteger(body.addressAt)),
      '请刷新设备信息后重试');
    const entry=presence.get(id),now=pool.clock();
    check(pool.enabled.has(id)&&entry&&now-entry.at<20000&&pool.nodes({now,readOnly:true}).find(n=>n.id===id)?.online,'请等待设备上线',409);
    check(entry.automatic&&entry.native&&entry.native!=='off','请核对 Worker 版本与本机定位开关',409);
    if(address){
      const fix=sharedFix(entry.fix,now);
      check(entry.addressLookup&&fix&&fix.at===body.addressAt&&!fix.address,'定位记录已变化或设备尚未支持地址查询',409);
    }
    const last=address?entry.lastLookup:entry.lastRefresh;
    check(!entry.addressBusy&&entry.native!=='locating'&&(!entry.pending||now-entry.lastRequest>=90000)&&
      (last==null||now-last>=60000),'定位请求处理中或距上次同类请求未满一分钟',409);
    entry.lastRequest=now;entry.pending=randomUUID();
    entry.addressAt=address?body.addressAt:undefined;
    if(address)entry.lastLookup=now;
    else entry.lastRefresh=now;
    return {requested:true};
  }
  function siteSetting(id,body){
    check(pool.enabled.has(id)&&pool.sql('SELECT id FROM nodes WHERE id=?').get(id),'节点不存在',404);
    check(body&&Object.keys(body).length===2&&Number.isSafeInteger(body.revision)&&body.revision>=0&&
      typeof body.site==='string'&&body.site.length<=96&&!/[\p{Cc}\p{Cf}<>]/u.test(body.site),'请填写 96 字以内的地点或清空');
    const previous=pool.sql('SELECT revision FROM device_sites WHERE node=?').get(id);
    check((previous?.revision??0)===body.revision,'设备位置已更新，请刷新后核对',409);
    pool.sql('INSERT INTO device_sites(node,site,revision) VALUES(?,?,1) ON CONFLICT(node) DO UPDATE SET site=excluded.site,revision=revision+1')
      .run(id,body.site.trim());
    return {revision:body.revision+1};
  }
  pool.workerConnections = connections;
  schedules.reconcileDevices();
  // Enrollment, not the first heartbeat, determines which Macs are expected.
  const registrations=()=>({controllerVersion:releaseVersion,registeredNodes:[...pool.enabled].sort()});
  const accounting = new Accounting(pool,accountingEnv??(demo?{}:process.env));
  const pricing = new Pricing(pool,accounting,access);
  prepareDeliveries(pool);
  const apps=new Applications(pool,access,accounting);
  const jobInputs=new JobInputs(pool,access);
  const transferGate=new TransferGate();
  const drive=new Drive(pool),shares=new DeviceShares(pool,nodes=>controllerHost(localStatusFile,pool.clock(),nodes)),teams=new Teams(pool);
  const staffDirectory=new Staff(pool);
  const conversations=new Conversations(pool,jobInputs,workflows);
  const workbench=new Workbench(pool,templates,jobInputs.drafts);
  const studio=new Studio(pool,jobInputs);
  const automation=new Automation(pool);
  const libraryCenter=new Library(pool,jobInputs,flowTemplates);
  const handoffs=new Handoffs(pool);
  const marketplace=new Marketplace(pool,jobInputs,flowTemplates);
  prepareFollows(pool);
  const approvalNotices=new ApprovalNotices(pool,noticeTransport);
  const expiryNotices=new ExpiryNotices(pool,noticeTransport);
  const outageNotices=new OutageNotices(pool,noticeTransport);
  const messages=new Messages(pool,demo?null:noticeTransport);
  const notices=new FollowNotices(pool,demo?null:noticeTransport);
  const ledger=new Ledger(pool,accounting);
  const duty=pool.duty=new OnCall(pool,{localStatusFile,certificates});
  const hooks=[...studio.endpoints.values()].map(x=>x.token).filter(Boolean);
  const reservedCredential=value=>value===observerKey||tokens.includes(value)||!!access.authenticate('Bearer '+value)||hooks.includes(value);
  const models=new ModelCenter(pool,{key:observerKey,blocked:value=>reservedCredential(value)||duty.models.matchesKey(value)});
  for(const secret of hooks)check(secret!==observerKey&&!tokens.includes(secret)&&!access.authenticate('Bearer '+secret)&&!models.matchesKey(secret),
    '画布接口需要单独的业务令牌');
  duty.models=new DutyModels(duty,{key:observerKey,legacy,blocked:value=>reservedCredential(value)||models.matchesKey(value)});
  for(const secret of hooks)check(!duty.models.matchesKey(secret),'画布不能使用值班助手凭据');
  const budgets=new Budgets(pool,ledger,access);
  const recovery=recoveryAccess(pool,access,recoveryEnv,recoveryRequest);
  reconcileIntegrationJobs(pool,access,integration,external);
  const server = createServer({requestTimeout:15000, headersTimeout:10000}, async (req,res) => {
    const path = req.url.split('?')[0];
    const authenticate=()=>(demo&&!req.headers.authorization?.startsWith('Bearer cp_'))||auth(req,admin)?master:access.authenticate(req.headers.authorization);
    const get = req.method === 'GET';
    const send = (body,status=200,type='application/json') => {
      const snapshot=status===200 && ((get && path==='/api/state') || (!get && (path==='/api/dispatch/preview'||path==='/api/agents/directory'||path==='/api/nodes/maintenance/preview')));
      const data=type==='application/json'?JSON.stringify(body):body;
      const headers={
        'Content-Type': type==='image/png'?type:type+'; charset=utf-8', 'Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer',
        'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
      };
      const deliver=bytes=>{
        const finish=()=>{
          if(res.destroyed||res.writableEnded)return;
          if(pool.ha&&(pool.ha.failed||Math.abs(Date.now()-pool.ha.lastCommitted)>8000))return res.destroy();
          res.writeHead(status,headers);
          res.end(bytes);
        };
        if(!pool.ha||get&&assets.has(path))return finish();
        // No lease, command, mutation receipt or readiness until the shared
        // head is committed. A failed/ambiguous commit destroys this response.
        return pool.ha.commit().then(finish,()=>res.destroy());
      };
      // Limit compression to large dashboard and routing snapshots. Never compress credential responses.
      if(snapshot){
        headers.Vary='Accept-Encoding';
        const accepts=(req.headers['accept-encoding']||'').split(',').some(part=>{
          const m=/^\s*gzip\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(part);
          return m && Number(m[1]??1)>0;
        });
        if(accepts && Buffer.byteLength(data)>=16384) {
          return gzip(data,{level:1},(err,compressed)=>{
            if(res.destroyed || res.writableEnded) return;
            if(!err) headers['Content-Encoding']='gzip';
            void deliver(err?data:compressed);
          });
        }
      }
      return deliver(data);
    };
    try {
      if(pool.ha?.transfer){
        req.resume();
        res.writeHead(503,{'Cache-Control':'no-store','Retry-After':'2'});
        return res.end('{"error":"主节点正在切换"}');
      }
      if (demo) check(/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host), '仅限本机演示',403);
      if(isExternalPath(path))return await handleApps({req,res,path,apps,baseUrl:appUrl,send,payload});
      if (get && assets.has(path)) {
        const [file,type] = assets.get(path);
        return send(file,200,type);
      }
      if (get && path === '/healthz') return pool.storageIncident?send({ok:false,reason:'storage_full'},503):send({ok:true});
      if (get && path === '/metrics') {
        check(auth(req,metrics), '请提供指标令牌',401);
        return send(pool.metrics(),200,'text/plain; version=0.0.4');
      }
      check(get || req.method === 'POST','请求方法无效',405);
      if (!get && path === '/api/worker/hello') {
        check(!demo,'演示环境不接受执行机接入',403);
        check(req.url===path && !Object.keys(await payload(req,256)).length,'入口检查仅接受空对象');
        return send({service:'ClawPool',purpose:'worker',version:releaseVersion});
      }
      if (!get && path === '/api/enroll') {
        check(!demo,'演示环境禁止注册真实设备',403);
        const body=await payload(req);
        const result=devices.enroll(body);
        connections.forget(body.id);
        presence.delete(body.id);
        return send(result);
      }
      const action = path.match(/^\/api\/worker\/(heartbeat|claim|finish|drive)$/)?.[1];
      if (action && !get) {
        const body = await payload(req,action==='drive'?7340032:action==='heartbeat'||action==='finish'?2*1024*1024:undefined);
        check(validId(body.id) && (Object.hasOwn(workers,body.id) ? auth(req,workers[body.id]) : devices.authenticated(body.id,req.headers.authorization)), '节点认证失败',401);
        pool.expire();
        if(action==='heartbeat'){
          if(!demo)describeTransport(req,body.machine,workerUrl);
          const instance=validId(body.instance)?body.instance:null;
          let reply;
          try{
            reply=pool.transaction(()=>fleet.heartbeat(body));
          }catch(error){
            connections.rejected(body,instance,error,pool.clock(),res);
            throw error;
          }
          connections.accepted(body.id,instance,pool.clock());
          recordPresence(body,reply);
          if(!demo&&body.share)reply.shareTicket=shares.ticket(body.id);
          if(body.delivery && body.machine)reply.deliveryProtocol=1;
          return send(reply);
        }
        if(action==='drive'&&body.step==='poll'){
          fleet.checkInstance(body.id,body.instance);
          return send(await shares.poll(body.id,res));
        }
        return send(pool.transaction(() => {
          fleet.checkInstance(body.id,body.instance,action==='finish' && body.durable===true);
          if(action==='drive')return shares.exchange(body);
          if (action === 'claim'){
            const claim=pool.claim(body.id,body.exclude,body.acceptsAttachments===true,body.chatProtocol===1);
            if(claim.job)trackClaim(pool,body.id,claim.job);
            return claim;
          }
          return finishDelivery(pool,accounting,body);
        }));
      }
      if (path.startsWith('/api/integration/')) {
        const source=integration&&auth(req,integration.token)?{...integration,id:'legacy'}:
          [...external.values()].find(x=>auth(req,x.token));
        check(source,'集成令牌无效',401);
        const owner='integration:'+source.id;
        const item=path.match(/^\/api\/integration\/jobs\/([\w-]+)$/);
        if(get && item) {
          if(source.id==='legacy'&&!access.owns(owner,item[1])) return send(pool.integrationJob(item[1]));
          check(access.owns(owner,item[1]),'任务不存在',404);
          return send(pool.get(item[1]));
        }
        check(!get && path==='/api/integration/jobs','接口不存在',404);
        const {prompt}=await payload(req);
        const key=req.headers['idempotency-key'];
        check(validId(key),'请指定唯一请求号 Idempotency-Key');
        const {agent,pin,tag,nodes,replay}=source;
        const result=pool.transaction(()=>{
          if(source.id==='legacy') {
            const prev=pool.sql('SELECT id FROM jobs WHERE requestKey=?').get('integration:'+key);
            if(prev) return pool.create({agent,pin,prompt},key,true);
          }
          const receipt=pool.create({agent,pin,tag,prompt,maxAttempts:replay?2:1,safeToReplay:!!replay},
            key,false,{owner,allowed:nodes});
          if(!receipt.duplicate)access.audit({id:owner},'integration/jobs',receipt.id);
          return receipt;
        });
        return send(result,result.duplicate?200:201);
      }
      const user=authenticate();
      check(user,'请提供有效的用户令牌',401);
      const root=user.role==='admin', staff=root||user.role==='operator', employee=user.role==='employee';
      const permit=ok=>check(ok,'当前角色无权执行此操作',403);
      const formRoute=path.match(/^\/api\/app-forms\/(view|publish)$/);
      if(formRoute){
        permit(root&&!demo);
        check(!get&&req.url===path,'业务表单仅接受 POST，请勿使用查询参数');
        const data=await payload(req,32768),current=authenticate();
        permit(current?.role==='admin'&&current.id===user.id);
        const key=req.headers['idempotency-key'],token=req.headers.authorization?.slice(7);
        const text=JSON.stringify([data,key]);
        check((!token||!text.includes(token))&&!/(?:cp_[\w-]{43}|tk_[\w-]{29})/.test(text),'请移除凭据');
        const apply=()=>manageForm(pool,current,formRoute[1],data,key);
        if(formRoute[1]==='view'){
          const view=apply();
          return send({...view,openapi:boundDocument(appUrl,view)});
        }
        return send(pool.transaction(apply));
      }
      const staffRoute=path.match(/^\/api\/staff\/(list|work|save|rate|options|preview|provision|stop)$/);
      if(staffRoute){
        permit(staff&&!demo);
        check(!get&&path===req.url,'员工档案仅接受 POST，请勿使用查询参数');
        const data=await payload(req,65536),current=authenticate();
        permit(current?.id===user.id&&current.role===user.role);
        const token=req.headers.authorization?.slice(7);
        check(!token||!JSON.stringify(data).includes(token),'请移除凭据');
        return send(staffDirectory.handle(current,staffRoute[1],data,req.headers['idempotency-key']));
      }
      const teamRoute=path.match(/^\/api\/teams\/(list|save|detail|files|start|memory|delegate|return|accept|rerun|close)$/);
      if(teamRoute){
        permit(staff&&!demo);
        check(!get&&path===req.url,'协作接口仅接受 POST，请勿使用查询参数');
        const data=await payload(req,65536),current=authenticate();
        permit(current?.id===user.id&&current.role===user.role);
        const token=req.headers.authorization?.slice(7);
        check(!token||!JSON.stringify(data).includes(token),'请移除凭据');
        return send(teams.handle(current,teamRoute[1],data,req.headers['idempotency-key']));
      }
      const modelRoute=path.match(/^\/api\/models\/(view|save|remove|route|discover|test|deploy|limits|limit|alignment)$/);
      if(modelRoute){
        permit(root&&!demo);
        check(!get&&req.url===path,'模型中心仅接受 POST，请勿使用查询参数');
        const data=await payload(req,131072),current=authenticate();
        permit(current?.role==='admin'&&current.id===user.id);
        const token=req.headers.authorization?.slice(7);
        check(!token||!JSON.stringify(data).includes(token),'请移除凭据');
        return send(await models.handle(current,modelRoute[1],data,req.headers['idempotency-key'],authenticate));
      }
      const marketRoute=path.match(/^\/api\/skill-market\/(view|propose|release|withdraw|dispatch)$/);
      if(marketRoute){
        permit(root&&!demo);
        check(!get&&req.url===path,'技能市场仅接受 POST，不接受查询参数');
        const data=await payload(req,131072),current=authenticate();
        permit(current?.role==='admin'&&current.id===user.id);
        const key=req.headers['idempotency-key'],token=req.headers.authorization?.slice(7);
        check(!token||!JSON.stringify([key,data]).includes(token),'请移除凭据');
        return send(pool.market.handle(current,marketRoute[1],data,key));
      }
      const remoteRoute=path.match(/^\/api\/remote\/(view|result|submit)$/);
      if(remoteRoute){
        permit(root&&!demo);
        check(!get&&req.url===path,'远程管理仅接受 POST，不接受查询参数');
        const data=await payload(req,131072),current=authenticate();
        permit(current?.role==='admin'&&current.id===user.id);
        if(remoteRoute[1]==='view')return send(pool.remote.read(current));
        if(remoteRoute[1]==='result')return send(pool.remote.result(current,data?.id));
        const key=req.headers['idempotency-key'],token=req.headers.authorization?.slice(7);
        check(!token||!JSON.stringify([key,data]).includes(token),'请移除凭据');
        return send(pool.transaction(()=>pool.remote.submit(current,data,key)));
      }
      if(path==='/api/analytics/report'){
        permit(!demo&&staff);
        check(!get&&req.url===path,'请使用 POST 查询分析报表，不接受查询参数');
        const data=await payload(req,4096),current=authenticate();
        permit(current?.id===user.id&&current.role===user.role&&current.department===user.department);
        if(data?.mode==='export'){
          permit(root);
          return send(exportAnalytics(pool,current,data));
        }
        return send(analytics(pool,data));
      }
      const businessRoute=path.match(/^\/api\/marketplace\/(list|editor|history|detail|manage|form|preview|draft|publish|withdraw|restore|star|launch|stop|decide)$/);
      if(businessRoute){
        permit(!demo&&(staff||employee));
        check(!get&&req.url===path,'应用市场仅接受 POST，不接受查询参数');
        const op=businessRoute[1],data=await payload(req,op==='launch'?7340032:262144),current=authenticate();
        permit(current?.id===user.id&&current.role===user.role&&current.department===user.department&&current.revision===user.revision);
        const key=req.headers['idempotency-key'],token=req.headers.authorization?.slice(7);
        check(!token||!JSON.stringify([key,data]).includes(token),'请移除凭据');
        return send(marketplace.handle(current,op,data,key));
      }
      const messageRoute=path.match(/^\/api\/messages\/(list|channel|remind|seen|finish|later|wake|settings|test)$/);
      if(messageRoute){
        permit(!demo&&(staff||employee));
        check(!get&&req.url===path,'消息接口仅接受 POST，不接受查询参数');
        const data=await payload(req,16384),current=authenticate();
        permit(current?.id===user.id&&current.role===user.role&&current.department===user.department);
        const token=req.headers.authorization?.slice(7);
        check(!token||!JSON.stringify([req.headers['idempotency-key'],data]).includes(token),'请移除凭据');
        return send(messages.handle(current,messageRoute[1],data,req.headers['idempotency-key']));
      }
      const automationRoute=path.match(/^\/api\/automation\/(list|preview|save|pause|archive|history|seen)$/);
      if(automationRoute){
        permit(staff&&!demo);
        check(!get&&req.url===path,'自动化接口仅接受 POST，不接受查询参数');
        const data=await payload(req,32768),current=authenticate();
        permit(current?.id===user.id&&current.role===user.role&&current.department===user.department);
        const token=req.headers.authorization?.slice(7);
        check(!token||!JSON.stringify(data).includes(token),'请移除凭据');
        return send(automation.handle(current,automationRoute[1],data,req.headers['idempotency-key']));
      }
      const studioRoute=path.match(/^\/api\/studio\/(list|detail|version|check|save|start|approve|complete|stop|retry|seen)$/);
      if(studioRoute){
        permit(!demo&&staff);
        check(!get&&req.url===path,'工作流画布仅接受 POST，不接受查询参数');
        const data=await payload(req,524288),current=authenticate();
        permit(current?.id===user.id&&current.role===user.role&&current.department===user.department);
        return send(studio.handle(current,studioRoute[1],data,req.headers['idempotency-key']));
      }
      const libraryRoute=path.match(/^\/api\/library\/(view|search|read|answer|save|remove|ask|write|import|trash|restore|prune|revert|purge|parse|folders|sync)$/);
      if(libraryRoute){
        permit(!demo&&(staff||employee));
        check(!get&&req.url===path,'知识库仅接受 POST，不接受查询参数');
        const op=libraryRoute[1],data=await payload(req,op==='parse'?7340032:op==='write'?1200000:131072),current=authenticate();
        permit(current?.id===user.id&&current.role===user.role&&current.department===user.department);
        if(op==='parse')return send(await libraryCenter.parse(current,data,authenticate));
        return send(libraryCenter.handle(current,op,data,req.headers['idempotency-key']));
      }
      const driveRoute=path.match(/^\/api\/drive\/(list|history|read|members|project|targets|mkdir|upload|import|replace|revert|prune|move|copy|send|trash|restore|purge|device|chunk|transfer-policy)$/);
      if(driveRoute){
        permit(!demo&&(staff||employee));
        check(!get&&req.url===path,'文件管理仅接受 POST，禁止查询参数');
        const op=driveRoute[1],data=await payload(req,['upload','replace','device','chunk'].includes(op)?7340032:131072),current=authenticate();
        permit(current?.id===user.id&&current.role===user.role&&current.department===user.department);
        if(op==='transfer-policy'){
          if(Object.keys(data).length===0)return send(policyReport(pool));
          permit(root);
          return send(changeTransferPolicy(pool,current,data));
        }
        if(op==='chunk'||op==='device'){
          if(op==='device')permit(root);
          const policy=transferPolicy(pool);
          if(data.policyRevision!==undefined&&data.op!=='chunkAbort')check(data.policyRevision===policy.revision,
            '传输策略已变化，请刷新文件管理页面',409);
          const guard=()=>{
            check(!res.destroyed,'请求已中断',409);
            const fresh=authenticate();
            permit(fresh?.id===user.id&&fresh.role===user.role&&fresh.department===user.department);
            check(policy.revision===transferPolicy(pool).revision,'传输策略已变化，请刷新文件管理页面',409);
            return fresh;
          };
          if(op==='chunk'&&(data.op==='chunkRead'&&policy.downloadKiB||data.op==='chunkWrite'&&policy.uploadKiB))
            drive.chunks.preflight(current,data);
          return send(await transferGate.run(data,policy,res,guard,()=>op==='device'?
            shares.request(current,data,authenticate,res):drive.chunk(current,data,policy,guard)));
        }
        return send(drive.handle(current,op,data,req.headers['idempotency-key']));
      }
      const deskRoute=path.match(/^\/api\/workbench\/(view|prepare|save)$/);
      if(deskRoute){
        permit(!demo&&employee);
        check(req.url===path,'工作台禁止查询参数');
        check(get===(deskRoute[1]==='view'),'工作台请求方法无效',405);
        const data=get?{}:await payload(req,16384),current=authenticate();
        permit(current?.role==='employee'&&current.id===user.id&&current.department===user.department&&current.revision===user.revision);
        const token=req.headers.authorization?.slice(7);
        check(!token||!JSON.stringify(data).includes(token),'请移除凭据');
        return send(workbench.handle(current,deskRoute[1],data,req.headers['idempotency-key']));
      }
      const chatRoute=path.match(/^\/api\/chat\/(view|create|edit|send|star|convert|topics|topic)$/);
      if(chatRoute){
        permit(!demo&&(staff||employee));
        check(!get&&req.url===path,'会话接口只接受 POST，不接受查询参数');
        const data=await payload(req,65536),current=authenticate();
        permit(current?.id===user.id&&current.role===user.role);
        const token=req.headers.authorization?.slice(7);
        check(!token||!JSON.stringify(data).includes(token),'请移除凭据');
        return send(conversations.handle(current,chatRoute[1],data,req.headers['idempotency-key']));
      }
      if(['/api/rollouts/list','/api/rollouts/preview','/api/rollouts/create','/api/rollouts/stop'].includes(path)){
        permit(root&&!demo);
        check(!get&&req.url===path,'分阶段升级只接受 POST，禁止查询参数');
        const data=await payload(req,32768),current=authenticate();
        permit(current?.role==='admin'&&current.id===user.id);
        if(path.endsWith('/list')){
          check(Object.keys(data).every(k=>k==='offset'),'请核对发布记录页码');
          return send(stages.list(data.offset));
        }
        if(path.endsWith('/preview')){
          const {spec:{sha256,...spec},targets,revision}=stages.preview(user.id,data);
          return send({spec,revision,targets:targets.map(({baseline,...target})=>target)});
        }
        if(path.endsWith('/create'))return send(stages.create(user.id,data));
        check(Object.keys(data).length===1&&validId(data.id),'请选择发布计划');
        return send(stages.cancel(user.id,data.id));
      }
      if(['/api/reliability/list','/api/reliability/decide','/api/reliability/resume'].includes(path)){
        permit(root);
        check(!get&&req.url===path,'任务核查只接受 POST，禁止查询参数');
        const data=await payload(req,4096),current=authenticate();
        permit(current?.role==='admin'&&current.id===user.id);
        const credential=req.headers.authorization?.slice(7);
        check(!credential||!JSON.stringify(data).includes(credential),'请移除凭据');
        if(path.endsWith('/list')){
          check(Object.keys(data).every(k=>['view','query','offset'].includes(k)),'核查筛选字段无效');
          return send(pool.reliability.list(data));
        }
        return send(path.endsWith('/resume')?pool.reliability.resume(current,data):pool.reliability.decide(current,data));
      }
      if(path==='/api/ha/handoff'){
        permit(root&&!demo);
        check(pool.ha&&!get&&req.url===path,'需连接主备调度端并使用 POST 请求');
        const body=await payload(req,1024),current=authenticate();
        permit(current?.role==='admin'&&current.id===user.id);
        check(Object.keys(body).length===3&&['epoch','target','confirm'].every(k=>typeof body[k]==='string'),'请核对任期和目标节点');
        return send(pool.ha.handoff(pool,current,body),202);
      }
      if(/^\/api\/oncall\/(view|model|settings|plan|confirm|chat|goal|track|incident|forget|clear|thread|progress|stop|briefing|report)$/.test(path)){
        permit(root&&!demo);
        check(!get&&req.url===path,'值班助手仅接受 POST，禁止查询参数');
        const verb=path.split('/').at(-1);
        const data=await payload(req,verb==='chat'?1500000:65536),current=authenticate();
        permit(current?.role==='admin'&&current.id===user.id);
        const token=req.headers.authorization?.slice(7);
        check(!token||!JSON.stringify(data).includes(token),'请移除凭据');
        if(verb==='view')return send(duty.overview(current,data));
        if(verb==='progress'||verb==='stop')return send(duty.generation(current,data,verb==='stop'));
        pool.ensureIntake();
        if(verb==='model')return send(await duty.models.manage(current,data,authenticate));
        if(verb==='chat')return send(await duty.chat(current,data,authenticate));
        return send(pool.transaction(()=>duty.change(current,verb,data)));
      }
      if(/^\/api\/runtime-templates\/(list|save|preview|apply|adjust)$/.test(path)){
        permit(root&&!demo);
        check(!get&&req.url===path,'模板管理只接受 POST，禁止查询参数');
        const data=await payload(req,32768),current=authenticate();
        permit(current?.role==='admin'&&current.id===user.id);
        const token=req.headers.authorization?.slice(7);
        check(!token||!JSON.stringify(data).includes(token),'请移除凭据');
        return send(runtimeTemplates(pool,current,path.split('/').at(-1),data));
      }
      if(/^\/api\/agent-transfers\/(list|preview|start|advance)$/.test(path)){
        permit(root&&!demo);
        check(!get&&req.url===path,'迁移只接受 POST，禁止查询参数');
        const data=await payload(req,4096),current=authenticate();
        permit(current?.role==='admin'&&current.id===user.id);
        return send(transfer(pool,current,path.split('/').at(-1),data));
      }
      if(path==='/api/elastic'){
        permit(root&&!demo);
        check(req.url===path,'动态并发不接受查询参数');
        if(get)return send(elasticOverview(pool));
        const data=await payload(req,32768),current=authenticate();
        permit(current?.role==='admin'&&current.id===user.id);
        return send(pool.transaction(()=>configureElastic(pool,current,data)));
      }
      if(path==='/api/healing'){
        permit(root&&!demo);
        check(req.url===path,'自愈策略不接受查询参数');
        if(get)return send(healingOverview(pool));
        const data=await payload(req,32768),current=authenticate();
        permit(current?.role==='admin'&&current.id===user.id);
        return send(pool.transaction(()=>saveHealing(pool,current,data)));
      }
      if(['/api/device-config/read','/api/device-config/apply','/api/device-config/reconcile','/api/device-config/overview'].includes(path)){
        permit(root&&!demo);
        check(!get&&req.url===path,'设备配置只接受 POST 且不允许查询参数',405);
        const reading=path.endsWith('/read');
        const data=await payload(req,reading?8192:224*1024);
        const current=authenticate();
        permit(current?.role==='admin'&&current.id===user.id);
        if(reading)return send(readConfiguration(pool,data));
        if(path.endsWith('/overview'))return send(verificationOverview(pool,data));
        if(path.endsWith('/reconcile'))return send(pool.transaction(()=>reconcileConfiguration(pool,current,data)));
        const key=req.headers['idempotency-key'],token=req.headers.authorization?.slice(7);
        check(!token||!JSON.stringify([key,data]).includes(token),'请移除凭据');
        return send(pool.transaction(()=>submitConfiguration(pool,current,data,key)));
      }
      if(path==='/api/worker-releases'||path==='/api/worker-releases/check'){
        permit(root&&!demo);
        check(req.url===path,'版本检查不接受请求参数');
        check(get===(path==='/api/worker-releases'),'版本检查请求方法错误',405);
        if(!get){
          const body=await payload(req,256);
          check(Object.keys(body).length===0,'版本检查不接受自定义地址、版本或安装包');
          const current=authenticate();
          permit(current?.role==='admin'&&current.id===user.id);
          void pool.workerReleases.check();
        }
        return send(pool.workerReleases.status());
      }
      const canSeeJob=id=>staff || (employee && access.owns('user:'+user.id,id));
      if(['/api/snapshots','/api/snapshots/backup','/api/snapshots/verify','/api/snapshots/schedule','/api/snapshots/delete','/api/snapshots/drill','/api/snapshots/drill-policy'].includes(path)){
        permit(root&&!demo);
        const page=get&&path==='/api/snapshots'&&/^\?page=([1-9]\d{0,5})$/.exec(req.url.slice(path.length));
        check(req.url===path||page,'请检查快照清单页码');
        check(get===(path==='/api/snapshots'),'快照管理请求方法错误',405);
        const authorize=()=>{
          const current=authenticate();
          check(current?.role==='admin'&&current.id===user.id,'管理员身份已失效',401);
        };
        if(get){
          const report=await snapshotDashboard(pool,page?Number(page[1]):1);
          authorize();
          return send(report);
        }
        const body=await payload(req,256);
        authorize();
        const action=path.split('/').at(-1);
        return send(await snapshotCommand(pool,user,action,body,authorize),
          ['backup','verify','drill'].includes(action)?202:200);
      }
      if(path==='/api/certificate-actions'||path==='/api/certificate-actions/claim'||path==='/api/certificate-actions/finish'){
        permit(root&&certificateActions.enabled);
        check(!get,'证书操作仅接受 POST',405);
        check(req.url===path,'证书操作不接受查询参数');
        const agent=path!=='/api/certificate-actions';
        if(agent)permit(user===master&&auth(req,admin)&&directCertificateAgent(req));
        const body=await payload(req,256);
        // Reading a body yields control. Revocation or rotation must take effect before commit.
        const current=authenticate();
        check(current?.role==='admin'&&current.id===user.id,'管理员身份已失效',401);
        if(agent)return send(path.endsWith('/claim')?certificateActions.claim(body):certificateActions.finish(body));
        return send(certificateActions.request(current,body),202);
      }
      if(path==='/api/resource-policy'||path==='/api/resource-policy/preview'){
        permit(root&&!demo);
        check(req.url===path,'调度与存储设置不接受查询参数');
        const preview=path.endsWith('/preview');
        check(!get||!preview,'请通过 POST 预览策略',405);
        if(get)return send(resourcePolicy.overview());
        const body=await payload(req,1024);
        const current=authenticate();
        check(current?.role==='admin'&&current.id===user.id,'管理员身份已失效',401);
        return send(resourcePolicy.change(current,body,preview));
      }
      if(path==='/api/services'){
        permit(root&&!demo);
        check(req.url===path,'服务管理不接受查询参数');
        if(get)return send(services.read(user));
        const body=await payload(req,2048);
        const current=authenticate();
        check(current?.role==='admin'&&current.id===user.id,'管理员身份已失效',401);
        return send(services.change(current,body));
      }
      if(path==='/api/local-diagnostics'){
        permit(root);
        check(get,'请使用 GET 查询本机状态',405);
        check(req.url===path,'检测接口不接受参数');
        return send(services.diagnostics(user));
      }
      if(get && path==='/api/state'){
        apps.expire();
        // The employee query reads only owned jobs and skips global history and events.
        const state=employee?{demo:pool.demo,now:pool.clock(),nodes:pool.nodes()}:pool.state();
        access.scopeJobs(user,state);
        if(employee)targetGuides.annotate(user,state.employeeTargets);
        if(staff||employee)state.following=followList(pool,user,true);
        if(!demo&&(staff||employee)&&req.headers['x-clawpool-messages']==='badge'){
          try{state.messageBadge=messages.badge(user);}catch{state.messageBadge=null;}
        }
        if(staff){
          Object.assign(state,registrations());
          if(!demo)state.workerReleaseVersion=pool.workerReleases?.current?.()?.version??null;
          const build=process.env.CLAWPOOL_SOURCE_REVISION;
          if(root&&/^[0-9a-f]{40}$/.test(build||''))state.controllerRevision=build;
          state.workerConnections=connections.snapshot(pool.enabled,state.now);
          state.workerOutages=outageNotices.snapshot(state.now,user);
          state.outagePolicy=outageNotices.policy();
          state.attention=attention(pool);
          const budgetSummary=budgets.summary();
          if(budgetSummary.configured)state.attention.budgets=budgetSummary;
          state.attention.late=lateSummary(pool);
          state.attention.impact=impactSummary(pool,state.nodes,state.now);
          state.blueprintSummary=blueprints.summary(state.nodes);
          state.nextBefore=Object.values(state.counts).reduce((a,b)=>a+b,0)>state.jobs.length?state.jobs.at(-1).id:null;
          state.reviewJobs=state.counts.review?pool.history({status:'review',oldest:true}).jobs:[];
          apps.annotate([...state.jobs,...state.reviewJobs],state.nodes);
        }
        if(staff||employee){
          schedules.annotate(user,[...state.jobs,...(state.reviewJobs||[])]);
          state.scheduleReviewCount=schedules.reviewCount(user);
        }
        if(root)Object.assign(state,{apps:apps.overview(state.nodes,state.now),appApprovals:apps.approvals(state.now),appApprovalCount:state.counts.pending||0,appUrl,mobileUrl,enrollments:devices.pending(),enrollmentRefs:devices.generations(),enrollmentRevisions:devices.history.revisions()});
        if(root){
          if(pool.ha)state.ha=pool.ha.info();
          if(!demo){const badge=duty.badge();if(badge)state.oncallAlert=badge;}
          state.tlsCertificates=certificates.map(c=>({...c,status:certificateStatus(c,state.now)}));
          state.certificateControlAvailable=false;
          if(!demo&&localStatusFile){
            const {checkedAt,stale,certificateMonitor,issue,collectorVersion}=localReport(localStatusFile,state.now,true);
            if(collectorVersion)state.collectorVersion=collectorVersion;
            if(issue)state.certificateReportIssue=issue;
            const {scopeKey,...summary}=certificateMonitor??{};
            state.certificateControlAvailable=certificateActions.enabled&&!!scopeKey;
            state.certificateMonitor=certificateMonitor?{...summary,checkedAt,stale}:null;
            state.certificateAction=certificateActions.current();
            state.certificateCooldowns=certificateActions.cooldowns();
          }
        }
        if(root&&practice)state.approvalDemo=true;
        if(root&&retryDemo)state.executionDemo={id:executionDemoId};
        const alerts=[];
        if(staff&&pool.storageIncident)alerts.push({node:'',level:'critical',message:'调度数据库空间不足，已停止新派单。请释放调度端存储空间，系统每分钟复检写入。'});
        const locks=staff?desktopLocks(pool):null;
        const policies=staff?fleet.policies():{};
        if(!employee)state.dispatchLimits=dispatchLimits(pool);
        if(staff||employee){
          state.storageLimits=storageLimits(pool);
          state.attachmentLimit=transferPolicy(pool).attachmentBytes;
        }
        const agentUsage=new Map((employee?[]:accounting.report('pair')).map(({agent,department,...row})=>[agent,row]));
        const resources=new Map((employee?[]:accounting.report(true)).map(({agent,department,...row})=>[agent,row]));
        if(root)state.networkRegions=networkRegions();
        const sites=root?new Map(pool.sql('SELECT node,site,revision FROM device_sites').all().map(r=>[r.node,r])):null;
        for(const n of state.nodes){
          if(root){
            const site=sites.get(n.id),entry=presence.get(n.id);
            n.site=site?.site??'';
            n.siteRevision=site?.revision??0;
            if(entry&&state.now-entry.at<86400000){
              const {pending,lastRequest,addressAt,lastLookup,lastRefresh,...report}=entry;
              n.presence={...report,requested:!!pending&&state.now-lastRequest<90000,
                resolving:entry.addressBusy&&state.now-entry.at<20000||!!pending&&!!addressAt&&state.now-lastRequest<90000,
                region:entry.automatic===false?undefined:regionFor(entry.addresses?.[0],state.networkRegions.rules),
                fix:sharedFix(entry.fix,state.now)};
            }
          }
          n.freeSlots=capacity(n);
          n.pressure=underPressure(n,state.dispatchLimits);
          n.lowDisk=lowDisk(n,state.dispatchLimits);
          if(!root&&n.machine){delete n.machine.workerUpdate;delete n.machine.share;}
          if(!staff){
            delete n.delivery;delete n.workerVersion;delete n.slotCeiling;
            if(n.machine){delete n.machine.startup;delete n.machine.followAgents;delete n.machine.delegation;delete n.machine.upgradeVersions;delete n.machine.fixedUpgradeVersions;delete n.machine.managedStable;delete n.machine.upgradeCheck;}
          }
          if(staff)n.desktopBusy=locks.has(n.id)||!!n.elastic?.desktop;
          n.dynamic=!Object.hasOwn(workers,n.id);
          n.usage=resources.get(n.id);
          // Same direct, non-desktop request as a dispatch preview with no
          // extra tag or skill. Free capacity is shared across members.
          const assessment=staff?assessNode(n,{},state.now,locks,policies):null;
          for (const a of n.machine?.agents??[]) {
            delete a.serial;
            if(assessment){
              const {status,freeSlots}=assessment.inspect(a.id,a);
              a.dispatch={...status,freeSlots};
            }
            a.usage=agentUsage.get(n.id+'/'+a.id)??{succeeded:0,failed:0,tokens:0,costUsd:0};
          }
          if(!root && n.machine) delete n.machine.power;
          if(root) recovery.decorate(n);
          else delete n.remoteId;
          if(n.machine&&!root) delete n.machine.fingerprint;
          const warn=(message,level='warn')=>alerts.push({node:n.id,message,level});
          if(!n.lastSeen) warn('尚未收到执行机心跳');
          else if(!n.online) warn('执行机失联','critical');
          else if(staff && n.delivery?.fault) warn('执行机回传队列异常，已停止接单','critical');
          else if(staff && n.delivery?.blocked) warn('正在补传原结果，暂不接单');
          else if(n.setupPending) warn('待管理员在设备详情勾选接单设置');
          else if(n.protection?.hold)warn(n.protection.hold+'，保护期间暂停接单','critical');
          else if(!n.ready) warn(n.machine?.error||(!n.machine?'请升级执行端':'检查网关、智能体授权或采集时间'),'critical');
          else if(n.pressure) warn('设备资源紧张');
          if(root&&n.online&&n.protection?.alert&&n.protection.alert!==n.protection.hold)warn('自愈策略 · '+n.protection.alert);
          if(n.online&&n.lowDisk) warn('可用磁盘不足 '+(state.dispatchLimits.diskGB===1024?'1 TiB':state.dispatchLimits.diskGB+' GiB'));
        }
        const commands=staff?fleet.commands():[];
        if(staff){
          state.commandCounts=operationCounts(pool);
          const open=new Map();
          for(const {node,id,status} of pool.sql("SELECT node,id,status FROM operations WHERE status IN ('pending','queued','running','review')").all()){
            open.set(node,{id,status});
            if(status==='review')alerts.push({node,message:'运维结果待核查',level:'critical'});
          }
          for(const n of state.nodes)n.openCommand=open.get(n.id)??null;
        }
        const users=root?access.users(true):[];
        if(root&&!demo)state.organization=organization.list(state.nodes,users);
        return send({...state,user,vaultEnabled:root && recovery.vaultEnabled,users,alerts,commands,policies,
          workflows:staff?workflows.list():[],files:access.fileList(user,req.headers['x-clawpool-files']==='recent-knowledge'),
          evidence:staff?pool.evidence():undefined,
          report:employee?[]:accounting.report(),workerUrl:root?workerUrl:undefined});
      }
      const schedule=path.match(/^\/api\/schedules(?:\/([\w-]+)(?:\/(pause|resume|archive))?)?$/);
      if(schedule){
        permit(staff||employee);
        const params=new URL(req.url,'http://localhost').searchParams;
        if(get&&!schedule[1])return send(schedules.list(user,params));
        check(!params.size,'计划操作不接受附加参数');
        if(get&&!schedule[2]){
          if(schedule[1]==='receipt')return send(schedules.receipt(user,req.headers['idempotency-key']));
          return send(schedules.detail(user,schedule[1]));
        }
      }
      const clearExpired=path==='/api/invitations/clear-expired';
      if(clearExpired){
        permit(root);
        check(!demo,'演示环境禁止清理接入码',403);
        check(!get,'请使用 POST 清理过期接入码',405);
        check(req.url===path,'清理接入码不接受查询参数');
      }
      const batch=path.match(/^\/api\/invitations\/batches(?:\/([\w-]+))?$/);
      if(get && batch){
        permit(root);
        const params=new URL(req.url,'http://localhost').searchParams;
        if(!batch[1])return send(devices.history.list(params));
        check(!params.size,'接入批次详情不接受查询参数');
        return send(devices.history.get(batch[1]));
      }
      const expectation=path.match(/^\/api\/nodes\/([\w-]+)\/enrollment\/expectation$/);
      if(expectation){
        permit(root&&!demo);
        check(!get,'请使用 POST 更新接入预期',405);
        check(req.url===path,'更新接入预期不接受查询参数');
      }
      const enrollment=path.match(/^\/api\/nodes\/([\w-]+)\/enrollment$/);
      if(enrollment){
        permit(root&&!demo);
        check(get,'请使用 GET 查询接入配置',405);
        check(path===req.url&&validId(enrollment[1]),'请核对节点 ID，此查询不接受附加参数');
        return send(devices.history.current(enrollment[1]));
      }
      if(path==='/api/readiness'){
        permit(staff);
        check(get,'请使用 GET 查询投产检查',405);
        const {sourceBatch,...options}=readinessOptions(new URL(req.url,'http://localhost').searchParams);
        if(sourceBatch){
          permit(root);
          check(!demo,'演示环境不支持按接入批次验收',403);
          check(options.nodes?.length&&new Set(options.nodes).size===options.nodes.length,'从接入批次检查时请明确指定互不重复的节点');
        }
        // Inspect only the roster and aggregate proof. Never read prompts,
        // task outputs, or mutate a queue as a side effect of this request.
        const now=pool.clock(),nodes=pool.nodes({now,readOnly:true});
        // Resolve membership against the same read-only snapshot as the
        // report. A reissued ID cannot stand in for the original enrollment.
        if(sourceBatch){
          const batch=devices.history.get(sourceBatch,{now,nodes});
          const ready=new Set(batch.items.filter(row=>row.state==='ready').map(row=>row.id));
          check(options.nodes.every(id=>ready.has(id)),'接入批次的设备或就绪状态已变化，请返回批次重新核对',409);
        }
        const counts=pool.sql("SELECT count(*) review FROM jobs WHERE status='review'").get();
        const report=evaluateConsole({demo,now,user:{role:user.role},nodes,counts,
          evidence:pool.evidence(),blueprintSummary:blueprints.summary(nodes),...registrations()},options);
        if(sourceBatch)report.sourceBatch=sourceBatch;
        return send(options.trialDetails?attachTrialCoverage(pool,report,nodes,now):report);
      }
      if(get && path==='/api/trials'){
        permit(staff);
        return send(listTrials(pool,user,new URL(req.url,'http://localhost').searchParams));
      }
      const trial=path.match(/^\/api\/trials\/([\w-]+)$/);
      if(get && trial){
        permit(staff);
        check(!new URL(req.url,'http://localhost').searchParams.size,'试单详情不接受附加参数');
        return send(getTrial(pool,user,trial[1]));
      }
      if(get && (path==='/api/budgets'||path==='/api/budgets/history')){
        permit(staff);
        const params=new URL(req.url,'http://localhost').searchParams;
        return send(path==='/api/budgets'?budgets.list(params):budgets.history(params));
      }
      if(get && (path==='/api/ledger'||path==='/api/ledger/entries')){
        permit(staff);
        const params=new URL(req.url,'http://localhost').searchParams;
        return send(path==='/api/ledger'?ledger.report(params):ledger.entries(params));
      }
      if(get && path==='/api/pricing'){
        permit(root);
        return send(pricing.list(user,new URL(req.url,'http://localhost').searchParams));
      }
      const account=path.match(/^\/api\/users\/([\w-]+)\/(lifecycle|rotate|revoke)$/);
      if(account){
        permit(root && !demo);
        check(path===req.url,'账号管理不接受查询参数');
        check(get===(account[2]==='lifecycle'),'账号管理请求方法错误',405);
        if(get)return send(access.lifecycle(account[1],user));
      }
      if(get && path==='/api/report'){permit(!employee);return send(accounting.report());}
      if(get && path==='/api/audit/history'){
        permit(root);
        return send(auditHistory(pool,new URL(req.url,'http://localhost').searchParams));
      }
      if(get && path==='/api/audit'){
        permit(root);
        const after=Number(new URL(req.url,'http://localhost').searchParams.get('after')||0);
        check(Number.isSafeInteger(after)&&after>=0,'分页参数有误');
        return send(pool.sql('SELECT * FROM audits WHERE seq>? ORDER BY seq LIMIT 500').all(after));
      }
      const coverage=path==='/api/dispatch/coverage';
      if(coverage){
        permit(root);
        check(!get,'请使用 POST 查询授权覆盖',405);
        check(req.url===path,'授权覆盖不接受查询参数');
      }
      const load=path==='/api/executions/load';
      const executions=load||path==='/api/executions/history';
      if(executions){
        permit(staff);
        check(!get,'请使用 POST 查询执行记录',405);
        check(req.url===path,'执行记录不接受查询参数');
      }
      const analysis=path==='/api/queue/analysis';
      const inspection=path.match(/^\/api\/queue\/([\w-]+)\/inspection$/);
      if(analysis||inspection){
        permit(staff);
        check(req.url===path,'队列诊断不接受查询参数');
        check(get===!!inspection,'队列诊断请求方法错误',405);
        if(inspection)return send(queueInspection(pool,inspection[1]));
      }
      if(get&&path==='/api/queue'){
        permit(staff);
        apps.expire();
        return send(waiting(pool,apps,new URL(req.url,'http://localhost').searchParams));
      }
      const outageReview=path.match(/^\/api\/nodes\/([\w-]+)\/outages\/review$/);
      if(outageReview){
        permit(staff&&!demo);
        check(!get,'请使用 POST 核对反复中断',405);
        check(path===req.url,'核对中断不接受查询参数');
        const data=await payload(req,1024),current=authenticate();
        permit(current?.id===user.id&&current.role===user.role);
        return send(outageNotices.review(current,outageReview[1],data));
      }
      const outages=path.match(/^\/api\/nodes\/([\w-]+)\/outages$/);
      if(outages){
        permit(staff);
        check(get,'请使用 GET 查看中断记录',405);
        return send(outageHistory(pool,outages[1],new URL(req.url,'http://localhost').searchParams));
      }
      const deviceWork=path.match(/^\/api\/nodes\/(?:([\w-]+)\/)?impact$/);
      if(get&&deviceWork){
        permit(staff);
        const params=new URL(req.url,'http://localhost').searchParams;
        if(deviceWork[1])return send(impact(pool,deviceWork[1],params));
        check(!params.size,'设备影响清单不支持筛选参数');
        return send(affected(pool));
      }
      if(get&&path==='/api/jobs/late'){
        permit(staff);
        return send(lateList(pool,new URL(req.url,'http://localhost').searchParams));
      }
      const late=path.match(/^\/api\/jobs\/([\w-]+)\/attempts\/(\d+)\/late$/);
      if(get&&late){
        permit(root);
        check(!new URL(req.url,'http://localhost').searchParams.size,'补传原文不接受附加参数');
        const data=lateResult(pool,late[1],late[2]);
        access.audit(user,'查看补传原文',data.id+' / '+data.attempt);
        return send(data);
      }
      const runs=path.match(/^\/api\/jobs\/([\w-]+)\/attempts$/);
      if(get&&runs){
        permit(staff);
        return send(attempts(pool,runs[1],new URL(req.url,'http://localhost').searchParams));
      }
      const diagnostics=path.match(/^\/api\/jobs\/([\w-]+)\/diagnostics$/);
      if(get&&diagnostics){
        permit(staff);
        apps.expire();
        return send(diagnose(pool,diagnostics[1]));
      }
      const planRoute=path.match(/^\/api\/blueprints(?:\/([\w-]+)(?:\/(apply|detach|undo|delete|update))?)?$/);
      if(get&&planRoute&&!planRoute[2]){
        permit(staff);
        const params=new URL(req.url,'http://localhost').searchParams;
        check(!params.size||(!planRoute[1]&&params.size===1&&/^[1-9][0-9]{0,8}$/.test(params.get('page'))),'请指定单个有效的批次页码');
        return send(planRoute[1]?blueprints.preview(planRoute[1]):blueprints.list(Number(params.get('page')??1)));
      }
      const orgRoute=path.match(/^\/api\/organization\/(departments|positions|positions\/targets)$/);
      if(get&&orgRoute){
        permit(root&&!demo);
        check(orgRoute[1]==='positions/targets','请使用 POST 保存变更',405);
        return send(organization.targets(user,new URL(req.url,'http://localhost').searchParams));
      }
      const savedDraft=path.match(/^\/api\/drafts(?:\/([\w-]+)(?:\/(save|delete))?)?$/);
      if(savedDraft){
        permit(staff||employee);
        check(req.url===path,'任务草稿接口不接受查询参数');
        check(get===!savedDraft[2],'草稿请求方法错误',405);
        if(get)return send(savedDraft[1]?jobInputs.drafts.get(user,savedDraft[1]):jobInputs.drafts.list(user));
      }
      if(get&&path==='/api/templates')return send(templates.list(user));
      const template=path.match(/^\/api\/templates\/([\w-]+)$/);
      if(get&&template)return send(templates.get(user,template[1]));
      const drafts=path.match(/^\/api\/jobs\/([\w-]+)\/draft$/);
      const estimate=path==='/api/jobs/knowledge';
      if(drafts||estimate){
        permit(staff||employee);
        check(req.url===path,'编辑任务和核对资料不接受查询参数');
        check(get===!!drafts,'请求方法无效',405);
        if(drafts)return send(jobInputs.draft(user,drafts[1]));
      }
      const artifact=path.match(/^\/api\/jobs\/([\w-]+)\/artifact(\/delete)?$/);
      if(artifact){
        permit(staff||employee);
        check(path===req.url,'文件交接不接受查询参数');
        check(get===!artifact[2],'文件交接请求方法不正确',405);
        if(get)return send(handoffs.artifact(user,artifact[1]));
      }
      const results=path==='/api/jobs/results';
      const result=path.match(/^\/api\/jobs\/([\w-]+)\/(result|star)$/);
      if(results||result){
        permit(staff||employee);
        check(req.url===path,'任务结果不接受查询参数');
        check(get===(result?.[2]==='result'),'请求方法无效',405);
        if(get){
          const record=getResult(pool,user,result[1]);
          if(handoffs.canUse(user,record.id))record.canHandoff=true;
          handoffs.artifactInfo(user,record);
          return send(record);
        }
      }
      const guideList=path==='/api/users/target-guides/list',guideSave=path==='/api/users/target-guides/save';
      if(guideList||guideSave){
        permit(root);
        check(!get,'请使用 POST 查询或保存派单说明',405);
        check(req.url===path,'派单说明不接受查询参数');
      }
      const outagePolicy=path==='/api/outage-policy';
      if(outagePolicy){
        permit(root&&!pool.demo);
        check(req.url===path,'离线告警阈值不接受查询参数');
        if(get)return send(outageNotices.policy());
      }
      const noticeChannel=path==='/api/approval-notifications'?approvalNotices:
        path==='/api/expiry-notifications'?expiryNotices:
        path==='/api/outage-notifications'?outageNotices:null;
      if(noticeChannel){
        permit(noticeChannel===outageNotices?staff:root);
        check(req.url===path,'提醒设置不接受查询参数');
        if(get)return send(noticeChannel.read(user));
      }
      const noticeSettings=path==='/api/follows/notifications';
      if(noticeSettings){
        permit(staff||employee);
        check(req.url===path,'个人手机提醒不接受查询参数');
        if(get)return send(notices.read(user));
      }
      const following=path==='/api/follows';
      if(following){
        permit(staff||employee);
        check(req.url===path,'任务关注不接受查询参数');
        if(get)return send(followList(pool,user));
      }
      const sentList=path==='/api/jobs/sent';
      if(sentList){
        permit(staff||employee);
        check(!get,'请使用 POST 查询个人派单',405);
        check(req.url===path,'个人派单不接受查询参数');
      }
      const lookup=path==='/api/jobs/lookup';
      if(lookup){
        permit(staff||employee);
        check(!get,'请使用 POST 查找任务',405);
        check(req.url===path,'快速查找不接受查询参数');
      }
      const personal=path==='/api/jobs/progress';
      if(personal){
        permit(employee);
        check(!get,'请使用 POST 查询个人进度',405);
        check(req.url===path,'个人进度不接受查询参数');
      }
      if(get&&path==='/api/jobs/receipt')return send(access.receipt(user,req.headers['idempotency-key']));
      if(get&&path==='/api/jobs'){
        permit(staff||employee);
        const q=new URL(req.url,'http://localhost').searchParams;
        for(const key of q.keys())check(['q','status','before','limit','appRequestId','appId'].includes(key)&&q.getAll(key).length===1,'未知或重复的筛选条件');
        const appId=q.get('appId'),appRequestId=q.get('appRequestId');
        if(appId!==null){
          permit(root);
          check(validId(appId)&&!/cp_[a-zA-Z0-9_-]{43}/.test(appId),'请提供完整应用 ID');
        }
        if(appRequestId!==null){
          permit(root);
          check(validId(appRequestId)&&!q.has('q')&&!/cp_[a-zA-Z0-9_-]{43}/.test(appRequestId),'请单独提供完整应用请求号');
        }
        const result=access.history(user,{q:q.get('q')||'',appId,appRequestId,status:q.get('status')||'',
          before:q.get('before')||'',limit:Number(q.get('limit')??100)});
        if(staff)apps.annotate(result.jobs,pool.nodes(),root&&appRequestId!==null);
        schedules.annotate(user,result.jobs);
        return send(result);
      }
      const job=path.match(/^\/api\/jobs\/([\w-]+)$/);
      if(get && job){
        check(canSeeJob(job[1]),'任务不存在',404);
        const detail=employee?personalDetail(pool,user,job[1]):pool.get(job[1]);
        if(staff){
          apps.annotate([detail],pool.nodes(),root,root&&req.headers['x-clawpool-app-status']==='effective');
          const source=pool.sql(`SELECT h.workflowId,h.step workflowStep,w.total workflowTotal
            FROM workflow_jobs h JOIN workflows w ON w.id=h.workflowId WHERE h.jobId=?`).get(detail.id);
          if(source)Object.assign(detail,source);
          const studioSource=pool.sql(`SELECT s.run studioRun,s.step studioStep FROM studio_jobs s JOIN studio_runs r ON s.run=r.id
            JOIN studio_versions v ON r.versionId=v.id WHERE s.jobId=? AND v.owner=? AND v.scope=?`).get(detail.id,user.id,studio.scope(user));
          if(studioSource)Object.assign(detail,studioSource);
        }
        const appSource=pool.sql(`SELECT j.run marketplaceRun,j.step marketplaceStep FROM market_jobs j JOIN market_runs r
          ON r.id=j.run WHERE j.jobId=? AND r.owner=? AND r.scope=?`).get(detail.id,user.id,studio.scope(user));
        if(appSource)Object.assign(detail,appSource);
        detail.canFollow=canFollow(pool,user,detail.id);
        jobInputs.annotate(user,detail);
        if(root&&(detail.workflowId||detail.reliability))detail.reconciliation=pool.reliability.history(detail.id);
        handoffs.annotate(user,detail);
        schedules.annotate(user,[detail]);
        return send(detail);
      }
      const library=path==='/api/files/search';
      const quote=path.match(/^\/api\/files\/([\w-]+)\/reference$/);
      const excerpt=path.match(/^\/api\/files\/([\w-]+)\/passage$/);
      if(library||quote||excerpt){
        permit(staff||employee);
        check(req.url===path,'资料查询不接受 URL 参数');
        check(get===!!quote,'请求方法无效',405);
        if(quote)return send(reference(access,user,quote[1],true));
      }
      if(get && path==='/api/knowledge'){
        permit(staff||employee);
        return send(access.search(user,new URL(req.url,'http://localhost').searchParams.get('q')));
      }
      const file=path.match(/^\/api\/files\/([\w-]+)$/);
      if(get && file){
        const doc=access.read(user,file[1],true);
        access.audit(user,'下载资料',file[1]);
        return send(doc);
      }
      const command=path.match(/^\/api\/commands(?:\/([\w-]+)(?:\/(approve|reject|cancel|resolve))?)?$/);
      const commandRead=command&&!command[2]&&['history','receipt','batches'].includes(command[1]);
      if(command){
        permit(staff);
        check(req.url===path,'运维接口不接受查询参数');
        const detail=!!command[1]&&!command[2]&&!commandRead;
        check(get===detail,'运维请求方法错误',405);
        if(detail)return send(operationDetail(pool,command[1]));
      }
      const flowTemplate=path.match(/^\/api\/workflow-templates(?:\/([\w-]+)(\/delete)?)?$/);
      if(flowTemplate){
        permit(staff);
        check(req.url===path,'流程模板不接受查询参数');
        check(!get||!flowTemplate[2],'请使用 POST 删除模板',405);
        if(get)return send(flowTemplates.read(user,flowTemplate[1]));
      }
      const flow=path.match(/^\/api\/workflows(?:\/([\w-]+)(\/(?:cancel|decision))?)?$/);
      const flowRead=flow&&!flow[2]&&['history','receipt'].includes(flow[1]);
      if(flow){
        permit(staff);
        check(req.url===path,'工作流接口不接受查询参数');
        const detail=!!flow[1]&&!flow[2]&&!flowRead;
        check(get===detail,'工作流请求方法错误',405);
        if(detail)return send(handoffs.flowDetail(flowDetail(pool,flow[1],root),user));
      }
      const handoffCatalog=path==='/api/handoff/catalog'||path==='/api/handoff/files';
      if(handoffCatalog){
        permit(staff||employee);
        check(!get,'请使用 POST 查询交接资料',405);
        check(req.url===path,'交接检索不接受 URL 参数');
      }
      if(path==='/api/agents/directory'){
        permit(staff);
        check(!get,'请使用 POST 查询智能体目录',405);
        check(req.url===path,'目录查询不接受 URL 参数');
      }
      const appSettings=path.match(/^\/api\/apps\/([\w-]+)\/settings$/);
      if(appSettings||path==='/api/apps'){
        permit(root);
        check(!get,'请使用 POST 提交应用设置',405);
        check(req.url===path,'应用设置不接受查询参数');
      }
      const orders=path==='/api/apps/orders';
      if(orders){
        permit(root);
        check(!get,'请使用 POST 查询应用工单',405);
        check(req.url===path,'应用工单不接受查询参数');
      }
      const appReceipts=path.match(/^\/api\/apps\/([\w-]+)\/receipts$/);
      if(appReceipts){
        permit(root);
        check(!get,'请使用 POST 核对应用回执',405);
        check(req.url===path,'应用回执不接受查询参数');
      }
      const review=path.match(/^\/api\/apps\/([\w-]+)\/jobs\/([\w-]+)\/review$/);
      if(path==='/api/apps/approvals'||review){
        permit(root);
        check(get,'请使用 GET 查询审批',405);
        if(review){
          check(path===req.url,'审批详情不接受查询参数');
          return send(readApproval(pool,review[1],review[2]));
        }
        return send(approvalPage(pool,new URL(req.url,'http://localhost').searchParams));
      }
      const grant=path.match(/^\/api\/apps\/([\w-]+)\/grants\/(preview|apply|history)$/);
      if(grant){
        permit(root);
        if(grant[2]==='history'){
          check(get,'请使用 GET 查询变更记录',405);
          return send(apps.grants.history(user,grant[1],new URL(req.url,'http://localhost').searchParams));
        }
        check(!get,'请使用 POST 提交授权',405);
        check(path===req.url,'应用授权不接受查询参数');
      }
      if(!get) {
        permit(staff||employee);
        const catalog=path==='/api/agents/directory';
        const preview=path==='/api/dispatch/preview';
        const maintenance=path==='/api/nodes/maintenance/preview'||path==='/api/nodes/maintenance/confirm-pause';
        if(preview||maintenance)permit(staff);
        const body=await payload(req,guideList||guideSave||handoffCatalog?4096:noticeSettings||noticeChannel||outagePolicy?1024:(excerpt||library||estimate||results||result||lookup||sentList||following||coverage||executions||path==='/api/executions/demo'||personal||appReceipts||orders||analysis||catalog||clearExpired||preview||maintenance||flowRead||commandRead||command?.[2])?32*1024:path==='/api/files'?7*1024*1024:
          (grant||path==='/api/apps')?768*1024:512*1024);
        const current=authenticate();
        check(current?.id===user.id && current.role===user.role,'身份已失效',401);
        check(!employee || current.revision===user.revision,'派单权限已更新，请刷新后重新核对',409);
        if(flowTemplate){
          const token=req.headers.authorization?.slice(7),text=JSON.stringify(body);
          check((!token||!text.includes(token))&&!/cp_[a-zA-Z0-9_-]{43}/.test(text),'请移除模板中的凭据');
          return send(flowTemplates.write(current,flowTemplate[1],!!flowTemplate[2],body),flowTemplate[1]?200:201);
        }
        if(artifact)return send(handoffs.artifact(current,artifact[1],body));
        if(handoffCatalog){
          const credential=req.headers.authorization?.slice(7);
          check(!credential||!JSON.stringify(body).includes(credential),'请移除检索中的凭据');
          if(path==='/api/handoff/files')return send(handoffs.files(current,body));
          return send(handoffs.catalog(current,body));
        }
        if(clearExpired)return send(devices.clearExpired(body,current));
        if(guideList||guideSave){
          const token=req.headers.authorization?.slice(7);
          check(!token||!JSON.stringify(body).includes(token),'请移除派单说明中的凭据');
          return send(guideList?targetGuides.list(current,body):targetGuides.save(current,body));
        }
        if(outagePolicy)return send(outageNotices.setPolicy(current,body));
        if(noticeChannel)return send(noticeChannel.change(current,body));
        if(noticeSettings)return send(notices.change(current,body));
        if(following)return send(changeFollows(pool,current,body));
        if(command){
          const token=req.headers.authorization?.slice(7),key=req.headers['idempotency-key'];
          const text=JSON.stringify([body,key]);
          check((!token||!text.includes(token))&&!/cp_[a-zA-Z0-9_-]{43}/.test(text),'请移除运维参数中的令牌');
          if(commandRead){
            const read={receipt:operationReceipt,history:operationHistory,batches:operationBatches}[command[1]];
            return send(read(pool,current.id,body));
          }
        }
        if(flow){
          const token=req.headers.authorization?.slice(7),key=req.headers['idempotency-key'];
          const text=JSON.stringify([body,key]);
          check((!token||!text.includes(token))&&!/cp_[a-zA-Z0-9_-]{43}/.test(text),'请移除工作流参数中的令牌');
          if(flowRead)return send(flow[1]==='receipt'?flowReceipt(pool,current.id,body):flowHistory(pool,body));
        }
        if(orders||appReceipts||grant||appSettings||path==='/api/apps'){
          const token=req.headers.authorization?.slice(7);
          const data=JSON.stringify(body);
          check((!token||!data.includes(token))&&!/cp_[A-Za-z0-9_-]{43}/.test(data),'请移除应用设置中的令牌');
          if(orders)return send(appOrders(pool,current.id,body));
          if(appReceipts)return send(apps.receipts(appReceipts[1],body,req.headers['x-clawpool-app-status']==='effective'));
          if(grant)return send(apps.grants.change(current,grant[1],body,grant[2]==='apply'));
        }
        if(maintenance){
          check(req.url===path,'维护检查不接受查询参数');
          return send(checkMaintenance(pool,current,body,path.endsWith('/confirm-pause')));
        }
        if(catalog||analysis||personal||executions||coverage||lookup||sentList||results||result||estimate||library||excerpt){
          const token=req.headers.authorization?.slice(7),text=JSON.stringify(body);
          check((!token||!text.includes(token))&&!/cp_[a-zA-Z0-9_-]{43}/.test(text),'请移除查询条件中的令牌');
          if(excerpt)return send(passage(access,current,excerpt[1],body));
          if(library){
            const verify=()=>{
              check(!res.destroyed,'查询已取消',408);
              const latest=authenticate();
              check(latest?.id===current.id&&latest.role===current.role,'身份已失效',401);
              check(!employee||latest.department===current.department&&latest.revision===current.revision,
                '权限已更新，请刷新后重新查询',409);
            };
            const result=await searchFiles(access,current,body,verify);
            verify();
            return send(result);
          }
          if(estimate)return send(knowledgeBudget(access,current,body));
          if(results)return send(listResults(pool,current,body));
          if(result)return send(starResult(pool,current,result[1],body));
          if(lookup)return send(lookupJobs(pool,current,body));
          if(sentList)return send(sentJobs(pool,current,body));
          if(coverage)return send(grantCoverage(pool,current,body));
          if(load)return send(executionLoad(pool,body));
          if(executions)return send(executionHistory(pool,body));
          if(personal)return send(personalProgress(pool,current,body));
          return send(analysis?queueAnalysis(pool,body):directory(pool,current,body));
        }
        if(preview){
          check(req.url===path,'预检不接受查询参数');
          const token=req.headers.authorization?.slice(7);
          check(!token||!JSON.stringify(body).includes(token),'请移除预检条件中的凭据');
          return send(previewDispatch(pool,current,body));
        }
        const write=(fn,code=200)=> {
          const result=pool.transaction(()=>{
            const data=fn();
            if(!data?.duplicate)auditWrite(access,user,path,body,data);
            return data;
          });
          return send(result,result?.duplicate?200:code);
        };
        if(path==='/api/network-regions'){permit(root&&!demo);return write(()=>updateRegions(body))}
        if(path==='/api/executions/demo'){
          check(retryDemo,'接口不存在',404);
          permit(root);
          check(path===req.url&&Object.keys(body).length===1&&body.confirm===true,'请确认创建模拟重试任务');
          const duplicate=!!executionDemoId;
          if(!duplicate)executionDemoId=executionDemo(pool);
          return send({id:executionDemoId,duplicate});
        }
        if(path==='/api/apps/approvals/demo'){
          check(practice,'接口不存在',404);
          permit(root);
          check(path===req.url && !Object.keys(body).length,'演练仅使用固定样例');
          return send(pool.transaction(()=>approvalDemo(pool,apps)));
        }
        if(schedule){
          const [,id,action]=schedule;
          // Creation and changes are audited by the scheduler, including automatic holds.
          if(action)return send(schedules.change(user,id,action,body));
          if(!id||id==='preview'){
            const token=req.headers.authorization?.slice(7);
            check(!token||!JSON.stringify(body).includes(token),'请移除定时计划中的凭据信息');
            if(id==='preview')return send(schedules.preview(user,body));
            const result=schedules.create(user,body,req.headers['idempotency-key']);
            return send(result,result.duplicate?200:201);
          }
        }
        if(path==='/api/ledger/export'){
          permit(root);
          return send(exportLedger(ledger,access,user,new URL(req.url,'http://localhost').searchParams,body));
        }
        if(path==='/api/budgets'){
          permit(root);
          check(!new URL(req.url,'http://localhost').searchParams.size,'预算变更不接受查询参数');
          const token=req.headers.authorization?.slice(7);
          check(!token || typeof body.department!=='string' || !body.department.includes(token),'请移除部门名称中的凭据');
          return send(budgets.change(user,body));
        }
        if(path==='/api/pricing'){
          permit(root);
          check(!new URL(req.url,'http://localhost').searchParams.size,'单价变更不接受查询参数');
          const token=req.headers.authorization?.slice(7);
          check(!token||typeof body.model!=='string'||!body.model.includes(token),'请移除模型标识中的凭据');
          return send(pricing.change(user,body));
        }
        if(path==='/api/trials'){
          permit(staff);
          check(!new URL(req.url,'http://localhost').searchParams.size,'发送试单不接受查询参数');
          // The trial module audits each target inside its atomic batch.
          const result=startTrials(pool,user,body,req.headers['idempotency-key']);
          return send(result,result.duplicate?200:201);
        }
        if(path==='/api/jobs'){
          const token=req.headers.authorization?.slice(7);
          check(!token||typeof body.title!=='string'||!body.title.includes(token),'请移除个人标题中的凭据');
          if(body.reliability!==undefined)check(!token||!JSON.stringify(body.reliability).includes(token),'请移除业务编号中的凭据');
          if(body.handoff!==undefined){
            const text=JSON.stringify(body.handoff);
            check((!token||!text.includes(token))&&!/cp_[a-zA-Z0-9_-]{43}/.test(text),'请移除交接中的凭据');
          }
          return write(()=>jobInputs.submit(current,body,req.headers['idempotency-key']),201);
        }
        if(savedDraft){
          const [,id,action]=savedDraft;
          if(action==='delete')return send(jobInputs.drafts.remove(current,id,body));
          const token=req.headers.authorization?.slice(7),text=JSON.stringify(body);
          check((!token||!text.includes(token))&&!/cp_[a-zA-Z0-9_-]{43}/i.test(text),'请移除草稿中的凭据');
          const {item,created}=jobInputs.drafts.save(current,id,body);
          return send(item,created?201:200);
        }
        if(path==='/api/templates')return write(()=>{
          const token=req.headers.authorization?.slice(7);
          check(!token||!JSON.stringify(body).includes(token),'请移除模板中的凭据信息');
          return templates.create(user,body);
        },201);
        const discard=path.match(/^\/api\/templates\/([\w-]+)\/delete$/);
        if(discard) return write(()=>templates.remove(user,discard[1]));
        if(path==='/api/files') return write(()=>access.upload(user,body),201);
        const remove=path.match(/^\/api\/files\/([\w-]+)\/delete$/);
        if(remove) return write(()=>access.remove(user,remove[1]));
        const resolution=path.match(/^\/api\/jobs\/([\w-]+)\/resolve$/);
        if(resolution){
          permit(root);
          return write(()=>pool.resolve(resolution[1],body,user.id));
        }
        const jobAction=path.match(/^\/api\/jobs\/([\w-]+)\/(cancel|retry)$/);
        if(jobAction){
          permit(staff||jobAction[2]==='cancel'&&canSeeJob(jobAction[1]));
          return write(()=>pool.action(jobAction[1],jobAction[2],body.expectedAttempt));
        }
        permit(staff);
        if(planRoute){
          permit(root);
          check(!planRoute[1]||planRoute[2],'请选择岗位方案操作',404);
          return send(blueprints.write(planRoute[1],planRoute[2]||'create',body,user),planRoute[1]?200:201);
        }
        if(expectation)return write(()=>devices.history.adjust(expectation[1],body,current));
        if(path==='/api/nodes/intake')return send(pool.transaction(()=>setIntake(pool,access,user,body)));
        if(command)return command[2]?write(()=>fleet.decide(command[1],command[2],current,body)):
          write(()=>fleet.submit(body,current,req.headers['idempotency-key']),201);
        if(flow?.[2]==='/decision')return write(()=>workflows.decide(flow[1],current,body));
        if(flow)return flow[2]?write(()=>workflows.cancel(flow[1],body)):
          write(()=>workflows.submit(body,current.id,req.headers['idempotency-key']),201);
        const vaultLink=path.match(/^\/api\/nodes\/([\w-]+)\/vault\/open$/);
        if(vaultLink){
          permit(root);
          return write(()=>recovery.open(vaultLink[1],body,user));
        }
        const policy=path.match(/^\/api\/nodes\/([\w-]+)\/agents\/([\w-]+)$/);
        if(policy){
          permit(root);
          return write(()=>fleet.agentSettings(policy[1],policy[2],body,user.id));
        }
        const node=path.match(/^\/api\/nodes\/([\w-]+)\/([\w-]+)$/);
        if(node) {
          const [,id,action]=node;
          if(action==='capacity'){
            if(body.defer===true)permit(root);
            return write(()=>pool.capacity(id,body.limit,body.expected,body.defer));
          }
          if(['pause','resume'].includes(action)) return write(()=>pool.action(id,action));
          permit(root);
          if(action==='commission'){
            check(path===req.url,'确认开通不接受查询参数');
            return write(()=>devices.commission(id,body,current));
          }
          if(action==='vault') return write(()=>recovery.bind(id,body));
          if(action==='unlock') return write(()=>recovery.unlock(id,body));
          if(action==='start') return send(await recovery.start(id,body,user));
          if(action==='settings') return write(()=>fleet.settings(id,body));
          if(action==='locate')return write(()=>locate(id,body));
          if(action==='site') return write(()=>siteSetting(id,body));
          if(['remote','connect'].includes(action)) return write(()=>fleet.remote(id,body,action==='connect'));
          if(action==='withdraw'||action==='revoke'){
            const sent=action==='withdraw'?send(devices.withdraw(id,body,user)):write(()=>devices.revoke(id,body));
            if(!pool.enabled.has(id)){connections.forget(id);presence.delete(id);}
            return sent;
          }
        }
        permit(root);
        const movePreview=path.match(/^\/api\/nodes\/([\w-]+)\/settings\/preview$/);
        if(movePreview){
          permit(!demo);
          check(req.url===path&&Object.keys(body).length===1&&Object.hasOwn(body,'department'),'请指定目标部门');
          return send(organization.move(movePreview[1],body.department));
        }
        if(orgRoute){
          permit(!demo);
          check(req.url===path,'保存目录不接受查询参数');
          const token=req.headers.authorization?.slice(7);
          check(!token||!JSON.stringify(body).includes(token),'请移除目录中的凭据');
          return send(orgRoute[1]==='positions/targets'?organization.assign(current,body):organization.save(current,orgRoute[1],body));
        }
        if(path==='/api/apps')return write(()=>apps.issue(body),201);
        if(appSettings)return write(()=>apps.configure(appSettings[1],body));
        const app=path.match(/^\/api\/apps\/([\w-]+)\/(rotate|revoke)$/);
        const approval=path.match(/^\/api\/apps\/([\w-]+)\/jobs\/([\w-]+)\/(approve|reject)$/);
        if(app||approval){
          apps.expire();
          if(approval){
            check(path===req.url,'审批操作不接受查询参数');
            return write(()=>apps.decide(approval[1],approval[2],approval[3],current.id,body));
          }
          check(path===req.url,'应用令牌操作不接受查询参数');
          return write(()=>app[2]==='rotate'?apps.rotate(app[1],body):apps.revoke(app[1],body));
        }
        if(path==='/api/policies') return write(()=>fleet.policy(body,user.id));
        const scope=path.match(/^\/api\/users\/([\w-]+)\/scope(\/preview)?$/);
        const transfer=path.match(/^\/api\/users\/([\w-]+)\/transfer(\/preview)?$/);
        const profile=path.match(/^\/api\/users\/([\w-]+)\/profile$/);
        if(path==='/api/users'||path==='/api/users/inactive/list'||scope||transfer||profile){
          check(path===req.url,'用户管理不接受查询参数');
          const token=req.headers.authorization?.slice(7);
          check(!token||!JSON.stringify(body).includes(token),'请移除用户设置中的凭据信息');
          if(path==='/api/users/inactive/list')return send(organization.inactive(current,body));
          if(profile)return write(()=>access.profile(profile[1],current,body));
          if(transfer){
            const change=()=>access.transfer(transfer[1],current,body,!!transfer[2]);
            return transfer[2]?send(change()):write(change);
          }
          if(!scope)return write(()=>access.issue(body,user),201);
          const change=()=>employeeScope(access,user,scope[1],body,!!scope[2]);
          return scope[2]?send(change()):write(change);
        }
        if(account){
          const [,id,verb]=account;
          return write(()=>verb==='rotate'?access.rotate(id,user,body):access.revoke(id,user,body));
        }
        if(path==='/api/invitations'||path==='/api/invitations/preview'){
          check(!demo,'演示环境禁止签发真实接入码',403);
          check(req.url===path,'接入码接口不接受查询参数');
          const {ids,...options}=body;
          const token=req.headers.authorization?.slice(7);
          check(!token || !JSON.stringify([ids,options.expected,options.setup]).includes(token),'请移除接入配置中的凭据');
          if(path.endsWith('/preview')){
            check(Object.keys(options).every(k=>k==='expected'||k==='setup'),'请核对预览参数');
            return send(devices.preview(ids,options.expected,undefined,options.setup));
          }
          return write(()=>devices.issue(ids,options,user.id),201);
        }
      }
      send({error:'接口不存在'},404);
    } catch (e) {
      req.resume();
      if(pool.observeStorage(e))return send({error:'调度数据库空间不足，服务暂停派单，请核对回执及存储状态'},503);
      if (!e.status) console.error('请求失败',e.code || e.name);
      send({error:e.status ? e.message : '服务暂时不可用'},e.status||500);
    }
  });
  const channels=[messages,notices,approvalNotices,expiryNotices,outageNotices];
  const timer = setInterval(() => {
    if(pool.ha?.transfer)return;
    const now=pool.clock();
    for(const [id,entry] of presence){
      if(now-entry.at>=86400000||!pool.enabled.has(id))presence.delete(id);
      else if(entry.fix&&!sharedFix(entry.fix,now))entry.fix=null;
    }
    try {pool.probeStorage();} catch(e){console.error('调度数据库写入复检未通过',e.code||e.name);}
    try {pool.expire();connections.expire(pool.clock());if(!pool.storageIncident)workflows.tick();}
    catch(e) { console.error('调度维护异常',e.code || e.name); }
    try {if(!pool.storageIncident)drive.sweep();}
    catch(e){console.error('传输暂存清理异常',e.code||e.name);}
    try {automation.tick();}
    catch(e){console.error('自动化巡检暂不可用',e.code||e.name);}
    try {marketplace.tick();}
    catch(e){console.error('应用市场调度暂不可用',e.code||e.name);}
    try {studio.tick();}
    catch(e){console.error('画布调度暂不可用',e.code||e.name);}
    try {duty.scan();}
    catch(e){duty.fault=true;console.error('值班巡检暂不可用',e.code||e.name);}
    try {if(!demo&&!pool.storageIncident)staffDirectory.hiring.tick();}
    catch(e){console.error('员工创建计划暂不可用',e.code||e.name);}
    try {if(!pool.storageIncident)stages.tick();}
    catch(e) { console.error('升级观察异常',e.code||e.name); }
    try {if(!pool.storageIncident)schedules.tick();}
    catch(e) { console.error('定时派单异常',e.code || e.name); }
    // A notification outage must not delay leases, scheduling or the next heartbeat.
    for(const channel of channels)void Promise.resolve().then(()=>channel.tick())
      .catch(()=>console.error('手机提醒暂不可用，请核对调度器及通知服务'));
  }, 2000).unref();
  server.on('close', () => { clearInterval(timer); studio.closed=true; pool.workerReleases.close?.(); for(const channel of channels)channel.close(); if(!pool.ha)pool.close(); });
  return { server, pool, workflows, fleet, apps, schedules, ledger, budgets, pricing, jobInputs, notices, approvalNotices, expiryNotices, outageNotices, targetGuides };
}

// The dedicated listener never exposes the dashboard or administrative APIs.
export function createWorkerListener(server, {cert,key}) {
  const allowed = new Set(['/api/enroll','/api/worker/hello','/api/worker/heartbeat','/api/worker/claim','/api/worker/finish','/api/worker/drive']);
  return createSecureServer({cert,key,minVersion:'TLSv1.2',requestTimeout:15000,headersTimeout:10000},(req,res)=>{
    if (req.method !== 'POST' || !allowed.has(req.url)) {
      req.resume();
      return res.writeHead(404,{'Content-Type':'application/json'}).end('{"error":"Not found"}');
    }
    server.emit('request',req,res);
  });
}
