// One private upload per (account, transfer). Committed versions refer to the
// same immutable blocks on copy/revert. No filesystem paths or open handles
// survive a request, so both backup and HA publish the bytes with the state.
import {createHash,randomUUID} from 'node:crypto';
import {setImmediate as yieldTurn} from 'node:timers/promises';
import {check,validId} from './pool.mjs';
import {diskCapacity,documentUsage} from './resource-policy.mjs';
import {localReport} from './local-status.mjs';
import {transferFile} from './worker-share.mjs';
import {chunkBytes as block} from './transfer-policy.mjs';

const ttl=86400000,margin=16*1024*1024;
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const digest=data=>createHash('sha256').update(data).digest('hex');
const mismatch='传输会话与当前账号、目录或文件不符，请重新选择';
const missing='传输已取消或已过期，请重新开始';
const damaged='存储分块缺失或校验失败，请核对源文件和备份';
const full='账户资料配额或调度端磁盘可用空间不足，请清理历史版本、回收站或未完成的传输';
const checkOffset=({size,offset})=>{
  check(Number.isSafeInteger(offset)&&offset>=0&&offset<size&&offset%block===0,'分块偏移量无效');
  return Math.min(block,size-offset);
};
function decode(d,length){
  check(hex(d.sha256)&&typeof d.data==='string'&&d.data.length===4*Math.ceil(length/3),'分块长度或摘要无效');
  const bytes=Buffer.from(d.data,'base64');
  check(bytes.length===length&&bytes.toString('base64')===d.data&&digest(bytes)===d.sha256,'分块校验失败，请重传',409);
  return bytes;
}

export class DriveChunks{
  #verifying=new Map();
  #lastSweep=0;
  constructor(drive,inlineLimit){
    this.drive=drive;
    this.p=drive.p;
    this.inlineLimit=inlineLimit;
    this.p.db.exec(`CREATE TABLE IF NOT EXISTS drive_uploads(
        actor TEXT, transfer TEXT, spec TEXT NOT NULL, blob TEXT NOT NULL UNIQUE,
        size INTEGER NOT NULL,written INTEGER NOT NULL,expires INTEGER NOT NULL,PRIMARY KEY(actor,transfer));
      CREATE INDEX IF NOT EXISTS drive_upload_expiry ON drive_uploads(expires);
      CREATE TABLE IF NOT EXISTS drive_chunks(
        blob TEXT, offset INTEGER, sha256 TEXT NOT NULL, content BLOB NOT NULL, PRIMARY KEY(blob,offset));
      CREATE TABLE IF NOT EXISTS drive_chunk_refs(
        version TEXT PRIMARY KEY REFERENCES drive_versions(id) ON DELETE CASCADE,blob TEXT NOT NULL,sha256 TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS drive_ref_blob ON drive_chunk_refs(blob);
      CREATE TABLE IF NOT EXISTS drive_chunk_gc(blob TEXT PRIMARY KEY);
      CREATE TRIGGER IF NOT EXISTS drive_last_chunk_ref AFTER DELETE ON drive_chunk_refs
      WHEN NOT EXISTS(SELECT 1 FROM drive_chunk_refs WHERE blob=OLD.blob)
      BEGIN INSERT OR IGNORE INTO drive_chunk_gc VALUES(OLD.blob); END;`);
  }
  ref(id){
    const r=this.p.sql('SELECT blob,sha256 FROM drive_chunk_refs WHERE version=?').get(id);
    check(r,damaged,409);
    return r;
  }
  content(v){
    if(v.chunked)return {...this.ref(v.id),size:v.size};
    return this.p.sql('SELECT content FROM drive_versions WHERE id=?').get(v.id).content;
  }
  attach(id,{blob,sha256}){
    this.p.sql('INSERT INTO drive_chunk_refs VALUES(?,?,?)').run(id,blob,sha256);
  }
  // Bound WAL growth and event-loop pauses, including when a multi-GiB
  // version is purged. Deletion is restartable and never touches live blobs.
  collect(){
    const p=this.p;
    const dead=p.sql('SELECT blob FROM drive_chunk_gc LIMIT 8').all();
    let budget=4;
    for(const {blob} of dead){
      budget-=p.sql('DELETE FROM drive_chunks WHERE rowid IN (SELECT rowid FROM drive_chunks WHERE blob=? LIMIT ?)').run(blob,budget).changes;
      if(!p.sql('SELECT 1 FROM drive_chunks WHERE blob=? LIMIT 1').get(blob))p.sql('DELETE FROM drive_chunk_gc WHERE blob=?').run(blob);
      if(!budget)break;
    }
    if(dead.length)this.#lastSweep=0;
    return dead.length>0;
  }
  sweep(force=false){
    const p=this.p,now=p.clock();
    if(!force&&this.#lastSweep&&now>=this.#lastSweep&&now-this.#lastSweep<1800000)return;
    this.#lastSweep=now;
    if(!p.sql('SELECT 1 FROM drive_uploads WHERE expires<=? LIMIT 1').get(now)&&!p.sql('SELECT 1 FROM drive_chunk_gc LIMIT 1').get())return;
    return p.transaction(()=>{
      p.sql('INSERT OR IGNORE INTO drive_chunk_gc SELECT blob FROM drive_uploads WHERE expires<=?').run(now);
      p.sql('DELETE FROM drive_uploads WHERE expires<=?').run(now);
      return this.collect();
    });
  }
  reserved(u){
    return this.p.sql('SELECT coalesce(sum(size),0) n FROM drive_uploads WHERE actor=? AND expires>?').get(u.id,this.p.clock()).n;
  }
  // Reserve unfinished bytes globally, and the entire future version per account.
  // SQLite can reuse freed pages even though the main file has not shrunk.
  space(u,session){
    const p=this.p,{used,limit}=documentUsage(p,u.id);
    const account=limit-used-this.reserved(u)+(session?.size||0);
    const disk=diskCapacity(p.db,0);
    if(!disk&&p.sql('PRAGMA database_list').all().some(r=>r.name==='main'&&r.file))return 0;
    const file=p.resourcePolicy?.statusFile;
    const host=disk&&file&&localReport(file,p.clock(),true);
    let bytes=Infinity;
    if(disk){
      bytes=disk.free;
      if(host&&!host.stale&&host.hostDisk)bytes=Math.min(bytes,host.hostDisk.free);
      if(bytes<=margin)return 0; // WAL writes still require real free space.
    }
    const {pages,spare}=p.sql(`SELECT page_size*page_count pages,page_size*freelist_count spare
      FROM pragma_page_size,pragma_page_count,pragma_freelist_count`).get();
    if(p.ha)bytes=Math.min(bytes,2**31-pages);
    const pending=p.sql('SELECT coalesce(sum(size-written),0) n FROM drive_uploads WHERE expires>?').get(p.clock()).n;
    const available=Math.floor((bytes-margin+spare)/1.02)-pending+(session?.size||0);
    return Math.max(0,Math.min(account,available));
  }
  target(u,d){
    this.drive.checkDestination(u,d);
    if(d.replace===undefined){
      this.drive.free(d.space,d.parent??'',d.name);
      return;
    }
    check(validId(d.replace?.id)&&Number.isSafeInteger(d.replace.revision),'请核对要更新的文件');
    const r=this.drive.item(u,d.replace.id);
    check(r.kind==='file'&&r.space===d.space&&r.parent===(d.parent??'')&&r.name===d.name&&r.revision===d.replace.revision,
      '目标文件已变化，请刷新并重新选择',409);
    check(r.canEdit,'只有文件所有者或空间编辑者可修改',403);
    return r;
  }
  part(blob,offset,length){
    const piece=this.p.sql('SELECT sha256,content FROM drive_chunks WHERE blob=? AND offset=?').get(blob,offset);
    check(piece&&piece.content.length===length&&piece.sha256===digest(piece.content),damaged,409);
    return piece;
  }
  source(u,d){
    const v=this.drive.readVersion(u,d,true);
    const renamed=d.expected===undefined&&v.name!==d.name&&this.drive.item(u,v.item);
    check(v.size===d.size&&((d.expected?.name??v.name)===d.name||renamed?.head===v.id&&renamed.name===d.name),
      '源文件名或大小已变化，请重新选择',409);
    return v;
  }
  // Reject invalid platform requests before joining the shared rate queue.
  // handle() checks all permissions and the upload again after waiting.
  preflight(u,d){
    check(hex(d.transfer)&&typeof d.name==='string','请核对传输编号和名称');
    if(d.op==='chunkRead')return this.source(u,d);
    const length=checkOffset(d);
    check(hex(d.sha256)&&typeof d.data==='string'&&d.data.length===4*Math.ceil(length/3),'分块长度或摘要无效');
    const r=this.p.sql('SELECT size,written,expires FROM drive_uploads WHERE actor=? AND transfer=?').get(u.id,d.transfer);
    check(r&&r.expires>this.p.clock()&&r.size===d.size&&r.written>=d.offset,missing,409);
    this.target(u,d);
  }
  read(u,d){
    const p=this.p,v=this.source(u,d);
    if(d.op==='chunkHash'){
      // Published blocks are immutable. Resume by reusing the digest verified
      // at commit; only inline versions (at most 5 MiB) need a fresh hash.
      const sha256=v.chunked?v.sha256:digest(this.content(v));
      check(hex(sha256),damaged,409);
      p.access.audit(u,'drive/read',v.id);
      return {sha256};
    }
    const length=checkOffset(d);
    const {content,sha256}=v.chunked?this.part(this.ref(v.id).blob,d.offset,length):
      p.sql('SELECT substr(content,?,?) content FROM drive_versions WHERE id=?').get(d.offset+1,length,v.id);
    check(content?.length===length,damaged,409);
    if(!d.offset)p.access.audit(u,'drive/read',v.id);
    return {data:Buffer.from(content).toString('base64'),sha256:sha256??digest(content)};
  }
  async verify({blob,size}){
    const hash=createHash('sha256'),small=size<=this.inlineLimit?Buffer.allocUnsafe(size):null;
    // Never leave a SQLite iterator, transaction or WAL read lock across await.
    for(let offset=0;offset<size;offset+=block){
      if(offset)await yieldTurn();
      const {content}=this.part(blob,offset,Math.min(block,size-offset));
      hash.update(content);
      if(small)small.set(content,offset);
    }
    const sha256=hash.digest('hex');
    return {sha256,content:small??{blob,sha256,size}};
  }
  async handle(u,d,policy,guard=()=>{}){
    const p=this.p;
    check(!p.demo&&['admin','operator','employee'].includes(u?.role),'无文件管理权限',403);
    check(d&&typeof d==='object'&&!Array.isArray(d),'请提供文件传输参数');
    await guard();
    const {op,size,transfer}=d;
    if(op==='space'||op==='chunkOpen')this.sweep(true);
    if(op==='space')return {freeBytes:this.space(u)};
    check(hex(transfer)&&Number.isSafeInteger(size)&&size>0&&typeof d.name==='string','请核对传输编号、名称和文件大小');
    // A tighter upload policy must not strand historical downloads. Device
    // writes apply their own live transfer policy at the destination.
    if(op==='chunkRead'||op==='chunkHash')return this.read(u,d);
    if(op!=='chunkAbort'){
      check(size<=policy.storageBytes,'文件超过平台单文件存储上限',413);
      check(transferFile(d.name,size,{maxBytes:policy.storageBytes,extensions:policy.extensions},d.hidden===true),'不允许传输此文件名或类型',403);
    }
    check(['chunkOpen','chunkWrite','chunkCommit','chunkAbort'].includes(op),'不支持该文件传输操作',404);
    if(op!=='chunkAbort')p.ensureIntake();
    // JSON property order is not part of a transfer identity. Pin the same
    // fields the directory and replacement checks validate on every write.
    const e=d.expected;
    check(e===undefined||Array.isArray(e?.path)&&e.path.length<=32,'请核对传输目录');
    const destination=e&&[e.type,e.name,e.revision,e.path.map(f=>[f?.id,f?.name])];
    const replace=d.replace!==undefined?[d.replace?.id,d.replace?.revision]:null;
    const spec=digest(JSON.stringify([u.role,u.department,u.revision,d.space,d.parent??'',d.name,size,destination,replace]));
    const request='chunk:'+transfer;
    const lookup=()=>{
      const session=p.sql('SELECT * FROM drive_uploads WHERE actor=? AND transfer=?').get(u.id,transfer);
      check(!session||session.spec===spec,mismatch,409);
      return session;
    };
    const receipt=()=>{
      const r=p.sql('SELECT fingerprint,result FROM drive_receipts WHERE actor=? AND request=?').get(u.id,request);
      if(!r)return;
      check(r.fingerprint===spec,mismatch,409);
      const saved=JSON.parse(r.result);
      check(op==='chunkOpen'||op==='chunkCommit'&&saved.sha256===d.sha256,'本次传输已完成，请刷新文件列表',409);
      this.drive.version(u,saved.version,false,true);
      return op==='chunkOpen'?{...saved,offset:size,freeBytes:this.space(u)}:saved;
    };
    if(op==='chunkAbort')return p.transaction(()=>{
      const session=lookup();
      if(!session)return {removed:false};
      p.sql('INSERT OR IGNORE INTO drive_chunk_gc VALUES(?)').run(session.blob);
      p.sql('DELETE FROM drive_uploads WHERE blob=?').run(session.blob);
      this.collect();
      return {removed:true};
    });
    const saved=receipt();
    if(saved)return saved;
    const session=lookup();
    if(op!=='chunkOpen')check(session&&session.expires>p.clock(),missing,409);
    this.target(u,d);
    const freeBytes=this.space(u,session);
    check(size<=freeBytes,full,413);
    if(op==='chunkOpen')return p.transaction(()=>{
      if(session)p.sql('UPDATE drive_uploads SET expires=? WHERE blob=?').run(p.clock()+ttl,session.blob);
      else{
        check(p.sql('SELECT count(*) n FROM drive_uploads WHERE actor=?').get(u.id).n<64,
          '未完成传输过多，请先取消或完成已有传输',429);
        p.sql('INSERT INTO drive_uploads VALUES(?,?,?,?,?,?,?)').run(u.id,transfer,spec,randomUUID(),size,0,p.clock()+ttl);
      }
      return {offset:session?.written??0,freeBytes};
    });
    const {written,blob}=session;
    if(op==='chunkWrite')return p.transaction(()=>{
      const length=checkOffset(d);
      check(d.offset<=written,'请按顺序上传文件分块',409);
      const bytes=decode(d,length);
      if(d.offset<written){
        check(p.sql('SELECT sha256 FROM drive_chunks WHERE blob=? AND offset=?').get(blob,d.offset)?.sha256===d.sha256,
          '已接收分块与重试内容不一致，请取消传输后重试',409);
        return {offset:written};
      }
      p.sql('INSERT INTO drive_chunks VALUES(?,?,?,?)').run(blob,d.offset,d.sha256,bytes);
      p.sql('UPDATE drive_uploads SET written=?,expires=? WHERE blob=?').run(written+bytes.length,p.clock()+ttl,blob);
      return {offset:written+bytes.length};
    });
    check(written===size&&hex(d.sha256),'文件尚未传完或缺少完整摘要',409);
    if(!this.#verifying.has(blob))this.#verifying.set(blob,this.verify(session).finally(()=>this.#verifying.delete(blob)));
    const verified=await this.#verifying.get(blob);
    check(verified.sha256===d.sha256,'完整文件校验失败，请核对源文件后重新传输',409);
    await guard();
    return p.transaction(()=>{
      p.ensureIntake();
      const previous=receipt();
      if(previous)return previous;
      const pending=lookup();
      check(pending?.blob===blob&&pending.expires>p.clock()&&pending.written===size,missing,409);
      const r=this.target(u,d);
      check(size<=this.space(u,pending),full,413);
      p.sql('DELETE FROM drive_uploads WHERE blob=?').run(blob);
      const result=r?this.drive.writeVersion(u,r,verified.content):this.drive.create(u,d,'file',verified.content);
      if(!verified.content.blob)p.sql('DELETE FROM drive_chunks WHERE blob=?').run(blob);
      const created={created:true,sha256:verified.sha256,...result};
      p.sql('INSERT INTO drive_receipts VALUES(?,?,?,?,?)').run(u.id,request,spec,JSON.stringify(created),p.clock());
      p.access.audit(u,r?'drive/replace':'drive/upload',result.id);
      return created;
    });
  }
}
