import {parseArgs} from 'node:util';
import {appClient,ClientFault} from './agent-client.mjs';

const help=`ClawPool 应用客户端
请先安全注入 CLAWPOOL_URL 与 CLAWPOOL_APP_TOKEN。
  node integrations/agent-cli.mjs capabilities
  node integrations/agent-cli.mjs capacity --capability brief
  node integrations/agent-cli.mjs submit --capability brief --request-id order-001 < prompt.txt
  node integrations/agent-cli.mjs get --id JOB_ID
  node integrations/agent-cli.mjs wait --id JOB_ID [--seconds 30]
  node integrations/agent-cli.mjs result --id JOB_ID
  node integrations/agent-cli.mjs cancel --id JOB_ID
  node integrations/agent-cli.mjs receipts --request-id order-001 --request-id order-002 [--include-output-warnings]
capacity 只查询新请求的设备和额度情况，请检查返回的 ready 字段。无法确认旧请求时用 receipts 核对。
提交只读取标准输入。取消只针对待审或排队任务。等待结束后，任务可能仍在执行。
result 只查询一次，成功且无警告才向标准输出写入原文，不追加换行。结果有警告时退出码为 4，请人工核查，勿自动重投。
--include-output-warnings 要求成功回执带上结果警告。任一非空警告都会返回退出码 4，请逐项核对。
回执按原请求号顺序返回，区分大小写，每次 1 至 50 个。未查到不代表未提交，缺失或需核查时请人工确认，勿自动重投。`;

async function promptText() {
  const chunks=[];
  let size=0;
  for await(const chunk of process.stdin) {
    size+=chunk.length;
    if(size>64000) throw new ClientFault('任务正文过大');
    chunks.push(chunk);
  }
  try { return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)); }
  catch { throw new ClientFault('任务正文需为 UTF-8'); }
}

async function run([action,...args]){
  if(!action || action==='--help'||action==='-h'){ console.log(help); return; }
  const options=new Map([
    ['capabilities',[]],['capacity',['capability']],['submit',['capability','request-id']],['get',['id']],['wait',['id','seconds']],['cancel',['id']],
    ['result',['id']],['receipts',['request-id','include-output-warnings']]
  ]);
  const keys=options.get(action);
  let values;
  try {
    if(!keys) throw Error();
    ({values}=parseArgs({args,options:Object.fromEntries(keys.map(k=>[k,{type:k==='include-output-warnings'?'boolean':'string',multiple:true}]))}));
    if(values['include-output-warnings']?.length>1)throw Error();
    if(action!=='receipts'&&keys.some(k=>values[k]?.length!==1 && (k!=='seconds'||values[k]))) throw Error();
  } catch { throw new ClientFault(help); }
  const client=appClient();
  const id=values.id?.[0];
  let result;
  if(action==='submit') result=await client.submit({
    capability:values.capability[0],requestId:values['request-id'][0],prompt:await promptText()
  });
  else if(action==='capacity')result=await client.capacity(values.capability[0]);
  else if(action==='receipts')result=await client.receipts({requestIds:values['request-id'],includeOutputWarnings:!!values['include-output-warnings']});
  else if(action==='wait'||action==='result'){
    const raw=values.seconds?.[0]??'30';
    result=action==='result'?await client.get(id):await client.wait(id,/^[1-9]\d{0,2}$/.test(raw)?Number(raw):NaN);
    if(['pending','queued','running'].includes(result.status)) process.exitCode=2;
    else if(result.status!=='succeeded') process.exitCode=3;
  } else if(action==='capabilities') result=await client.capabilities();
  else result=await client[action](id);
  if(result.outputWarning||action==='receipts'&&result.items.some(row=>row.outputWarning))process.exitCode=4;
  if(action==='result'){
    if(process.exitCode===2)console.error('任务尚未完成，请保留任务 ID，稍后再查询。');
    else if(process.exitCode===3)console.error('任务未成功，请人工核查，勿自动重投。');
    else if(process.exitCode===4)console.error('结果有警告（'+result.outputWarning+'），请停止自动处理并人工核查，勿重投。');
    else process.stdout.write(result.output);
    return;
  }
  console.log(JSON.stringify(result));
}
try { await run(process.argv.slice(2)); }
catch(e){ console.error(e instanceof ClientFault?e.message:'请求未确认，请核查任务'); process.exitCode=1; }
