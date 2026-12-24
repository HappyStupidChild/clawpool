import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { usageDetails } from './accounting.mjs';
import { outputWarning, validArtifact } from './protocol.mjs';

const retention = 24 * 60 * 60 * 1000;
const plainRecordLimit = 512 * 1024;
const finishLimit = 2 * 1024 * 1024;
const sealedOverhead = 12 + 16;
const identifier = s => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(s);
const digest = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const validKey = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const record = x => x && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype;
const count = x => Number.isSafeInteger(x) && x >= 0;
const damaged = '本地回传队列或密钥损坏，请保留原文件并核查';
const unsafe = '请核查本地回传队列及密钥的路径、属主、链接和权限';

class OutboxError extends Error {}
function check(ok, message = damaged) {
  if (!ok) throw new OutboxError(message);
}
// Filesystem, database and JSON errors can contain paths or fragments of a result.
function safe(fn) {
  try { return fn(); }
  catch (error) {
    if (error instanceof OutboxError) throw error;
    throw new OutboxError('本地回传队列不可用，请检查存储、权限及密钥，保留原文件');
  }
}

const stat = path => lstatSync(path, {throwIfNoEntry:false});
function folder(path, create, privateOnly = false) {
  if (create && !stat(path)) mkdirSync(path, {mode:0o700});
  const s = stat(path);
  check(s?.isDirectory() && s.uid === process.getuid() &&
    (privateOnly ? (s.mode & 0o777) === 0o700 : !(s.mode & 0o022)), unsafe);
}
function privateFile(s) {
  check(s?.isFile() && s.uid === process.getuid() && s.nlink === 1 && (s.mode & 0o777) === 0o600, unsafe);
  return s;
}
function exclusive(path, value) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    privateFile(fstatSync(fd));
    writeFileSync(fd, value);
    fsyncSync(fd);
  } finally { closeSync(fd); }
}
function readKey(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    check(privateFile(fstatSync(fd)).size === 32);
    const key = readFileSync(fd);
    check(key.length === 32);
    return key;
  } finally { closeSync(fd); }
}

// Only the finish payload is eligible. Rebuild it to exclude the transport
// envelope, extra CLI fields and any non-JSON properties of the caller.
function normalize(body) {
  const invalid = '仅可保存符合回传协议的执行结果';
  check(record(body) && Object.keys(body).every(k =>
    ['jobId','lease','ok','uncertain','output','usage','artifact','tools'].includes(k)), invalid);
  const {jobId, lease, ok, uncertain, output, usage} = body;
  check(identifier(jobId) && identifier(lease) && typeof output === 'string' && output.length <= 64000, invalid);
  check(uncertain === true ? !Object.hasOwn(body,'ok') :
    typeof ok === 'boolean' && !Object.hasOwn(body,'uncertain'), invalid);
  const result = { jobId, lease, ...(uncertain ? {uncertain:true} : {ok}), output };
  if (usage !== undefined) {
    const fields = usageDetails(usage);
    check(record(usage) && fields && Object.keys(usage).every(k =>
      Object.hasOwn(fields,k) && fields[k] === usage[k]), invalid);
    result.usage = fields;
  }
  if (Object.hasOwn(body,'tools')){
    check(Array.isArray(body.tools)&&body.tools.length<=64&&body.tools.every(x=>typeof x==='string'&&/^[\w.:-]{1,96}$/.test(x)),invalid);
    result.tools=body.tools;
  }
  if (Object.hasOwn(body,'artifact')) {
    const file = body.artifact;
    check(ok === true && !outputWarning(output) && record(file) && validArtifact(file), invalid);
    result.artifact = {name:file.name,data:file.data};
    // Allow for the transport envelope even when replaying after restart.
    check(Buffer.byteLength(JSON.stringify({id:'x'.repeat(64),instance:'x'.repeat(64),...result,durable:true})) <= finishLimit, invalid);
  } else check(Buffer.byteLength(JSON.stringify(result)) + sealedOverhead <= plainRecordLimit, invalid);
  return result;
}

// The encrypted index authenticates ordering, timestamps, identity partitions
// and expiry counters. SQLite commits the index and individual records together.
export class ResultOutbox {
  #root; #ops; #store; #path; #keyPath; #inode; #secret; #scope; #clock; #db;
  constructor({ directory, id, origin, token, clock = Date.now }) {
    safe(() => {
      const url = typeof origin === 'string' && URL.parse(origin);
      check(identifier(id) && url && url.origin === origin && (url.protocol === 'https:' ||
        url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)) &&
        typeof token === 'string' && /^[a-zA-Z0-9_-]{32,256}$/.test(token), '请核查执行机回传身份');
      check(typeof directory === 'string' && isAbsolute(directory) && !directory.split('/').includes('..'), unsafe);
      this.#root = resolve(directory);
      this.#ops = join(this.#root, 'ops');
      this.#keyPath = join(this.#ops, 'worker-results.key');
      this.#store = join(this.#root, 'data', 'worker-results');
      this.#path = join(this.#store, 'outbox.sqlite');
      this.#clock = clock;
      this.#scope = digest(['worker-results/v1',id,origin,token]);
      try {
        this.#open();
        this.#transaction(() => {}, true);
      } catch (error) {
        this.close();
        throw error;
      }
    });
  }

  #paths(create) {
    check(realpathSync(this.#root) === this.#root, unsafe);
    folder(this.#root, false);
    folder(this.#ops, create);
    folder(join(this.#root, 'data'), create);
    folder(this.#store, create, true);
    // SQLite can consult a rollback journal on restart. This store never uses WAL.
    check(!stat(this.#path+'-wal') && !stat(this.#path+'-shm'), unsafe);
    const journal = stat(this.#path+'-journal');
    if (journal) privateFile(journal);
    return stat(this.#path);
  }

  #open() {
    let dbFile = this.#paths(true);
    const keyFile = stat(this.#keyPath);
    check(Boolean(dbFile) === Boolean(keyFile), '本地回传队列与密钥不完整，请保留原文件并核查');
    if (!dbFile) {
      check(!stat(this.#path+'-journal'));
      const key = randomBytes(32);
      try { exclusive(this.#keyPath, key); } finally { key.fill(0); }
      const fd = openSync(this.#ops, 'r');
      try { fsyncSync(fd); } finally { closeSync(fd); }
      exclusive(this.#path, '');
      dbFile = stat(this.#path);
    } else {
      privateFile(keyFile);
      check(privateFile(dbFile).size >= 512);
    }
    this.#secret = readKey(this.#keyPath);
    this.#inode = privateFile(dbFile);
    this.#db = new DatabaseSync(this.#path);
    this.#db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1500; PRAGMA temp_store=MEMORY; PRAGMA synchronous=EXTRA;');
    check(this.#db.prepare('PRAGMA journal_mode').get().journal_mode === 'delete');
    if (!keyFile) {
      this.#db.exec('BEGIN IMMEDIATE; CREATE TABLE objects (id TEXT PRIMARY KEY, payload BLOB NOT NULL) WITHOUT ROWID;');
      this.#db.prepare('INSERT INTO objects VALUES(?,?)').run('index',this.#seal('index',{at:0,groups:{}}));
      this.#db.exec('COMMIT');
    }
    check(this.#db.prepare('PRAGMA quick_check(1)').get()?.quick_check === 'ok');
  }

  #seal(label, value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#secret, iv);
    cipher.setAAD(Buffer.from('worker-results/v1/' + label));
    return Buffer.concat([iv, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]);
  }

  #read(label) {
    const blob = this.#db.prepare("SELECT payload FROM objects WHERE id=? AND (id='index' OR length(payload)<=?)")
      .get(label,finishLimit + sealedOverhead)?.payload;
    check(blob instanceof Uint8Array && blob.length > sealedOverhead);
    const decipher = createDecipheriv('aes-256-gcm', this.#secret, blob.subarray(0,12));
    decipher.setAAD(Buffer.from('worker-results/v1/' + label));
    decipher.setAuthTag(blob.subarray(-16));
    const bytes = Buffer.concat([decipher.update(blob.subarray(12,-16)), decipher.final()]);
    const value = JSON.parse(bytes.toString('utf8'));
    if (label !== 'index' && !Object.hasOwn(value,'artifact')) check(blob.length <= plainRecordLimit);
    return value;
  }

  #body(scope, key) {
    const body = normalize(this.#read(key));
    check(key === digest([scope,body.jobId,body.lease]));
    return body;
  }

  #drop(key) {
    check(this.#db.prepare('DELETE FROM objects WHERE id=?').run(key).changes === 1);
  }

  #transaction(fn, verify = false) {
    return safe(() => {
      check(this.#db, '本地回传队列已关闭');
      const file = privateFile(this.#paths(false));
      check(file.dev === this.#inode.dev && file.ino === this.#inode.ino && file.size >= 512, unsafe);
      const keyBytes = readKey(this.#keyPath);
      try { check(keyBytes.equals(this.#secret)); } finally { keyBytes.fill(0); }
      const db = this.#db;
      db.exec('BEGIN IMMEDIATE');
      try {
        const index = this.#read('index'), now = this.#clock();
        check(record(index) && count(index.at) && record(index.groups));
        check(count(now) && now >= index.at, '系统时间倒退或无效，已暂停回传，请核对执行机时间');
        let dirty = false, size = 0;
        for (const [scope, group] of Object.entries(index.groups)) {
          check(validKey(scope) && record(group) && count(group.expired) &&
            Array.isArray(group.queue) && group.queue.length <= 256);
          let last = 0;
          for (const {key,at} of group.queue) {
            check(validKey(key) && count(at) && at >= last && at <= index.at);
            last = at;
            if (verify || now - at >= retention) this.#body(scope,key);
          }
          while (group.queue.length && now - group.queue[0].at >= retention) {
            this.#drop(group.queue.shift().key);
            group.expired++;
            dirty = true;
          }
          size += group.queue.length;
        }
        check(db.prepare('SELECT count(*) n FROM objects').get().n === size + 1);
        const group = index.groups[this.#scope] ?? {expired:0,queue:[]};
        const result = fn(group, now, () => { dirty = true; });
        if (group.queue.length || group.expired) index.groups[this.#scope] = group;
        else delete index.groups[this.#scope];
        // Persist the high-water mark while there is pending work. Idle checks
        // do not write a new journal on every heartbeat.
        if (dirty || (size && now !== index.at)) {
          index.at = now;
          db.prepare('UPDATE objects SET payload=? WHERE id=?').run(this.#seal('index',index),'index');
        }
        db.exec('COMMIT');
        return result;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    });
  }

  put(body) {
    const value = safe(() => normalize(body));
    const key = digest([this.#scope,value.jobId,value.lease]);
    return this.#transaction(({queue},at,changed) => {
      if (queue.some(item => item.key === key)) {
        check(JSON.stringify(this.#body(this.#scope,key)) === JSON.stringify(value),
          '同一租约已保存不同的结果，未覆盖原记录');
        return key;
      }
      check(queue.length < 256, '本地回传队列已满，请先核查积压的结果');
      this.#db.prepare('INSERT INTO objects VALUES(?,?)').run(key,this.#seal(key,value));
      queue.push({key,at});
      changed();
      return key;
    });
  }

  page(limit = 64, exclude = new Set()) {
    check(Number.isInteger(limit) && limit >= 1 && limit <= 256, '回传条数应为 1 至 256');
    return this.#transaction(({queue}) => queue.filter(({key})=>!exclude.has(key)).slice(0,limit).map(({key,at}) =>
      ({key,at,body:this.#body(this.#scope,key)})));
  }

  remove(key) {
    check(validKey(key), '回传记录编号无效');
    return this.#transaction(({queue},_,changed) => {
      const i = queue.findIndex(item => item.key === key);
      if (i < 0) return false;
      this.#body(this.#scope,key);
      this.#drop(key);
      queue.splice(i,1);
      changed();
      return true;
    });
  }

  stats() {
    return this.#transaction(({queue,expired}) => ({pending:queue.length,oldestAt:queue[0]?.at ?? null,expired}));
  }

  close() {
    safe(() => {
      try { this.#db?.close(); }
      finally { this.#db = undefined; this.#secret?.fill(0); }
    });
  }
}
