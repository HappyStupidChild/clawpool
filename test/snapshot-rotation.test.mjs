// Only in-memory SQLite sources and a per-test private snapshot directory.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import {basename,join} from 'node:path';
import {mkdirSync,mkdtempSync,readdirSync,renameSync,rmSync,copyFileSync} from 'node:fs';
import {snapshot,recover} from '../lib/snapshot.mjs';

function fixture(t){
  const temp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(temp,{recursive:true,mode:0o700});
  const root=mkdtempSync(join(temp,'snapshot-rotation-'));
  const env={SNAPSHOT_KEY:randomBytes(32).toString('hex'),SNAPSHOT_DIR:join(root,'vault'),SNAPSHOT_KEEP:'1'};
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE nodes(id);CREATE TABLE jobs(id);CREATE TABLE events(id)');
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
  const list=()=>readdirSync(env.SNAPSHOT_DIR).filter(f=>f.endsWith('.cps')).sort();
  const backup=()=>snapshot(db,env);
  return {root,env,list,backup};
}

test('overlapping backups cannot rotate each other away and later converge to retention',async t=>{
  const {env,list,backup}=fixture(t);
  await backup();
  const copies=await Promise.all([backup(),backup()]);
  assert.deepEqual(list(),copies.map(f=>basename(f)).sort());
  for(const file of copies)assert.equal((await recover(file,undefined,env)).verified,true);
  const retained=await backup();
  assert.deepEqual(list(),[basename(retained)]);
});

test('verification pins a local snapshot during rotation and releases it after use',async t=>{
  const {env,list,backup}=fixture(t);
  const first=await backup();
  const verification=recover(first,undefined,env);
  const pending=backup();
  assert.equal((await verification).verified,true);
  const next=await pending;
  assert.deepEqual(list(),[basename(first),basename(next)].sort());
  const last=await backup();
  assert.deepEqual(readdirSync(env.SNAPSHOT_DIR),[basename(last)]);
});

test('a snapshot replaced at the same name while a backup runs is not rotated',async t=>{
  const {root,env,list,backup}=fixture(t);
  const first=await backup(),saved=join(root,'held');
  const pending=backup();
  renameSync(first,saved);
  copyFileSync(saved,first);
  const next=await pending;
  assert.deepEqual(list(),[basename(first),basename(next)].sort());
  assert.equal((await recover(first,undefined,env)).verified,true);
});
