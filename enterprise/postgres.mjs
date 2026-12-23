import pg from 'pg';
import {readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {digest} from './pages.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

export function configuration(env=process.env){
  const {CLAWPOOL_HA_CLUSTER:cluster,CLAWPOOL_HA_NODE:node,PGHOST:host,PGUSER:user,PGDATABASE:database}=env;
  const id=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(x);
  const port=Number(env.PGPORT||5432);
  if(!id(cluster)||!id(node)||!host||!user||!database||!Number.isInteger(port)||port<1||port>65535)
    throw Error('请核对集群、实例与 PostgreSQL 配置');
  const local=['127.0.0.1','::1'].includes(host)||host==='postgres'&&env.CLAWPOOL_HA_PRIVATE_COMPOSE==='1';
  const password=env.PGPASSWORD_FILE?readFileSync(env.PGPASSWORD_FILE,'utf8').trim():env.PGPASSWORD;
  if(!password||password.length<20||!env.ADMIN_TOKEN||!env.WORKER_TOKENS)throw Error('请配置独立数据库密码和调度端账号');
  const tokens=[password,env.ADMIN_TOKEN,...Object.values(JSON.parse(env.WORKER_TOKENS))];
  if(tokens.some((k,i)=>i&&!(typeof k==='string'&&/^[A-Za-z0-9_-]{32,256}$/.test(k)))||
     new Set(tokens).size!==tokens.length)throw Error('调度端与数据库凭据需独立设置');
  const ssl=local&&!env.PGSSLROOTCERT?false:{rejectUnauthorized:true,...(env.PGSSLROOTCERT?{ca:readFileSync(env.PGSSLROOTCERT,'utf8')}:{})};
  // Misconfigured peers must never become an alternate authentication path.
  const options=['ADMIN_TOKEN','WORKER_TOKENS','WORKER_URL','APP_URL','METRICS_TOKEN','INTEGRATION_TOKEN',
    'INTEGRATION_PIN','INTEGRATION_AGENT','INTEGRATIONS','SNAPSHOT_KEY','CLAWPOOL_OBSERVER_URL','CLAWPOOL_OBSERVER_TOKEN'];
  const config=digest(JSON.stringify(options.map(k=>env[k]||'')));
  return {cluster,node,config,version:releaseVersion,connect:{host,user,database,port,password,ssl,
    application_name:'clawpool-'+node,connectionTimeoutMillis:4000,statement_timeout:4800,query_timeout:5500,
    lock_timeout:2800,idle_in_transaction_session_timeout:10000,keepAlive:true}};
}

export async function connect(cfg,onError){
  const client=new pg.Client(cfg.connect);
  client.on('error',onError);
  try{
    await client.connect();
    await client.query("SET synchronous_commit='on'; SET idle_session_timeout='15s'; SET search_path=public");
    const {rows:[settings]}=await client.query("SELECT current_setting('fsync') AS sync,pg_is_in_recovery() AS standby,current_setting('server_version_num')::int AS version");
    if(settings.sync!=='on'||settings.standby||settings.version<140000)throw Error('需要开启持久写入的 PostgreSQL 14 或更高版本主库');
    return client;
  }catch(e){await client.end().catch(()=>{});throw e;}
}

export async function initialize(client,cfg,seed){
  await client.query(`CREATE TABLE IF NOT EXISTS cp_ha_cluster(
    cluster text PRIMARY KEY,config text NOT NULL,version text NOT NULL,epoch bigint NOT NULL DEFAULT 0,
    owner text,session_id integer,revision bigint NOT NULL DEFAULT 0,pages integer NOT NULL DEFAULT 0,
    bytes integer NOT NULL DEFAULT 0,root text NOT NULL DEFAULT '',committed_at timestamptz,
    activated_at timestamptz,requested text,requested_by text,prefer_until timestamptz, CHECK (pages>=0), CHECK ((pages=0)=(root='')));
    CREATE TABLE IF NOT EXISTS cp_ha_page(
      cluster text REFERENCES cp_ha_cluster(cluster),id integer CHECK(id>0),body bytea NOT NULL,
      hash text NOT NULL,PRIMARY KEY(cluster,id));
    CREATE TABLE IF NOT EXISTS cp_ha_term(
      cluster text REFERENCES cp_ha_cluster(cluster),epoch bigint,owner text NOT NULL,started_at timestamptz NOT NULL,
      revision bigint NOT NULL,requested text,actor text,PRIMARY KEY(cluster,epoch));
    CREATE TABLE IF NOT EXISTS cp_ha_member(
      cluster text REFERENCES cp_ha_cluster(cluster),node text,seen timestamptz NOT NULL,
      PRIMARY KEY(cluster,node))`);
  await client.query('BEGIN');
  const added=await client.query('INSERT INTO cp_ha_cluster(cluster,config,version) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
    [cfg.cluster,cfg.config,cfg.version]);
  if(!added.rowCount)throw Error('集群已存在，禁止重复初始化');
  if(seed){
    await storePages(client,cfg.cluster,seed.rows);
    await client.query('UPDATE cp_ha_cluster SET pages=$2,bytes=$3,root=$4 WHERE cluster=$1',
      [cfg.cluster,seed.count,seed.size,seed.root]);
  }
  await client.query('COMMIT');
}

async function compatible(client,cfg){
  const {rows:[row]}=await client.query('SELECT config,version FROM cp_ha_cluster WHERE cluster=$1',[cfg.cluster]);
  if(!row||row.version!==cfg.version||row.config!==cfg.config)throw Error('集群未初始化，或配置、版本与原集群不符');
}

export async function acquire(client,cfg,waiting=()=>{}){
  const {cluster,node,version,config}=cfg;
  await compatible(client,cfg);
  const {rows:[{unique}]}=await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS unique',
    ['cp-member:'+cluster+':'+node]);
  if(!unique)throw Error('已有同名调度实例');
  // This connection is never pooled or replaced. Session death releases its lock.
  for(;;){
    await client.query(`INSERT INTO cp_ha_member VALUES($1,$2,clock_timestamp())
      ON CONFLICT(cluster,node) DO UPDATE SET seen=EXCLUDED.seen`,[cluster,node]);
    const {rows:[result]}=await client.query(`SELECT pg_try_advisory_lock(hashtextextended('cp-ha:'||cluster,0)) won
      FROM cp_ha_cluster WHERE cluster=$1 AND (requested IS NULL OR requested=$2 OR prefer_until<=clock_timestamp())`,[cluster,node]);
    if(result?.won)break;
    waiting();
    await delay(1000+Math.random()*400);
  }
  await client.query('BEGIN');
  const {rows:[meta]}=await client.query(`UPDATE cp_ha_cluster SET owner=$2,epoch=epoch+1,session_id=pg_backend_pid(),
    activated_at=clock_timestamp() WHERE cluster=$1 AND config=$3 AND version=$4
    AND (requested IS NULL OR requested=$2 OR prefer_until<=clock_timestamp()) RETURNING *`,[cluster,node,config,version]);
  if(!meta)throw Error('集群设置已变化');
  await client.query(`INSERT INTO cp_ha_term SELECT cluster,epoch,owner,activated_at,revision,requested,requested_by
    FROM cp_ha_cluster WHERE cluster=$1`,[cluster]);
  await client.query('UPDATE cp_ha_cluster SET requested=NULL,requested_by=NULL,prefer_until=NULL WHERE cluster=$1',[cluster]);
  await client.query('COMMIT');
  return meta;
}

// Conditional head update, changed pages and truncation are one durable unit.
// A missing acknowledgement is fatal even if COMMIT might have succeeded.
export async function persist(client,meta,snapshot,handoff){
  const {cluster,epoch,owner,revision}=meta;
  const {size,count,root,rows}=snapshot;
  await client.query('BEGIN');
  const changed=await client.query(`UPDATE cp_ha_cluster SET revision=revision+1,committed_at=clock_timestamp(),
    bytes=$5,pages=$6,root=$7,requested=$10,requested_by=$11,
    prefer_until=CASE WHEN $10::text IS NULL THEN NULL ELSE clock_timestamp()+interval '10 seconds' END WHERE cluster=$1 AND epoch=$2 AND owner=$3 AND session_id=pg_backend_pid()
    AND revision=$4 AND version=$8 AND config=$9 RETURNING revision,committed_at`,
    [cluster,epoch,owner,revision,size,count,root,meta.version,meta.config,handoff?.target??null,handoff?.actor??null]);
  if(changed.rowCount!==1)throw Error('主节点任期已失效');
  if(count<meta.pages)await client.query('DELETE FROM cp_ha_page WHERE cluster=$1 AND id>$2',[cluster,count]);
  await storePages(client,cluster,rows);
  await client.query('COMMIT');
  Object.assign(meta,changed.rows[0],{pages:count,bytes:size,root});
}

export async function report(client,cluster){
  const {rows:members}=await client.query(`SELECT node,seen,seen>clock_timestamp()-interval '8 seconds' AS recent
    FROM cp_ha_member WHERE cluster=$1 ORDER BY seen DESC LIMIT 32`,[cluster]);
  const {rows:history}=await client.query(`SELECT epoch,owner,started_at AS started,revision,requested,actor FROM cp_ha_term
    WHERE cluster=$1 ORDER BY epoch DESC LIMIT 12`,[cluster]);
  return {members,history};
}

async function storePages(client,cluster,rows){
  for(let start=0;start<rows.length;start+=128){
    const args=[cluster],tuples=[];
    for(const r of rows.slice(start,start+128)){
      const i=args.length+1;
      args.push(r.id,r.data,r.hash);
      tuples.push('($1,$'+i+',$'+(i+1)+',$'+(i+2)+')');
    }
    await client.query('INSERT INTO cp_ha_page(cluster,id,body,hash) VALUES '+tuples.join(',')+
      ' ON CONFLICT(cluster,id) DO UPDATE SET body=EXCLUDED.body,hash=EXCLUDED.hash',args);
  }
}
