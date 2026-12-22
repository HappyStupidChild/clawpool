import {randomUUID} from 'node:crypto';
import {check,validId,onlineMs} from './pool.mjs';
import {containsSensitiveText} from './templates.mjs';

export function normalizeSetup(setup,count,expected){
  if(setup===undefined)return null;
  const name=value=>typeof value==='string'&&value.length<=64&&value.isWellFormed()&&value===value.trim()&&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)&&!containsSensitiveText(value)&&
    !/(?:^|[^a-z0-9_-])[a-z0-9_-]{32}(?![a-z0-9_-])/i.test(value.normalize('NFKC'));
  check(setup&&typeof setup==='object'&&!Array.isArray(setup)&&Object.keys(setup).length===2&&
    typeof setup.discover==='boolean'&&Array.isArray(setup.names)&&setup.names.length===count&&setup.names.every(name),
    '请逐台填写设备名称，可留空，最长 64 个字符，不得包含换行或凭据');
  check(!setup.discover||expected===undefined,'选择先发现再开通时请省略预设接单配置');
  return {discover:setup.discover,names:setup.names};
}

export function normalizeExpected(value){
  if(value===undefined)return null;
  const unique=list=>Array.isArray(list) && list.length<=256 && list.every(k=>validId(k)&&!['constructor','prototype'].includes(k.toLowerCase())) &&
    new Set(list).size===list.length;
  check(value && typeof value==='object' && Object.keys(value).length===3 &&
    unique(value.agents) && value.agents.length && unique(value.tags) &&
    Number.isInteger(value.slots) && value.slots>=1 && value.slots<=64,
    '请确认本机智能体、标签及并发数，列表不能重复');
  return {agents:value.agents,tags:value.tags,slots:value.slots};
}

const diff=(left,right)=>{
  const present=new Set(right);
  return left.filter(item=>!present.has(item));
};

// Use the Worker's reported roster, tags and hardware-side concurrency cap.
// Scheduling policy can reduce effective capacity without changing local settings.
function connected(node,expected){
  if(!node?.lastSeen)return {state:'claimed'};
  const {lastSeen,localSlots,reportedAgents:agents,tags}=node;
  const missingAgents=expected?diff(expected.agents,agents):[];
  const extraAgents=expected?diff(agents,expected.agents):[];
  const missingTags=expected?diff(expected.tags,tags):[];
  const extraTags=expected?diff(tags,expected.tags):[];
  const restricted=diff(agents,node.agents);
  const mismatch=!!(expected && (missingAgents.length||extraAgents.length||missingTags.length||
    extraTags.length||expected.slots!==localSlots));
  const reason=!node.online?'offline':node.setupPending?'setup':node.maintenance?'maintenance':node.paused?'paused':
    !node.machine?'inventory':!node.machine.gateway?'gateway':node.delivery?.blocked?'delivery':
    restricted.length?'policy':!node.ready?'unready':null;
  const state=!node.online?'offline':reason||mismatch?'review':'ready';
  return {state,lastSeen,reason,mismatch,localSlots,effectiveSlots:node.slots,missingAgents,
    extraAgents,missingTags,extraTags,restricted};
}

export class EnrollmentHistory {
  constructor(pool){
    this.pool=pool;
    pool.db.exec(`CREATE TABLE IF NOT EXISTS enrollment_batches (
      seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, actor TEXT NOT NULL,
      createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, expected TEXT
    );
    CREATE TABLE IF NOT EXISTS enrollment_members (
      batch TEXT NOT NULL REFERENCES enrollment_batches(id), node TEXT NOT NULL COLLATE NOCASE,
      inviteId TEXT NOT NULL, pos INTEGER NOT NULL, PRIMARY KEY(batch,node)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS enrollment_node ON enrollment_members(node,batch);
    CREATE TABLE IF NOT EXISTS enrollment_expectations (
      inviteId TEXT PRIMARY KEY, revision INTEGER NOT NULL, actor TEXT NOT NULL,
      at INTEGER NOT NULL, expected TEXT
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS enrollment_setup (
      inviteId TEXT PRIMARY KEY, name TEXT NOT NULL, discover INTEGER NOT NULL, commissionedAt INTEGER
    ) WITHOUT ROWID;`);
    pool.enrollment=this;
    // Replacements and withdrawals must not carry names or pending decisions
    // over to a different device with the same ID.
    const pending=`SELECT d.id FROM devices d JOIN enrollment_setup s ON s.inviteId=d.inviteId
      WHERE d.secret IS NOT NULL AND s.discover=1 AND s.commissionedAt IS NULL`;
    this.pending=pool.sql(pending);
    this.awaiting=pool.sql(pending+' AND d.id=? COLLATE BINARY');
    this.add=pool.sql('INSERT INTO enrollment_members(batch,node,inviteId,pos) VALUES(?,?,?,?)');
  }
  pendingNodes(){
    return new Set(this.pending.all().map(r=>r.id));
  }
  pendingNode(id){
    return !!this.awaiting.get(id);
  }
  seedName(id){
    // Never replace pre-existing settings, even on a restored device.
    this.pool.sql(`INSERT INTO inventory(node,name)
      SELECT d.id,s.name FROM devices d JOIN enrollment_setup s ON s.inviteId=d.inviteId
      WHERE d.id=? COLLATE BINARY AND d.secret IS NOT NULL
      ON CONFLICT(node) DO NOTHING`).run(id);
  }
  record(invitations,expected,actor,now,setup){
    const id=randomUUID();
    this.pool.sql(`INSERT INTO enrollment_batches(id,actor,createdAt,expiresAt,expected)
      VALUES(?,?,?,?,?)`).run(id,actor,now,invitations[0].expiresAt,expected?JSON.stringify(normalizeExpected(expected)):null);
    // Keep only public generation references. A replacement must not appear as
    // a registration or heartbeat for the older batch, even if the ID matches.
    const config=normalizeSetup(setup,invitations.length,expected);
    invitations.forEach((item,i)=>{
      this.add.run(id,item.id,item.inviteId,i);
      if(config)this.pool.sql('INSERT INTO enrollment_setup(inviteId,name,discover) VALUES(?,?,?)')
        .run(item.inviteId,config.names[i],+config.discover);
    });
    return id;
  }
  // Only the redeemed generation belongs to the live node. An ID may have been
  // re-issued since a previous batch, including after recovery.
  current(node){
    const row=this.pool.sql(`SELECT d.id,d.inviteId generation,b.seq,b.createdAt,b.actor,b.expected,s.discover
      FROM devices d JOIN enrollment_members m ON m.node=d.id AND m.inviteId=d.inviteId
      JOIN enrollment_batches b ON m.batch=b.id LEFT JOIN enrollment_setup s ON s.inviteId=m.inviteId
      WHERE d.id=? COLLATE BINARY AND d.secret IS NOT NULL`).get(node);
    check(row,'当前设备没有可核对的签发记录',404);
    const adjustment=this.pool.sql('SELECT revision,actor,at,expected FROM enrollment_expectations WHERE inviteId=?').get(row.generation);
    const {discover,...data}=row;
    if(adjustment)data.adjustment={...adjustment,expected:adjustment.expected?normalizeExpected(JSON.parse(adjustment.expected)):null};
    return {...data,...(discover?{discover:true}:{}),expected:row.expected?normalizeExpected(JSON.parse(row.expected)):null};
  }
  revisions(){
    return Object.fromEntries(this.pool.sql(`SELECT d.id,x.revision FROM devices d
      JOIN enrollment_expectations x ON x.inviteId=d.inviteId WHERE d.secret IS NOT NULL`).all().map(r=>[r.id,r.revision]));
  }
  // Match the redeemed registration and the exact report the administrator saw.
  // A heartbeat is allowed to reorder labels. Never copy effective dispatch policy.
  adjust(id,body,user){
    const p=this.pool,keys=['agents','tags','slots'];
    check(!p.demo&&user?.role==='admin','仅管理员可更新接入预期',403);
    check(validId(id)&&body&&typeof body==='object'&&Object.keys(body).length===5&&
      validId(body.generation)&&Number.isSafeInteger(body.revision)&&body.revision>=0&&
      Array.isArray(body.fields)&&new Set(body.fields).size===body.fields.length&&body.fields.every(k=>keys.includes(k))&&
      (body.action==='accept'&&body.fields.length||body.action==='reset'&&!body.fields.length)&&body.reported,
      '请核对登记、预期版本和需要更新的项目');
    const {generation,revision,fields,action}=body,report=normalizeExpected(body.reported);
    const same=(a,b,k)=>k==='slots'?a.slots===b.slots:a[k].length===b[k].length&&!diff(a[k],b[k]).length;
    return p.transaction(()=>{
      const now=p.clock(),record=this.current(id);
      check(record.generation===generation&&(record.adjustment?.revision??0)===revision,
        '登记或预期已变化，请刷新后重新核对',409);
      const row=p.sql('SELECT agents,tags,slots,lastSeen,mock FROM nodes WHERE id=? COLLATE BINARY').get(id);
      check(row&&!row.mock&&p.enabled.has(id)&&!this.pendingNode(id)&&row.lastSeen>0&&row.lastSeen<=now&&now-row.lastSeen<=onlineMs,
        '请等设备完成接入并恢复在线后再核对',409);
      const live=normalizeExpected({agents:JSON.parse(row.agents),tags:JSON.parse(row.tags),slots:row.slots});
      check(keys.every(k=>same(live,report,k)),'设备上报已变化，请刷新后重新核对',409);
      const prior=record.adjustment?.expected??record.expected;
      let next=null;
      if(action==='accept'){
        check(prior?fields.every(k=>!same(prior,live,k)):fields.length===keys.length,
          '请仅勾选存在差异的项目，首次设置需确认全部三项',409);
        next=normalizeExpected({...prior,...Object.fromEntries(fields.map(k=>[k,live[k]]))});
      }else check(record.adjustment?.expected,'当前已使用签发时的预期',409);
      // Keep the revision on reset, so stale editors cannot replay revision zero.
      p.sql(`INSERT INTO enrollment_expectations(inviteId,revision,actor,at,expected) VALUES(?,?,?,?,?)
        ON CONFLICT(inviteId) DO UPDATE SET revision=excluded.revision,actor=excluded.actor,at=excluded.at,expected=excluded.expected`)
        .run(generation,revision+1,user.id,now,next?JSON.stringify(next):null);
      return {ok:true,revision:revision+1};
    });
  }
  list(params){
    for(const name of params.keys())check(['page','node'].includes(name)&&params.getAll(name).length===1,'请核对批次查询条件');
    const node=params.get('node'),page=params.get('page')??'1';
    check(/^[1-9]\d{0,7}$/.test(page) && (node===null||validId(node)),'请填写正确的页码和节点 ID');
    const where=node?'WHERE b.id IN (SELECT batch FROM enrollment_members WHERE node=?)':'';
    const values=node?[node]:[];
    const total=this.pool.sql(`SELECT count(*) n FROM enrollment_batches b `+where).get(...values).n;
    const items=this.pool.sql(`SELECT b.seq,b.id,b.actor,b.createdAt,b.expiresAt,
      (SELECT count(*) FROM enrollment_members m WHERE m.batch=b.id) count,
      (SELECT node FROM enrollment_members m WHERE m.batch=b.id ORDER BY pos LIMIT 1) firstNode
      FROM enrollment_batches b `+where+' ORDER BY b.seq DESC LIMIT 20 OFFSET ?').all(...values,(page-1)*20);
    return {page:Number(page),total,items};
  }
  get(id,snapshot){
    const p=this.pool;
    const batch=p.sql('SELECT * FROM enrollment_batches WHERE id=?').get(id);
    check(batch,'接入批次不存在',404);
    const expected=batch.expected?JSON.parse(batch.expected):null;
    const members=p.sql(`SELECT m.node id,s.name,x.expected adjusted,x.revision, d.invite IS NOT NULL pending, d.secret IS NOT NULL claimed
      FROM enrollment_members m LEFT JOIN devices d ON d.id=m.node AND d.inviteId=m.inviteId
      LEFT JOIN enrollment_setup s ON s.inviteId=m.inviteId
      LEFT JOIN enrollment_expectations x ON x.inviteId=d.inviteId
      WHERE m.batch=? ORDER BY m.pos`).all(id);
    const now=snapshot?.now??p.clock();
    const nodes=members.some(m=>m.claimed)?new Map((snapshot?.nodes??p.nodes({now,readOnly:true})).map(n=>[n.id,n])):new Map();
    const counts={waiting:0,expired:0,claimed:0,offline:0,review:0,ready:0,inactive:0};
    const items=members.map(m=>{
      const target=m.adjusted?normalizeExpected(JSON.parse(m.adjusted)):expected;
      const status=m.pending?{state:batch.expiresAt>now?'waiting':'expired'}:
        m.claimed?connected(nodes.get(m.id),target):{state:'inactive'};
      counts[status.state]++;
      return {id:m.id,...(m.name===null?{}:{name:m.name}),...status,
        ...(m.revision?{expectationRevision:m.revision}:{}),...(m.adjusted?{adjustedSlots:target.slots}:{})};
    });
    return {...batch,expected,now,counts,items};
  }
}
