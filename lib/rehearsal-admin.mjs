// Audit only the short snapshot identifier and isolation counts. No storage
// locations, backup names, executable arguments or secrets come from HTTP.
import {check} from './pool.mjs';
export function rehearsalAdmin(pool,config){
  pool.db.exec(`CREATE TABLE IF NOT EXISTS rehearsal_policy(
    id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL,revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS rehearsals(
      id INTEGER PRIMARY KEY,source TEXT NOT NULL,createdAt INTEGER NOT NULL,
      startedAt INTEGER NOT NULL,finishedAt INTEGER,replica INTEGER NOT NULL,
      stage TEXT NOT NULL,jobs INTEGER,operations INTEGER,destination TEXT NOT NULL)`);
  pool.sql("UPDATE rehearsals SET stage='interrupted',finishedAt=? WHERE stage='running'").run(pool.clock());
  function policy(){
    const p=pool.sql('SELECT * FROM rehearsal_policy WHERE id=1').get();
    return {replica:config.replica,enabled:p?!!p.enabled:!!config.replica,revision:p?.revision??0};
  }
  function report(){
    const items=pool.sql('SELECT id,source,createdAt,startedAt,finishedAt,replica,stage,jobs,operations FROM rehearsals WHERE destination=? ORDER BY id DESC LIMIT 10').all(config.destination);
    const last=pool.sql("SELECT createdAt,finishedAt FROM rehearsals WHERE stage='ok' AND destination=? ORDER BY id DESC LIMIT 1")
      .get(config.destination);
    return {...policy(),items,last:last??null};
  }
  function configure(actor,body){
    check(Object.keys(body).length===2&&typeof body.enabled==='boolean'&&Number.isSafeInteger(body.revision),'请确认演练策略和修订号');
    return pool.transaction(()=>{
      check(policy().revision===body.revision,'策略已变化，请刷新后再操作',409);
      pool.sql('INSERT OR REPLACE INTO rehearsal_policy VALUES(1,?,?)').run(Number(body.enabled),body.revision+1);
      pool.sql("INSERT INTO audits(at,actor,action,target) VALUES(?,?,'snapshots/drill-policy',?)")
        .run(pool.clock(),actor,body.enabled?'on':'off');
      return policy();
    });
  }
  async function execute({file,id,createdAt}){
    const key=pool.sql("INSERT INTO rehearsals(source,createdAt,startedAt,replica,stage,destination) VALUES(?,?,?,?,'running',?)")
      .run(id,createdAt,pool.clock(),Number(!!config.replica),config.destination).lastInsertRowid;
    let result;
    try{result=await config.drill(file);}catch{}
    const stage=['ok','local','replica','timeout'].includes(result?.stage)?result.stage:'interrupted';
    const ok=stage==='ok';
    pool.transaction(()=>{
      pool.sql('UPDATE rehearsals SET finishedAt=?,stage=?,jobs=?,operations=? WHERE id=?')
        .run(pool.clock(),stage,ok?result.jobs:null,ok?result.operations:null,key);
      pool.sql('DELETE FROM rehearsals WHERE id<=?').run(key-100);
      pool.event(ok?'恢复演练完成':'恢复演练异常',ok?(config.replica?'已验证挂载副本和隔离状态':'已验证本机快照和隔离状态'):
        stage==='replica'?'请检查副本挂载、标识、权限和存储空间':'请检查本机快照、恢复空间和隔离状态');
    });
    return ok;
  }
  return {policy,report,configure,execute};
}
