import { readFileSync } from 'node:fs';
import { createPoolServer, createWorkerListener } from './lib/http.mjs';
process.umask(0o077);
const { HOST='127.0.0.1', PORT='4310', DB_PATH='data/clawpool.db',
  ADMIN_TOKEN, WORKER_TOKENS, METRICS_TOKEN } = process.env;
try {
  let workers;
  try { workers = JSON.parse(WORKER_TOKENS); }
  catch { throw new Error('请先用 node ops/init.mjs 生成配置，并在启动时加载 ops/server.env'); }
  if (!/^\d+$/.test(PORT) || +PORT < 1 || +PORT > 65535) throw new Error('端口不合法');
  const integration = process.env.INTEGRATION_TOKEN ? {
    token:process.env.INTEGRATION_TOKEN, agent:process.env.INTEGRATION_AGENT, pin:process.env.INTEGRATION_PIN
  } : null;
  const {server} = createPoolServer({file:DB_PATH, workers, integration, workerUrl:process.env.WORKER_URL, admin:ADMIN_TOKEN, metrics:METRICS_TOKEN});
  const { WORKER_BIND,WORKER_PORT='9443',WORKER_CERT,WORKER_KEY } = process.env;
  let listener;
  if (WORKER_BIND || WORKER_CERT || WORKER_KEY) {
    if (!['127.0.0.1','::1','localhost'].includes(HOST) || !WORKER_BIND || !WORKER_CERT || !WORKER_KEY ||
        !/^\d+$/.test(WORKER_PORT) || +WORKER_PORT<1 || +WORKER_PORT>65535) {
      throw Error('请检查专用 HTTPS 入口配置。启用时管理端须监听本机回环地址。');
    }
    listener = createWorkerListener(server,{cert:readFileSync(WORKER_CERT),key:readFileSync(WORKER_KEY)});
    listener.listen(+WORKER_PORT,WORKER_BIND,()=>console.log('Worker 接入地址',process.env.WORKER_URL));
  }
  server.listen(+PORT, HOST, () => console.log('ClawPool 管理端已启动', HOST, PORT));
  for (const event of ['SIGTERM','SIGINT']) process.once(event, () => {
    if (listener) listener.close(()=>server.close());
    else server.close();
  });
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
