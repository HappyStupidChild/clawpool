import { workerInstaller } from './lib/worker-installer.mjs';
import { dispatchSource, localDispatch } from './lib/dispatch-settings.mjs';
import { join, resolve } from 'node:path';

const { POOL_URL, WORKER_TOKEN, WORKER_ID } = process.env;
try {
  const persistent = process.env.WORKER_OUTBOX ?? '1';
  if (!['0','1'].includes(persistent)) throw Error('请将 WORKER_OUTBOX 设为 1 或 0');
  const options=localDispatch(process.env);
  const files=process.execArgv.filter(x=>x.startsWith('--env-file=')).map(x=>resolve(x.slice(11)));
  const directory=join(import.meta.dirname,'ops');
  let dispatch;
  if(files.length===1&&files[0]===join(directory,WORKER_ID+'.env')){
    const {readConfig}=await import('./ops/worker-settings.mjs');
    dispatch=dispatchSource(directory,process.env,readConfig);
    if(JSON.stringify(dispatch.read())!==JSON.stringify(options))
      throw Error('启动环境与本机接单设置不一致，请检查重复的环境变量。');
  }
  const installer=workerInstaller({root:import.meta.dirname,id:WORKER_ID,configured:!!dispatch,persistent:persistent==='1'});
  const startWorker=await installer.start().catch(()=>{
    throw Error('Worker 启动失败，请检查本机安装目录和版本，试运行失败后登录服务将恢复原版。');
  });
  const worker = startWorker({
    installer, directory:import.meta.dirname,
    startupLog: console.log,
    outboxDirectory: persistent==='1' ? import.meta.dirname : undefined,
    url: POOL_URL, token: WORKER_TOKEN, id: WORKER_ID,
    ...options, dispatch,
  });
  console.log(persistent==='1' ? '已启用本地加密结果补传，最长保留 24 小时' : '仅内存回传，重启后无法补传');
  const mode = process.env.WORKER_MANAGED === '1' ? '已开启受限管理' : '只读探测';
  console.log(`[${WORKER_ID}] ${mode}，本机默认并发 ${options.slots}，可调上限 ${options.slotCeiling}，等待探测与控制端确认`);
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
