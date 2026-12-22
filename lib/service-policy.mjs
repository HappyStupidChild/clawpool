// The controller never runs Docker. A policy only changes which checks count.
// Group names and container names are fixed independently of host report data.
import {isIPv4} from 'node:net';
import {check} from './pool.mjs';
import {components,containerRoster,localReport} from './local-status.mjs';

const groups=['pool','edge','monitor','gateway','remote','redis','temporal','worker','openclaw','paperclip'];
const queueNames={redis:'Redis / BullMQ',temporal:'Temporal'};
const queueDetail={ok:'队列端口可用，连接器运行中',warn:'请核对容器和连接器的自启设置',
  unknown:'队列或连接器状态待确认',error:'请核对容器、端口和连接器服务'};
const absent={state:'unknown',detail:'等待本机采集容器和服务状态'};
const validGroups=ids=>Array.isArray(ids)&&ids.length<=groups.length&&ids.includes('pool')&&
  new Set(ids).size===ids.length&&ids.every(id=>groups.includes(id));

function managedEntry(url){
  const u=URL.parse(url??'');
  if(!u||u.protocol!=='https:'||u.port!=='9443'||!isIPv4(u.hostname))return false;
  const [a,b]=u.hostname.split('.').map(Number);
  return a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168);
}

function dockerSummary(containers,inventory){
  if(!inventory)return absent;
  if(!inventory.engine)return {state:'error',detail:'无法连接本机 Docker 引擎'};
  const required=containers.filter(c=>c.required);
  const ready=required.filter(c=>c.status==='running'&&
    (c.health==='healthy'||(c.health==='none'&&!['pool','redis','db'].includes(c.id))));
  const text=ready.length+' / '+required.length+' 个必需容器运行正常';
  if(ready.length!==required.length)return {state:'error',detail:text};
  if(required.some(c=>!['always','unless-stopped'].includes(c.restart)))
    return {state:'warn',detail:text+'，请核对自动重启策略'};
  return {state:'ok',detail:text+'，已配置自动重启'};
}

function present(report,saved,edgeRequired){
  const {checkedAt,stale,inventory,certificateMonitor}=report;
  const locked=['pool'];
  const observed=new Set(inventory?.hosts);
  const containers=containerRoster.map(c=>{
    const row=inventory?.containers.find(r=>r.id===c.id);
    if(row&&!['missing','unknown'].includes(row.status))observed.add(c.group);
    return {...c,status:row?.status??'unknown',health:row?.health??'unknown',restart:row?.restart??'unknown'};
  });
  if(edgeRequired||inventory?.edgeConfigured||observed.has('edge')||
     (certificateMonitor&&certificateMonitor.reason!=='unconfigured'))locked.push('edge');
  const required=groups.filter(id=>locked.includes(id)||(saved?saved.required.includes(id):observed.has(id)));
  for(const c of containers)c.required=required.includes(c.group);
  const checks=components.flatMap(id=>{
    if(id==='queues')return Object.entries(queueNames).map(([id,name])=>{
      const state=inventory?.queues.find(q=>q.id===id)?.state??'unknown';
      return {id,state,detail:name+' · '+queueDetail[state],required:required.includes(id)};
    });
    const source=id==='docker'?dockerSummary(containers,inventory):report.checks.find(c=>c.id===id)??absent;
    return [{id,state:source.state,detail:source.detail,required:id==='startup'||id==='docker'||required.includes(id)}];
  });
  return {revision:saved?.revision??0,required,locked,checkedAt,stale,available:!!inventory?.engine,checks,containers};
}

// The original diagnostics view has a single queue row. Select the most
// important message among required connectors; leave optional results visible.
function queuesTogether(checks){
  const queues=checks.filter(c=>Object.hasOwn(queueNames,c.id));
  const required=queues.filter(q=>q.required);
  const order=['error','warn','unknown','ok'];
  const visible=(required.length?required:queues).sort((a,b)=>order.indexOf(a.state)-order.indexOf(b.state));
  const {state,detail}=visible[0];
  return {id:'queues',required:!!required.length,state,
    detail:visible.length===2&&state==='ok'?'两个队列端口和连接器正常':detail};
}

export class ServicePolicy {
  constructor(pool,file,workerUrl){
    this.p=pool;
    this.file=pool.demo?undefined:file;
    this.edgeRequired=managedEntry(workerUrl);
    pool.db.exec(`CREATE TABLE IF NOT EXISTS service_policy(
      id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL CHECK(revision>0), required TEXT NOT NULL
    )`);
  }
  #admin(user){
    check(user?.role==='admin'&&this.p.access?.identity(user.id)?.role==='admin','仅管理员可管理调度端体检范围',403);
  }
  #view(report){
    const row=this.p.sql('SELECT revision,required FROM service_policy WHERE id=1').get();
    if(row){
      row.required=JSON.parse(row.required);
      check(validGroups(row.required),'体检范围配置异常，请核对调度端数据库',500);
    }
    return present(report,row,this.edgeRequired);
  }
  read(user){
    this.#admin(user);
    return this.#view(localReport(this.file,this.p.clock()));
  }
  diagnostics(user){
    this.#admin(user);
    const report=localReport(this.file,this.p.clock());
    if(!report.inventory)return report;
    const {checks}=this.#view(report);
    const {checkedAt,stale,certificateMonitor}=report;
    return {checkedAt,stale,checks:components.map(id=>id==='queues'?queuesTogether(checks):checks.find(c=>c.id===id)),
      ...(certificateMonitor?{certificateMonitor}:{})};
  }
  change(user,body){
    this.#admin(user);
    check(body&&Object.keys(body).length===2&&Object.hasOwn(body,'required')&&Object.hasOwn(body,'revision')&&
      Number.isSafeInteger(body.revision)&&body.revision>=0&&validGroups(body.required),'请核对体检范围，必须保留调度器');
    return this.p.transaction(()=>{
      const report=localReport(this.file,this.p.clock());
      const current=this.#view(report);
      check(current.available&&!current.stale,'缺少有效的容器清单，请等待调度端更新体检报告',409);
      check(current.revision===body.revision,'体检范围已变化，请刷新后重新确认',409);
      check(current.locked.every(id=>body.required.includes(id)),'当前执行机入口必须纳入体检',409);
      const ids=groups.filter(id=>body.required.includes(id));
      this.p.sql(`INSERT INTO service_policy(id,revision,required) VALUES(1,1,?)
        ON CONFLICT(id) DO UPDATE SET revision=revision+1,required=excluded.required`).run(JSON.stringify(ids));
      this.p.access.audit(user,'设置调度端体检范围','services/'+ids.join(','));
      return this.#view(report);
    });
  }
}
