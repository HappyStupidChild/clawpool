// Build a clean worker archive from a fixed list of tracked files. No working-tree secrets.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { verifyTrackedExample } from './env-examples.mjs';
const cwd = new URL('../',import.meta.url);
export function packWorker(revision=execFileSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8'}).trim(),output='dist/ClawPool-Worker.zip',bootstrap=false){
  verifyTrackedExample(cwd,revision,'ops/worker.env.example');
  mkdirSync(new URL('dist/',cwd),{recursive:true});
  execFileSync('git',['archive','--format=zip','--prefix=ClawPool-Worker/',
    ...(bootstrap?['--add-file=dist/ClawPool-Worker.update.json']:[]),
    '--output='+output,revision,'--','LICENSE','NOTICE','worker.mjs','lib/worker.mjs',
    '.gitignore','ops/.gitignore','ops/worker.env.example',
    'lib/worker-installer.mjs','lib/worker-release.mjs','lib/worker-catalog.mjs','ops/worker-bootstrap.mjs','ops/worker-permission.mjs','ops/upgrade-trust.mjs','lib/upgrade-access.mjs','启用远程升级.command','docs/worker-updates.md',
    'lib/skill-bundle.mjs','lib/skill-worker.mjs','lib/remote-contract.mjs','lib/remote-local.mjs','lib/remote-worker.mjs','lib/remote-claw.mjs','lib/remote-config.mjs','lib/remote-mac.mjs',
    'lib/managed-operations.mjs','lib/worker-management.mjs','lib/worker-share.mjs','lib/worker-delegation.mjs',
    'lib/claw-config.mjs','lib/device-settings.mjs','lib/device-policy.mjs','lib/device-apply.mjs','lib/mac-settings.mjs','docs/device-config.md',
    'lib/startup.mjs','lib/protocol.mjs','lib/accounting.mjs','lib/outbox.mjs','lib/return-queue.mjs','lib/machine.mjs','lib/power.mjs','ops/power-policy.mjs','docs/delivery.md','docs/power.md','docs/worker-management.md','docs/openclaw-upgrades.md','ops/enroll.mjs','ops/check-worker-lan.mjs','ops/onboard.mjs','ops/launchd.mjs','ops/login-agent.mjs','ops/worker-service.mjs','管理自启.command','docs/worker-quickstart.md',
    '接入或启动执行机.command','配置执行机.command','ops/worker-settings.mjs',
    '执行机控制台.command','ops/worker-panel.mjs','ops/worker-preflight.mjs','lib/worker-network.mjs','lib/native-location.mjs','lib/locator-macos.mjs','ops/build-locator.mjs','ops/ClawPoolLocation.m','ops/ClawPoolAddress.m','lib/dispatch-settings.mjs','ops/worker-ui/app.js','ops/worker-ui/index.html','ops/worker-ui/style.css'],{cwd});
  console.log('已从提交 '+revision+' 生成 '+output);
}
if(import.meta.main)packWorker();
