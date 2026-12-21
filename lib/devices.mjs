import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { check, validId, onlineMs } from './pool.mjs';
import {EnrollmentHistory,normalizeExpected,normalizeSetup} from './enrollment-history.mjs';

const digest = s => createHash('sha256').update(s).digest();
const reserved = new Set(['server','constructor','prototype','__proto__']);
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));

export class Devices {
  constructor(pool, configured) {
    this.pool = pool;
    this.static = new Set(Object.keys(configured).map(id=>id.toLowerCase()));
    pool.db.exec(`CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY COLLATE NOCASE, secret BLOB, invite BLOB, expiresAt INTEGER
    )`);
    // A single-use registration reference protects a stale admin panel when
    // a code has been redeemed but its first heartbeat never reached us.
    if (!pool.sql("SELECT 1 FROM pragma_table_info('devices') WHERE name='registrationId'").get()) {
      pool.transaction(()=>{
        pool.db.exec('ALTER TABLE devices ADD COLUMN registrationId TEXT');
        pool.db.exec(`UPDATE devices SET registrationId=lower(hex(randomblob(16)))
          WHERE secret IS NOT NULL AND NOT EXISTS(SELECT 1 FROM nodes WHERE nodes.id=devices.id)`);
      });
    }
    // This public reference is independent of the code. Two generations can
    // have the same expiration timestamp, even across controller restarts.
    if (!pool.sql("SELECT 1 FROM pragma_table_info('devices') WHERE name='inviteId'").get()) {
      pool.transaction(()=>{
        pool.db.exec('ALTER TABLE devices ADD COLUMN inviteId TEXT');
        pool.db.exec('UPDATE devices SET inviteId=lower(hex(randomblob(16))) WHERE invite IS NOT NULL');
      });
    }
    this.history=new EnrollmentHistory(pool);
    this.current=pool.sql(`SELECT id, inviteId,expiresAt,secret IS NOT NULL registered,invite IS NOT NULL pending
      FROM devices WHERE id=?`);
    this.retired=pool.sql('SELECT 1 FROM retired WHERE id=?');
    // An old static assignment can outlive WORKER_TOKENS. Never suggest
    // another Mac can claim that ID while the prior binding still exists.
    // Recovery clears the fingerprint and pauses nodes at lastSeen=0.
    pool.db.exec(`CREATE INDEX IF NOT EXISTS node_case_id ON nodes(id COLLATE NOCASE);
      CREATE INDEX IF NOT EXISTS inventory_case_id ON inventory(node COLLATE NOCASE)`);
    this.bound=pool.sql(`SELECT 1 FROM inventory WHERE node=:id COLLATE NOCASE
        AND (node<>:id COLLATE BINARY OR fingerprint IS NOT NULL)
      UNION ALL SELECT 1 FROM nodes WHERE id=:id COLLATE NOCASE
        AND (id<>:id COLLATE BINARY OR lastSeen<>0 OR paused<>1) LIMIT 1`);
    this.save=pool.sql('INSERT OR REPLACE INTO devices(id,invite,expiresAt,inviteId) VALUES(?,?,?,?)');
    for (const {id} of pool.sql('SELECT id FROM devices WHERE secret IS NOT NULL').all()) {
      check(!this.static.has(id.toLowerCase()),'静态 ID 和已注册的节点重复，请移除重复配置');
      pool.enabled.add(id);
    }
    // Static assignments supersede outstanding invitations, even if a later
    // deployment removes that static ID before the old code would have expired.
    if(this.static.size)pool.transaction(()=>{
      const retire=pool.sql(`UPDATE devices SET invite=NULL,inviteId=NULL,expiresAt=NULL
        WHERE id=? AND invite IS NOT NULL AND secret IS NULL RETURNING id`);
      for(const id of this.static){
        const row=retire.get(id);
        if(row)pool.event('静态配置撤销接入码',row.id);
      }
    });
  }
  preview(ids,expected,now=this.pool.clock(),setup) {
    check(Array.isArray(ids) && ids.length>0 && ids.length<=100 &&
      ids.every(id=>validId(id) && !reserved.has(id.toLowerCase())) &&
      new Set(ids.map(id=>id.toLowerCase())).size === ids.length,'每批填写 1 到 100 个唯一节点 ID，请检查命名');
    const generations=[];
    const items=ids.map(id=>{
      const row=this.current.get(id);
      generations.push(row?.inviteId??null);
      if(this.retired.get(id))return {id,state:'retired'};
      if(this.static.has(id.toLowerCase()))return {id,state:'static'};
      if(row?.registered)return {id,state:'registered'};
      if(this.bound.get({':id':id}))return {id,state:'bound'};
      if(!row?.pending)return {id,state:'new'};
      return {id,state:row.expiresAt>now?'active':'expired',expiresAt:row.expiresAt};
    });
    // Only the selected IDs affect the preview. A different team can issue
    // unrelated invitations without invalidating an open confirmation.
    const fields=[items,generations,normalizeExpected(expected)];
    if(setup!==undefined)fields.push(normalizeSetup(setup,ids.length,expected));
    const revision=digest(JSON.stringify(fields)).toString('hex');
    return {revision,items};
  }
  issue(ids,options={},actor='admin') {
    const p=this.pool;
    const guarded=Object.keys(options).length>0;
    if(guarded)check(Object.keys(options).every(k=>['confirm','revision','replace','expected','setup'].includes(k)) &&
      options.confirm===true && typeof options.replace==='boolean' &&
      typeof options.revision==='string' && /^[a-f0-9]{64}$/.test(options.revision),'请重新预览节点列表并确认签发');
    return p.transaction(()=>{
      const now=p.clock();
      const {items,revision}=this.preview(ids,options.expected,now,options.setup);
      if(guarded){
        check(options.revision===revision,'接入状态已变化，请重新预览后再确认',409);
        check(options.replace===items.some(row=>row.state==='active'),'请核对要替换的有效接入码',409);
      }
      for(const {id,state} of items){
        check(state!=='bound',id+' 仍有关联设备，请为新 Mac 使用其他节点 ID',409);
        check(state!=='retired','已退役的设备 ID 不能重新使用，请换新 ID',409);
        check(state!=='static'&&state!=='registered',id+' 已经注册，不能重复接入',409);
      }
      const expiresAt=now+30*60_000;
      const invitations=items.map(({id})=>{
        const code=randomBytes(24).toString('base64url'),inviteId=randomUUID();
        this.save.run(id,digest(code),expiresAt,inviteId);
        p.event('签发接入码',id);
        return {id,code,expiresAt,inviteId};
      });
      const batchId=this.history.record(invitations,options.expected,actor,now,options.setup);
      return {batchId,invitations};
    });
  }
  commission(id,body,user){
    const p=this.pool;
    check(!p.demo&&user?.role==='admin','仅管理员可确认开通设备',403);
    check(validId(id)&&exact(body,['generation','agents','limit'])&&validId(body.generation)&&
      Array.isArray(body.agents)&&body.agents.length>=1&&body.agents.length<=256&&
      body.agents.every(validId)&&new Set(body.agents).size===body.agents.length&&
      Number.isInteger(body.limit)&&body.limit>=1&&body.limit<=64,
      '请核对登记代次、1 至 256 个不重复的智能体及 1 至 64 的并发上限');
    const {generation,agents,limit}=body;
    return p.transaction(()=>{
      const now=p.clock();
      const row=p.sql(`SELECT n.lastSeen,i.machine FROM devices d
        JOIN enrollment_setup s ON s.inviteId=d.inviteId
        LEFT JOIN nodes n ON n.id=d.id LEFT JOIN inventory i ON i.node=d.id
        WHERE d.id=? COLLATE BINARY AND d.secret IS NOT NULL AND d.inviteId=?
        AND s.discover=1 AND s.commissionedAt IS NULL`).get(id,generation);
      check(row,'登记信息已变化或设备已开通，请刷新设备详情',409);
      const machine=row.machine&&JSON.parse(row.machine);
      check(p.enabled.has(id)&&row.lastSeen>0&&row.lastSeen<=now&&now-row.lastSeen<=onlineMs&&
        machine?.checkedAt>0&&Math.abs(now-machine.checkedAt)<90_000&&!machine.inventoryOverflow,
        '设备离线或本机清单已过期，请等待新心跳后再确认',409);
      const known=new Set(machine.agents.map(a=>a.id));
      check(known.size===machine.agents.length&&agents.every(a=>known.has(a)),
        '当前设备的智能体清单已变化，请刷新后重新选择',409);
      p.sql('UPDATE enrollment_setup SET commissionedAt=? WHERE inviteId=?').run(now,generation);
      // Preserve other settings and any manual pause. Actual grants still
      // come from the Worker, even when the target goes beyond its limits.
      p.sql('UPDATE inventory SET allowed=? WHERE node=?').run(JSON.stringify(agents),id);
      p.capacity(id,limit,undefined,true);
      p.event('确认开通设备',id+' · '+agents.length+' 个智能体');
      return {ok:true};
    });
  }
  enroll({id,code}) {
    const p=this.pool;
    check(validId(id) && typeof code==='string' && /^[a-zA-Z0-9_-]{32}$/.test(code),'接入码或 ID 无效',401);
    const token=randomBytes(32).toString('base64url');
    p.transaction(()=>{
      const found=p.sql(`UPDATE devices SET secret=?,invite=NULL,expiresAt=NULL,registrationId=?
        WHERE id=? COLLATE BINARY AND expiresAt>? AND invite=? AND secret IS NULL`)
        .run(digest(token),randomUUID(),id,p.clock(),digest(code));
      check(found.changes && !this.static.has(id.toLowerCase()),'接入码错误、已使用或已到期',401);
      p.sql('UPDATE nodes SET lastSeen=0 WHERE id=?').run(id);
      p.event('设备注册',id);
      p.access?.audit({id:'device:'+id},'enroll',id);
    });
    p.enabled.add(id);
    return {token};
  }
  authenticated(id,header) {
    if (!this.pool.enabled.has(id) || !/^Bearer [a-zA-Z0-9_-]{43}$/.test(header||'')) return false;
    const record=this.pool.sql('SELECT secret FROM devices WHERE id=? COLLATE BINARY').get(id);
    return !!record?.secret && timingSafeEqual(record.secret,digest(header.slice(7)));
  }
  generations(){
    return Object.fromEntries(this.pool.sql(`SELECT id,inviteId FROM devices
      WHERE inviteId IS NOT NULL AND secret IS NOT NULL`).all().map(row=>[row.id,row.inviteId]));
  }
  pending(){
    return this.pool.sql(`SELECT d.id,d.expiresAt,d.secret IS NOT NULL AS claimed,d.registrationId,d.inviteId
      FROM devices d LEFT JOIN nodes n ON n.id=d.id LEFT JOIN inventory i ON i.node=d.id
      WHERE (d.secret IS NOT NULL AND d.registrationId IS NOT NULL AND
        (n.id IS NULL OR (n.lastSeen=0 AND n.paused=1 AND i.fingerprint IS NULL)))
      OR d.invite IS NOT NULL ORDER BY d.id`).all().map(({id,expiresAt,claimed,registrationId,inviteId})=>({
        id,expiresAt,claimed:!!claimed,...(claimed?{registrationId}:{inviteId})
      }));
  }
  clearExpired(body,user) {
    const p=this.pool;
    check(!p.demo&&user?.role==='admin'&&p.access.identity(user.id)?.role==='admin',
      '仅管理员可清理过期接入码',403);
    check(exact(body,['confirm','items'])&&body.confirm===true&&Array.isArray(body.items)&&
      body.items.length>0&&body.items.length<=100,'请确认清理 1 到 100 个过期接入码');
    const seen=new Set();
    for(const item of body.items){
      check(exact(item,['id','inviteId','expiresAt'])&&validId(item.id)&&!reserved.has(item.id.toLowerCase())&&
        validId(item.inviteId)&&Number.isSafeInteger(item.expiresAt)&&item.expiresAt>0&&
        item.expiresAt<=8640000000000000&&!seen.has(item.id.toLowerCase()),'请核对节点 ID、签发记录及到期时间，设备不能重复');
      seen.add(item.id.toLowerCase());
    }
    return p.transaction(()=>{
      const now=p.clock();
      const conflict='接入码尚未过期或登记状态已变化，请刷新后重新选择';
      // Check every selected generation before writing. An unrelated batch
      // may change, and a replacement can have the very same expiry time.
      const where=`FROM devices WHERE id=? COLLATE BINARY AND inviteId=? AND expiresAt=? AND expiresAt<=?
        AND invite IS NOT NULL AND secret IS NULL AND registrationId IS NULL`;
      const match=p.sql('SELECT 1 '+where),remove=p.sql('DELETE '+where);
      for(const {id,inviteId,expiresAt} of body.items){
        check(!this.static.has(id.toLowerCase())&&!p.enabled?.has(id)&&
          match.get(id,inviteId,expiresAt,now),conflict,409);
      }
      const cleared=[];
      for(const {id,inviteId,expiresAt} of body.items){
        check(remove.run(id,inviteId,expiresAt,now).changes===1,conflict,409);
        p.event('清理过期接入码',id);
        p.access.audit(user,'invitations/clear-expired',id);
        cleared.push(id);
      }
      return {cleared};
    });
  }
  withdraw(id,{registrationId,confirm},user) {
    check(user?.role==='admin','仅管理员可撤销登记',403);
    check(validId(id) && validId(registrationId) && confirm===id,'请核对登记信息并输入节点 ID');
    check(!this.static.has(id.toLowerCase()),'静态节点需在本机调整配置',409);
    const p=this.pool;
    p.transaction(()=>{
      const removed=p.sql(`DELETE FROM devices WHERE id=? COLLATE BINARY AND registrationId=?
        AND secret IS NOT NULL AND invite IS NULL
        AND NOT EXISTS (SELECT 1 FROM nodes WHERE nodes.id=devices.id AND (lastSeen<>0 OR paused<>1))
        AND NOT EXISTS (SELECT 1 FROM inventory WHERE inventory.node=devices.id AND fingerprint IS NOT NULL)`).run(id,registrationId);
      check(removed.changes,'节点已上线或登记记录有变化，请刷新后重新核对',409);
      p.schedules?.reconcileDevices(id);
      p.event('撤销未上线登记',id);
      p.access.audit(user,'nodes/'+id+'/withdraw',id);
    });
    p.enabled.delete(id);
    return {ok:true};
  }
  revoke(id,options={}) {
    check(!this.static.has(id.toLowerCase()),'静态节点需要在 WORKER_TOKENS 中移除',409);
    const p=this.pool;
    if(Object.keys(options).length){
      const {inviteId}=options;
      check(options.invitationOnly===true && Number.isSafeInteger(options.expiresAt) &&
        (inviteId===undefined || validId(inviteId)) &&
        Object.keys(options).every(k=>['invitationOnly','expiresAt','inviteId'].includes(k)),'接入码撤销参数错误');
      const result=p.sql(`DELETE FROM devices WHERE id=? COLLATE BINARY AND invite IS NOT NULL
        AND secret IS NULL AND expiresAt=? AND (? IS NULL OR inviteId=?)`)
        .run(id,options.expiresAt,inviteId??null,inviteId??null);
      check(result.changes,'接入码已失效、重新签发或已登记，请刷新核对',409);
      p.event('撤销接入码',id);
      return {ok:true};
    }
    p.transaction(()=>{
      check(!p.sql("SELECT id FROM jobs WHERE node=? AND status='running'").get(id),'请先暂停节点并等待当前任务结束',409);
      check(p.sql('DELETE FROM devices WHERE id=? COLLATE BINARY').run(id).changes,'未找到该动态节点或接入码',404);
      p.schedules?.reconcileDevices(id);
      p.fleet?.remove(id);
      p.sql('DELETE FROM nodes WHERE id=?').run(id);
      p.sql('DELETE FROM limits WHERE id=?').run(id);
      p.event('注销设备',id);
    });
    p.enabled.delete(id);
    return {ok:true};
  }
}
