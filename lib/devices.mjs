import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { check, validId } from './pool.mjs';

const digest = s => createHash('sha256').update(s).digest();
const reserved = new Set(['server','constructor','prototype','__proto__']);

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
    for (const {id} of pool.sql('SELECT id FROM devices WHERE secret IS NOT NULL').all()) {
      check(!this.static.has(id.toLowerCase()),'静态 ID 和已注册的节点重复，请移除重复配置');
      pool.enabled.add(id);
    }
  }
  issue(ids) {
    check(Array.isArray(ids) && ids.length>0 && ids.length<=100 &&
      ids.every(id=>validId(id) && !reserved.has(id.toLowerCase())) &&
      new Set(ids.map(id=>id.toLowerCase())).size === ids.length,'每批填写 1 到 100 个唯一节点 ID，请检查命名');
    const p = this.pool;
    const expiresAt = p.clock()+30*60_000;
    const invitations = p.transaction(()=>ids.map(id=>{
      check(!p.sql('SELECT id FROM retired WHERE id=?').get(id),'已退役的设备 ID 不能重新使用，请换新 ID',409);
      check(!this.static.has(id.toLowerCase()) &&
        !p.sql('SELECT id FROM devices WHERE id=? AND secret IS NOT NULL').get(id),
        id + ' 已经注册，不能重复接入',409);
      const code = randomBytes(24).toString('base64url');
      p.sql('INSERT OR REPLACE INTO devices(id,invite,expiresAt) VALUES(?,?,?)').run(id,digest(code),expiresAt);
      p.event('签发接入码',id);
      return {id,code,expiresAt};
    }));
    return {invitations};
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
  pending(){
    return this.pool.sql(`SELECT d.id,d.expiresAt,d.secret IS NOT NULL AS claimed,d.registrationId
      FROM devices d LEFT JOIN nodes n ON n.id=d.id WHERE (d.secret IS NOT NULL AND n.id IS NULL)
      OR d.invite IS NOT NULL ORDER BY d.id`).all().map(({id,expiresAt,claimed,registrationId})=>({
        id,expiresAt,claimed:!!claimed,...(claimed?{registrationId}:{})
      }));
  }
  withdraw(id,{registrationId,confirm},user) {
    check(user?.role==='admin','仅管理员可撤销登记',403);
    check(validId(id) && validId(registrationId) && confirm===id,'请核对登记信息并输入节点 ID');
    check(!this.static.has(id.toLowerCase()),'静态节点需在本机调整配置',409);
    const p=this.pool;
    p.transaction(()=>{
      const removed=p.sql(`DELETE FROM devices WHERE id=? COLLATE BINARY AND registrationId=?
        AND secret IS NOT NULL AND invite IS NULL
        AND NOT EXISTS (SELECT 1 FROM nodes WHERE nodes.id=devices.id)
        AND NOT EXISTS (SELECT 1 FROM inventory WHERE inventory.node=devices.id)`).run(id,registrationId);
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
      check(options.invitationOnly===true && Number.isSafeInteger(options.expiresAt),'接入码撤销参数错误');
      const result=p.sql('DELETE FROM devices WHERE id=? COLLATE BINARY AND invite IS NOT NULL AND secret IS NULL AND expiresAt=?')
        .run(id,options.expiresAt);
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
