import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {Pool} from '../lib/pool.mjs';
import {recover,snapshot} from '../lib/snapshot.mjs';

function local(t){
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true});
  const dir=mkdtempSync(join(tmp,'result-warnings-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return {dir,file:join(dir,'jobs.db')};
}
const all=p=>p.sql('SELECT * FROM result_warnings ORDER BY job').all().map(r=>({...r}));
const insert=`INSERT INTO jobs(id,status,output) VALUES(?,?,CAST(? AS TEXT))`;
const clean=p=>{
  assert.deepEqual(p.sql('SELECT job FROM result_warning_pending').all(),[]);
  assert.deepEqual(p.sql('PRAGMA foreign_key_check').all(),[]);
  assert.equal(p.sql('PRAGMA integrity_check(1)').get().integrity_check,'ok');
};

test('sparse warning index survives rollback, replacement, state changes and deletion without copying output',t=>{
  const p=new Pool({});
  t.after(()=>p.close());
  const add=p.sql(insert);
  for(const [id,status,raw] of [
    ['a','succeeded',' \t\n\uFEFF'],['b','succeeded','partial\n[仅返回文本，附件未传输]'],
    ['c','succeeded','private\u0000tail'],['d','succeeded','文'.repeat(64001)],
    ['e','failed',''],['f','review',''],['g','running',''],['h','succeeded','original'],
    ['i','succeeded','ok\n[结果过长，已截断]']])add.run(id,status,Buffer.from(raw));
  const expected=['empty','omitted','invalid','truncated','truncated'].map((warning,i)=>({job:'abcdi'[i],warning}));
  assert.deepEqual(all(p),expected);
  for(const {job,warning} of expected)assert.equal(p.get(job).outputWarning,warning);
  assert.throws(()=>p.transaction(()=>{
    p.db.exec("UPDATE jobs SET output='corrected' WHERE status='succeeded'");
    assert.deepEqual(all(p),[]);
    throw Error('rollback fixture');
  }),/rollback fixture/);
  assert.deepEqual(all(p),expected);
  p.db.exec(`DELETE FROM jobs WHERE id='a';
    UPDATE jobs SET status='review' WHERE id='b';
    UPDATE jobs SET output='normal' WHERE id='c';
    INSERT OR REPLACE INTO jobs(id,status,output) VALUES('d','succeeded','valid');
    UPDATE jobs SET status='succeeded' WHERE id='g';
    UPDATE jobs SET output='   ' WHERE id='i';`);
  assert.deepEqual(all(p),[{job:'g',warning:'empty'},{job:'i',warning:'empty'}]);
  clean(p);
});

test('offline updates reconcile once on reopen and encrypted recovery preserves only current warnings',async t=>{
  const {dir,file}=local(t);
  const p=new Pool({file});
  p.sql(insert).run('a','succeeded','');
  p.sql(insert).run('b','succeeded','original');
  p.close();
  const db=new DatabaseSync(file);
  db.exec(`PRAGMA trusted_schema=OFF;
    UPDATE jobs SET output='fixed' WHERE id='a';
    UPDATE jobs SET output='part' || char(0) || 'tail' WHERE id='b';
    INSERT INTO jobs(id,status) VALUES('c','succeeded'),('d','running');
    UPDATE jobs SET status='failed' WHERE id='c';`);
  assert.deepEqual(db.prepare('SELECT job FROM result_warning_pending ORDER BY job').all().map(r=>r.job),['a','b']);
  db.close();
  const env={SNAPSHOT_DIR:join(dir,'snapshots'),SNAPSHOT_KEY:randomBytes(32).toString('hex')};
  const opened=new Pool({file});
  let archive;
  try{
    clean(opened);
    assert.deepEqual(all(opened),[{job:'b',warning:'invalid'}]);
    archive=await snapshot(opened.db,env);
  }finally{opened.close();}
  const copy=await recover(archive,join(dir,'restore'),env);
  for(const f of [file,copy.output]){
    const restored=new Pool({file:f});
    try{
      clean(restored);
      assert.deepEqual(all(restored),[{job:'b',warning:'invalid'}]);
      assert.equal(restored.get('b').outputWarning,'invalid');
    }finally{restored.close();}
  }
});
