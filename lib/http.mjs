import { createServer as createSecureServer } from 'node:https';
import { Accounting } from './accounting.mjs';
import { Devices } from './devices.mjs';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { check, Pool, validId } from './pool.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/stack.svg', ['stack.svg', 'image/svg+xml']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
].map(([url, [file, type]]) => [url, [readFileSync(new URL('../web/'+file,import.meta.url)),type]]));

function auth(request, token) {
  if (!token) return false;
  const actual = Buffer.from(request.headers.authorization || '');
  const expected = Buffer.from('Bearer ' + token);
  return actual.length === expected.length && timingSafeEqual(actual,expected);
}

async function payload(req) {
  check(req.headers['content-type']?.split(';')[0].trim() === 'application/json', '需要 application/json', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size <= 512*1024) chunks.push(chunk);
  }
  check(size <= 512*1024, '请求体过大', 413);
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString()); }
  catch { check(false, 'JSON 格式错误'); }
  check(body && typeof body === 'object' && !Array.isArray(body), '需要 JSON 对象');
  return body;
}

export function createPoolServer({ file, admin, workers, metrics, integration, workerUrl, demo = false, clock }) {
  check(workers && typeof workers === 'object' && !Array.isArray(workers) &&
    Object.keys(workers).every(validId), '检查 WORKER_TOKENS');
  const tokens = [admin, ...Object.values(workers), ...(metrics !== undefined ? [metrics] : [])];
  if (integration) {
    check(validId(integration.agent) && validId(integration.pin), '外部集成必须限定 Agent 和节点');

    tokens.push(integration.token);
  }
  check(tokens.every(t => typeof t === 'string' && /^[A-Za-z0-9_-]{32,256}$/.test(t)) &&
    new Set(tokens).size === tokens.length, '请为管理员及每个节点配置不同的强随机令牌，至少 32 位');
  if (workerUrl) {
    const u = URL.parse(workerUrl);
    check(u && !u.username && !u.password && u.pathname==='/' && !u.search && !u.hash &&
      (u.protocol==='https:' || (u.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(u.hostname))),
      '请检查 WORKER_URL');
    workerUrl = u.origin;
  }
  const pool = new Pool({file, demo, clock, enabled:new Set(Object.keys(workers))});
  const devices = new Devices(pool,workers);
  const accounting = new Accounting(pool);
  const server = createServer({requestTimeout:15000, headersTimeout:10000}, async (req,res) => {
    const path = req.url.split('?')[0];
    const get = req.method === 'GET';
    const send = (body,status=200,type='application/json') => {
      res.writeHead(status, {
        'Content-Type': type+'; charset=utf-8', 'Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer',
        'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
      });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      if (demo) check(/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host), '仅限本机演示',403);
      if (get && assets.has(path)) {
        const [file,type] = assets.get(path);
        return send(file,200,type);
      }
      if (get && path === '/healthz') return send({ok:true});
      if (get && path === '/metrics') {
        check(auth(req,metrics), '请提供指标令牌',401);
        return send(pool.metrics(),200,'text/plain');
      }
      check(get || req.method === 'POST','请求方法无效',405);
      if (!get && path === '/api/enroll') {
        check(!demo,'演示环境禁止注册真实设备',403);
        return send(devices.enroll(await payload(req)));
      }
      const action = path.match(/^\/api\/worker\/(heartbeat|claim|finish)$/)?.[1];
      if (action && !get) {
        const body = await payload(req);
        check(validId(body.id) && (Object.hasOwn(workers,body.id) ? auth(req,workers[body.id]) : devices.authenticated(body.id,req.headers.authorization)), '节点认证失败',401);
        pool.expire();
        return send(pool.transaction(() => {
          if (action === 'heartbeat') return pool.heartbeat(body);
          if (action === 'claim') return pool.claim(body.id);
          const outcome = pool.finish(body);
          accounting.record(body);
          return outcome;
        }));
      }
      if (path.startsWith('/api/integration/')) {
        check(integration && auth(req,integration.token),'集成令牌无效',401);
        const item = path.match(/^\/api\/integration\/jobs\/([a-zA-Z0-9_-]+)$/);
        if (get && item) return send(pool.integrationJob(item[1]));
        check(!get && path === '/api/integration/jobs','接口不存在',404);
        const { prompt } = await payload(req);
        const key = req.headers['idempotency-key'];
        check(validId(key),'请指定唯一请求号 Idempotency-Key');
        const { agent,pin } = integration;
        const result = pool.transaction(() => pool.create({agent,pin,prompt},key,true));
        return send(result,result.duplicate ? 200 : 201);
      }
      check(demo || auth(req,admin), '请提供管理令牌',401);
      if (get && path === '/api/state') {
        const state = pool.state();
        for (const n of state.nodes) n.dynamic=!Object.hasOwn(workers,n.id);
        return send({...state,report:accounting.report(),workerUrl});
      }
      if (get && path === '/api/report') return send(accounting.report());
      const job = path.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)$/);
      if (get && job) return send(pool.get(job[1]));
      if (!get) {
        const body = await payload(req);
        if (path === '/api/invitations') {
          check(!demo,'演示环境禁止签发真实接入码',403);
          return send(devices.issue(body.ids),201);
        }
        const revoke = path.match(/^\/api\/nodes\/([\w-]+)\/revoke$/);
        if (revoke) return send(devices.revoke(revoke[1]));
        const capacity = path.match(/^\/api\/nodes\/([\w-]+)\/capacity$/);
        if (capacity) return send(pool.transaction(()=>pool.capacity(capacity[1],body.limit)));
        if (path === '/api/jobs') {
          const result = pool.transaction(() => pool.create(body,req.headers['idempotency-key']));
          return send(result,result.duplicate ? 200 : 201);
        }
        const match = path.match(/^\/api\/(?:jobs\/([\w-]+)\/(cancel|retry)|nodes\/([\w-]+)\/(pause|resume))$/);
        if (match) return send(pool.transaction(() => pool.action(match[1]||match[3],match[2]||match[4])));
      }
      send({error:'接口不存在'},404);
    } catch (e) {
      req.resume();
      if (!e.status) console.error('请求失败',e.code || e.name);
      send({error:e.status ? e.message : '控制端内部错误'},e.status||500);
    }
  });
  const timer = setInterval(() => pool.expire(), 3000).unref();
  server.on('close', () => { clearInterval(timer); pool.close(); });
  return { server, pool };
}

// A second listener exposes only the four outbound-worker protocol endpoints on the LAN.
export function createWorkerListener(server, {cert,key}) {
  const allowed = new Set(['/api/enroll','/api/worker/heartbeat','/api/worker/claim','/api/worker/finish']);
  return createSecureServer({cert,key,minVersion:'TLSv1.2',requestTimeout:15000,headersTimeout:10000},(req,res)=>{
    if (req.method !== 'POST' || !allowed.has(req.url)) {
      req.resume();
      return res.writeHead(404,{'Content-Type':'application/json'}).end('{"error":"Not found"}');
    }
    server.emit('request',req,res);
  });
}
