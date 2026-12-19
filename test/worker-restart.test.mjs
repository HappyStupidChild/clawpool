import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createPoolServer} from '../lib/http.mjs';
import {ResultOutbox} from '../lib/outbox.mjs';
import {ReturnQueue} from '../lib/return-queue.mjs';
import {startWorker} from '../lib/worker.mjs';

const random=()=>randomBytes(32).toString('base64url');
const root=join(import.meta.dirname,'..');
function temporary(t) {
  const parent=join(root,'.local/tmp');
  mkdirSync(parent,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(parent,'restart-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  return dir;
}
async function waitUntil(predicate,label) {
  const end=Date.now()+10000;
  while (!predicate()) {
    assert.ok(Date.now()<end,'timed out waiting for '+label);
    await sleep(15);
  }
}
async function listen(server) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
async function close(server){
  const closed=once(server,'close');
  server.close();
  server.closeAllConnections();
  await closed;
}
const program=`import {startWorker} from './lib/worker.mjs';
  startWorker({url:process.env.URL,token:process.env.TOKEN,id:'mini',agents:['main'],
    mock:true,heartbeatMs:90,intervalMs:50,mockDelayMs:20,outboxDirectory:process.env.HOME});`;

for(const scenario of ['current lease','expired lease','lost acknowledgment']) {
  test('durable result after process death with '+scenario,async t=>{
    const directory=temporary(t);
    const token=random();
    let offset=0;
    const {server,pool}=createPoolServer({admin:random(),workers:{mini:token},demo:true,
      clock:()=>Date.now()+offset,recoveryEnv:{}});
    await listen(server);
    let interrupted=false,restarted=false,conflict=false,claimed=0;
    const receipts=[];
    const proxy=createServer((req,res)=>{
      const verb=req.url.split('/').at(-1);
      if(verb==='finish'&&!restarted&&scenario!=='lost acknowledgment'){
        req.resume();
        res.writeHead(503).end();
        interrupted=true;
        return;
      }
      const end=res.end;
      res.end=function (data,...args) {
        if(verb==='heartbeat'&&restarted&&res.statusCode===409)conflict=true;
        if(verb==='claim'&&res.statusCode===200&&JSON.parse(data).job)claimed++;
        if(verb==='finish'&&res.statusCode===200) {
          // Let the transaction commit, then drop the entire response.
          if(!restarted){ interrupted=true; res.destroy(); return res; }
          receipts.push(JSON.parse(data));
        }
        return end.call(res,data,...args);
      };
      server.emit('request',req,res);
    });
    const origin=await listen(proxy);
    let child;
    function launch(){
      child=spawn(process.execPath,['--input-type=module','-e',program],{cwd:root,stdio:'ignore',
        env:{HOME:directory,TMPDIR:directory,TOKEN:token,URL:origin,PATH:process.env.PATH}});
    }
    async function kill(){
      if(!child||child.exitCode!==null||child.signalCode!==null)return;
      const exited=once(child,'exit');
      child.kill('SIGKILL');
      await exited;
    }
    t.after(async()=>{await kill();await close(proxy);await close(server);});
    const prompt='restart-'+random();
    const {id}=pool.create({agent:'main',pin:'mini',prompt});
    launch();
    await waitUntil(()=>interrupted,'first upload');
    await kill();
    const outbox=new ResultOutbox({directory,id:'mini',origin,token});
    try{
      assert.equal(outbox.stats().pending,1);
      const [{body}]=outbox.page();
      assert.equal(body.jobId,id);
      assert.ok(body.output.includes(prompt));
      assert.equal(readFileSync(join(directory,'data/worker-results/outbox.sqlite')).includes(prompt),false);
    } finally {outbox.close();}
    const late=scenario==='expired lease', duplicate=scenario==='lost acknowledgment';
    assert.equal(pool.get(id).status,duplicate?'succeeded':'running');
    restarted=true;
    if(late||duplicate) offset=46000;
    launch();
    if(!late&&!duplicate) {
      await waitUntil(()=>conflict,'old instance safety window');
      assert.deepEqual(receipts,[]);
      offset=21000;
    }
    await waitUntil(()=>receipts.length && pool.nodes()[0].delivery?.pending===0 &&
      pool.nodes()[0].ready,'confirmed replay and healthy heartbeat');
    await kill();
    assert.deepEqual(receipts,[late?{ok:true,late:true}:duplicate?{ok:true,duplicate:true}:{ok:true}]);
    const original=pool.get(id);
    assert.equal(original.status,late?'review':'succeeded');
    assert.equal(original.output.includes(prompt),!late);
    assert.equal(original.attempts,1);
    assert.equal(claimed,1);
    assert.equal(pool.sql('SELECT count(*) n FROM usage_runs').get().n,1);
    assert.equal(pool.sql('SELECT count(*) n FROM late_reports').get().n,+late);
    if(late)assert.ok(pool.sql('SELECT output FROM late_reports').get().output.includes(prompt));
    const reopened=new ResultOutbox({directory,id:'mini',origin,token});
    try{assert.equal(reopened.stats().pending,0);}finally{reopened.close();}
  });
}

for(const reason of ['unsupported controller','unusable storage']) {
  test(reason+' prevents claims but preserves diagnostic heartbeats',async t=>{
    const directory=temporary(t);
    if(reason==='unusable storage')writeFileSync(join(directory,'data'),'fixture');
    const reports=[];
    let claims=0;
    const server=createServer(async(req,res)=>{
      let raw='';
      for await(const data of req)raw+=data;
      if(req.url.endsWith('/heartbeat'))reports.push(JSON.parse(raw).delivery);
      else claims++;
      res.end(JSON.stringify({ok:true,...(reason==='unusable storage'?{deliveryProtocol:1}:{})}));
    });
    const worker=startWorker({url:await listen(server),token:random(),id:'mini',agents:['main'],
      mock:true,outboxDirectory:directory,heartbeatMs:80,intervalMs:20,log(){}});
    try {
      await waitUntil(()=>reports.length>=3,'worker diagnostics');
      assert.ok(reports.at(-1).fault && reports.at(-1).blocked);
      assert.equal(claims,0);
    } finally {await worker.stop();await close(server);}
  });
}

test('recovery isolates individual conflicts but bounds traffic on transport and authentication failures',async t=>{
  const directory=temporary(t),token=random(),origin='http://127.0.0.1:4321';
  const options={directory,id:'mini',token,origin,signal:new AbortController().signal,log(){}};
  const entries=Array.from({length:9},(_,i)=>({jobId:'job-'+i,lease:'lease-'+i,ok:true,output:'result'}));
  const store=new ResultOutbox(options);
  try { for(const entry of entries)store.put(entry); } finally {store.close();}
  async function recover(statuses,expected,pending) {
    const calls=[];
    const queue=new ReturnQueue({...options,post:async(action,body)=>{
      calls.push({action,body});
      const status=statuses[calls.length-1];
      if(status)throw Object.assign(Error('fixture'),{status});
    }});
    assert.ok(queue.blocked);
    queue.connected(1);
    queue.connected(1);
    await queue.close();
    assert.equal(calls.length,expected);
    assert.ok(calls.every(c=>c.action==='finish' && c.body.durable===true));
    const db=new ResultOutbox(options);
    try{assert.equal(db.stats().pending,pending);}finally{db.close();}
  }
  await recover([409,503,503,503],4,9);
  await recover([401,401,401,401],4,9);
  await recover([409],9,1);
  await recover([],1,0);
});
