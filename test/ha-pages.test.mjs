import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {Pages,digest} from '../enterprise/pages.mjs';

for(const size of [1024,4096,8192])test('commit pages reconstruct every byte across WAL reset, growth and truncation '+size,t=>{
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{mode:0o700,recursive:true});
  const dir=mkdtempSync(join(root,'pages-')),file=join(dir,'db');
  const db=new DatabaseSync(file);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  db.exec('PRAGMA page_size='+size+';PRAGMA journal_mode=WAL; CREATE TABLE a(id INTEGER PRIMARY KEY,b BLOB)');
  const writer=new Pages(file,db),replica=[];
  const apply=()=>{
    const snapshot=writer.capture();
    for(const {id,data,hash} of snapshot.rows){
      assert.equal(hash,digest(data));replica[id-1]=data;
    }
    replica.length=snapshot.count;
    assert.ok(Buffer.concat(replica).equals(readFileSync(file)));
    return snapshot.rows.length;
  };
  assert.ok(apply()>0);
  db.exec(`BEGIN; WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<300)
    INSERT INTO a SELECT x,randomblob(14000) FROM n; COMMIT`);
  assert.ok(apply()>400);
  for(let i=0;i<8;i++){
    db.exec('BEGIN; UPDATE a SET b=randomblob(17000) WHERE id%17='+i+'; COMMIT');
    db.exec('BEGIN; UPDATE a SET b=zeroblob(11700); ROLLBACK');
    assert.ok(apply()>0);
    assert.equal(apply(),0);
  }
  db.exec('BEGIN; DELETE FROM a WHERE id<297; COMMIT; VACUUM');
  apply();assert.ok(replica.length<100);
  db.exec('BEGIN');
  assert.throws(apply);
  db.exec('ROLLBACK');apply();
});
