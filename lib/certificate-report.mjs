// A separate contract for the short-lived Caddy chain. Native listeners have
// their own 30/7 day policy. Neither Docker log lines nor subjects enter the API.
const reasons={
  healthy:'ok',pending:'unknown',noLogs:'unknown',unconfigured:'unknown',
  renewFailed:'warn',expiring:'warn',caExpiring:'warn',expired:'error',
  untrusted:'error',offline:'error',badConfig:'error',missingRoot:'error'
};
const stamp=t=>Number.isSafeInteger(t)&&t>0&&t<=8640000000000000;
const scopePattern=/^[a-f0-9]{64}$/;
const hour=3600000;
const keep=14*24*hour;

function period(value){
  if(value===null)return null;
  if(!stamp(value?.from)||!stamp(value?.until)||value.from>=value.until)throw Error('invalid validity');
  return {from:value.from,until:value.until};
}
function eventsOnly(rows,checkedAt){
  if(!Array.isArray(rows)||rows.length>32)throw Error('invalid events');
  const distinct=new Map();
  for(const row of rows){
    if(!stamp(row?.at)||row.at>checkedAt+5000||!['issued','renewed','failed'].includes(row.kind))throw Error('invalid event');
    if(row.at>=checkedAt-keep)distinct.set(row.at+row.kind,{at:row.at,kind:row.kind});
  }
  return [...distinct.values()].sort((a,b)=>b.at-a.at);
}

// Derive the verdict from the observed validity periods and renewal evidence.
// Re-evaluate at read time so a report cannot stay green past a boundary.
export function assessVerifiedChain({leaf,intermediate,root,events,logsAvailable},now){
  const result=reason=>({reason,state:reasons[reason],
    expectedRenewAt:leaf.from+Math.floor((leaf.until-leaf.from)*2/3)});
  if([leaf,intermediate,root].some(c=>c&&c.until<=now))return result('expired');
  if(leaf.until-now<=hour)return result('expiring');
  if(root.until-now<=30*24*hour||(intermediate&&intermediate.until-now<=hour))return result('caExpiring');
  if(!logsAvailable)return result('noLogs');
  const latest=events[0];
  if(latest?.kind==='failed'&&latest.at>=leaf.from)return result('renewFailed');
  if(latest?.kind!=='renewed'||Math.abs(latest.at-leaf.from)>60_000)return result('pending');
  return result('healthy');
}

export function certificateSummary(raw,checkedAt,now,internal=false){
  if(!raw||typeof raw.reason!=='string'||!Object.hasOwn(reasons,raw.reason)||
      reasons[raw.reason]!==raw.state||typeof raw.trusted!=='boolean'||typeof raw.logsAvailable!=='boolean')return null;
  try{
    const {trusted,logsAvailable}=raw;
    const leaf=period(raw.leaf),intermediate=period(raw.intermediate),root=period(raw.root);
    const events=eventsOnly(raw.events,checkedAt);
    if(trusted&&(!leaf||!root||[leaf,root,intermediate].some(c=>c&&c.from>checkedAt+5000)))return null;
    if(!trusted&&(leaf||intermediate||(raw.state!=='error'&&raw.reason!=='unconfigured')))return null;
    if(trusted&&(raw.state==='error'||raw.reason==='unconfigured'))return null;
    const chain={leaf,intermediate,root,logsAvailable,events};
    const verdict=trusted?assessVerifiedChain(chain,now):{state:raw.state,reason:raw.reason,expectedRenewAt:null};
    const mode=['auto','paused','renewing'].includes(raw.mode)?raw.mode:'unknown';
    const pausedUntil=mode==='paused'&&stamp(raw.pausedUntil)&&raw.pausedUntil<=checkedAt+3660000?raw.pausedUntil:null;
    const summary={...verdict,...chain,trusted:trusted&&verdict.reason!=='expired',mode,pausedUntil};
    if(mode==='unknown'&&['unsupported','unsafe','unavailable'].includes(raw.controlIssue))summary.controlIssue=raw.controlIssue;
    if(internal&&typeof raw.scopeKey==='string'&&scopePattern.test(raw.scopeKey))summary.scopeKey=raw.scopeKey;
    return summary;
  }catch{return null}
}

// Keep rotations visible after a container replacement. A different IP/CA
// starts a fresh timeline. Previously seen events never mask a failed probe.
export function mergeCertificateHistory(current,previous,checkedAt){
  if(!current?.scopeKey||current.scopeKey!==previous?.scopeKey)return current;
  const rows=new Map();
  for(const e of [...current.events,...previous.events]){
    if(e.at>=checkedAt-keep&&e.at<=checkedAt+5000)rows.set(e.at+e.kind,e);
  }
  return {...current,events:[...rows.values()].sort((a,b)=>b.at-a.at).slice(0,32)};
}
