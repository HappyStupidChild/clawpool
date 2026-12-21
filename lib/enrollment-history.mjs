import {randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';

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
  const reason=!node.online?'offline':node.maintenance?'maintenance':node.paused?'paused':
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
    CREATE INDEX IF NOT EXISTS enrollment_node ON enrollment_members(node,batch);`);
    this.add=pool.sql('INSERT INTO enrollment_members(batch,node,inviteId,pos) VALUES(?,?,?,?)');
  }
  record(invitations,expected,actor,now){
    const id=randomUUID();
    this.pool.sql(`INSERT INTO enrollment_batches(id,actor,createdAt,expiresAt,expected)
      VALUES(?,?,?,?,?)`).run(id,actor,now,invitations[0].expiresAt,expected?JSON.stringify(normalizeExpected(expected)):null);
    // Keep only public generation references. A replacement must not appear as
    // a registration or heartbeat for the older batch, even if the ID matches.
    invitations.forEach((item,i)=>this.add.run(id,item.id,item.inviteId,i));
    return id;
  }
  // Only the redeemed generation belongs to the live node. An ID may have been
  // re-issued since a previous batch, including after recovery.
  current(node){
    const row=this.pool.sql(`SELECT d.id,d.inviteId generation,b.seq,b.createdAt,b.actor,b.expected
      FROM devices d JOIN enrollment_members m ON m.node=d.id AND m.inviteId=d.inviteId
      JOIN enrollment_batches b ON m.batch=b.id
      WHERE d.id=? COLLATE BINARY AND d.secret IS NOT NULL`).get(node);
    check(row,'当前设备没有可核对的签发记录',404);
    return {...row,expected:row.expected?normalizeExpected(JSON.parse(row.expected)):null};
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
    const members=p.sql(`SELECT m.node id, d.invite IS NOT NULL pending, d.secret IS NOT NULL claimed
      FROM enrollment_members m LEFT JOIN devices d ON d.id=m.node AND d.inviteId=m.inviteId
      WHERE m.batch=? ORDER BY m.pos`).all(id);
    const now=snapshot?.now??p.clock();
    const nodes=members.some(m=>m.claimed)?new Map((snapshot?.nodes??p.nodes({now,readOnly:true})).map(n=>[n.id,n])):new Map();
    const counts={waiting:0,expired:0,claimed:0,offline:0,review:0,ready:0,inactive:0};
    const items=members.map(m=>{
      const status=m.pending?{state:batch.expiresAt>now?'waiting':'expired'}:
        m.claimed?connected(nodes.get(m.id),expected):{state:'inactive'};
      counts[status.state]++;
      return {id:m.id,...status};
    });
    return {...batch,expected,now,counts,items};
  }
}
