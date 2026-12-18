import { createPoolServer } from './lib/http.mjs';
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
  const {server} = createPoolServer({file:DB_PATH, workers, integration, admin:ADMIN_TOKEN, metrics:METRICS_TOKEN});
  server.listen(+PORT, HOST, () => console.log('ClawPool 管理端已启动', HOST, PORT));
  for (const event of ['SIGTERM','SIGINT']) process.once(event, () => server.close());
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
