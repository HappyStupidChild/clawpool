import {outputWarning,storedText} from './protocol.mjs';

// Store only the reason, never another copy of the result. Older controllers
// and offline restore tools have no JS functions registered. Their persistent
// triggers just invalidate changed rows and leave a list of IDs to reconcile.
export function prepareResultWarnings(pool){
  const db=pool.db;
  db.function('clawpool_output_warning',{deterministic:true},bytes=>outputWarning(storedText(bytes)));
  // OFFSET prevents SQLite from flattening the subquery and decoding a flagged
  // result twice. The migration streams one result at a time.
  const classify=source=>`INSERT INTO result_warnings(job,warning)
    SELECT id,reason FROM (
      SELECT j.id,clawpool_output_warning(CAST(j.output AS BLOB)) reason
      FROM ${source} WHERE j.status='succeeded' LIMIT -1 OFFSET 0
    ) WHERE reason<>''`;
  pool.transaction(()=>{
    const initial=!pool.sql("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='result_warnings'").get();
    db.exec(`CREATE TABLE IF NOT EXISTS result_warnings(
        job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
        warning TEXT NOT NULL CHECK(warning IN ('empty','invalid','truncated','omitted'))
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS result_warning_pending(
        job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE
      ) WITHOUT ROWID;
      CREATE TRIGGER IF NOT EXISTS result_warning_insert AFTER INSERT ON jobs
        WHEN new.status='succeeded' BEGIN
          INSERT INTO result_warning_pending VALUES(new.id);
        END;
      CREATE TRIGGER IF NOT EXISTS result_warning_change AFTER UPDATE OF status,output ON jobs
        WHEN old.status='succeeded' OR new.status='succeeded' BEGIN
          DELETE FROM result_warnings WHERE job=old.id;
          DELETE FROM result_warning_pending WHERE job=old.id;
          INSERT INTO result_warning_pending SELECT new.id WHERE new.status='succeeded';
        END;`);
    db.exec(classify(initial?'jobs j':'result_warning_pending p CROSS JOIN jobs j ON j.id=p.job'));
    db.exec(`DELETE FROM result_warning_pending;
      CREATE TEMP TRIGGER result_warning_classify AFTER INSERT ON main.result_warning_pending BEGIN
        ${classify('(SELECT id,output,status FROM jobs WHERE id=new.job) j')};
        DELETE FROM result_warning_pending WHERE job=new.job;
      END;`);
  });
}
