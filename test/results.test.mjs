import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {deliveredText,outputWarning} from '../lib/protocol.mjs';
import {master} from '../lib/access.mjs';

const key=()=>randomBytes(32).toString('base64url');
const agent='Brief_A',node='officeMac',day=86400000;
const prompt='private instruction',text='\n价格 ¥3\r\n😀 <b>only as text</b>\n';
async function fixture(t){
  t.mock.timers.enable({apis:['setInterval']});
  const admin=key();
  let now=Date.UTC(2027,1,5);
  const {pool,server,workflows,fleet}=createPoolServer({admin,file:':memory:',workers:{[node]:key()},
    clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,body,token=admin,status=200){
    const res=await fetch(base+path,{method:body===undefined?'GET':'POST',body:JSON.stringify(body),
      headers:{'Content-Type':'application/json',authorization:'Bearer '+token},signal:AbortSignal.timeout(5000)});
    const data=await res.json();
    assert.equal(res.status,status,path+' '+(data.error??''));
    assert.equal(res.headers.get('cache-control'),'no-store');
    return data;
  }
  const issue=(id,role='employee')=>pool.access.issue({id,role,department:'dept',agents:[agent]},master).token;
  const alice=issue('alice'),bob=issue('bob'),operator=issue('ops','operator'),viewer=issue('view','viewer');
  const job=(user='alice',output=text,status='succeeded')=>{
    const {id}=pool.access.job(pool.access.identity(user),{agent,prompt});
    pool.sql('UPDATE jobs SET node=?,status=?,attempts=1,output=? WHERE id=?').run(node,status,output,id);
    return id;
  };
  return {admin,pool,fleet,workflows,api,alice,bob,operator,viewer,job,advance:ms=>{now+=ms;}};
}

test('result discovery scopes IDs, sources, times, literal substrings and private bookmarks before pagination',async t=>{
  const {api,pool,job,advance,alice,bob,operator}=await fixture(t);
  const older=job();
  advance(day);
  const middle=job('bob');
  advance(1);
  const recent=job();
  const preview='jobs/'+recent+'/result',bookmark='jobs/'+recent+'/star';
  const search=(body,user=alice)=>api('jobs/results',body,user);
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes();
  const page=await search({q:' rieF_a ',source:'manual'});
  assert.deepEqual(page.items.map(j=>j.id),[recent,older]);
  assert.deepEqual(page.counts,{all:2,starred:0});
  assert.deepEqual((await search({period:'24h'})).items.map(j=>j.id),[recent]);
  for(const q of ['%',node,'private',middle,'token','<b>'])assert.equal((await search({q})).total,0);
  assert.deepEqual((await search({q:node},operator)).items.map(j=>j.id),[recent,middle,older]);
  const detail=await api(preview,undefined,alice);
  assert.deepEqual(detail,{...page.items[0],output:text});
  assert.doesNotMatch(JSON.stringify(page),/private|价格|owner|node|assignedAgent|appId|capability|prompt|department|lease/);
  assert.equal(detail.bytes,Buffer.byteLength(text));
  assert.equal(detail.outputWarning,'');
  assert.equal(changes(),before);
  for(let i=0;i<2;i++)assert.deepEqual(await api(bookmark,{starred:true},alice),{id:recent,starred:true});
  assert.equal(changes(),before+1);
  const favorites=await search({starred:true});
  assert.deepEqual(favorites.counts,{all:2,starred:1});
  assert.deepEqual(favorites.items,[{...page.items[0],starred:true}]);
  for(const who of [bob,operator,undefined])assert.equal((await api('jobs/results',{starred:true},who)).total,0);
  await api(bookmark,{starred:true},operator);
  await api(bookmark,{starred:false},alice);
  assert.equal((await search({starred:true})).total,0);
  assert.equal((await search({starred:true},operator)).total,1);
  pool.sql('DELETE FROM grants WHERE job=?').run(recent);
  await api(preview,undefined,alice,404);
  assert.equal((await search({q:recent})).total,0);
});

test('viewers, other employees and incomplete jobs cannot open or change a result, even with a known ID',async t=>{
  const {api,job,pool,admin,alice,bob,viewer}=await fixture(t);
  const id=job();
  const preview='jobs/'+id+'/result',bookmark='jobs/'+id+'/star';
  for(const [token,status] of [[bob,404],[viewer,403],[key(),401]]){
    await api(preview,undefined,token,status);
    await api(bookmark,{starred:true},token,status);
  }
  await api('jobs/results',{},viewer,403);
  for(const state of ['pending','queued','running','cancelled','review','failed']){
    const other=job('alice','private failure',state);
    for(const who of [admin,alice]){
      await api('jobs/'+other+'/result',undefined,who,404);
      await api('jobs/'+other+'/star',{starred:true},who,404);
    }
  }
  assert.equal((await api('jobs/results',{},alice)).total,1);
  for(const body of [{page:0},{page:1.2},{page:1_000_001},{period:[]},{period:'constructor'},{source:'__proto__'},
    {q:admin},{q:'cp_'+key()},{q:'\0'},{q:'a'.repeat(121)},{q:'\udfff'},{source:'unknown'},{starred:0},{owner:'alice'},
    {warning:null},{warning:'false'},{warning:'constructor'},{warning:['invalid']},{warning:true}])
    await api('jobs/results',body,admin,400);
  for(const source of ['app','workflow','other','integration','trial'])await api('jobs/results',{source},alice,400);
  await api('jobs/results',undefined,alice,405);
  await api('jobs/results?page=1',{},admin,400);
  await api(preview,{},admin,405);
  await api(preview+'?download',undefined,admin,400);
  await api(bookmark,undefined,admin,405);
  await api(bookmark+'?yes',{starred:true},admin,400);
  for(const body of [{},{starred:1},{starred:'false'},{starred:true,owner:'bob'}])await api(bookmark,body,alice,400);
  assert.equal(pool.sql('SELECT count(*) n FROM result_stars').get().n,0);
});

test('warning filters cross page boundaries, respect ownership and combine with private stars and search',async t=>{
  const {api,pool,job,advance,alice,bob,operator}=await fixture(t);
  const search=(warning='',params={},user=alice)=>api('jobs/results',{warning,...params},user);
  const none={any:0,empty:0,truncated:0,invalid:0,omitted:0};
  const star=id=>api('jobs/'+id+'/star',{starred:true},alice);
  const normal=job(),empty=job('alice',' \t'),peer=job('bob','');
  await star(normal);await star(empty);
  job('alice','','failed');
  advance(day+1);
  const flagged=[];
  for(let i=0;i<20;i++){
    advance(1);
    flagged.unshift(job('alice',i%2?'x\0y':'x\n[结果过长，已截断]'));
    job();
  }
  advance(1);
  const omitted=job('alice','x\n[仅返回文本，附件未传输]');
  await star(omitted);
  const all={any:22,empty:1,truncated:10,invalid:10,omitted:1};
  const recent=await search('any');
  assert.deepEqual(recent.counts,{all:22,starred:2});
  assert.deepEqual(recent.warningCounts,all);
  assert.deepEqual(recent.items.map(j=>j.id),[omitted,...flagged.slice(0,19)]);
  assert.deepEqual((await search('any',{page:2})).items.map(j=>j.id),[flagged.at(-1),empty]);
  assert.deepEqual((await search('any',{page:3})).items,[]);
  const complete=await search();
  assert.deepEqual(complete.counts,{all:43,starred:3});
  assert.deepEqual(complete.warningCounts,all);
  const starred=await search('any',{starred:true});
  assert.deepEqual(starred.items.map(j=>j.id),[omitted,empty]);
  assert.deepEqual(starred.warningCounts,{...none,any:2,empty:1,omitted:1});
  const selected=await search('omitted',{source:'manual',period:'24h',q:'Brief_A'});
  assert.deepEqual(selected.items.map(j=>j.id),[omitted]);
  assert.deepEqual(selected.warningCounts,{...all,any:21,empty:0});
  assert.deepEqual(selected.counts,{all:1,starred:1});
  for(const kind of Object.keys(none).slice(1)){
    const list=await search(kind);
    assert.equal(list.total,all[kind]);
    assert.ok(list.items.every(j=>j.outputWarning===kind&&!Object.hasOwn(j,'output')));
  }
  assert.deepEqual((await search('empty',{q:peer})).warningCounts,none);
  assert.deepEqual((await search('any',{q:node})).warningCounts,none);
  assert.deepEqual((await search('any',{},bob)).warningCounts,{...none,any:1,empty:1});
  const staff=await search('empty',{q:node},operator);
  assert.deepEqual(staff.warningCounts,{...all,any:23,empty:2});
  assert.equal(staff.total,2);
  assert.equal(staff.counts.starred,0);
  pool.sql('DELETE FROM grants WHERE job=?').run(empty);
  assert.deepEqual((await search('any',{starred:true})).warningCounts,{...none,any:1,omitted:1});
});

test('restored outputs agree across previews, personal details and staff reads, even with embedded NUL',async t=>{
  const {api,job,admin,alice}=await fixture(t);
  for(const [raw,outputWarning] of [[' \t','empty'],['x\0y','invalid'],['abc\n[结果过长，已截断]','truncated'],
    ['x\n[仅返回文本，附件未传输]','omitted'],['x\n[文本含无效字符，已替换]','invalid'],[text,'']]){
    const id=job('alice',raw);
    for(const who of [alice,admin]){
      const preview=await api('jobs/'+id+'/result',undefined,who);
      const detail=await api('jobs/'+id,undefined,who);
      assert.equal(preview.output,raw.includes('\0')?'x�y\n[文本含无效字符，已替换]':raw);
      assert.equal(detail.output,preview.output);
      assert.equal(preview.outputWarning,outputWarning);
      assert.equal(detail.outputWarning,outputWarning||undefined);
      assert.equal(preview.bytes,Buffer.byteLength(preview.output));
    }
  }
});

test('delivery marks lost media, invalid characters and clipping without splitting a Unicode pair',()=>{
  assert.equal(deliveredText(text),text);
  assert.equal(outputWarning(deliveredText('x'.repeat(64000))),'');
  assert.equal(outputWarning(deliveredText('🛰'.repeat(34000))),'truncated');
  const max=64000-'\n[结果过长，已截断]'.length;
  const clipped=deliveredText('a'.repeat(max-1)+'🛰'+'x'.repeat(30),true);
  assert.ok(clipped.isWellFormed()&&!clipped.includes('�')&&clipped.length<=64000);
  assert.equal(outputWarning(clipped),'truncated');
  assert.equal(outputWarning(deliveredText('bad\udfff')),'invalid');
  assert.equal(outputWarning(deliveredText('bad\0')),'invalid');
  assert.equal(outputWarning(deliveredText('ok',true)),'omitted');
});

test('a flagged intermediate success stops a workflow without replaying it or dispatching partial material',async t=>{
  const {pool,fleet,workflows,api}=await fixture(t);
  fleet.heartbeat({id:node,instance:'fixture',agents:[agent],tags:[],slots:1,cpu:4,memory:7,mock:false,running:[],
    machine:{fingerprint:'a'.repeat(64),managed:true,gateway:true,ready:true,
      checkedAt:pool.clock(),skills:[],agents:[{id:agent}]}});
  for(const output of ['abc\0end','\ud800','\n','a\n[结果过长，已截断]',deliveredText('report',true)]){
    const {id}=workflows.start({name:'review',steps:[{agent,prompt},{agent,prompt:'follow-up'}]},'admin');
    const job=pool.claim(node).job;
    pool.finish({id:node,jobId:job.id,lease:job.lease,ok:true,output});
    workflows.tick();
    workflows.tick();
    const w=workflows.list().find(w=>w.id===id);
    assert.equal(w.status,'failed');
    assert.equal(w.step,1);
    assert.equal(w.jobStatus,'succeeded');
    assert.ok(pool.get(job.id).outputWarning);
    assert.equal((await api('jobs/results',{source:'workflow',q:job.id})).total,1);
    assert.equal(pool.sql('SELECT count(*) n FROM workflow_jobs WHERE workflowId=?').get(id).n,1);
  }
});
