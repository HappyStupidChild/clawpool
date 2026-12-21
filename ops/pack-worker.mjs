// Build a clean worker archive from a fixed list of tracked files. No working-tree secrets.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
const cwd = new URL('../',import.meta.url);
mkdirSync(new URL('dist/',cwd),{recursive:true});
execFileSync('git',['archive','--format=zip','--prefix=ClawPool-Worker/',
  '--output=dist/ClawPool-Worker.zip','HEAD','--','LICENSE','NOTICE','worker.mjs','lib/worker.mjs',
  'lib/protocol.mjs','lib/accounting.mjs','lib/outbox.mjs','lib/return-queue.mjs','lib/machine.mjs','lib/power.mjs','ops/power-policy.mjs','docs/delivery.md','docs/power.md','docs/worker-management.md','ops/enroll.mjs','ops/onboard.mjs','ops/launchd.mjs','docs/worker-quickstart.md',
  '接入或启动执行机.command','配置执行机.command','ops/worker-settings.mjs'],{cwd});
console.log('已从最新本地提交生成 dist/ClawPool-Worker.zip');
