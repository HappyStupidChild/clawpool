import {localReport} from './local-status.mjs';
import {statfsSync} from 'node:fs';
import {check} from './pool.mjs';
import {artifactMaxBytes} from './protocol.mjs';
import {dispatchLoad,defaultPreference} from './routing.mjs';

const MiB=1024*1024;
const defaults={
  dispatch:{cpu:92,memory:88,retain:50,diskGB:10,...defaultPreference},
  storage:{documentsMiB:512,artifactsMiB:512}
};
export const dispatchLimits=p=>p.resourcePolicy?.read('dispatch').values??defaults.dispatch;
export const storageLimits=p=>p.resourcePolicy?.read('storage').values??defaults.storage;
export const underPressure=(n,r)=>n.memory>=r.memory||n.cpu>=r.cpu;
export const adjustedSlots=(n,limit,auto,r)=>auto&&underPressure(n,r)?Math.max(1,Math.floor(limit*r.retain/100)):limit;

export function documentUsage(p,actor){
  const row=p.sql('SELECT count(*) count,coalesce(sum(size),0) used FROM documents WHERE owner=?').get(actor);
  if(p.drive){
    const drive=p.sql('SELECT count(*) count,coalesce(sum(size),0) used FROM drive_versions WHERE owner=?').get(actor);
    row.count+=drive.count;row.used+=drive.used;
  }
  if(p.library){
    const kb=p.sql('SELECT count(*) count,coalesce(sum(size),0) used FROM library_editions WHERE owner=?').get(actor);
    row.count+=kb.count;row.used+=kb.used;
  }
  return {...row,limit:storageLimits(p).documentsMiB*MiB};
}

const pending=`FROM handoff_jobs h JOIN jobs j ON j.id=h.job
  WHERE h.binary=1 AND j.status IN ('queued','running') AND json_extract(h.plan,'$.publish') IS NOT NULL`;
export function artifactUsage(p,actor){
  const row=p.sql('SELECT count(*) count,coalesce(sum(size),0) used FROM handoff_artifacts WHERE actor=? AND removedAt IS NULL').get(actor);
  const reserved=p.sql('SELECT count(*) n '+pending+' AND h.actor=?').get(actor).n*artifactMaxBytes;
  return {...row,limit:storageLimits(p).artifactsMiB*MiB,reserved};
}
export function storageUsage(p,actor){
  return {documents:documentUsage(p,actor),artifacts:artifactUsage(p,actor)};
}

export const lowDisk=(n,r)=>Number.isFinite(n.machine?.diskFreeGB)&&n.machine.diskFreeGB>=0&&n.machine.diskFreeGB<r.diskGB;
export const nominalSlots=(n,ceiling,rules)=>Math.min(n.cap??n.localSlots,ceiling??n.localSlots,...rules.map(rule=>rule.maxSlots||64));

// MiB is the integral wire unit. Keep conversion to bytes exact.
const maxQuotaMiB=Math.floor(Number.MAX_SAFE_INTEGER/MiB);
export const quotaText=mib=>mib>=1048576?mib/1048576+' TiB':mib>=1024?mib/1024+' GiB':mib+' MiB';
const fields={
  dispatch:{cpu:[1,100],memory:[1,100],retain:[1,99],diskGB:[1,1024],
    slotWeight:[0,100],cpuWeight:[0,100],memoryWeight:[0,100],preferenceMs:[0,20000]},
  storage:{documentsMiB:[1,maxQuotaMiB],artifactsMiB:[1,maxQuotaMiB]}
};

function validate(body){
  check(body&&Object.keys(body).length===3&&typeof body.section==='string'&&Object.hasOwn(fields,body.section)&&
    Number.isSafeInteger(body.revision)&&body.revision>=0,'请核对设置分类和版本');
  const schema=fields[body.section],values=body.values;
  check(values&&typeof values==='object'&&!Array.isArray(values)&&Object.keys(values).length===Object.keys(schema).length&&
    Object.entries(schema).every(([key,[lo,hi]])=>Number.isInteger(values[key])&&values[key]>=lo&&values[key]<=hi),
    '请在指定范围填写全部参数，只接受整数');
  if(body.section==='dispatch')check(values.slotWeight+values.cpuWeight+values.memoryWeight===100,
    '并发占用、CPU 和内存三项权重合计须为 100%');
  return Object.fromEntries(Object.keys(schema).map(k=>[k,values[k]]));
}

function dispatchReport(p,proposed){
  const rules=p.fleet.policies();
  const rows=p.nodes({readOnly:true}).filter(n=>n.online).map(n=>{
    const layers=[rules['*'],rules[n.group]].filter(Boolean);
    const nominal=nominalSlots(n,n.slotCeiling,layers);
    const next=Math.min(n.elastic?.limit??64,adjustedSlots(n,nominal,n.autoThrottle,proposed),
      Math.max(1,Math.floor(nominal*(n.protection?.retain??100)/100)));
    return {id:n.id,cpu:n.cpu,memory:n.memory,auto:n.autoThrottle,nominal,current:n.slots,next,
      score:dispatchLoad({...n,slots:next},proposed),pressure:underPressure(n,proposed),disk:lowDisk(n,proposed)};
  });
  const changed=rows.filter(r=>r.next!==r.current);
  return {online:rows.length,changed:changed.length,pressure:rows.filter(r=>r.pressure).length,
    disk:rows.filter(r=>r.disk).length,auto:rows.filter(r=>r.auto).length,
    rows:rows.sort((a,b)=>+(b.next!==b.current)-+(a.next!==a.current)).slice(0,30)};
}

// Report counts, sizes and account IDs to the administrator, never document
// names, contents, job prompts or generated files.
function storageReport(p,values){
  const rows=p.sql(`SELECT actor,sum(documents) documents,sum(artifacts) artifacts,sum(reserved) reserved
    FROM (
      SELECT owner actor,sum(size) documents,0 artifacts,0 reserved FROM documents GROUP BY owner
      ${p.drive?'UNION ALL SELECT owner,sum(size),0,0 FROM drive_versions GROUP BY owner':''}
      ${p.library?'UNION ALL SELECT owner,sum(size),0,0 FROM library_editions GROUP BY owner':''}
      UNION ALL SELECT actor,0,sum(size),0 FROM handoff_artifacts WHERE removedAt IS NULL GROUP BY actor
      UNION ALL SELECT h.actor,0,0,count(*)*? ${pending} GROUP BY h.actor
    ) GROUP BY actor ORDER BY actor`).all(artifactMaxBytes);
  const result={accounts:rows.length,documents:0,artifacts:0,reserved:0,documentFull:0,artifactFull:0};
  const docLimit=values.documentsMiB*MiB,fileLimit=values.artifactsMiB*MiB;
  const pressure=row=>Math.max(row.documents/docLimit,(row.artifacts+row.reserved)/fileLimit);
  for(const row of rows){
    for(const field of ['documents','artifacts','reserved'])result[field]+=row[field];
    if(row.documents>=docLimit)result.documentFull++;
    if(row.artifacts+row.reserved+artifactMaxBytes>fileLimit)result.artifactFull++;
  }
  return {...result,rows:rows.sort((a,b)=>pressure(b)-pressure(a)).slice(0,30)};
}

// Query the volume holding SQLite, never cwd, an execution Mac or the backup directory.
export function diskCapacity(db,reserved,stat=statfsSync){
  try{
    const file=db.prepare('PRAGMA database_list').all().find(r=>r.name==='main')?.file;
    if(!file)return null;
    const {bsize,blocks,bavail}=stat(file,{bigint:true});
    if(bsize<=0n||blocks<=0n||bavail<0n||bavail>blocks)return null;
    const total=Number(bsize*blocks),free=Number(bsize*bavail);
    if(!Number.isFinite(total))return null;
    return {total,free,allocatable:Math.max(0,free-reserved)};
  }catch{return null;}
}

export function storageDisk(db,reserved,status){
  const disk=diskCapacity(db,reserved);
  if(!disk||!status)return disk;
  if(status.stale||!status.hostDisk)return {...disk,host:null,allocatable:null};
  return {...disk,host:{...status.hostDisk,checkedAt:status.checkedAt},
    allocatable:Math.max(0,Math.min(disk.free,status.hostDisk.free)-reserved)};
}

// Quotas are independent ceilings, not reservations. A temporary decline in
// free space must never revoke an existing setting or prevent a reduction.
export function quotaRanges(values,disk){
  const allowed=Math.min(maxQuotaMiB,Math.floor((disk?.allocatable??0)/MiB));
  return Object.fromEntries(Object.entries(values).map(([k,v])=>[k,[1,Math.max(v,allowed)]]));
}

export class ResourcePolicy{
  constructor(p,localStatusFile){
    this.statusFile=localStatusFile;
    this.p=p;
    p.db.exec(`CREATE TABLE IF NOT EXISTS resource_policy(
      section TEXT PRIMARY KEY,revision INTEGER NOT NULL,actor TEXT NOT NULL,updatedAt INTEGER NOT NULL,settings TEXT NOT NULL
    ) WITHOUT ROWID`);
    this.row=p.sql('SELECT * FROM resource_policy WHERE section=?');
    p.resourcePolicy=this;
  }
  read(section){
    const row=this.row.get(section);
    return {section,revision:row?.revision??0,actor:row?.actor??null,updatedAt:row?.updatedAt??null,
      values:row?JSON.parse(row.settings):{...defaults[section]}};
  }
  #report(section,proposed){
    const current=this.read(section);
    const values=proposed??current.values;
    const impact=section==='dispatch'?dispatchReport(this.p,values):storageReport(this.p,values);
    const report={...current,defaults:defaults[section],ranges:fields[section],now:this.p.clock(),impact};
    if(section==='storage'){
      const disk=storageDisk(this.p.db,impact.reserved,this.statusFile&&localReport(this.statusFile,report.now,true));
      if(this.p.ha&&disk?.allocatable!=null){
        // The HA page publisher accepts a working file of at most 2 GiB.
        const {used}=this.p.db.prepare('SELECT page_count*page_size used FROM pragma_page_count,pragma_page_size').get();
        disk.haRemaining=Math.max(0,2**31-used-impact.reserved);
        disk.allocatable=Math.min(disk.allocatable,disk.haRemaining);
      }
      report.disk=disk;
      report.ranges=quotaRanges(current.values,disk);
    }
    return report;
  }
  overview(){
    return {dispatch:this.#report('dispatch'),storage:this.#report('storage')};
  }
  change(user,body,preview){
    const p=this.p;
    check(user?.role==='admin'&&!p.demo,'只有管理员可以设置调度和存储策略',403);
    const values=validate(body),{section,revision}=body;
    const run=()=>{
      const current=this.read(section);
      check(current.revision===revision,'设置已被其他管理员修改，请刷新后重新核对',409);
      if(section==='storage'){
        const report=this.#report(section,values);
        for(const [key,value] of Object.entries(values)){
          const max=report.ranges[key][1];
          check(value<=max,report.disk?.allocatable==null?'未取得可用容量，暂时只能保留或下调配额':
            '可用空间已变化或配额过高，当前此项上限为 '+quotaText(max)+'，请刷新设置后重试',409);
        }
        if(preview)return report;
      }
      if(preview)return this.#report(section,values);
      check(Object.keys(values).some(k=>values[k]!==current.values[k]),'参数未改变，无需保存');
      p.sql(`INSERT INTO resource_policy VALUES(?,?,?,?,?)
        ON CONFLICT(section) DO UPDATE SET revision=excluded.revision,actor=excluded.actor,
        updatedAt=excluded.updatedAt,settings=excluded.settings`)
        .run(section,revision+1,user.id,p.clock(),JSON.stringify(values));
      const changes=Object.keys(values).filter(k=>values[k]!==current.values[k]).map(k=>section==='storage'?
        (k==='documentsMiB'?'知识与文件':'任务产出')+' '+quotaText(current.values[k])+' → '+quotaText(values[k]):
        k+' '+current.values[k]+'→'+values[k]);
      p.access.audit(user,section==='dispatch'?'调整调度策略':'调整存储配额',section+' #'+(revision+1)+' · '+changes.join(' · '));
      return this.#report(section);
    };
    return preview?run():p.transaction(run);
  }
}
