import { startWorker } from './lib/worker.mjs';

const csv = s => [...new Set(s.split(',').map(x => x.trim()).filter(Boolean))];
const { POOL_URL, WORKER_TOKEN, WORKER_ID, AGENTS = 'main', TAGS = '', SLOTS = '2' } = process.env;
try {
  const worker = startWorker({
    url: POOL_URL, token: WORKER_TOKEN, id: WORKER_ID,
    agents: csv(AGENTS), tags: csv(TAGS), slots: Number(SLOTS),
  });
  console.log(`[${WORKER_ID}] 节点启动，${SLOTS} 个并发槽位，等待控制端确认`);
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
