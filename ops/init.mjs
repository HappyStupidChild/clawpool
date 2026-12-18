// Create fresh, non-overwriting credentials beside this script. Never print secrets.
import { randomBytes } from 'node:crypto';
import { writeFileSync, existsSync, unlinkSync } from 'node:fs';

const [base, ...ids] = process.argv.slice(2);
if (!base) {
  throw new Error('用法 node ops/init.mjs https://pool.example.com [mini-01 mini-02]');
}
const url = URL.parse(base);
const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url?.hostname);
if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && local)) ||
    url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
  throw new Error('请填写 HTTPS 站点根地址，HTTP 仅限回环地址');
}
const reserved = new Set(['server', 'constructor', 'prototype', '__proto__']);
for (const id of ids) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id) || reserved.has(id.toLowerCase())) {
    throw new Error('节点名请用字母或数字开头，限 1 到 64 个字母、数字、下划线或短横线，避开保留名和重复名');
  }
  reserved.add(id.toLowerCase());
}
const token = () => randomBytes(32).toString('base64url');
const workers = Object.fromEntries(ids.map(id => [id, token()]));
const config = new Map([
  ['server', `WORKER_URL=${url.origin}\nADMIN_TOKEN=${token()}\nWORKER_TOKENS='${JSON.stringify(workers)}'\nSNAPSHOT_DIR=data/snapshots\nSNAPSHOT_KEY=${randomBytes(32).toString('hex')}\n`],
  ...ids.map(id => [id, `POOL_URL=${url.origin}
WORKER_ID=${id}
WORKER_TOKEN=${workers[id]}
AGENTS=main
TAGS=
SLOTS=2
`]),
]);
const file = id => new URL(`./${id}.env`, import.meta.url);
for (const id of config.keys()) {
  if (existsSync(file(id))) throw new Error(`ops/${id}.env 已存在，未覆盖任何文件`);
}
const created = [];
try {
  for (const [id, content] of config) {
    writeFileSync(file(id), content, { mode: 0o600, flag: 'wx' });
    created.push(file(id));
  }
} catch (error) {
  for (const entry of created) unlinkSync(entry);
  throw error;
}
console.log(`已生成 ops/server.env 和 ${ids.length} 份节点配置。每台机器只分发对应的 <id>.env。`);
if (!ids.length) console.log('打开节点管理，点击「接入设备」生成一次性接入码。');
if (local) console.log('当前地址仅适用于调度器同机测试或专用本地隧道。多机请使用内网 HTTPS 域名。');
