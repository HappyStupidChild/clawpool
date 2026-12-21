import {randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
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
    const {discover,...data}=row;
    return {...data,...(discover?{discover:true}:{}),expected:row.expected?normalizeExpected(JSON.parse(row.expected)):null};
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
    const members=p.sql(`SELECT m.node id,s.name, d.invite IS NOT NULL pending, d.secret IS NOT NULL claimed
      FROM enrollment_members m LEFT JOIN devices d ON d.id=m.node AND d.inviteId=m.inviteId
      LEFT JOIN enrollment_setup s ON s.inviteId=m.inviteId
      WHERE m.batch=? ORDER BY m.pos`).all(id);
    const now=snapshot?.now??p.clock();
    const nodes=members.some(m=>m.claimed)?new Map((snapshot?.nodes??p.nodes({now,readOnly:true})).map(n=>[n.id,n])):new Map();
    const counts={waiting:0,expired:0,claimed:0,offline:0,review:0,ready:0,inactive:0};
    const items=members.map(m=>{
      const status=m.pending?{state:batch.expiresAt>now?'waiting':'expired'}:
        m.claimed?connected(nodes.get(m.id),expected):{state:'inactive'};
      counts[status.state]++;
      return {id:m.id,...(m.name===null?{}:{name:m.name}),...status};
    });
    return {...batch,expected,now,counts,items};
  }
}
