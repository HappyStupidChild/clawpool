import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ResultOutbox } from '../lib/outbox.mjs';

const scratch = join(import.meta.dirname, '../.local/tmp');
const day = 86_400_000;
const report = {jobId:'sensitive-job',lease:'sensitive-lease',ok:true,output:'私有结果 sample-result',
  usage:{total:42,provider:'synthetic',model:'test-model'}};
const uncertain = {jobId:'second-job',lease:'second-lease',uncertain:true,output:'需核查'};
const empty = {pending:0,oldestAt:null,expired:0};

function fixture(t) {
  mkdirSync(scratch,{recursive:true,mode:0o700});
  const directory = mkdtempSync(join(scratch,'outbox-'));
  const boxes = [];
  t.after(() => {
    for (const box of boxes) box.close();
    rmSync(directory,{recursive:true,force:true});
  });
  const options = {directory,id:'local-mini',origin:'https://control.example.test:9443',token:'x'.repeat(48)};
  const store = join(directory,'data','worker-results');
  const db = join(store,'outbox.sqlite');
  const ops = join(directory,'ops');
  const key = join(ops,'worker-results.key');
  let now = 1_800_000_000_000;
  const clock = () => now;
  function open(extra) {
    const box = new ResultOutbox({...options,clock,...extra});
    boxes.push(box);
    return box;
  }
  return {directory,options,store,db,ops,key,clock,open,advance:ms=>{now += ms;}};
}

test('a committed result survives process exit and no transport, job or result text appears in storage', t => {
  const f = fixture(t);
  const module = new URL('../lib/outbox.mjs',import.meta.url).href;
  const child = spawnSync(process.execPath,['--input-type=module','-e',`
    import {readFileSync} from 'node:fs';
    import {ResultOutbox} from ${JSON.stringify(module)};
    const {options,now,report} = JSON.parse(readFileSync(0,'utf8'));
    const box = new ResultOutbox({...options,clock:()=>now});
    box.put(report);
    process.exit(0);
  `],{cwd:f.directory,env:{TMPDIR:scratch,HOME:f.directory,NODE_DISABLE_COMPILE_CACHE:'1'},
    input:JSON.stringify({options:f.options,now:f.clock(),report}),encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);
  const first = f.open();
  const [item] = first.page();
  assert.match(item.key,/^[a-f0-9]{64}$/);
  assert.deepEqual(item.body,report);
  assert.equal(item.at,f.clock());
  assert.deepEqual(first.stats(),{pending:1,oldestAt:f.clock(),expired:0});
  first.close();
  first.close();
  assert.throws(()=>first.page(),/关闭/);
  assert.equal(lstatSync(f.store).mode & 0o777,0o700);
  assert.equal(lstatSync(f.key).size,32);
  assert.deepEqual(readdirSync(f.ops),['worker-results.key']);
  assert.deepEqual(readdirSync(f.store),['outbox.sqlite']);
  for (const file of [f.db,f.key]) {
    assert.equal(lstatSync(file).mode & 0o777,0o600);
    const raw = readFileSync(file);
    for (const text of [f.options.id,f.options.token,f.options.origin,report.jobId,
      report.lease,report.output,report.usage.model,'sample-result']) assert.ok(!raw.includes(text));
  }
  const reopened = f.open();
  assert.equal(reopened.put(report),item.key);
  assert.equal(reopened.remove(item.key),true);
  assert.equal(reopened.remove(item.key),false);
  assert.deepEqual(f.open().stats(),empty);
});

test('node, destination and credential changes isolate queues and acknowledgements', t => {
  const f = fixture(t);
  const a = f.open();
  const first = a.put(report);
  const keys = new Set([first]);
  for (const changed of [{id:'other'},{origin:'https://other.example.test'},{token:'y'.repeat(48)}]) {
    const b = f.open(changed);
    assert.deepEqual(b.stats(),empty);
    assert.deepEqual(b.page(),[]);
    assert.equal(b.remove(first),false);
    const other = b.put({...report,output:'different account'});
    assert.ok(!keys.has(other));
    keys.add(other);
    assert.equal(a.remove(other),false);
  }
  assert.deepEqual(a.page(),[{key:first,at:f.clock(),body:report}]);
  assert.equal(f.open().put(report),first);
});

test('concurrent handles preserve FIFO ordering and prevent conflicting overwrites without changing the original timestamp', t => {
  const f = fixture(t);
  const a = f.open(), b = f.open(), at = f.clock();
  const first = a.put(report);
  const second = b.put(uncertain);
  f.advance(100);
  const failed = {...report,lease:'different',ok:false,output:'明确失败',usage:undefined};
  const third = a.put(failed);
  assert.equal(b.put({...report,usage:{model:'test-model',provider:'synthetic',total:42}}),first);
  assert.throws(()=>b.put({...report,output:'changed'}),/未覆盖/);
  assert.throws(()=>b.put({...report,ok:false}),/未覆盖/);
  assert.deepEqual(b.page(2),[{key:first,at,body:report},{key:second,at,body:uncertain}]);
  assert.equal(a.remove(second),true);
  assert.deepEqual(b.page().map(v=>v.key),[first,third]);
  assert.deepEqual(b.page()[1].body,JSON.parse(JSON.stringify(failed)));
  const copy = b.page();
  copy[0].body.output = 'modified';
  assert.deepEqual(a.page()[0].body,report);
});

test('full queues never overwrite results and release capacity only after removal or expiry', t => {
  const f = fixture(t);
  const box = f.open();
  const first = box.put(report);
  const keys = [first];
  for (let i=1;i<256;i++) keys.push(box.put({...report,jobId:'job-'+i}));
  assert.equal(box.page().length,64);
  assert.deepEqual(box.page(256).map(v=>v.key),keys);
  assert.equal(box.put(report),first);
  assert.throws(()=>box.put(uncertain),/已满/);
  assert.equal(box.stats().pending,256);
  assert.equal(box.remove(first),true);
  assert.ok(box.put(uncertain));
  assert.equal(box.stats().pending,256);
  f.advance(day);
  box.put(report);
  assert.deepEqual(f.open().stats(),{pending:1,oldestAt:f.clock(),expired:256});
});

test('expiry validates age at reads and restart, persists counts per identity and rejects backwards time', t => {
  const f = fixture(t);
  const a = f.open();
  const b = f.open({id:'other'});
  a.put(report);
  b.put(report);
  f.advance(500);
  const at = f.clock();
  a.put(uncertain);
  f.advance(day-501);
  assert.equal(a.page().length,2);
  a.close();
  b.close();
  f.advance(-1);
  assert.throws(()=>f.open(),/时间/);
  f.advance(2);
  const restored = f.open();
  assert.deepEqual(restored.stats(),{pending:1,oldestAt:at,expired:1});
  assert.deepEqual(restored.page().map(x=>x.body),[uncertain]);
  assert.deepEqual(f.open({id:'other'}).stats(),{...empty,expired:1});
  f.advance(-day);
  assert.throws(()=>restored.page(),/时间/);
  assert.throws(()=>restored.put(report),/时间/);
  f.advance(day+500);
  assert.deepEqual(restored.stats(),{...empty,expired:2});
  assert.deepEqual(f.open().stats(),{...empty,expired:2});
});

test('only valid result fields cross the storage boundary, including maximum-size Unicode', t => {
  const f = fixture(t);
  const a = f.open();
  for (const bad of [null,{},[],{...report,ok:1},{...report,uncertain:true},{...uncertain,ok:undefined},
    {...report,jobId:'bad id'},{...report,lease:12},{...report,output:'x'.repeat(64001)},
    {...report,usage:{total:-1}},{...report,usage:{total:1,raw:'logs'}},
    ...['token','instance','prompt','argv','stderr'].map(field=>({...report,[field]:'private'}))]) {
    assert.throws(()=>a.put(bad),/回传协议/);
  }
  for(const limit of [0,257,1.1,'1',null]) assert.throws(()=>a.page(limit),/回传条数/);
  assert.throws(()=>a.remove('not-a-key'),/编号/);
  assert.deepEqual(a.stats(),empty);
  const full = {...report,output:'🌏'.repeat(32000)};
  a.put(full);
  assert.deepEqual(f.open().page()[0].body,full);
});

test('missing or wrong local keys cannot silently create or replace a store', t => {
  const f = fixture(t);
  const box = f.open();
  box.put(report);
  const actual = readFileSync(f.key);
  unlinkSync(f.key);
  assert.throws(()=>box.stats(),/回传队列/);
  box.close();
  const before = readFileSync(f.db);
  assert.throws(()=>f.open(),/不完整/);
  assert.deepEqual(readdirSync(f.ops),[]);
  for (const bytes of [Buffer.alloc(1),Buffer.alloc(32)]) {
    writeFileSync(f.key,bytes,{mode:0o600});
    assert.throws(()=>f.open({token:'z'.repeat(48)}),/回传队列/);
    assert.deepEqual(readFileSync(f.key),bytes);
    assert.deepEqual(readFileSync(f.db),before);
  }
  writeFileSync(f.key,actual);
  assert.deepEqual(f.open().page()[0].body,report);
});

test('corrupt records are never silently removed, even when overdue', t => {
  for (const target of ['record','index','database']) {
    const f = fixture(t);
    const box = f.open();
    const key = box.put(report);
    box.close();
    if (target === 'database') writeFileSync(f.db,'damaged');
    else {
      const db = new DatabaseSync(f.db);
      db.prepare('UPDATE objects SET payload=zeroblob(length(payload)) WHERE id=?').run(target==='index'?'index':key);
      db.close();
    }
    const before = readFileSync(f.db);
    f.advance(day+1);
    assert.throws(()=>f.open(),error=>{
      assert.match(error.message,/回传队列/);
      for (const secret of [f.directory,f.options.token,report.output,report.jobId,report.lease]) {
        assert.equal(error.message.includes(secret),false);
      }
      return true;
    });
    assert.deepEqual(readFileSync(f.db),before);
  }
});

test('untrusted paths, permissions and linked files are rejected on open and while running', t => {
  const f = fixture(t);
  for (const directory of ['relative','',join(f.directory,'data')+'/..']) assert.throws(()=>f.open({directory}),/路径/);
  mkdirSync(f.ops,{mode:0o755});
  mkdirSync(join(f.directory,'data'),{mode:0o755});
  const box = f.open();
  box.put(report);
  for (const path of [f.key,f.db,f.store,f.ops,join(f.directory,'data')]) {
    const original = lstatSync(path).mode & 0o777;
    chmodSync(path,lstatSync(path).isFile()?0o644:0o777);
    assert.throws(()=>box.page(),/权限/);
    assert.throws(()=>f.open(),/权限/);
    chmodSync(path,original);
  }
  box.close();
  for (const path of [f.key,f.db]) {
    const extra = path+'.linked';
    linkSync(path,extra);
    assert.throws(()=>f.open(),/权限/);
    unlinkSync(extra);
  }
  for (const path of [f.key,f.db,f.store,f.ops,join(f.directory,'data')]) {
    const original = path+'.original';
    renameSync(path,original);
    symlinkSync(original,path);
    assert.throws(()=>f.open(),/权限/);
    unlinkSync(path);
    renameSync(original,path);
  }
  const rootLink = join(f.directory,'root-link');
  symlinkSync(f.directory,rootLink);
  assert.throws(()=>f.open({directory:rootLink}),/路径/);
  for (const suffix of ['-journal','-shm','-wal']) {
    symlinkSync(f.key,f.db+suffix);
    assert.throws(()=>f.open(),/权限/);
    unlinkSync(f.db+suffix);
  }
  assert.deepEqual(f.open().page()[0].body,report);
});

test('a failed index commit rolls back both a stored result and a removal', t => {
  const f = fixture(t);
  const box = f.open();
  const key = box.put(report);
  const db = new DatabaseSync(f.db);
  try {
    db.exec(`CREATE TRIGGER simulate_write_failure BEFORE UPDATE ON objects
      WHEN OLD.id='index' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END`);
    assert.throws(()=>box.put(uncertain),/回传队列/);
    assert.throws(()=>box.remove(key),/回传队列/);
    assert.equal(db.prepare('SELECT count(*) AS n FROM objects').get().n,2);
    db.exec('DROP TRIGGER simulate_write_failure');
  } finally { db.close(); }
  assert.deepEqual(f.open().page(),[{key,at:f.clock(),body:report}]);
});

test('a different process owner cannot open the queue or continue an existing session', t => {
  const f = fixture(t);
  const active = f.open();
  active.put(report);
  const uid = process.getuid();
  const identity = t.mock.method(process,'getuid',()=>uid+1);
  try {
    assert.throws(()=>f.open(),/属主/);
    assert.throws(()=>active.page(),/属主/);
  } finally { identity.mock.restore(); }
  assert.deepEqual(active.page()[0].body,report);
});
