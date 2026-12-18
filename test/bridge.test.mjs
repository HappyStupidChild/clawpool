import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { run } from '../integrations/paperclip.mjs';
import { createPoolServer } from '../lib/http.mjs';
import { startWorker } from '../lib/worker.mjs';

async function listen(t,server) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  return 'http://127.0.0.1:'+server.address().port;
}
const admin = 'z'.repeat(40);
const workers = { testnode: 'a'.repeat(40) };
const integration = { token: 'b'.repeat(40), agent:'reviewer', pin:'testnode' };

test('Paperclip process bridge deduplicates assigned work and rejects unrelated tasks',async t=>{
  const {server,pool} = createPoolServer({demo:true,admin,workers,integration});
  const url = await listen(t,server);
  const worker = startWorker({id:'testnode',token:workers.testnode,url,slots:1,agents:['reviewer'],
    mock:true,mockDelayMs:50,intervalMs:15});
  let issue = {id:'task1',companyId:'org',assigneeAgentId:'writer',title:'汇总',description:'周报',status:'todo'};
  const api = await listen(t,createServer((req,res)=>{
    if (req.url !== '/api/issues/task1' || req.headers.authorization !== 'Bearer test') return res.writeHead(403).end();
    res.end(JSON.stringify(issue));
  }));
  const config = {POOL_URL:url,INTEGRATION_TOKEN:integration.token,PAPERCLIP_AGENT_ID:'writer',
    PAPERCLIP_API_URL:api+'/api',PAPERCLIP_COMPANY_ID:'org',PAPERCLIP_API_KEY:'test',PAPERCLIP_TASK_ID:'task1'};
  try {
    const out = await run(config,10);
    assert.match(out,/汇总\n\n周报/);
    assert.equal(out,await run(config,10));
    assert.equal(pool.state().jobs.length,1);
    issue.status='cancelled';
    await assert.rejects(run(config,10),/归属或状态/);
    issue.status='todo';
    await assert.rejects(run({...config,PAPERCLIP_COMPANY_ID:'other'},10),/归属或状态/);
    assert.equal(pool.state().jobs.length,1);
  } finally { await worker.stop(); }
});
test('integration key cannot view admin data or choose an arbitrary node and agent',async t=>{
  const {server,pool} = createPoolServer({admin,workers,integration});
  const url = await listen(t,server);
  const headers = {authorization:'Bearer '+integration.token,'content-type':'application/json','idempotency-key':'one'};
  const job = pool.create({agent:'main',prompt:'private'});
  for (const path of ['/api/state','/api/jobs/'+job.id]) {
    assert.equal((await fetch(url+path,{headers})).status,401);
  }
  const root = url+'/api/integration/jobs';
  assert.equal((await fetch(root+'/'+job.id,{headers})).status,404);
  const {id} = await (await fetch(root,{method:'POST',headers,body:JSON.stringify({
    agent:'main',pin:'other',prompt:'public',maxAttempts:3})})).json();
  assert.equal(pool.get(id).pin,'testnode');
  assert.equal(pool.get(id).agent,'reviewer');
  assert.equal(pool.get(id).maxAttempts,1);
});
