import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { registerHooks } from 'node:module';
import { dirname, delimiter, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { executeOpenClaw, executeAttempt, startWorker } from '../lib/worker.mjs';
import { createPoolServer } from '../lib/http.mjs';
import { ResultOutbox } from '../lib/outbox.mjs';
import { ReturnQueue } from '../lib/return-queue.mjs';
import { artifactMaxBytes, validArtifact, validPublishName } from '../lib/protocol.mjs';

const one = {id:'report',name:'复核 "二月" 账单.PDF',data:'AAH/'};
const two = {id:'review',name:'另一个文件.unknown',data:'YQ=='};
const job = {id:'task-01',agent:'main',lease:'lease-01',timeoutSec:10,prompt:'复核',attachments:[one,two]};
const signal = () => new AbortController().signal;

// The process below reads real bytes from the paths that reached stdin. No
// OpenClaw installation, Gateway, user workspace or model key is involved.
async function fixture(t) {
  const root = join(import.meta.dirname,'../.local/tmp');
  await mkdir(root,{recursive:true});
  const dir = await mkdtemp(join(root,'worker-handoff-'));
  const tmp = join(dir,'测试 临时文件');
  await mkdir(tmp);
  const previous = new Map();
  const env = (key,value) => {
    if (!previous.has(key)) previous.set(key,process.env[key]);
    process.env[key] = value;
  };
  t.after(async () => {
    for (const [key,value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir,{recursive:true,force:true});
  });
  env('TMPDIR',tmp);
  env('HOME',dir);
  env('WORKER_TOKEN','unused-worker-value');
  env('ADMIN_TOKEN','unused-controller-value');
  env('PATH',[dir,dirname(process.execPath),'/usr/bin','/bin'].join(delimiter));
  const command = join(dir,'openclaw');
  await writeFile(command, [
    '#!/usr/bin/env node',
    'import fs from "node:fs"; import path from "node:path";',
    'const input=fs.readFileSync(0,"utf8");',
    'const lines=input.split("\\n");',
    'const pub=JSON.parse(lines.find(line=>line.startsWith("{\\"name\\":"))||"null");',
    'const files=input.includes("只读参考资料")?JSON.parse(lines.at(-1)):[];',
    'const folder=files.length?path.dirname(files[0].path):null;',
    'if(process.env.WORKER_TOKEN||process.env.ADMIN_TOKEN||process.argv.some(arg=>arg.includes(process.env.TMPDIR)))process.exit(7);',
    'if(files.length&&(!input.includes("禁止执行")||path.dirname(folder)!==process.env.TMPDIR))process.exit(8);',
    'const out=pub&&path.dirname(pub.path);',
    'if(pub&&(!input.includes("指定交付文件")||path.dirname(out)!==process.env.TMPDIR||out===folder||',
    '  path.basename(pub.path)!=="result.pdf"||(fs.statSync(out).mode&511)!==448))process.exit(15);',
    'const attrs=files.map(({index,name,path:p})=>{',
    '  if(!path.isAbsolute(p)||path.dirname(p)!==folder||!fs.lstatSync(p).isFile())process.exit(9);',
    '  const bytes=fs.readFileSync(p);',
    '  return {index,name,path:p,mode:fs.statSync(p).mode&511,size:bytes.length,prefix:[...bytes.subarray(0,3)]};',
    '});',
    'if(input.startsWith("failed"))process.exit(2);',
    'if(input.startsWith("wait")){fs.writeFileSync(path.join(folder||out,"started"),"");setInterval(()=>{},1000);}',
    'else if(input.startsWith("publish:")){',
    '  const mode=lines[0].slice(8), data=Buffer.from([11,42,255]), other=path.join(out,"other.pdf");',
    '  if(mode==="swap"){fs.renameSync(out,out+".old");fs.mkdirSync(out,{mode:448});}',
    '  if(mode==="missing")fs.writeFileSync(other,data);',
    '  else if(mode==="empty")fs.writeFileSync(pub.path,"");',
    '  else if(mode==="over")fs.writeFileSync(pub.path,Buffer.alloc(1048577));',
    '  else if(mode==="directory")fs.mkdirSync(pub.path);',
    '  else if(mode==="symlink"){fs.writeFileSync(other,data);fs.symlinkSync(other,pub.path);}',
    '  else if(mode==="hardlink"){fs.writeFileSync(other,data);fs.linkSync(other,pub.path);}',
    '  else fs.writeFileSync(pub.path,data);',
    '  const text=mode==="long"?"x".repeat(64001):mode==="missing"?other:mode==="blank"?" ":"完成 "+pub.path;',
    '  console.log(JSON.stringify({payloads:[{text,...(mode==="media"?{mediaUrl:pub.path}:{})}]}));',
    '}',
    'else if(input.startsWith("撰写")||input.startsWith("核对")){',
    '  const first=input.startsWith("撰写");',
    '  if(process.argv[process.argv.indexOf("--agent")+1]!== (first?"writer":"checker"))process.exit(10);',
    '  if(path.basename(process.env.HOME)!==(first?"a":"b"))process.exit(11);',
    '  if(!input.includes("共同背景-7221")||!input.includes("参考文本-1881"))process.exit(12);',
    '  if(!first&&!input.includes("已整理-8421"))process.exit(13);',
    '  if(attrs.length!==(first?1:2)||attrs[0].size!==3||attrs[0].prefix.join()!=="0,1,255")process.exit(14);',
    '  const expected=Buffer.alloc(1048576,245);expected.set([11,42,255]);',
    '  if(first){if(pub?.name!=="汇总.PDF")process.exit(16);fs.writeFileSync(pub.path,expected);}',
    '  else if(pub||attrs[1].name!=="汇总.PDF"||attrs[1].mode!==256||!fs.readFileSync(attrs[1].path).equals(expected))process.exit(17);',
    '  console.log(JSON.stringify({payloads:[{text:first?"已整理-8421":"复核成功"}]}));',
    '}',
    'else console.log(JSON.stringify({payloads:[{text:JSON.stringify({attrs,mode:fs.statSync(folder).mode&511})}]}));'
  ].join('\n'),{mode:0o700});
  const run = (task,abort = signal(),launch) =>
    executeAttempt(task,abort,usage=>executeOpenClaw(task,abort,command,usage,launch));
  const clean = async () => assert.deepEqual(await readdir(tmp),[]);
  return {dir,tmp,env,run,clean};
}

test('attachments are byte-exact, privately staged, never named by the sender and removed before returning',async t=>{
  const {tmp,run,clean} = await fixture(t);
  const folders = new Set();
  const launch = async invoke => {
    for (const sub of await readdir(tmp)) folders.add(sub);
    return invoke();
  };
  const task = {...job,attachments:[one,two,{...two,id:'second-pdf',name:one.name}]};
  const results = await Promise.all([run(task,signal(),launch),run(task,signal(),launch)]);
  assert.equal(folders.size,2);
  for (const result of results) {
    assert.equal(result.ok,true);
    assert.ok(!result.output.includes(tmp));
    assert.deepEqual(JSON.parse(result.output),{
      mode:0o700,
      attrs:[
        {index:1,name:one.name,path:'[本次任务临时目录]/01.pdf',mode:0o400,size:3,prefix:[0,1,255]},
        {index:2,name:two.name,path:'[本次任务临时目录]/02.bin',mode:0o400,size:1,prefix:[97]},
        {index:3,name:one.name,path:'[本次任务临时目录]/03.pdf',mode:0o400,size:1,prefix:[97]},
      ],
    });
  }
  await clean();
});

test('limits apply to the combined decoded size, including the final base64 quantum',async t=>{
  const {run,clean} = await fixture(t);
  const size = 5 * 1024 * 1024;
  const full = {...one,data:Buffer.alloc(size,255).toString('base64')};
  const result = await run({...job,attachments:[full]});
  assert.equal(result.ok,true);
  assert.equal(JSON.parse(result.output).attrs[0].size,size);
  await clean();
  let launched = false;
  for (const attachments of [
    [full,two],[{...one,data:Buffer.alloc(size+1).toString('base64')}],
    Array.from({length:7},(_,i)=>({...one,id:'d'+i})),
    null,{},'unexpected',[null],[one,one],[{...one,id:'not an ID'}],
    ...['/bad.pdf','../name','path\\name','.','..','name\u202E.pdf','name\n.pdf','\ud800'].map(name=>[{...one,name}]),
    ...['','YA=','YQ==   \n','YQ-_','YR==',null].map(data=>[{...one,data}]),
  ]) {
    const result = await run({...job,attachments},signal(),()=>{launched=true;});
    assert.equal(result.ok,false);
    assert.match(result.output,/任务附件无效/);
  }
  assert.equal(launched,false);
  await clean();
});

async function until(condition) {
  const end=Date.now()+8000;
  while (!await condition()) {
    assert.ok(Date.now()<end,'fixture did not reach expected state');
    await sleep(15);
  }
}

test('post-staging guard, aborted child and nonzero CLI exit all clean the private directory',async t=>{
  const {tmp,run,clean} = await fixture(t);
  const denied = await run(job,signal(),()=>{throw Error('dispatch changed');});
  assert.equal(denied.ok,false);
  assert.equal(denied.output,'dispatch changed');
  await clean();
  const failed = await run({...job,prompt:'failed'});
  assert.equal(failed.uncertain,true);
  assert.ok(!failed.output.includes(tmp));
  await clean();
  const cancel = new AbortController();
  const pending = run({...job,prompt:'wait'},cancel.signal);
  try {
    await until(async()=>{
      const [sub] = await readdir(tmp);
      return sub && (await readdir(join(tmp,sub))).includes('started');
    });
  } finally { cancel.abort(); }
  const stopped = await pending;
  assert.equal(stopped.uncertain,true);
  assert.ok(!stopped.output.includes(tmp));
  await clean();
});

test('filesystem errors never expose a local path and text-only tasks never require staging',async t=>{
  const {tmp,env,run,clean} = await fixture(t);
  env('TMPDIR',join(tmp,'missing'));
  const failed = await run(job);
  assert.equal(failed.ok,false);
  assert.match(failed.output,/无法准备临时附件/);
  assert.ok(!failed.output.includes(tmp));
  const unchanged = await run({...job,attachments:[]},signal(),()=>'unchanged');
  assert.equal(unchanged.output,'unchanged');
  await clean();
});

test('only the requested regular file and a complete text response are eligible for publication',async t=>{
  const {run,clean,tmp}=await fixture(t);
  const task={...job,prompt:'publish:ok',attachments:undefined,publish:'汇总.PDF'};
  for(const attachments of [undefined,job.attachments]) {
    const success=await run({...task,attachments});
    assert.equal(success.ok,true,success.output);
    assert.equal(success.output,'完成 [本次任务交付目录]/result.pdf');
    assert.deepEqual(success.artifact,{name:task.publish,data:Buffer.from([11,42,255]).toString('base64')});
    await clean();
  }
  for(const mode of ['missing','empty','over','directory','symlink','hardlink','long','media','blank']) {
    const failure=await run({...task,prompt:'publish:'+mode});
    assert.equal(failure.uncertain,true,mode);
    assert.equal('ok' in failure,false);
    assert.equal('artifact' in failure,false);
    assert.match(failure.output,/交付|未返回文本/);
    assert.ok(!failure.output.includes(tmp));
    await clean();
  }
  const cancel=new AbortController();
  const pending=run({...task,prompt:'wait'},cancel.signal);
  try {
    await until(async()=>{
      const [sub]=await readdir(tmp);
      return sub&&(await readdir(join(tmp,sub))).includes('started');
    });
  } finally { cancel.abort(); }
  const stopped=await pending;
  assert.equal(stopped.uncertain,true);
  assert.equal('artifact' in stopped,false);
  await clean();
  const changed=await run({...task,prompt:'publish:swap'});
  assert.equal(changed.uncertain,true);
  assert.equal('artifact' in changed,false);
  assert.equal((await readdir(tmp)).length,2,'a replaced directory must not be removed');
});

test('invalid publication labels are rejected before launching a child',async t=>{
  const {run,clean}=await fixture(t);
  for(const ext of ['pdf','docx','xlsx','pptx','png','jpg','jpeg','txt','md','csv','json'])
    assert.equal(validPublishName('结果.'+ext.toUpperCase()),true);
  assert.equal(validPublishName('x'.repeat(96)+'.pdf'),true);
  let launched=false;
  for(const publish of [null,1,{},['job.pdf'],'','x','x.'.repeat(51)+'pdf','x'.repeat(97)+'.pdf',
    '.pdf','x.sh','a.docm','../a.pdf','a\\b.pdf','a:b.pdf',' x.pdf','x.pdf ','x\n.pdf','x\u202e.pdf','\ud800.pdf']) {
    const result=await run({...job,publish},signal(),()=>{launched=true;});
    assert.equal(result.ok,false);
    assert.match(result.output,/交付文件名无效/);
  }
  assert.equal(launched,false);
  await clean();
});

test('outbox preserves a full-size artifact on restart, rejects incomplete results and replays in bounded batches',async t=>{
  const {dir}=await fixture(t);
  const options={directory:dir,id:'worker-a',origin:'http://127.0.0.1',token:'x'.repeat(40)};
  const artifact={name:'汇总.PDF',data:Buffer.alloc(artifactMaxBytes,195).toString('base64')};
  const report={jobId:'job-1',lease:'lease',ok:true,output:'汇总'+'\x01'.repeat(63998),artifact};
  const bad=[undefined,null,{},'not a file',{...artifact,path:'other.pdf'},{...artifact,size:1},
    {...artifact,name:'../file.pdf'},...['',42,'YR==','YQ=','YQ==\n',Buffer.alloc(artifactMaxBytes+1).toString('base64')]
      .map(data=>({...artifact,data}))];
  const box=new ResultOutbox(options);
  const reports=[report,...Array.from({length:5},(_,index)=>({
    ...report,jobId:'extra-'+index,output:'完成',artifact:{...artifact,data:'YQ=='},
  }))];
  try {
    for(const item of bad) {
      assert.equal(validArtifact(item),false);
      assert.throws(()=>box.put({...report,artifact:item}),/回传协议/);
    }
    for(const output of ['', ' ', '输出\0','文本\n[结果过长，已截断]','文本\n[仅返回文本，附件未传输]'])
      assert.throws(()=>box.put({...report,output}),/回传协议/);
    assert.throws(()=>box.put({...report,ok:false}),/回传协议/);
    const {ok,...rest}=report;
    assert.throws(()=>box.put({...rest,uncertain:true}),/回传协议/);
    const keys=reports.map(row=>box.put(row));
    assert.equal(box.put(report),keys[0]);
    assert.throws(()=>box.put({...report,artifact:reports[1].artifact}),/不同的结果/);
    assert.deepEqual(box.page(2,new Set(keys.slice(0,4))).map(row=>row.key),keys.slice(4));
  } finally { box.close(); }
  const disk=await readFile(join(dir,'data','worker-results','outbox.sqlite'));
  assert.ok(!disk.includes(artifact.name)&&!disk.includes(artifact.data.slice(0,48)));
  const sent=[];
  const queue=new ReturnQueue({...options,log(){},signal:signal(),post:async(action,body)=>sent.push({action,body})});
  try {
    assert.equal(queue.report().pending,reports.length);
    queue.connected(1);
    await until(()=>!queue.blocked);
    assert.equal(queue.report().pending,0);
    assert.deepEqual(sent,reports.map(body=>({action:'finish',body:{...body,durable:true}})));
  } finally { await queue.close(); }
});

test('a mock Worker advertises no file support and never runs a claim containing files',async t=>{
  const {clean}=await fixture(t);
  const calls=[];
  let sent=false,receipt;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const verb=url.split('/').at(-1),body=JSON.parse(init.body);
    calls.push({verb,body});
    if (verb==='finish')receipt=body;
    if (verb==='claim'&&!sent) {
      sent=true;
      return {ok:true,json:async()=>({job})};
    }
    return {ok:true,json:async()=>({ok:true})};
  });
  const worker=startWorker({url:'http://127.0.0.1',id:'test-node',agents:['main'],slots:1,
    token:'x'.repeat(40),mock:true,intervalMs:10,heartbeatMs:30,log(){}});
  try { await until(()=>receipt); } finally { await worker.stop(); }
  assert.equal(receipt.ok,false);
  assert.match(receipt.output,/模拟执行机不接收任务附件/);
  assert.ok(calls.some(({verb})=>verb==='heartbeat'));
  assert.ok(calls.every(({body})=>!('acceptsAttachments' in body)));
  await clean();
});

// Keep real launch, environment filtering and claim handling. Substitute
// only inventory discovery so this test never inspects a host's Gateway.
const entry = new URL('../lib/worker.mjs?handoff-test',import.meta.url);
const inventory = [
  'export {cliEnvironment} from '+JSON.stringify(new URL('./machine.mjs',entry).href)+';',
  'export const createMachine=({id,agents})=>({setDispatch(){},roster:agents,',
  'get snapshot(){return {ready:true,gateway:true,checkedAt:Date.now(),',
  'fingerprint:id[0].repeat(64),agents:agents.map(id=>({id})),skills:[]}}});',
].join('\n');
const inventoryUrl='data:text/javascript,'+encodeURIComponent(inventory);

test('a real dispatch loop advertises file capability on heartbeat and claim, then removes files before finish',async t=>{
  const {tmp,env,clean}=await fixture(t);
  env('WORKER_MANAGED','0');
  const hook=registerHooks({resolve(specifier,context,next){
    if (context.parentURL===entry.href && specifier==='./machine.mjs')
      return {url:inventoryUrl,shortCircuit:true};
    return next(specifier,context);
  }});
  let real;
  try { real=await import(entry.href); } finally { hook.deregister(); }
  const calls=[],lines=[];
  let sent=false,receipt,staged;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const verb=url.split('/').at(-1),body=JSON.parse(init.body);
    calls.push({verb,body});
    let reply={ok:true};
    if (verb==='finish') {
      staged=await readdir(tmp);
      receipt=body;
    }
    if (verb==='claim'&&!sent) {
      sent=true;
      reply={job};
    }
    return {ok:true,json:async()=>reply};
  });
  const worker=real.startWorker({url:'http://127.0.0.1',id:'test-node',agents:['main'],slots:1,
    token:'x'.repeat(40),intervalMs:10,heartbeatMs:30,log:line=>lines.push(line)});
  try { await until(()=>receipt); } finally { await worker.stop(); }
  assert.equal(receipt.ok,true);
  assert.deepEqual(staged,[]);
  assert.equal(JSON.parse(receipt.output).attrs.length,2);
  assert.ok(calls.some(({verb})=>verb==='heartbeat'));
  assert.ok(calls.some(({verb})=>verb==='claim'));
  assert.ok(calls.every(({verb,body})=>body.acceptsAttachments===(verb==='finish'?undefined:true)));
  assert.ok(!JSON.stringify({calls,lines}).includes(tmp));
  await clean();
});

test('two separate Worker processes carry text and a binary file through real HTTP jobs and a workflow',async t=>{
  const {dir}=await fixture(t);
  await symlink(process.execPath,join(dir,'node'));
  const admin='z'.repeat(42),workers={a:'a'.repeat(43),b:'b'.repeat(44)};
  const {server,pool}=createPoolServer({file:':memory:',workers,admin,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  const children=[];
  const program=[
    'import {registerHooks} from "node:module";',
    'const entry='+JSON.stringify(entry.href)+';',
    'registerHooks({resolve(specifier,context,next){',
    '  if(context.parentURL===entry&&specifier==="./machine.mjs")return {shortCircuit:true,url:'+JSON.stringify(inventoryUrl)+'};',
    '  return next(specifier,context);',
    '}});',
    'const {startWorker}=await import(entry);',
    'const {ID,URL,WORKER_TOKEN,AGENT}=process.env;',
    'const worker=startWorker({id:ID,url:URL,token:WORKER_TOKEN,agents:[AGENT],slots:1,heartbeatMs:100,intervalMs:30,outboxDirectory:process.env.HOME});',
    'process.once("SIGTERM",async()=>{await worker.stop()});',
  ].join('\n');
  async function start(id,agent) {
    const home=join(dir,id),tmp=join(home,'tmp');
    await mkdir(tmp,{recursive:true,mode:0o700});
    const child=spawn(process.execPath,['--input-type=module','-e',program],{
      cwd:home,env:{HOME:home,TMPDIR:tmp,PATH:dir,URL:url,WORKER_TOKEN:workers[id],ID:id,AGENT:agent},
      stdio:'ignore',
    });
    children.push({child,tmp});
  }
  async function post(path,body) {
    const r=await fetch(url+'/api/'+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{authorization:'Bearer '+admin,'content-type':'application/json'},body:JSON.stringify(body)});
    const data=await r.json();
    assert.ok(r.ok,path+' '+r.status+' '+(data.error||''));
    return data;
  }
  async function result(id,node,output) {
    await until(()=>!['queued','running'].includes(pool.get(id).status));
    const record=pool.get(id);
    assert.equal(record.node,node);
    assert.equal(record.status,'succeeded',record.output);
    assert.equal(record.output,output);
  }
  try {
    await start('a','writer');
    await start('b','checker');
    await until(()=>{
      assert.ok(children.every(({child})=>child.exitCode===null&&!child.signalCode));
      const nodes=pool.nodes({readOnly:true});
      return nodes.length===2&&nodes.every(n=>n.ready&&n.machine.acceptsAttachments);
    });
    const binary=await post('files',{name:one.name,kind:'file',data:one.data});
    const doc=await post('files',{name:'要点.md',kind:'knowledge',data:Buffer.from('参考文本-1881').toString('base64')});
    const shared={context:'共同背景-7221',files:[binary.id,doc.id]};
    const first={agent:'writer',pin:'a',prompt:'撰写',handoff:{publish:'汇总.PDF'}};
    const next={agent:'checker',pin:'b',prompt:'核对'};
    const source=await post('jobs',{...first,handoff:{...shared,...first.handoff}});
    await result(source.id,'a','已整理-8421');
    const follow=await post('jobs',{...next,handoff:{...shared,jobs:[source.id]}});
    await result(follow.id,'b','复核成功');
    const workflow=await post('workflows',{name:'跨设备复核',shared,steps:[first,next]});
    const read=()=>pool.sql('SELECT status FROM workflows WHERE id=?').get(workflow.id).status;
    await until(()=>read()!=='running');
    assert.equal(read(),'succeeded');
    const jobs=pool.sql('SELECT jobId FROM workflow_jobs WHERE workflowId=? ORDER BY step').all(workflow.id);
    assert.equal(jobs.length,2);
    await result(jobs[0].jobId,'a','已整理-8421');
    await result(jobs[1].jobId,'b','复核成功');
    for (const {tmp} of children) assert.deepEqual(await readdir(tmp),[]);
  } finally {
    await Promise.all(children.map(async({child})=>{
      if (child.exitCode!==null||child.signalCode)return;
      const stopped=once(child,'exit');
      child.kill('SIGTERM');
      await stopped;
    }));
    await new Promise(resolve=>server.close(resolve));
  }
});
