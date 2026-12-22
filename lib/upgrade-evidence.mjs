import {openClawRelease,newerOpenClaw} from './protocol.mjs';

// A previous launcher reported CLI start and activation at different times.
// Keep the original receipt, and never attribute a later version to all retries.
export const upgradeReceiptMs=30*60_000;
const stamp=value=>Number.isSafeInteger(value)&&value>0&&value<=8.64e15;
export function releaseReport(value){
  if(!value||typeof value!=='object')return;
  const {cliVersion,gatewayVersion,split,pending,healthy,checkedAt,lastRun,latestVersion}=value;
  if(!openClawRelease(cliVersion)||!openClawRelease(gatewayVersion)||!stamp(checkedAt)||
    ![split,pending,healthy].every(flag=>typeof flag==='boolean'))return;
  const report={cliVersion,gatewayVersion,split:split||cliVersion!==gatewayVersion,pending,healthy,checkedAt};
  if(openClawRelease(latestVersion))report.latestVersion=latestVersion;
  if(lastRun){
    const {before,after,createdAtMs,finishedAtMs}=lastRun;
    if(newerOpenClaw(before,after)&&after===cliVersion&&stamp(createdAtMs)&&stamp(finishedAtMs)&&
      createdAtMs<=finishedAtMs&&finishedAtMs<=checkedAt&&!report.split&&!pending&&healthy)
      report.lastRun={before,after,createdAtMs,finishedAtMs};
  }
  return report;
}

export function prepareUpgrades(p){
  p.db.exec(`CREATE TABLE IF NOT EXISTS upgrade_dispatch(
    operation TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, prior TEXT NOT NULL, sentAt INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS upgrade_evidence(
    operation TEXT PRIMARY KEY, node TEXT NOT NULL, started INTEGER NOT NULL, detail TEXT NOT NULL,
    UNIQUE(node,started)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS upgrade_archive(operation TEXT PRIMARY KEY) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS upgrade_candidates ON operations(node,createdAt) WHERE kind='upgrade'`);
}

export function versionConfirmed(machine,target,now){
  const check=machine?.upgradeCheck;
  return !!(check&&machine.gateway&&machine.version===target&&check.healthy&&!check.split&&!check.pending&&
    check.cliVersion===target&&check.gatewayVersion===target&&Math.abs(now-check.checkedAt)<=120_000);
}

// The controller clock and the Worker's clock must agree. The successful
// local run must have begun within exactly one dispatched operation. A later
// independent update, recovery or an approval failure cannot close an earlier one.
export function reconcileUpgrade(p,node,machine){
  const check=machine.upgradeCheck,run=check?.lastRun,now=p.clock();
  if(p.demo||!run||!versionConfirmed(machine,run.after,now)||run.finishedAtMs>now+5000||
    now-run.finishedAtMs>86400_000)return;
  const seen=p.sql('SELECT 1 FROM upgrade_evidence WHERE node=? AND started=?').get(node,run.createdAtMs);
  if(seen)return;
  const rows=p.sql(`SELECT o.id,o.message,o.status,o.updatedAt,o.createdAt,o.args,d.prior,d.sentAt,d.fingerprint
    FROM operations o LEFT JOIN upgrade_dispatch d ON d.operation=o.id
    WHERE o.kind='upgrade' AND o.node=? AND o.instance IS NOT NULL
    AND o.createdAt<=? AND coalesce(d.sentAt,o.createdAt)<=? AND o.updatedAt>=?
    AND NOT EXISTS(SELECT 1 FROM upgrade_archive z WHERE z.operation=o.id)
    AND NOT EXISTS(SELECT 1 FROM operation_decisions v WHERE v.operation=o.id AND v.verb='resolve')
    LIMIT 2`).all(node,run.createdAtMs,run.createdAtMs,run.createdAtMs);
  if(rows.length!==1)return;
  const op=rows[0];
  if(op.status!=='review'&&!(op.status==='failed'&&/^(更新结果与指定版本不一致|尚未确认目标版本生效|已请求激活，请核对)/.test(op.message)))return;
  if((op.fingerprint&&(op.fingerprint!==machine.fingerprint||op.prior!==run.before))||
     JSON.parse(op.args).version!==run.after||run.finishedAtMs-(op.sentAt??op.createdAt)>upgradeReceiptMs)return;
  const detail={...run,checkedAt:check.checkedAt,originalStatus:op.status,originalMessage:op.message,originalAt:op.updatedAt};
  p.sql('INSERT INTO upgrade_evidence VALUES(?,?,?,?)').run(op.id,node,run.createdAtMs,JSON.stringify(detail));
  p.sql("UPDATE operations SET status='done',updatedAt=?,message=? WHERE id=?")
    .run(now,'后续核验通过 · OpenClaw '+run.after+' 已生效，CLI 与 Gateway 一致且网关正常。原回执见详情。',op.id);
  p.event('升级核验通过',node+' · '+op.id+' · '+run.before+' → '+run.after);
  return op.id;
}
