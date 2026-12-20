// One independently credentialed loopback bridge per enterprise application.
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { channel } from './channels.mjs';
import { outputWarning } from '../lib/protocol.mjs';

function preview(output) {
  const safe=String(output??'').replace(/[<>@]/g,x=>({'<':'＜','>':'＞','@':'＠'})[x]);
  // 400 Unicode scalar values are at most 1600 UTF-8 bytes, below WeCom's text limit.
  const points=Array.from(safe);
  return points.slice(0,400).join('')+(points.length>400?'…':'');
}
const validId=value=>typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value);
export function createChat(env, {clock=Date.now,fetcher=fetch,file}={}) {
  const app=channel(env,fetcher,clock);
  const origin=URL.parse(env.POOL_URL);
  const local=['127.0.0.1','localhost','[::1]'].includes(origin?.hostname);
  if (!origin || origin.pathname!=='/' || origin.username || origin.password || origin.search || origin.hash ||
      !(origin.protocol==='https:' || local && origin.protocol==='http:') ||
      !/^[a-zA-Z0-9_-]{32,256}$/.test(env.INTEGRATION_TOKEN??'')) throw Error('集成配置无效');
  const endpoint=origin.origin+'/api/integration/jobs';
  const path='/callbacks/'+env.CHAT_PLATFORM;
  file??=env.CHAT_DB??'data/'+env.CHAT_PLATFORM+'.db';
  if (file!==':memory:') mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const db=new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1000;
    CREATE TABLE IF NOT EXISTS inbox(
      id TEXT PRIMARY KEY, app TEXT NOT NULL, sender TEXT NOT NULL, prompt TEXT,
      job TEXT, stage TEXT DEFAULT 'submit', response TEXT,
      created INTEGER, due INTEGER, retries INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS pending ON inbox(app,due) WHERE stage NOT IN ('done','dead');`);
  const sql=s=>db.prepare(s);
  const accept=sql('INSERT OR IGNORE INTO inbox(id,app,sender,prompt,created,due) VALUES(?,?,?,?,?,?)');
  function receive(input) {
    const {reply,command:c}=app.receive(input);
    if (c && !sql('SELECT 1 FROM inbox WHERE id=?').get(c.id)) {
      const now=clock();
      const load=sql("SELECT count(*) n FROM inbox WHERE app=? AND sender=? AND stage NOT IN ('done','dead')")
        .get(app.identity,c.sender).n;
      if (load>=32) throw Error('待处理指令过多');
      accept.run(c.id,app.identity,c.sender,c.prompt,now,now);
    }
    return reply;
  }
  async function pool(row) {
    const submit=row.stage==='submit';
    const r=await fetcher(endpoint+(submit?'':'/'+row.job),{
      method:submit?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(10_000),
      headers:{authorization:'Bearer '+env.INTEGRATION_TOKEN,
        ...(submit&&{'content-type':'application/json','idempotency-key':row.id})},
      body:submit?JSON.stringify({prompt:row.prompt}):undefined
    });
    if (!r.ok) throw Error('集成入口异常');
    const job=await r.json();
    if (!validId(job.id) || (!submit && job.id!==row.job)) throw Error('任务编号异常');
    return job;
  }
  const change=sql('UPDATE inbox SET stage=?,job=?,prompt=NULL,response=?,retries=0,due=? WHERE id=?');
  const dead=sql("UPDATE inbox SET stage='dead',prompt=NULL,response=NULL WHERE id=?");
  async function advance(row) {
    if (!app.allowed.has(row.sender)) { dead.run(row.id); return; }
    const move=(stage,text=null,delay=0,job=row.job)=>change.run(stage,job,text,clock()+delay,row.id);
    try {
      if (row.stage==='submit') {
        const job=await pool(row);
        move('ack','ClawPool 已受理任务 '+job.id,0,job.id);
      } else if (row.stage==='wait') {
        const job=await pool(row);
        if (['queued','running','pending','pending_approval'].includes(job.status)) {
          if (clock()-row.created>86_400_000) move('result','任务 '+row.job+' 仍未完成，请联系管理员查询。');
          else move('wait',null,5000);
          return;
        }
        const state={succeeded:'已完成',failed:'执行失败',review:'待人工核查',cancelled:'已取消',rejected:'未通过审批'}[job.status];
        if (!state) throw Error('未知状态');
        if (job.status==='succeeded' && (Object.hasOwn(job,'outputWarning') ||
            typeof job.output!=='string' || outputWarning(job.output))) {
          move('result','ClawPool 任务 '+row.job+' 已执行，结果有警告，暂不发送正文。请人工核查，勿重复提交。');
          return;
        }
        const summary=job.status==='succeeded' && env.CHAT_RETURN_TEXT==='true'?'\n'+preview(job.output):'';
        move('result','ClawPool 任务 '+row.job+' '+state+summary);
      } else if (row.stage==='ack' || row.stage==='result') {
        await app.send(row.sender,row.response,row.id+':'+row.stage);
        move(row.stage==='ack'?'wait':'done');
      }
    } catch {
      if (row.retries>=9) {
        console.error('请人工核查消息',row.id,row.stage,row.job??'');
        if (row.stage==='ack') move('wait');
        else if (row.stage==='wait' || row.stage==='submit')
          move('result','暂时无法确认 ClawPool 任务状态，请联系管理员核查。参考号 '+(row.job??row.id));
        else dead.run(row.id);
      } else {
        sql('UPDATE inbox SET retries=retries+1,due=? WHERE id=?')
          .run(clock()+Math.min(60_000,1000*2**row.retries),row.id);
      }
    }
  }
  let running;
  async function tick() {
    if (running) return running;
    const pending=sql(`SELECT * FROM inbox WHERE app=? AND stage NOT IN ('done','dead')
      AND due<=? ORDER BY due,rowid LIMIT 8`).all(app.identity,clock());
    running=Promise.all(pending.map(advance)).finally(()=>{running=null});
    return running;
  }
  const server=createServer({requestTimeout:10000,headersTimeout:5000},async(req,res)=>{
    const url=URL.parse(req.url,'http://localhost');
    res.setHeader('Cache-Control','no-store');
    if (url?.pathname!==path || !['GET','POST'].includes(req.method)) return res.writeHead(404).end();
    try {
      const parts=[];
      let size=0;
      for await (const b of req.iterator({destroyOnReturn:false})) {
        size+=b.length;
        if (size>128*1024) { req.resume(); return res.writeHead(413).end(); }
        parts.push(b);
      }
      const response=receive({url,method:req.method,headers:req.headers,body:Buffer.concat(parts)});
      const mime=env.CHAT_PLATFORM==='feishu'?'application/json':'text/plain';
      res.writeHead(200,{'Content-Type':mime+'; charset=utf-8'}).end(response);
    } catch (e) {
      if (e.code==='ERR_SQLITE_ERROR') return res.writeHead(503).end();
      res.writeHead(400).end();
    }
  });
  return {server,receive,tick,async close(){
    if (server.listening) await new Promise(resolve=>server.close(resolve));
    await running; db.close();
  }};
}
if (import.meta.main) {
  process.umask(0o077);
  const env=process.env, port=Number(env.CHAT_PORT??(env.CHAT_PLATFORM==='feishu'?4322:4323));
  if (!Number.isInteger(port) || port<1 || port>65535) throw Error('CHAT_PORT 无效');
  const app=createChat(env);
  app.server.listen(port,'127.0.0.1',()=>console.log('监听本机回调入口',port,'/callbacks/'+env.CHAT_PLATFORM));
  const timer=setInterval(()=>app.tick().catch(()=>console.error('回执队列异常，请检查磁盘')),500);
  let stopping=false;
  async function stop() {
    if (stopping) return;
    stopping=true; clearInterval(timer); await app.close();
  }
  process.once('SIGINT',stop); process.once('SIGTERM',stop);
}
