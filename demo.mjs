import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createPoolServer } from './lib/http.mjs';
import { startWorker } from './lib/worker.mjs';

const token = () => randomBytes(32).toString('base64url');
const configs = [
  {id:'mini-01', agents:['main','research'], tags:['web','research'], slots:3},
  {id:'mini-02', agents:['main','writer'], tags:['docs','report'], slots:2},
  {id:'mini-03', agents:['main','research','writer'], tags:['web','docs'], slots:4},
];
const workers = Object.fromEntries(configs.map(n => [n.id, token()]));
const { server, pool } = createPoolServer({demo:true, admin:token(),workers});
server.listen(Number(process.env.PORT ?? 4311), '127.0.0.1');
await once(server, 'listening');
const url = 'http://127.0.0.1:' + server.address().port;
const started = configs.map((n,i) => startWorker({...n, url, token:workers[n.id], mock:true,
  intervalMs:500, mockDelayMs:3500+1000*i}));
for (const [agent,prompt] of [
  ['research','汇总本周公开产品更新，列出信息来源'],
  ['writer','整理产品周会纪要，提取负责人和截止日期'],
  ['main','把上周的售后问题按主题分类'],
  ['writer','根据周报草拟下周工作计划'],
]) pool.create({agent,prompt});
console.log('ClawPool 本机演示 · 模拟节点，不调用模型 ·', url);
async function stop() {
  await Promise.all(started.map(w=>w.stop()));
  server.close();
}
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,stop);
