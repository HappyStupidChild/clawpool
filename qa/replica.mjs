// Run inside a disposable container with two private tmpfs mounts.
// No sockets, external hosts, mounted secrets or real controller database.
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {Pool} from '../lib/pool.mjs';
import {snapshot} from '../lib/snapshot.mjs';
import {initializeReplica,rehearse,inspectStandby,prepareStandby} from '../lib/rehearsal.mjs';
import {DatabaseSync} from 'node:sqlite';
import {execFileSync} from 'node:child_process';

process.umask(0o077);
const home=mkdtempSync('/work/controller-'),replica=mkdtempSync('/replica/offsite-');
const env={SNAPSHOT_DIR:join(home,'copies'),DB_PATH:join(home,'live.db'),SNAPSHOT_KEY:randomBytes(32).toString('hex'),
  SNAPSHOT_REPLICA_DIR:replica};
mkdirSync(env.SNAPSHOT_DIR,{mode:0o700});
const p=new Pool({file:env.DB_PATH,enabled:new Set(['test-mac'])});
try{
  const local=join(home,'same');mkdirSync(local);
  assert.throws(()=>initializeReplica({...env,SNAPSHOT_REPLICA_DIR:local}));
  env.SNAPSHOT_REPLICA_ID=initializeReplica(env);
  assert.throws(()=>initializeReplica(env));
  p.sql("INSERT OR IGNORE INTO nodes(id,lastSeen,paused) VALUES('test-mac',88,0)").run();
  p.db.exec("UPDATE nodes SET paused=0,lastSeen=88");
  assert.equal(p.sql('SELECT count(*) n FROM nodes').get().n,1);
  p.sql("INSERT INTO jobs(id,status,lease) VALUES('partial','running','held')").run();
  p.sql("INSERT INTO jobs(id,status) VALUES('future','queued')").run();
  const file=await snapshot(p.db,env);
  assert.equal((await rehearse(file,{...env,SNAPSHOT_KEY:'b'.repeat(64)})).stage,'local');
  assert.equal((await rehearse(file,{...env,SNAPSHOT_REPLICA_ID:'a'.repeat(36)})).stage,'replica');
  assert.equal((await rehearse(file,env)).stage,'ok');
  assert.equal((await rehearse(file,env)).stage,'ok');
  assert.equal(readdirSync(replica).length,2);
  assert.equal(readdirSync(env.SNAPSHOT_DIR).length,1);
  const result=await inspectStandby(env);
  const cli=(...args)=>execFileSync(process.execPath,['ops/recovery.mjs',...args],{env,stdio:['ignore','pipe','pipe']}).toString();
  assert.equal(JSON.parse(cli('standby-check')).sha256,result.sha256);
  const target=join(home,'standby');
  assert.throws(()=>cli('standby-prepare',result.sha256,target,'30'));
  await assert.rejects(prepareStandby(env,'c'.repeat(64),target,30));
  await assert.rejects(prepareStandby(env,result.sha256,target,0));
  assert.equal(existsSync(target),false);
  assert.match(cli('standby-prepare',result.sha256,target,'30','--primary-isolated'),/尚未开放入口/);
  await assert.rejects(prepareStandby(env,result.sha256,target,30));
  const db=new DatabaseSync(join(target,'clawpool.db'),{readOnly:true});
  try{
    assert.equal(db.prepare("SELECT status FROM jobs WHERE id='partial'").get().status,'review');
    assert.equal(db.prepare("SELECT status FROM jobs WHERE id='future'").get().status,'cancelled');
    assert.equal(db.prepare('SELECT paused FROM nodes').get().paused,1);
    assert.equal(db.prepare('SELECT lastSeen FROM nodes').get().lastSeen,0);
  }finally{db.close();}
  assert.equal(p.sql("SELECT status FROM jobs WHERE id='partial'").get().status,'running');
  assert.equal(p.sql('SELECT paused FROM nodes').get().paused,0);
  assert.equal(p.sql('SELECT lastSeen FROM nodes').get().lastSeen,88);
  assert.deepEqual(readFileSync(result.file),readFileSync(file));
  writeFileSync(result.file,'corrupt');
  await assert.rejects(inspectStandby(env));
  assert.equal((await rehearse(file,env)).stage,'replica');
  assert.equal(readFileSync(result.file,'utf8'),'corrupt');
  console.log('PASS isolated second filesystem, readback, idempotence, standby CLI, quarantine, wrong key, marker, conflicts and corruption');
}finally{
  p.close();rmSync(home,{recursive:true,force:true});rmSync(replica,{recursive:true,force:true});
}
