import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from '../lib/pool.mjs';
import { Workflows } from '../lib/business.mjs';
import { run } from '../integrations/paperclip.mjs';

const steps=[{agent:'writer',prompt:'总结'},{agent:'review',prompt:'复核',tag:'web'}];
const spec={name:'简报',steps,requestId:'first'};
function setup(t,file=':memory:') {
  let now=100_000;
  const p=new Pool({file,clock:()=>now});
  t.after(()=>{if (p.db.isOpen) p.close()});
  const w=new Workflows(p);
  const beat=()=>p.heartbeat({id:'n',agents:['writer','review'],tags:['web'],slots:1,mock:false,cpu:3,memory:8,running:[]});
  beat();
  const complete=(job,output,ok=true)=>p.finish({id:'n',jobId:job.id,lease:job.lease,ok,output});
  return {p,w,complete,lose:()=>{now+=50000; p.expire(); beat();}};
}
test('workflow commits each step once across restart, isolates request IDs and truncates long intermediate input',t=>{
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true});
  const dir=mkdtempSync(join(tmp,'business-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'pool.db');
  const a=setup(t,file);
  const start=a.w.start(spec,'owner');
  assert.deepEqual(a.w.start(spec,'owner'),start);
  assert.throws(()=>a.w.start({...spec,name:'改名'},'owner'),{status:409});
  const first=a.p.claim('n').job;
  a.complete(first,'原文'+'🛰'.repeat(10000));
  a.p.close();
  const {p,w,complete}=setup(t,file);
  w.tick(); w.tick();
  assert.equal(w.list()[0].step,2);
  assert.equal(p.state().jobs.length,2);
  const second=p.claim('n').job;
  assert.equal(second.agent,'review');
  assert.match(second.prompt,/复核[\s\S]*原文[\s\S]*已截断/);
  assert.ok(second.prompt.length<=16000 && second.prompt.isWellFormed());
  complete(second,'核对完成');
  w.tick();
  assert.equal(w.list()[0].output,'核对完成');
  assert.equal(w.list()[0].status,'succeeded');
  assert.notEqual(w.start(spec,'other').id,start.id);
});
test('workflow stops on orphaned, cancelled and failed tasks, corrupt row cannot block another',t=>{
  const {p,w,complete,lose}=setup(t);
  assert.throws(()=>w.start({...spec,steps:[steps[0],{agent:'x',prompt:' '}]},'a'));
  assert.equal(p.state().jobs.length,0);
  const {id}=w.start(spec,'a');
  const initial=p.claim('n').job;
  lose(); w.tick();
  assert.equal(w.list()[0].status,'review');
  assert.equal(p.claim('n').job,null);
  p.action(initial.id,'retry'); w.tick();
  complete(p.claim('n').job,'ok');
  p.sql("UPDATE workflows SET definition='broken' WHERE id=?").run(id);
  const second=w.start(spec,'b');
  complete(p.claim('n').job,'data');
  w.tick();
  assert.equal(w.list().find(x=>x.id===id).status,'failed');
  const active=w.list().find(x=>x.id===second.id);
  assert.equal(active.step,2);
  w.cancel(second.id);
  assert.equal(p.get(active.jobId).status,'cancelled');
  const third=w.start(spec,'c');
  const task=p.claim('n').job;
  w.cancel(third.id);
  complete(task,'ignored'); w.tick();
  assert.equal(p.claim('n').job,null);
  const last=w.start(spec,'d');
  complete(p.claim('n').job,'oops',false);
  w.tick();
  assert.equal(w.list().find(x=>x.id===last.id).status,'failed');
});

test('Paperclip opt-in document writeback is checked out, idempotent and stops after a reassignment',async t=>{
  const env={PAPERCLIP_TASK_ID:'t',PAPERCLIP_AGENT_ID:'a',PAPERCLIP_COMPANY_ID:'c',PAPERCLIP_RUN_ID:'r',
    PAPERCLIP_API_KEY:'owner',PAPERCLIP_API_URL:'https://api.test/api',POOL_URL:'https://pool.test',
    INTEGRATION_TOKEN:'pool',PAPERCLIP_WRITEBACK:'document'};
  let saved, writes=0, checkout=0, owner='a', changed=false;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const endpoint=new URL(url);
    if(endpoint.host==='pool.test') {
      assert.equal(opts.headers.authorization,'Bearer pool');
      if (changed) owner='bob';
      return Response.json({id:'job',status:'succeeded',output:'@all\n<script>foo</script>'});
    }
    assert.equal(opts.headers.authorization,'Bearer owner');
    if (opts.method!=='GET') assert.equal(opts.headers['X-Paperclip-Run-Id'],'r');
    if (url.endsWith('/checkout')) {checkout++;return Response.json({});}
    if (url.includes('/documents/')) {
      if (opts.method==='PUT') {
        writes++;
        saved={key:url.split('/').at(-1),...JSON.parse(opts.body)};
      }
      return saved ? Response.json(saved) : new Response('',{status:404});
    }
    return Response.json({id:'t',companyId:'c',assigneeAgentId:owner,title:'写一段',status:'in_progress'});
  });
  await assert.rejects(run({...env,PAPERCLIP_RUN_ID:''}),/运行 ID/);
  assert.match(await run(env),/工单结果已保存/);
  await run(env);
  assert.equal(checkout,2);
  assert.equal(writes,1);
  assert.ok(!saved.body.includes('@all') && !saved.baseRevisionId);
  changed=true;
  await assert.rejects(run(env),/归属或状态/);
  assert.equal(writes,1);
});

test('Paperclip withholds both console text and automatic writeback if the result needs review',async t=>{
  const env={PAPERCLIP_TASK_ID:'t',PAPERCLIP_AGENT_ID:'a',PAPERCLIP_COMPANY_ID:'c',PAPERCLIP_RUN_ID:'r',
    PAPERCLIP_API_KEY:'owner',PAPERCLIP_API_URL:'https://api.test/api',POOL_URL:'https://pool.test',INTEGRATION_TOKEN:'pool'};
  let result;
  t.mock.method(globalThis,'fetch',async url=>{
    if(new URL(url).host==='pool.test')return Response.json({id:'job',status:'succeeded',...result});
    assert.ok(!url.includes('/documents/'));
    return Response.json({id:'t',companyId:'c',assigneeAgentId:'a',title:'summary',status:'in_progress'});
  });
  for(result of [{output:'partial',outputWarning:'omitted'},{output:'partial\n[结果过长，已截断]'},{output:''}]){
    for(const config of [env,{...env,PAPERCLIP_WRITEBACK:'document'}])await assert.rejects(run(config),/人工核查/);
  }
});

test('controller HTTP workflow start and cancellation coexist with audit transaction',async t=>{
  const {createPoolServer}=await import('../lib/http.mjs');
  const {server,pool}=createPoolServer({workers:{},admin:'a'.repeat(40)});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const admin={authorization:'Bearer '+'a'.repeat(40),'content-type':'application/json'};
  const start=(key=spec.requestId)=>fetch(base+'workflows',{method:'POST',headers:{...admin,'idempotency-key':key},body:JSON.stringify(spec)});
  assert.equal((await start('different-key')).status,400);
  assert.equal(pool.state().jobs.length,0);
  const initial=await start();
  assert.equal(initial.status,201);
  const {id}=await initial.json();
  const repeated=await start();
  assert.equal(repeated.status,200);
  assert.deepEqual(await repeated.json(),{id,duplicate:true});
  assert.equal(pool.state().jobs.length,1);
  assert.ok((await fetch(base+'workflows/'+id+'/cancel',{method:'POST',headers:admin,body:'{}'})).ok);
  const data=await (await fetch(base+'state',{headers:admin})).json();
  assert.equal(data.workflows[0].status,'cancelled');
  assert.equal(data.jobs[0].status,'cancelled');
});

test('steps retain role, skill, desktop lock and device pin, and reject invalid follow-up constraints upfront',t=>{
  const {p,w,complete}=setup(t);
  const second={...steps[1],pin:'n',skill:'excel.v2',desktop:true,byRole:true};
  assert.throws(()=>w.start({...spec,steps:[steps[0],{...second,skill:'../traversal'}]},'a'));
  w.start({...spec,steps:[steps[0],second]},'a');
  assert.throws(()=>w.start(spec,'a'),{status:409});
  complete(p.claim('n').job,'text');
  w.tick();
  const next=p.get(w.list()[0].jobId);
  assert.equal(next.byRole,true);
  assert.equal(next.desktop,true);
  assert.equal(next.skill,second.skill);
  assert.equal(next.pin,'n');
  assert.equal(p.claim('n').job,null);
});
