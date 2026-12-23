import {createPoolServer} from './lib/http.mjs';
import {loadNoticeTransport} from './lib/ntfy.mjs';
import {startSnapshots} from './lib/snapshot.mjs';
import {planListeners} from './lib/listeners.mjs';
process.umask(0o077);
const { HOST='127.0.0.1', PORT='4310', DB_PATH='data/clawpool.db',
  ADMIN_TOKEN, WORKER_TOKENS, METRICS_TOKEN } = process.env;

function listen(server,port,host) {
  return new Promise((resolve,reject)=>{
    const fail=e=>reject(Error('无法启动监听 '+host+' '+port+' '+(e.code||'请核对绑定地址和端口')));
    server.once('error',fail);
    server.listen(port,host,()=>{
      server.removeListener('error',fail);
      resolve();
    });
  });
}

async function start(){
  let workers;
  try { workers = JSON.parse(WORKER_TOKENS); }
  catch { throw new Error('请先用 node ops/init.mjs 生成配置，并在启动时加载 ops/server.env'); }
  if (!/^\d+$/.test(PORT) || +PORT < 1 || +PORT > 65535) throw new Error('端口不合法');
  const integration = process.env.INTEGRATION_TOKEN ? {
    token:process.env.INTEGRATION_TOKEN, agent:process.env.INTEGRATION_AGENT, pin:process.env.INTEGRATION_PIN
  } : null;
  let integrations;
  try {integrations=JSON.parse(process.env.INTEGRATIONS||'[]');}
  catch {throw Error('请检查 INTEGRATIONS 数组');}
  const plan=planListeners();
  const appUrl=process.env.APP_URL||plan.find(x=>x.kind==='APP')?.url;
  const mobileUrl=URL.parse(plan.find(x=>x.kind==='MOBILE')?.url)?.origin;
  const worker=plan.find(x=>x.kind==='WORKER');
  // A wildcard bind is a listener, never a usable address to hand to a Mac.
  const workerOrigin=URL.parse(worker?.url);
  const workerUrl=process.env.WORKER_URL||(workerOrigin&&!['0.0.0.0','[::]','[::ffff:0:0]'].includes(workerOrigin.hostname)
    ?workerOrigin.origin:undefined);
  let noticeTransport=null;
  try {noticeTransport=loadNoticeTransport();}
  catch {
    console.error('手机提醒配置无效，已关闭并清除旧订阅偏好。请运行 node ops/ntfy.mjs --check 核对。');
  }
  const ha=process.env.CLAWPOOL_HA_CLUSTER||process.env.CLAWPOOL_HA_NODE||process.env.CLAWPOOL_HA_DIR?
    await (await import('./enterprise/cluster.mjs')).joinCluster():null;
  const {server,pool} = createPoolServer({file:ha?.file??DB_PATH,
    observerKey:process.env.SNAPSHOT_KEY,observerUrl:process.env.CLAWPOOL_OBSERVER_URL,observerToken:process.env.CLAWPOOL_OBSERVER_TOKEN,localStatusFile:process.env.CLAWPOOL_STATUS_FILE, workers, integration, integrations,noticeTransport,
    tlsCertificates:plan.map(entry=>entry.certificate),
    appUrl,workerUrl,mobileUrl,admin:ADMIN_TOKEN,metrics:METRICS_TOKEN});
  const dedicated=[];
  let stopSnapshots,stopping=false;
  const close=listener=>new Promise(resolve=>listener.close(resolve));
  async function stop(){
    if(stopping) return;
    stopping=true;
    // The main listener owns the database. Drain all HTTPS handlers before closing it.
    await Promise.all(dedicated.map(close));
    await stopSnapshots?.();
    await close(server);
    if(ha){
      await ha.stop();
      pool.close();
      await ha.close();
    }
  }
  try {
    await ha?.start(pool);
    for(const entry of plan) dedicated.push(entry.create(server));
    stopSnapshots=startSnapshots(pool);
    if(process.env.CLAWPOOL_WORKER_RELEASE_OFFLINE!=='1')pool.workerReleases.start();
    await listen(server,+PORT,HOST==='localhost'?'127.0.0.1':HOST);
    for(const [i,{host,port}] of plan.entries()) await listen(dedicated[i],port,host);
  } catch(e){
    await stop();
    throw e;
  }
  const labels={WORKER:'Worker 接入地址',APP:'第三方应用入口',MOBILE:'手机管理地址（仅可信内网或 VPN）'};
  console.log('ClawPool 管理端已启动', HOST, PORT);
  if(noticeTransport)console.log('手机提醒已配置，请由用户在「我的关注」中确认接收。');
  for(const entry of plan) console.log(labels[entry.kind],entry.url);
  for (const event of ['SIGTERM','SIGINT']) process.once(event,stop);
}
try {await start();}
catch(e){
  if(process.env.CLAWPOOL_HA_CLUSTER||process.env.CLAWPOOL_HA_NODE||process.env.CLAWPOOL_HA_DIR){
    console.error('主备启动失败，未以单机模式运行',e.code||e.name);
    process.exit(1);
  }
  console.error(e.message);process.exitCode=1;
}
