import { startWorker } from './lib/worker.mjs';

const csv = s => [...new Set(s.split(',').map(x => x.trim()).filter(Boolean))];
const { POOL_URL, WORKER_TOKEN, WORKER_ID, AGENTS = 'main', TAGS = '', SLOTS = '2' } = process.env;
try {
  const persistent = process.env.WORKER_OUTBOX ?? '1';
  if (!['0','1'].includes(persistent)) throw Error('请将 WORKER_OUTBOX 设为 1 或 0');
  const worker = startWorker({
    startupLog: console.log,
    outboxDirectory: persistent==='1' ? import.meta.dirname : undefined,
    url: POOL_URL, token: WORKER_TOKEN, id: WORKER_ID,
    agents: csv(AGENTS), tags: csv(TAGS), slots: Number(SLOTS),
  });
  console.log(persistent==='1' ? '已启用本地加密结果补传，最长保留 24 小时' : '仅内存回传，重启后无法补传');
  const mode = process.env.WORKER_MANAGED === '1' ? '已开启受限管理' : '只读探测';
  console.log(`[${WORKER_ID}] ${mode}，本机并发上限 ${SLOTS}，等待探测与控制端确认`);
  async function drain() {
    console.log(`[${WORKER_ID}] 停止领取新任务，等待已领取任务结束`);
    await worker.stop();
  }
  process.once('SIGINT', drain);
  process.once('SIGTERM', drain);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
