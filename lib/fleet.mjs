import {RemoteCenter} from './remote-center.mjs';
import {shareReport} from './device-shares.mjs';
import {prepareTransfers,transferHolds} from './agent-transfer.mjs';
import {prepareElastic,observeElastic,elasticRules,elasticLimit} from './elastic.mjs';
import {prepareHealing,healingLimits,observeHealing} from './healing.mjs';
import {openClawRelease,newerOpenClaw,upgradeList,agentDisplay,validSkillName as skill,agentInventoryLimit,isReleaseVersion,maxInventoryAgents,maxWorkerLabels} from './protocol.mjs';
import {releaseReport,prepareUpgrades,reconcileUpgrade,upgradeReceiptMs,versionConfirmed} from './upgrade-evidence.mjs';
import {cleanDelegation,managementIssue,validExtension} from './managed-operations.mjs';
import {offerWorkerAccess,checkWorkerRetry,workerArgs,workerCapability,validateRollout,rolloutWindow,stopRollout,rolloutBundle,reconcileWorker} from './worker-rollout.mjs';
import {configurationPayload,prepareConfiguration,observeConfiguration} from './device-config.mjs';
import { randomUUID } from 'node:crypto';
import {checkDepartment,checkPositions} from './organization.mjs';
import {dispatchLimits,adjustedSlots,nominalSlots} from './resource-policy.mjs';
import {startupSummary,softwareSummary,packageVersion} from './startup.mjs';
import { isDeepStrictEqual } from 'node:util';
import { check, validId, onlineMs } from './pool.mjs';
import {rejectHeartbeat} from './worker-connections.mjs';
import {prepareOperations,recentOperations,batchRequest,saveBatch,deadline,powerMs,waitMs,receiptMs} from './operation-history.mjs';

const short = (x,n=128) => typeof x === 'string' ? x.replace(/[\u0000-\u001f\u007f]/gu,' ').slice(0,n) : '';
const label = x => typeof x === 'string' && x.length<=64 && x===short(x).trim();
const qty = v => typeof v==='number' && Number.isFinite(v) && v>=0 ? v : null;
const agent = x => validId(x) && !['constructor','prototype','__proto__'].includes(x);
const model = v => typeof v==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}\/[a-zA-Z0-9][a-zA-Z0-9_.:/@+-]{0,126}$/.test(v) && !v.includes('..');
// Trial identity includes the full provider (64), slash and model name (127).
const modelLength = 64 + 1 + 127;
const toggleSkill = name => skill(name) && !name.includes('.');
const backup = v => typeof v==='string' && /^cfg-[a-zA-Z0-9-]{1,64}$/.test(v);
const powerKinds=['power.shutdown','power.restart','power.autorestart','power.schedule'];
const stopping=kind=>kind==='power.shutdown'||kind==='power.restart';
// Never turn a malformed permission list into a shorter editable one.
const normalizeSkills=items=>items.every(s=>skill(s?.name))
  ? items.map(s=>({name:s.name,enabled:s.enabled===true,
  eligible:typeof s.eligible==='boolean'?s.eligible:null,editable:s.editable===true})) : null;
function powerStatus(x){
  if(!x || typeof x!=='object') return null;
  return {autoRestart:typeof x.autoRestart==='boolean'?x.autoRestart:null,
    fileVault:['on','off'].includes(x.fileVault)?x.fileVault:'unknown',
    operations:powerKinds.filter(kind=>Array.isArray(x.operations)&&x.operations.includes(kind)),
    nextStart:qty(x.nextStart), pendingPower:stopping(x.pendingPower)?x.pendingPower:null};
}
const fields = new Map([
  ['agent.skills',{agent,skills:s=>Array.isArray(s)&&s.length<=256&&s.every(skill)&&new Set(s).size===s.length}],
  ['power.shutdown',{confirm:validId}],['power.restart',{confirm:validId}],
  ['power.autorestart',{confirm:validId,enabled:x=>typeof x==='boolean'}],
  ['power.schedule',{confirm:validId,at:x=>Number.isSafeInteger(x)&&x%60000===0}],
  ['probe',{}],['backup',{}],['gateway.start',{}],['gateway.stop',{}],['gateway.restart',{}],
  ['dispatch.extend',{agents:Array.isArray,slots:x=>x===null||Number.isInteger(x)}],
  ['agent.add',{agent,model:x=>x===undefined||model(x)}],['agent.remove',{agent:x=>agent(x)&&!['main','default'].includes(x)}],
  ['skill.enable',{skill:toggleSkill}],['skill.disable',{skill:toggleSkill}],['model.set',{model,agent:x=>x===undefined||agent(x)}],
  ['restore',{backup}],['upgrade',{version:openClawRelease}],['worker.update',workerArgs]
]);


function deliveryStatus(d) {
  if(d===undefined)return null;
  check(d && Number.isSafeInteger(d.pending)&&d.pending>=0&&d.pending<=256 &&
    Number.isSafeInteger(d.expired)&&d.expired>=0 &&
    (d.pending?(Number.isSafeInteger(d.oldestAt)&&d.oldestAt>=0):d.oldestAt===null) &&
    typeof d.fault==='boolean' && typeof d.blocked==='boolean','结果回传状态无效');
  return {pending:d.pending,expired:d.expired,oldestAt:d.oldestAt,fault:d.fault,blocked:d.blocked||d.fault};
}
function sanitize(m,slots) {
  check(m && /^[a-f0-9]{64}$/.test(m.fingerprint) && typeof m.fingerprint==='string' &&
    Array.isArray(m.agents) && m.agents.length<=maxInventoryAgents && Array.isArray(m.skills) && m.skills.length<=2048 &&
    (m.inventoryOverflow!==true || (!m.agents.length && !m.ready)),
    '节点设备信息格式错误');
  check(m.slotCeiling===undefined || (Number.isInteger(m.slotCeiling) &&
    m.slotCeiling>=slots && m.slotCeiling<=64),'本机授权并发上限应在默认并发与 64 之间');
  check(m.followAgents===undefined || typeof m.followAgents==='boolean','自动跟随智能体设置无效');
  return {
    ...(m.slotCeiling===undefined?{}:{slotCeiling:m.slotCeiling}),
    ...(m.recoveryGuard===true?{recoveryGuard:true}:{}),
    ...(m.followAgents===undefined?{}:{followAgents:m.followAgents}),
    ...(m.fixedUpgradeVersions===undefined?{}:{fixedUpgradeVersions:m.managed===true?upgradeList(m.fixedUpgradeVersions):[]}),
    ...(m.upgradeVersions===undefined?{}:{upgradeVersions:m.managed===true?upgradeList(m.upgradeVersions):[]}),
    ...(['loopback','loopback-tls','private-tls','https','worker-lan'].includes(m.transport)?
      {transport:m.transport,transportInferred:m.transportInferred===true}:{}),
    fingerprint:m.fingerprint, hostname:short(m.hostname),chip:short(m.chip),cores:qty(m.cores),
    ramGB:qty(m.ramGB), diskFreeGB:qty(m.diskFreeGB), os:short(m.os), version:short(m.version),
    gateway:m.gateway===true,ready:m.ready===true && m.gateway===true, managed:m.managed===true,
    model:short(m.model,modelLength), error:short(m.error,360), checkedAt:qty(m.checkedAt),
    power:powerStatus(m.power),
    ...(m.software?{software:softwareSummary(m.software)}:{}),
    ...(m.startup===undefined?{}:{startup:startupSummary(m.startup)}),
    ...(m.inventoryOverflow===true?{inventoryOverflow:true}:{}),
    agents:m.agents.filter(a=>agent(a?.id)).map(a=>({id:a.id,...agentDisplay({id:a.id,name:a.name}),model:short(a.model,modelLength),isDefault:a.isDefault===true,
      skills:Array.isArray(a.skills)&&a.skills.length<=1024?normalizeSkills(a.skills):null})),
    skills:m.skills.filter(s=>skill(s?.name)).map(s=>({name:s.name,...(packageVersion(s.version)?{version:packageVersion(s.version)}:{}),enabled:s.enabled===true,eligible:typeof s.eligible==='boolean'?s.eligible:null})),
    backups:Array.isArray(m.backups)?m.backups.filter(backup).slice(0,50):[]
  };
}

function additionBlocked(m,demo){
  return m.inventoryOverflow || m.agents.length>=agentInventoryLimit(demo);
}
const fullInventory=demo=>'本机智能体数量已达上限（'+agentInventoryLimit(demo)+' 个），请先核对清单';

// Only compare the editable fields in this scope. The HTTP write transaction
// keeps the comparison, update and audit together even across concurrent editors.
function unchanged(expected,current,scope){
  check(isDeepStrictEqual(expected,current),scope+'已变化，请刷新后重新打开并核对设置',409);
}

export class Fleet {
  constructor(pool) {
    this.p=pool;
    pool.db.exec(`CREATE TABLE IF NOT EXISTS inventory (
      node TEXT PRIMARY KEY, fingerprint TEXT UNIQUE, instance TEXT, machine TEXT,
      name TEXT DEFAULT '', groupName TEXT DEFAULT '', department TEXT DEFAULT '',
      allowed TEXT, throttle INTEGER DEFAULT 0, remoteId TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS operations (
      id TEXT PRIMARY KEY,node TEXT NOT NULL,kind TEXT NOT NULL,args TEXT NOT NULL,
      status TEXT NOT NULL,message TEXT DEFAULT '',actor TEXT NOT NULL,
      createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL,instance TEXT
    );
    CREATE INDEX IF NOT EXISTS ops_state ON operations(node,status);
    CREATE INDEX IF NOT EXISTS ops_node_recent ON operations(node);
    CREATE TABLE IF NOT EXISTS agent_policies(node TEXT, agent TEXT, policy TEXT NOT NULL, PRIMARY KEY(node,agent));
    CREATE TABLE IF NOT EXISTS vault_refs(node TEXT PRIMARY KEY, refs TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS retired (id TEXT PRIMARY KEY COLLATE NOCASE);
    CREATE TABLE IF NOT EXISTS policies (name TEXT PRIMARY KEY, settings TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS policy_log (id INTEGER PRIMARY KEY,name TEXT,settings TEXT,actor TEXT,at INTEGER);`);
    // A receipt lives only on this controller connection. Invalidate it even
    // on a same-millisecond pause, including changes made by legacy routes,
    // fleet safeguards or restores. Rollback also rolls back the invalidation.
    pool.db.exec(`CREATE TEMP TABLE IF NOT EXISTS maintenance_receipts(
      node TEXT PRIMARY KEY, generation TEXT DEFAULT (hex(randomblob(16))), running INTEGER, seenAt INTEGER,
      busyAtHeartbeat INTEGER,workerProof TEXT
    );
    CREATE TEMP TRIGGER IF NOT EXISTS maintenance_reset AFTER UPDATE OF paused ON main.nodes BEGIN
      INSERT INTO maintenance_receipts(node) VALUES(NEW.id)
      ON CONFLICT(node) DO UPDATE SET generation=excluded.generation,running=NULL,seenAt=NULL,workerProof=NULL;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS maintenance_forget AFTER DELETE ON main.nodes BEGIN
      DELETE FROM maintenance_receipts WHERE node=OLD.id;
    END;`);
    prepareOperations(pool);
    pool.remote=new RemoteCenter(pool);
    prepareConfiguration(pool);
    prepareHealing(pool);
    prepareElastic(pool);
    prepareTransfers(pool);
    prepareUpgrades(pool);
    pool.fleet=this;
  }
  expire(now=this.p.clock()) {
    const p=this.p;
    p.sql("DELETE FROM remote_rows WHERE expires<=?").run(now);
    p.sql(`UPDATE operations SET status='failed',message='未收到读取回执，请重新读取',updatedAt=?
      WHERE kind='remote.scan' AND status='running' AND updatedAt<=?`).run(now,now-receiptMs);
    p.sql(`UPDATE operations SET status='cancelled',message='远程请求已过期，请重新读取',updatedAt=?
      WHERE kind IN ('remote.scan','remote.apply') AND status='queued' AND updatedAt<=?`).run(now,now-600000);
    for(const r of p.sql(`UPDATE operations SET status='review',message='没有收到执行结果，请人工核查',updatedAt=?
      WHERE status='running' AND updatedAt<=? AND (kind<>'upgrade' OR updatedAt<=?) RETURNING node,id,kind`).all(now,now-receiptMs,now-upgradeReceiptMs)) {
      p.sql('UPDATE nodes SET paused=1 WHERE id=?').run(r.node);
      p.event('运维待核查',r.node+' · '+r.id);
      if(r.kind==='worker.update'){
        stopRollout(p,r.id,now);
        // A delayed receipt may verify the running software, never reopen a wave.
        const target=p.stages&&p.sql('SELECT plan FROM update_targets WHERE operation=?').get(r.id);
        if(target)p.stages.stop(target.plan,r.node+' Worker 升级回执超时，请核查后重新制定计划');
      }
    }
    for(const r of p.sql(`UPDATE operations SET status='cancelled',message='超过等待期限',updatedAt=?
      WHERE status IN ('pending','queued') AND (updatedAt<=? OR (kind LIKE 'power.%' AND updatedAt<=?)) RETURNING node,id,kind`).all(now,now-waitMs,now-powerMs)){
      p.event('运维请求过期',r.node+' · '+r.id);
      if(r.kind==='worker.update')stopRollout(p,r.id,now);
    }
  }
  checkInstance(id,instance,durable=false) {
    const r=this.p.sql('SELECT instance,fingerprint FROM inventory WHERE node=?').get(id);
    if(durable) check(r?.instance && r.fingerprint,'补传前请先登记执行机心跳',409);
    if(r?.instance) check(instance===r.instance,'节点实例不匹配，请重新登记心跳',409);
  }
  slotCeiling(id) {
    return this.p.sql("SELECT json_extract(machine,'$.slotCeiling') ceiling FROM inventory WHERE node=?").get(id)?.ceiling;
  }
  heartbeat(body) {
    const {id,instance,receipt}=body;
    const p=this.p;
    check(validId(id),'无效节点');
    const old=p.sql(`SELECT i.*,n.lastSeen,r.workerProof FROM inventory i LEFT JOIN nodes n ON i.node=n.id
      LEFT JOIN temp.maintenance_receipts r ON r.node=i.node WHERE i.node=?`).get(id);
    if(!old)p.enrollment?.seedName(id);
    if(!body.machine) {
      if(old?.fingerprint)rejectHeartbeat('protocol_old');
      return p.heartbeat(body);
    }
    const m=sanitize(body.machine,body.slots);
    const delegation=m.managed&&!p.demo&&body.mock===false&&cleanDelegation(body.machine.delegation);
    if(delegation)m.delegation=delegation;
    const capability=workerCapability(body);
    if(capability&&!p.demo)m.workerUpdate=capability;
    const report=releaseReport(body.machine.upgradeCheck);
    if(report&&body.mock===false&&!p.demo)m.upgradeCheck=report;
    // The stable candidate can be additional to all 128 fixed permissions.
    const effective=body.machine.upgradeVersions;
    if(m.delegation?.upgrades&&m.upgradeCheck?.healthy&&!report.pending&&!report.split&&
       m.fixedUpgradeVersions?.length===128&&Array.isArray(effective)&&effective.length===129&&
       effective[0]===report.latestVersion&&body.machine.managedStable===report.latestVersion&&
       newerOpenClaw(m.version,report.latestVersion)&&m.fixedUpgradeVersions.every((v,i)=>effective[i+1]===v)&&
       !m.fixedUpgradeVersions.includes(effective[0]))m.upgradeVersions=[...effective];
    if(m.delegation?.upgrades&&m.upgradeCheck?.healthy&&!report.pending&&!report.split&&
        report.latestVersion&&body.machine.managedStable===report.latestVersion&&m.upgradeVersions?.includes(report.latestVersion)&&
        newerOpenClaw(m.version,report.latestVersion))m.managedStable=report.latestVersion;
    if(body.mock===false&&m.managed&&shareReport(body.share))m.share=shareReport(body.share);
    if(body.chatProtocol===1&&body.mock===false)m.chatProtocol=1;
    if(body.acceptsAttachments===true&&body.mock===false)m.acceptsAttachments=true;
    if(body.workerVersion!==undefined){
      check(isReleaseVersion(body.workerVersion),'Worker 版本格式错误');
      m.workerVersion=body.workerVersion;
    }
    const delivery=deliveryStatus(body.delivery);
    if(delivery)m.delivery=delivery;
    check(validId(instance),'请更新执行端');
    if(old?.fingerprint && old.fingerprint!==m.fingerprint)rejectHeartbeat('fingerprint_changed');
    if(old?.instance && old.instance!==instance && p.clock()-old.lastSeen<=onlineMs)
      rejectHeartbeat('instance_busy',old.lastSeen+onlineMs+1,
        !p.demo && body.mock===false && old.fingerprint===m.fingerprint);
    if(p.sql('SELECT node FROM inventory WHERE fingerprint=? AND node<>?').get(m.fingerprint,id))
      rejectHeartbeat('device_duplicate');
    if(!Array.isArray(body.agents)||!body.agents.every(a=>m.agents.some(x=>x.id===a)))rejectHeartbeat('agent_mismatch');
    // Validate before adding even an in-memory CPU/memory sample to the device.
    let operation;
    if(receipt){
      check(validId(receipt.id) && typeof receipt.ok==='boolean','回执无效');
      operation=p.sql('SELECT status,instance,kind,args,updatedAt FROM operations WHERE id=? AND node=?').get(receipt.id,id);
      if(!operation || operation.instance!==instance)rejectHeartbeat('receipt_mismatch');
    }
    p.sql(`INSERT INTO inventory(node,fingerprint,instance,machine) VALUES(?,?,?,?)
      ON CONFLICT(node) DO UPDATE SET fingerprint=excluded.fingerprint,instance=excluded.instance,machine=excluded.machine`)
      .run(id,m.fingerprint,instance,JSON.stringify(m));
    const reply=p.heartbeat(body);
    observeConfiguration(p,body,m);
    p.remote.observe(body,m);
    observeElastic(p,body,m,delivery);
    const scheduled=observeHealing(this,body,m,delivery,reply);
    // A request is a hint for the local user, never a grant. Do not send
    // undiscovered policy IDs or infer permission from followAgents.
    if(m.slotCeiling!==undefined){
      const pending=p.enrollment?.pendingNode(id);
      const cap=pending?null:p.sql('SELECT cap FROM limits WHERE id=?').get(id)?.cap;
      reply.dispatchLimit=Math.min(cap??body.slots,m.slotCeiling);
      const slots=cap>m.slotCeiling?cap:null;
      const missing=new Set(m.agents.map(a=>a.id));
      for(const id of body.agents)missing.delete(id);
      const agents=!pending&&old?.allowed?[...new Set(JSON.parse(old.allowed))].filter(id=>missing.has(id)):[];
      if(slots!==null||agents.length)reply.dispatchRequest={slots,agents};
    }
    // An idle heartbeat can cross the response to the last claim. Require a
    // simultaneous controller and Worker idle observation after intake stops.
    p.sql(`INSERT INTO maintenance_receipts(node,running,seenAt,busyAtHeartbeat)
      SELECT n.id,?,n.lastSeen,CASE WHEN n.paused THEN
        EXISTS(SELECT 1 FROM jobs WHERE node=n.id AND status='running') ELSE 0 END
      FROM nodes n WHERE n.id=? ON CONFLICT(node) DO UPDATE SET
      running=excluded.running,seenAt=excluded.seenAt,busyAtHeartbeat=excluded.busyAtHeartbeat,workerProof=NULL`).run(body.running.length,id);
    p.blueprints?.observeRoster(id,old?.machine,m);
    p.trials?.observe(id,old?.machine?JSON.parse(old.machine):null,m);
    if(!p.demo&&body.mock===false){
      reconcileWorker(p,body,m,old);
      offerWorkerAccess(p,body,m,reply);
    }
    if(receipt){
      const op=operation;
      // The periodic sweep can precede this transaction. Observe the same
      // instant for the deadline and state change, including at exact expiry.
      const now=p.clock();
      if(op.status==='running'&&now>=deadline(op))this.expire(now);
      else if(op.status==='running'&&op.kind==='worker.update'&&receipt.ok){
        // A receipt from the installer only proves staging. Do not reset the
        // deadline or release the maintenance lock until a new process reports.
        p.sql('UPDATE operations SET message=? WHERE id=?').run('等待新 Worker 实例上线并核验',receipt.id);
      }else if(op.status==='running'){
        const scan=op.kind==='remote.scan';
        const accepted=p.remote.accept(op,receipt,id);
        const upgrade=op.kind==='upgrade'&&!p.demo;
        const mismatch=upgrade&&receipt.ok&&!!report&&!versionConfirmed(m,JSON.parse(op.args).version,now);
        const change=op.kind==='dispatch.extend'||op.kind==='agent.add';
        const args=change?JSON.parse(op.args):null;
        const inconsistent=receipt.ok&&change&&(op.kind==='dispatch.extend'?
          (!delegation||!args.agents.every(a=>delegation.allowedAgents.includes(a)&&body.agents.includes(a))||
            args.slots!==null&&m.slotCeiling!==args.slots):
          delegation&&(!delegation.allowedAgents.includes(args.agent)||!body.agents.includes(args.agent)));
        const automated=op.kind==='gateway.restart'&&!!p.sql("SELECT 1 FROM healing_events WHERE node=? AND operation=? AND kind='受控重启'").get(id,receipt.id);
        const review=automated&&(receipt.uncertain===true||receipt.ok&&!m.gateway)||mismatch||inconsistent||((change||upgrade||op.kind==='worker.update'||op.kind==='remote.apply')&&!receipt.ok&&receipt.uncertain===true);
        const status=review?'review':receipt.ok&&accepted?'done':'failed';
        p.sql('UPDATE operations SET status=?,updatedAt=?,message=? WHERE id=?')
          .run(status,now,!accepted?'清单已过期、授权变化或回执不完整，请重新读取':inconsistent?'授权回执与当前上报不一致，请重新探测后核对':mismatch?'升级回执与运行版本或网关状态不一致，请重新核验':short(receipt.message,360),receipt.id);
        if(receipt.ok && op.kind==='agent.remove') {
          const {agent}=JSON.parse(op.args);
          p.blueprints?.invalidate.run(id,agent);
          p.sql('DELETE FROM agent_policies WHERE node=? AND agent=?').run(id,agent);
          p.sql('DELETE FROM dispatch_order WHERE node=? AND agent=?').run(id,agent);
        }
        const retryable=automated&&status==='failed'&&m.managed&&m.recoveryGuard;
        if(status!=='done'&&!retryable&&!scan) p.sql('UPDATE nodes SET paused=1 WHERE id=?').run(id);
        if(op.kind==='worker.update')stopRollout(p,receipt.id,now);
        p.event(status==='review'?'运维待核查':status==='done'?'运维完成':scan?'远程清单读取失败':retryable?'自动重启未恢复，等待冷却':'运维失败，已暂停',id+' · '+receipt.id);
      }
      if(op.kind==='upgrade'||op.kind==='probe')reconcileUpgrade(p,id,m);
      reply.ack=receipt.id;
      return reply;
    }
    if(report?.lastRun&&(!old?.machine||JSON.parse(old.machine).upgradeCheck?.checkedAt!==report.checkedAt))
      reconcileUpgrade(p,id,m);
    // A draining worker must not be taken down for maintenance mid-transfer.
    if(p.storageIncident||delivery?.blocked || delivery?.pending)return reply;
    // No automatic re-delivery after a lost response. Unknown outcomes require review.
    const op=p.sql("SELECT id,kind,args,status,createdAt,updatedAt FROM operations WHERE node=? AND status='queued'").get(id);
    if(op && !body.running.length && !p.sql("SELECT 1 FROM jobs WHERE node=? AND status='running'").get(id)){
      const now=p.clock();
      if(p.duty&&!p.duty.allowDelivery(op,id,m))return reply;
      if(op.kind==='agent.add'&&p.staffing&&!p.staffing.allowDelivery(op,id,m))return reply;
      if(p.stages&&['upgrade','worker.update'].includes(op.kind)&&!p.stages.canSend(op.id))return reply;
      if(op.kind==='gateway.restart'&&op.id!==scheduled&&p.sql("SELECT 1 FROM healing_events WHERE node=? AND operation=? AND kind='受控重启'").get(id,op.id)){
        p.sql("UPDATE operations SET status='cancelled',message='自动重启已错过本次健康检查，取消下发',updatedAt=? WHERE id=?").run(now,op.id);
        p.event('取消过期自愈指令',id+' · '+op.id);
        return reply;
      }
      if(now>=deadline(op)){
        this.expire(now);
        return reply;
      }
      if(powerKinds.includes(op.kind) && (op.createdAt+powerMs<=now||!m.power?.operations.includes(op.kind)||m.power.pendingPower||
        (stopping(op.kind)&&!p.sql('SELECT paused FROM nodes WHERE id=?').get(id).paused))){
        p.sql("UPDATE operations SET status='cancelled',message='电源授权或设备状态有变',updatedAt=? WHERE id=?").run(now,op.id);
        p.event('取消电源操作',id+' · '+op.id);
        return reply;
      }
      const blocked=managementIssue(m,op.kind,JSON.parse(op.args));
      if(blocked){
        p.sql("UPDATE operations SET status='cancelled',message=?,updatedAt=? WHERE id=?").run(blocked,now,op.id);
        p.event('取消运维操作',id+' · '+op.kind+' · '+op.id);
        return reply;
      }
      // A local change can fill the last place while approval is pending.
      if(op.kind==='agent.add' && additionBlocked(m,p.demo)){
        p.sql("UPDATE operations SET status='cancelled',message=?,updatedAt=? WHERE id=?").run(fullInventory(p.demo),now,op.id);
        p.event('取消运维操作',id+' · '+op.id);
        return reply;
      }
      if(op.kind==='upgrade'&&!p.demo){
        const target=JSON.parse(op.args).version;
        if(!m.upgradeVersions?.includes(target)||!newerOpenClaw(m.version,target)){
          p.sql("UPDATE operations SET status='cancelled',message='本机升级授权或当前版本已变化，请重新核对',updatedAt=? WHERE id=?").run(now,op.id);
          p.event('取消运维操作',id+' · '+op.kind+' · '+op.id);
          return reply;
        }
      }
      let bundle,configuration;
      if(op.kind==='remote.scan'||op.kind==='remote.apply'){
        configuration=p.remote.take(op,id);
        if(!configuration)return reply;
      }else if(op.kind==='config.apply'){
        configuration=configurationPayload(p,op,id);
        if(!configuration)return reply;
      }else if(op.kind==='worker.update'){
        bundle=rolloutBundle(p,op,id,m,now);
        if(!bundle)return reply;
      }else if(op.kind!=='probe' && !m.managed){
        p.sql("UPDATE operations SET status='cancelled',message='本机已关闭管理权限',updatedAt=? WHERE id=?").run(now,op.id);
        return reply;
      }
      p.sql("UPDATE operations SET status='running',instance=?,updatedAt=? WHERE id=?").run(instance,now,op.id);
      p.event('下发运维操作',id+' · '+op.kind+' · '+op.id);
      if(op.kind==='upgrade'&&!p.demo)p.sql('INSERT INTO upgrade_dispatch VALUES(?,?,?,?)').run(op.id,m.fingerprint,m.version,now);
      reply.command={id:op.id,kind:op.kind,args:configuration??JSON.parse(op.args),...(scheduled===op.id?{healing:true}:{})};
      if(bundle){
        // The installer accepts only pinned artifact coordinates and an
        // optional explicit repair. Keep request metadata on the controller.
        const {version,sha256,repair}=reply.command.args;
        reply.command.args={version,sha256,...(repair===true?{repair:true}:{})};
        reply.command.bundle=bundle;
        p.sql('UPDATE operations SET message=? WHERE id=?').run('升级包已下发，等待新 Worker 实例上线并核验',op.id);
      }
      if(powerKinds.includes(op.kind)) reply.command.expiresAt=op.createdAt+powerMs;
    }
    return reply;
  }
  decorate(nodes,now=this.p.clock()) {
    const p=this.p;
    const pending=p.enrollment?.pendingNodes();
    const devices=new Map(p.sql('SELECT * FROM inventory').all().map(x=>[x.node,x]));
    const open=p.sql("SELECT node,kind,status FROM operations WHERE status IN ('queued','running','review')").all();
    const waitingForRollout=x=>x.kind==='worker.update'&&x.status==='queued';
    const window=open.some(waitingForRollout)?rolloutWindow(p):null;
    const busy=new Set(open.filter(x=>!waitingForRollout(x)||window.has(x.node)).map(x=>x.node));
    const holds=transferHolds(p),shift=p.staff?.roster();
    const elasticPolicies=elasticRules(p);
    const desktops=elasticPolicies.size?new Set(p.sql("SELECT node FROM jobs JOIN requirements ON jobs.id=requirements.job WHERE status='running' AND desktop=1").all().map(x=>x.node)):new Set();
    const policies=this.policies(),dispatch=dispatchLimits(p),protections=healingLimits(p);
    const settings=new Map(p.sql('SELECT * FROM agent_policies').all().map(x=>[x.node+'/'+x.agent,JSON.parse(x.policy)]));
    const order=new Map(p.sql('SELECT * FROM dispatch_order').all().map(x=>[x.node+'/'+x.agent,x.serial]));
    const running=new Map(p.sql(`SELECT node,coalesce(assignedAgent,agent) concrete,count(*) count FROM jobs
      LEFT JOIN routing ON routing.job=jobs.id WHERE status='running' GROUP BY 1,2`).all().map(x=>[x.node+'/'+x.concrete,x.count]));
    const waiting=new Map(p.sql(`SELECT pin,agent,count(*) count FROM jobs WHERE status='queued' AND pin<>''
      AND NOT EXISTS(SELECT 1 FROM routing WHERE job=jobs.id) GROUP BY 1,2`).all().map(x=>[x.pin+'/'+x.agent,x.count]));
    return nodes.map(n=>{
      const r=devices.get(n.id);
      const machine=r?.machine?JSON.parse(r.machine):null;
      const proof=machine?.workerUpdate?.verifiedOperation;
      if(proof&&(!n.online||p.sql('SELECT id FROM operations WHERE node=? ORDER BY rowid DESC LIMIT 1').get(n.id)?.id!==proof))
        delete machine.workerUpdate.verifiedOperation;
      const delivery=machine?.delivery,workerVersion=machine?.workerVersion,slotCeiling=machine?.slotCeiling;
      if(machine){delete machine.delivery;delete machine.workerVersion;delete machine.slotCeiling;}
      const department=r?.department||'', group=r?.groupName||'';
      const allowedAgents=r?.allowed?JSON.parse(r.allowed):null;
      const rules=[policies['*'],policies[group]].filter(Boolean);
      const lists=[allowedAgents,...rules.map(rule=>rule.allowedAgents)].filter(Boolean);
      for (const a of machine?.agents??[]) {
        const key=n.id+'/'+a.id;
        a.policy=settings.get(key)??{paused:false,limit:null,roles:[]};
        const block=shift?.(n.id,a.id,machine.fingerprint,department,now);
        if(block){
          a.workHold=block;
          // A shift stops dispatch but does not invalidate the employee's profile.
          if(!holds.has(key)&&!pending?.has(n.id)&&!a.policy.paused&&n.agents.includes(a.id)&&
            lists.every(list=>list.includes(a.id))&&block!=='待核对创建结果')a.scheduleHold=true;
          holds.add(key);
        }
        a.active=running.get(key)??0;
        a.queued=waiting.get(key)??0;
        a.serial=order.get(key)??0;
      }
      // Commissioning is independent of pause/resume or policy edits. Apply the
      // gate to every consumer of the effective roster, including claims.
      const setupPending=pending?.has(n.id);
      const agents=setupPending?[]:n.agents.filter(a=>!holds.has(n.id+'/'+a)&&!settings.get(n.id+'/'+a)?.paused && lists.every(list=>list.includes(a)));
      // No target means the local default. A staged target can never lift
      // the current Worker ceiling, including after a downgrade or reload.
      const nominal=nominalSlots(n,slotCeiling,rules);
      const autoThrottle=!!r?.throttle || rules.some(rule=>rule.autoThrottle);
      const protection=protections.get(n.id);
      const elastic=elasticLimit(elasticPolicies.get(n.id),machine,desktops.has(n.id),now,running);
      const slots=Math.min(elastic?.limit??64,adjustedSlots(n,nominal,autoThrottle,dispatch),Math.max(1,Math.floor(nominal*(protection?.retain??100)/100)));
      const fresh=machine && Math.abs(now-machine.checkedAt)<90000;
      const ready=n.online && !elastic?.hold && !protection?.hold && !delivery?.blocked && !!agents.length && (machine?!!(fresh && machine.ready):p.demo);
      return {...n,...(elastic?{elastic}:{}),...(protection?{protection}:{}),...(setupPending?{setupPending:true}:{}),...(slotCeiling===undefined?{}:{slotCeiling}),...(workerVersion?{workerVersion}:{}),...(delivery?{delivery}:{}),agents,reportedAgents:n.agents,allowedAgents,autoThrottle,localThrottle:!!r?.throttle,slots,ready,machine,
        maintenance:busy.has(n.id)||(n.online&&!!machine?.power?.pendingPower),department,group,name:r?.name||'',remoteId:r?.remoteId||''};
    });
  }
  agentSettings(id,agentId,{paused,limit,roles,expected,expectedDepartment},actor) {
    check(agent(agentId) && typeof paused==='boolean' &&
      (limit===null || Number.isInteger(limit)&&limit>=1&&limit<=64) &&
      Array.isArray(roles) && roles.length<=32 && roles.every(agent) && new Set(roles).size===roles.length,
      '检查智能体名称、并发上限与角色，最多 32 个不同角色');
    const row=this.p.sql('SELECT machine,department FROM inventory WHERE node=?').get(id);
    check(row?.machine && JSON.parse(row.machine).agents.some(a=>a.id===agentId),'未找到该设备的智能体',404);
    check(expectedDepartment===undefined||row.department===expectedDepartment,'设备所属部门已变化，请重新核对岗位',409);
    checkPositions(this.p,row.department,roles);
    if(expected!==undefined){
      const previous=this.p.sql('SELECT policy FROM agent_policies WHERE node=? AND agent=?').get(id,agentId);
      unchanged(expected,previous?JSON.parse(previous.policy):{paused:false,limit:null,roles:[]},'智能体调度设置');
    }
    this.p.sql('INSERT OR REPLACE INTO agent_policies VALUES(?,?,?)').run(id,agentId,JSON.stringify({paused,limit,roles}));
    this.p.event('更新智能体策略',actor+' · '+id+' / '+agentId+' · '+(paused?'暂停':'可接单')+' · '+(limit??'跟随设备')+' · '+roles.join(','));
    return {ok:true};
  }
  checkResume(id,offline=false){
    const row=this.p.sql('SELECT machine FROM inventory WHERE node=?').get(id);
    check((offline || !(row?.machine && JSON.parse(row.machine)?.power?.pendingPower)) &&
      !this.p.sql(`SELECT 1 FROM operations WHERE node=? AND kind IN ('power.shutdown','power.restart')
        AND (status IN ('queued','running','review') OR (status IN ('done','failed') AND updatedAt>?))`).get(id,this.p.clock()-180_000),
      '关机或重启待核实，请在系统计划完成并检查设备后再恢复',409);
    check(!this.p.sql("SELECT 1 FROM operations WHERE node=? AND status IN ('queued','running','review')").get(id),
      '设备正在维护或有待核查的运维操作，请先核对运维记录，再单独恢复接单',409);
  }
  settings(id,body) {
    const p=this.p;
    const {name='',group='',department='',allowedAgents=null,autoThrottle=false}=body;
    check([name,group,department].every(label) && group!=='*' && typeof autoThrottle==='boolean','名称、资源池、部门最长 64 字符');
    check(allowedAgents===null || (Array.isArray(allowedAgents) && allowedAgents.length<=maxWorkerLabels && allowedAgents.every(agent)),'无效的智能体范围');
    check(p.sql('SELECT id FROM nodes WHERE id=?').get(id),'节点不存在',404);
    const previous=p.sql('SELECT name,groupName,department,allowed,throttle FROM inventory WHERE node=?').get(id);
    if(p.enrollment?.pendingNode(id)){
      check(isDeepStrictEqual(allowedAgents,previous?.allowed?JSON.parse(previous.allowed):null),
        '请先确认开通设备，再单独调整接单名单',409);
    }
    if(body.expected!==undefined) unchanged(body.expected,{
      name:previous?.name||'',group:previous?.groupName||'',department:previous?.department||'',
      allowedAgents:previous?.allowed?JSON.parse(previous.allowed):null,autoThrottle:!!previous?.throttle
    },'设备设置');
    if((previous?.department||'')!==department){
      checkDepartment(p,department);
      check(!p.sql("SELECT 1 FROM jobs WHERE node=? AND status='running'").get(id),'更改部门前请先排空任务',409);
      if(p.organization&&!p.demo){
        const impact=p.organization.move(id,department);
        // Existing clients can still make an initial assignment or remove access.
        // Moving a configured Mac into matching employee grants needs a fresh review.
        if(body.moveVersion!==undefined||impact.from&&impact.joining.length)
          check(body.moveVersion===impact.version,'部门或关联授权已变化，请先预览设备转部门的影响再确认',409);
      }
    }
    p.sql(`INSERT INTO inventory(node,name,groupName,department,allowed,throttle) VALUES(?,?,?,?,?,?)
      ON CONFLICT(node) DO UPDATE SET name=excluded.name,groupName=excluded.groupName,department=excluded.department,
      allowed=excluded.allowed,throttle=excluded.throttle`).run(id,name,group,department,allowedAgents?JSON.stringify(allowedAgents):null,+autoThrottle);
    p.event('设备设置',id+' · '+group+' · '+department);
    return {ok:true};
  }
  policies() { return Object.fromEntries(this.p.sql('SELECT * FROM policies').all().map(r=>[r.name,JSON.parse(r.settings)])); }
  policy({name,allowedAgents=null,maxSlots=null,autoThrottle=false,expected},actor) {
    check(label(name)&&name && (maxSlots===null||Number.isInteger(maxSlots)&&maxSlots>=1&&maxSlots<=64) &&
      typeof autoThrottle==='boolean' && (allowedAgents===null||Array.isArray(allowedAgents)&&allowedAgents.length<=maxWorkerLabels&&allowedAgents.every(agent)),'资源池策略无效');
    if(expected!==undefined){
      const previous=this.p.sql('SELECT settings FROM policies WHERE name=?').get(name);
      unchanged(expected,previous?JSON.parse(previous.settings):null,'调度策略');
    }
    const data=JSON.stringify({maxSlots,autoThrottle,allowedAgents});
    this.p.sql('INSERT OR REPLACE INTO policies VALUES (?,?)').run(name,data);
    this.p.sql('INSERT INTO policy_log(name,settings,actor,at) VALUES(?,?,?,?)').run(name,data,actor,this.p.clock());
    this.p.event('更新资源策略',name+' · '+actor);
    return {ok:true};
  }
  remote(node,body,connect) {
    const p=this.p;
    const row=p.sql('SELECT remoteId,fingerprint FROM inventory WHERE node=? AND fingerprint IS NOT NULL').get(node);
    check(row && !p.demo,'请先在正式环境启用新版 Worker',409);
    const fields=[connect?'reason':'remoteId','expectedId','expectedFingerprint'];
    check(Object.keys(body).every(k=>fields.includes(k)),'远程桌面请求含不支持的字段');
    // Legacy clients omit these preconditions. The console checks both the
    // original binding (including an empty one) and the enrolled Mac.
    if(Object.hasOwn(body,'expectedFingerprint')){
      check(typeof body.expectedFingerprint==='string'&&/^[a-f0-9]{64}$/.test(body.expectedFingerprint),'请核对设备指纹');
      check(row.fingerprint===body.expectedFingerprint,'设备已变化，请刷新并重新核对',409);
    }
    if(Object.hasOwn(body,'expectedId')){
      check(typeof body.expectedId==='string'&&(!connect&&body.expectedId===''||/^[1-9][0-9]{5,15}$/.test(body.expectedId)),'请核对 RustDesk ID');
      check((row.remoteId??'')===body.expectedId,'设备绑定已变化，请刷新并重新核对',409);
    }
    if(connect){
      check(row.remoteId && labelReason(body.reason),'请先绑定 RustDesk 并填写 2 至 120 字的原因');
      p.event('申请远程桌面',node+' · '+body.reason);
      return {id:row.remoteId,url:'rustdesk://connection/new/'+row.remoteId};
    }
    const {remoteId}=body;
    check(typeof remoteId==='string' && (remoteId===''||/^[1-9][0-9]{5,15}$/.test(remoteId)),'RustDesk ID 仅支持 6 至 16 位数字');
    if(remoteId) check(!p.sql('SELECT 1 FROM inventory WHERE remoteId=? AND node<>?').get(remoteId,node),'该 ID 已绑定其他设备',409);
    p.sql('UPDATE inventory SET remoteId=? WHERE node=?').run(remoteId||null,node);
    p.event(remoteId?'绑定远程桌面':'解除远程桌面',node);
    return {ok:true};
  }
  commands() {
    return recentOperations(this.p);
  }
  submit(input,user,key,planId,transferId) {
    const {nodes,kind,requestId}=input;
    let {args={}}=input;
    check(Object.keys(input).every(k=>['nodes','kind','args','requestId'].includes(k)),'请检查运维请求字段');
    check(Array.isArray(nodes)&&nodes.length>0&&nodes.length<=50&&nodes.every(validId)&&new Set(nodes).size===nodes.length,'请选择 1 至 50 台不同的设备');
    const schema=fields.get(kind);
    check(schema && args && typeof args==='object'&&!Array.isArray(args) &&
      Object.keys(args).every(k=>Object.hasOwn(schema,k)) && Object.entries(schema).every(([k,valid])=>valid(args[k])),'操作或参数不在允许范围');
    const p=this.p, time=p.clock(), status=user.role==='admin'||kind==='probe'?'queued':'pending';
    if(powerKinds.includes(kind))check(user.role==='admin' && !p.demo,'仅允许正式环境管理员提交电源操作',403);
    if(kind==='dispatch.extend'){
      check(user.role==='admin'&&!p.demo,'仅允许正式环境管理员扩展接单授权',403);
      check(validExtension(args),'请选择有效成员或更高的本机并发上限');
    }
    if(kind==='worker.update')check(user.role==='admin'&&!p.demo,'仅允许正式环境管理员升级 Worker',403);
    const batch=batchRequest(p,user.id,{nodes,kind,args,requestId},key);
    if(batch.prior)return batch.prior;
    p.ensureIntake();
    if(args.agent&&['agent.add','agent.remove','agent.skills','model.set'].includes(kind)){
      for(const node of nodes){
        const hold=p.sql("SELECT id FROM agent_transfers WHERE target=? AND member=? AND stage IN ('creating','skills')").get(node,args.agent);
        check(!hold||(kind==='agent.skills'&&hold.id===transferId),'目标智能体正在迁移，请从迁移记录继续或结束',409);
      }
    }
    if(p.stages&&['upgrade','worker.update'].includes(kind))for(const node of nodes){
      const reserved=p.stages.reserved(node);
      check(!reserved||reserved===planId,'设备已有分阶段升级计划，请先核对或停止计划',409);
    }
    if(kind==='worker.update'){
      validateRollout(p,nodes,args);
      if(args.retryOf){
        check(!planId&&!transferId&&validId(batch.key),'重新推送需要独立请求号',409);
        if(checkWorkerRetry(p,nodes[0],args)==='review'){
          this.decide(args.retryOf,'resolve',user,{expectedStatus:'review'});
          p.sql('UPDATE operations SET message=? WHERE id=?').run('原回执超时，管理员核对后已单独发起重新推送。保持暂停。',args.retryOf);
        }
      }
    }
    if(powerKinds.includes(kind)){
      check(nodes.length===1 && args.confirm===nodes[0],'请逐台确认设备 ID');
      const [id]=nodes;
      const target=p.nodes().find(n=>n.id===id);
      check(target?.online && target.machine?.power?.operations.includes(kind) && !target.maintenance,
        '设备不在线、未授权此操作或已有电源计划',409);
      check(!target.active && (!stopping(kind)||target.paused),'请先暂停接单并排空任务',409);
      if(stopping(kind)) this.checkResume(id);
      if(kind==='power.schedule') check(args.at>=time+300000 && args.at<=time+30*86400000,'需为未来 5 分钟至 30 天的整分钟');
      args={...args};
      delete args.confirm;
    }
    for(const node of nodes) {
      const row=p.sql('SELECT machine FROM inventory WHERE node=?').get(node);
      const m=row?.machine && JSON.parse(row.machine);
      check(m && (kind==='probe'||kind==='worker.update'||m.managed),node+' 未开启管理或尚未升级',409);
      check(!m.power?.pendingPower||kind==='probe','已有待执行的关机或重启计划',409);
      if(kind==='upgrade'&&!p.demo){
        check(Array.isArray(m.upgradeVersions),node+' 未上报升级授权，请先更新并重载 Worker',409);
        check(m.upgradeVersions.length,node+' 未配置有效的 WORKER_UPGRADES，请核对执行机升级策略和最新心跳',409);
        check(m.upgradeVersions.includes(args.version),node+' 未授权升级到 '+args.version+'，请核对本机 WORKER_UPGRADES',409);
        check(openClawRelease(m.version),node+' 无法确认当前 OpenClaw 版本，请先重新探测',409);
        check(newerOpenClaw(m.version,args.version),node+' 仅允许升级到高于 '+m.version+' 的版本',409);
      }
      if(kind==='dispatch.extend'||kind==='agent.add'&&m.delegation){
        const row=p.sql('SELECT lastSeen FROM nodes WHERE id=?').get(node);
        check(row&&row.lastSeen>0&&row.lastSeen<=time&&time-row.lastSeen<=onlineMs&&p.enabled.has(node)&&
          !p.enrollment?.pendingNode(node)&&m.checkedAt>0&&Math.abs(time-m.checkedAt)<90_000,
          node+' 请先完成接入并刷新本机清单',409);
      }
      const blocked=managementIssue(m,kind,args);
      check(!blocked,node+' '+blocked,409);
      if(kind==='agent.add')check(!additionBlocked(m,p.demo),node+' '+fullInventory(p.demo),409);
      if(kind==='agent.skills'){
        const entries=m.agents.find(a=>a.id===args.agent)?.skills;
        check(entries && args.skills.every(name=>entries.some(s=>s.name===name)) &&
          entries.every(s=>s.editable || s.enabled===args.skills.includes(s.name)) &&
          entries.some(s=>s.editable && s.enabled!==args.skills.includes(s.name)),'请核对技能清单，只能调整已授权的技能');
      }
      // While a version is awaiting verification, a read-only probe can
      // collect evidence. All other maintenance and intake stay blocked.
      check(!p.sql(`SELECT 1 FROM operations WHERE node=? AND status IN ('pending','queued','running','review')
        AND NOT (?='probe' AND kind='upgrade' AND status='review')`).get(node,kind),node+' 已有运维操作待处理',409);
    }
    const ids=[],batchId=randomUUID();
    for(const node of nodes){
      const id=randomUUID();
      p.sql('INSERT INTO operations(id,node,kind,args,status,actor,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?,?)')
        .run(id,node,kind,JSON.stringify(args),status,user.id,time,time);
      ids.push(id);
      p.event('提交运维操作',user.id+' · '+node+' · '+kind+' · '+id);
    }
    saveBatch(p,batch,user.id,batchId,status,ids);
    return {ids,status,batchId};
  }
  decide(id,verb,user,body={}) {
    check(Object.keys(body).every(k=>k==='expectedStatus'),'请检查运维处理参数');
    const allowed={approve:['pending'],reject:['pending'],cancel:['queued','pending'],resolve:['review']};
    const result={approve:'queued',reject:'rejected',cancel:'cancelled',resolve:'failed'};
    const r=this.p.sql('SELECT node,actor,status,kind,updatedAt,message FROM operations WHERE id=?').get(id);
    check(r && allowed[verb]?.includes(r.status),'该操作已处理或正在运行',409);
    check(user.role==='admin'||(verb==='cancel'&&user.id===r.actor),'无审批权限',403);
    check(verb!=='approve'||r.actor!==user.id,'不能审批自己的请求',403);
    const now=this.p.clock(),until=deadline(r);
    check(!Object.hasOwn(body,'expectedStatus')||body.expectedStatus===r.status,'运维状态已变化，请刷新后重新核对',409);
    check(until===null||now<until,'已超过处理期限，请刷新后重新核对',409);
    const closed=r.kind==='worker.update'&&r.message!=='没有收到执行结果，请人工核查'?
      '已人工核查未确认的 Worker 结果，请手动恢复接单':'已人工核查，请手动恢复接单';
    this.p.sql('UPDATE operations SET status=?,updatedAt=?,message=? WHERE id=?')
      .run(result[verb],now,verb==='resolve'?closed:'',id);
    if(r.kind==='worker.update'&&verb==='cancel')stopRollout(this.p,id,now);
    // Older controllers could clear paused while the operation was under
    // review. Closing that review must never resume dispatch implicitly.
    if(verb==='resolve')this.p.sql('UPDATE nodes SET paused=1 WHERE id=? AND paused=0').run(r.node);
    this.p.sql('INSERT INTO operation_decisions(operation,verb,actor,at) VALUES(?,?,?,?)').run(id,verb,user.id,now);
    this.p.event('运维处理',user.id+' · '+verb+' · '+id);
    return {ok:true};
  }
  remove(id) {
    const p=this.p;
    check(!p.sql("SELECT 1 FROM operations WHERE node=? AND status IN ('running','review')").get(id),'请先核查运维结果',409);
    const now=p.clock();
    for(const row of p.sql("UPDATE operations SET status='cancelled',updatedAt=? WHERE node=? AND status IN ('pending','queued') RETURNING id,kind").all(now,id))
      if(row.kind==='worker.update')stopRollout(p,row.id,now);
    if(p.sql('SELECT id FROM nodes WHERE id=?').get(id)) {
      p.sql('INSERT OR IGNORE INTO retired VALUES(?)').run(id);
      p.sql("UPDATE jobs SET status='cancelled',updatedAt=? WHERE pin=? AND status='queued'").run(p.clock(),id);
    }
    p.sql('DELETE FROM vault_refs WHERE node=?').run(id);
    p.sql('DELETE FROM agent_policies WHERE node=?').run(id);
    p.sql('DELETE FROM dispatch_order WHERE node=?').run(id);
    p.trials?.observe(id,null,null);
    p.sql('DELETE FROM inventory WHERE node=?').run(id);
  }
}

function labelReason(value) {
  return typeof value==='string' && value.trim().length>=2 && value===short(value,120).trim();
}
