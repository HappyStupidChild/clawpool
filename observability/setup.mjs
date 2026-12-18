// Execute only on the deployment host. Never print credentials or pass them by argv.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const [command, name, budget] = process.argv.slice(2);
const file = path => new URL(path, import.meta.url);
const token = () => randomBytes(32).toString('hex');
function create(path, values) {
  const content = Object.entries(values).map(([k,v])=>k+'='+v+'\n').join('');
  writeFileSync(file(path), content, {flag:'wx',mode:0o600});
  console.log('已创建 observability/' + path + '，权限 600。');
}
async function run() {
  if (command === 'monitor') {
    const metrics = process.env.METRICS_TOKEN ?? token();
    if (!/^[A-Za-z0-9_-]{32,256}$/.test(metrics)) throw Error('METRICS_TOKEN 格式无效');
    create('monitor.env', {METRICS_TOKEN:metrics, GRAFANA_PASSWORD:token()});
    return;
  }
  if (command === 'gateway') {
    create('gateway.env', {LITELLM_MASTER_KEY:'sk-'+token(), LITELLM_SALT_KEY:'sk-'+token(),
      LITELLM_DB_PASSWORD:token(), OPENAI_API_KEY:''});
    return;
  }
  if (command !== 'key' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name ?? '') ||
      !Number.isFinite(Number(budget)) || !(Number(budget)>0)) {
    throw Error('用法 node observability/setup.mjs monitor | gateway | key <节点名> <30天预算USD>');
  }
  const path = 'keys/'+name+'.env';
  mkdirSync(file('keys'), {recursive:true,mode:0o700});
  if (existsSync(file(path))) throw Error('密钥文件已存在，未调用网关');
  const {LITELLM_MASTER_KEY} = parseEnv(readFileSync(file('gateway.env'),'utf8'));
  if (!LITELLM_MASTER_KEY?.startsWith('sk-')) throw Error('请检查本机 gateway.env');
  const response = await fetch('http://127.0.0.1:4000/key/generate', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
    headers:{authorization:'Bearer '+LITELLM_MASTER_KEY,'content-type':'application/json'},
    body:JSON.stringify({key_alias:name, models:['pool-chat'], key_type:'llm_api',
      max_budget:Number(budget), budget_duration:'30d'})
  });
  if (!response.ok) throw Error('网关返回 HTTP '+response.status+'，请检查网关状态与密钥别名');
  const {key} = await response.json();
  if (typeof key !== 'string' || !/^sk-[A-Za-z0-9_-]+$/.test(key)) {
    throw Error('网关响应异常，请在管理端核对新密钥');
  }
  create(path, {LITELLM_API_KEY:key});
}
run().catch(error => {
  console.error(error.code === 'EEXIST' ? '配置文件已存在，未覆盖' : error.message);
  process.exitCode = 1;
});
