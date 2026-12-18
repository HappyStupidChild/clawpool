// Print to stdout for manual review only. No system inspection or installation.
import { powerPolicy } from '../lib/power.mjs';
try {
  if (process.argv.length!==5) throw Error('用法 node ops/power-policy.mjs <用户短名> <主机短名> <以英文逗号分隔的动作>');
  console.log(powerPolicy(...process.argv.slice(2)));
} catch (error) { console.error(error.message); process.exitCode=1; }
