// Render a per-user LaunchAgent. No files are changed and no service is started.
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accessSync, constants, statSync } from 'node:fs';


const [envFile, caFile] = process.argv.slice(2);
if (!envFile || process.argv.length > 4) {
  throw new Error('用法 node ops/launchd.mjs <worker.env> [ca.crt]');
}
const env = resolve(envFile);
const stat = statSync(env);
if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
  throw new Error('工作节点配置应为本人持有的私有文件，请检查路径并设置 chmod 600');
}
accessSync(env, constants.R_OK);
if (caFile) accessSync(resolve(caFile), constants.R_OK);
const worker = fileURLToPath(new URL('../worker.mjs', import.meta.url));
accessSync(worker, constants.R_OK);
const openclaw = execFileSync('/usr/bin/which', ['openclaw'], { encoding: 'utf8' }).trim();
if (!openclaw.startsWith('/')) throw new Error('请使用绝对路径配置 OpenClaw 所在的 PATH');
const path = [...new Set([dirname(process.execPath), dirname(openclaw),
  '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(':');
const log = resolve(dirname(worker), 'ops/clawpool-worker.log');
const xml = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
console.log(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>local.clawpool.worker</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(process.execPath)}</string>
    <string>--env-file=${xml(env)}</string>
    <string>${xml(worker)}</string>
  </array>
  <key>WorkingDirectory</key><string>${xml(dirname(worker))}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${xml(path)}</string>
    ${caFile ? `<key>NODE_EXTRA_CA_CERTS</key><string>${xml(resolve(caFile))}</string>` : ''}
  </dict>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>`);
