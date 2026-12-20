// Fixed history and clock, real SQLite projections. No listeners, timers,
// files, or agents. The expected pages come from the fixture, never SQL.
import assert from 'node:assert/strict';
import {Pool} from '../lib/pool.mjs';
import {Access,master} from '../lib/access.mjs';
import {Applications} from '../lib/apps.mjs';
import {Schedules} from '../lib/schedules.mjs';
import {Workflows} from '../lib/business.mjs';
import {prepareTrials} from '../lib/trials.mjs';
import {prepareResults,listResults,getResult,starResult} from '../lib/results.mjs';

const now=Date.UTC(2027,3,18,9),day=86400000;
const pool=new Pool({file:':memory:',clock:()=>now});
const staff={role:'operator',id:'shift'},viewer={role:'viewer',id:'observer'};
const employees=Array.from({length:20},(_,i)=>({id:'editor-'+i,role:'employee',department:'Studio'}));
const stars=new Map([master,staff,...employees].map(actor=>[actor.id,new Set()]));
const rows=[],failures=[];
const sourceNames=['app','workflow','integration','trial','other'];
const suffix='\n[结果过长，已截断]';
const prompt='private-instruction',answer='private-result';
let pages=0,largest=0;

function seed(){
  const insert=pool.sql(`INSERT INTO jobs(id,agent,status,node,attempts,createdAt,updatedAt,prompt,output)
    VALUES(?,?,?,?,?,?,?,?,?)`);
  const grant=pool.sql('INSERT INTO grants(job,owner) VALUES(?,?)');
  const route=pool.sql('INSERT INTO routing(job,assignedAgent) VALUES(?,?)');
  const plan=pool.sql(`INSERT INTO schedules(id,owner,requestId,name,prompt,agent,byRole,pin,zone,time,days,
    runLimit,initialAt,status,createdAt) VALUES(?,?,'private-request','private-plan',?,'Editor',0,'',
    'Asia/Shanghai','09:00','[1,2,3,4,5]',100,?,'completed',?)`);
  const due=pool.sql('INSERT INTO schedule_runs(scheduleId,dueAt,jobId) VALUES(?,?,?)');
  const application=pool.sql('INSERT INTO app_jobs(job,appId,capability,requestId) VALUES(?,?,?,?)');
  const flow=pool.sql('INSERT INTO workflow_jobs(workflowId,step,jobId) VALUES(?,1,?)');
  pool.sql('INSERT INTO trial_batches(seq,owner,id,createdAt) VALUES(1,?,?,?)').run(master.id,'batch',now-40*day);
  const trial=pool.sql('INSERT INTO trial_items(jobId,batch,position,version) VALUES(?,1,?,?)');
  let serial=0;
  function add(owner,source,age,failed=false){
    const i=++serial,id='job-'+String(i).padStart(6,'0');
    const updatedAt=now-age,createdAt=updatedAt-(1+(i*47)%299)*1000;
    const agent=source==='schedule'?'Editor':i%7?'Editor':'Translator';
    const byRole=source!=='schedule'&&i%3===0;
    const node='Mac-'+(i%31),assignedAgent=byRole?'Writer-'+(i%4):agent,attempts=1+i%3;
    const appId=source==='app'?'News-'+(i%4):null,capability=appId?'Digest':null;
    const outputWarning=i%97===0?'empty':i%71===0?'truncated':'';
    const output=outputWarning==='empty'?'':answer+' 春季简报 🧭\r\n'+id+
      (outputWarning==='truncated'?suffix:'');
    insert.run(id,agent,failed?'failed':'succeeded',node,attempts,createdAt,updatedAt,prompt,output);
    if(owner)grant.run(id,owner);
    if(byRole)route.run(id,assignedAgent);
    if(source==='schedule')due.run(owner,createdAt,id);
    if(appId)application.run(id,appId,capability,'private-request-'+id);
    if(source==='workflow')flow.run('flow-'+i,id);
    if(source==='trial')trial.run(id,i,'a'.repeat(64));
    const item={id,agent,byRole,source,createdAt,updatedAt,attempts,bytes:Buffer.byteLength(output),outputWarning};
    (failed?failures:rows).push({owner,output,item,route:{node,assignedAgent,appId,capability}});
  }
  for(const user of employees){
    const owner='user:'+user.id;
    plan.run(owner,user.id,prompt,now-40*day,now-40*day);
    // Every completion time is shared by multiple employees and spans page
    // boundaries. Submission and insertion order deliberately disagree.
    for(let i=0;i<523;i++){
      const age=i<6?[day,day+1,7*day,7*day+1,30*day,30*day+1][i]:
        Math.floor(i/3)*197%960*3600000;
      add(owner,i%17?'manual':'schedule',age);
    }
    for(let i=0;i<19;i++)add(owner,'manual',i,true);
  }
  for(const source of sourceNames){
    for(let i=0;i<41;i++){
      const owner=source==='other'?null:source==='app'?'app:News':source==='integration'?'integration:Feed':'user:admin';
      add(owner,source,(i%8)*day);
    }
  }
  rows.sort((a,b)=>b.item.updatedAt-a.item.updatedAt||(a.item.id<b.item.id?1:-1));
}

const mine=(user,r)=>user.role!=='employee'||r.owner==='user:'+user.id;
function expected(user,r,preview=false){
  return {...r.item,starred:stars.get(user.id).has(r.item.id),
    ...(user.role==='employee'?{}:r.route),...(preview?{output:r.output}:{})};
}
function scan(user,filters,match){
  const inScope=rows.filter(r=>mine(user,r)&&match(r));
  const warningCounts={any:0,empty:0,invalid:0,omitted:0,truncated:0};
  for(const {item:{id,outputWarning}} of inScope){
    if(!outputWarning||filters.starred&&!stars.get(user.id).has(id))continue;
    warningCounts.any++;warningCounts[outputWarning]++;
  }
  const all=inScope.filter(({item:{outputWarning}})=>!filters.warning||
    (filters.warning==='any'?outputWarning:filters.warning===outputWarning));
  const saved=all.filter(r=>stars.get(user.id).has(r.item.id));
  const records=filters.starred?saved:all;
  const counts={all:all.length,starred:saved.length};
  const seen=new Set();
  for(let page=1;page<=Math.ceil(records.length/20)+1;page++){
    const list=listResults(pool,user,{...filters,page});
    const items=records.slice((page-1)*20,page*20).map(r=>expected(user,r));
    const text=JSON.stringify(list);
    assert.deepEqual(JSON.parse(text),{now,page,pageSize:20,total:records.length,counts,warningCounts,items});
    assert.doesNotMatch(text,/private-|requestId|prompt|"output"|owner|department/);
    largest=Math.max(largest,Buffer.byteLength(text));
    for(const r of list.items)seen.add(r.id);
    pages++;
  }
  assert.equal(seen.size,records.length);
  return records.length;
}
function save(user,row,starred=true){
  const {id}=row.item;
  assert.deepEqual(starResult(pool,user,id,{starred}),{id,starred});
  const set=stars.get(user.id);
  if(starred)set.add(id);else set.delete(id);
}
const changes=()=>pool.sql('SELECT total_changes() AS n').get().n;
const any=()=>true;
try{
  const access=new Access(pool);
  new Applications(pool,access);
  new Schedules(pool,access);
  new Workflows(pool);
  prepareTrials(pool);
  prepareResults(pool);
  pool.transaction(seed);
  assert.equal(rows.length,10665);
  assert.equal(failures.length,380);
  const [alice,bob]=employees;
  for(const user of employees){
    const own=rows.filter(r=>mine(user,r));
    for(let i=0;i<own.length;i+=17)save(user,own[i]);
    save(user,own[0]);
    save(user,own[0],false);
  }
  for(let i=0;i<rows.length;i+=103)save(staff,rows[i]);
  const peer=rows.find(r=>mine(bob,r)&&stars.get(bob.id).has(r.item.id));
  const denied=changes();
  for(const r of [peer,failures[0]]){
    assert.throws(()=>getResult(pool,alice,r.item.id),{status:404});
    for(const starred of [true,false])assert.throws(()=>starResult(pool,alice,r.item.id,{starred}),{status:404});
  }
  assert.throws(()=>starResult(pool,viewer,peer.item.id,{starred:true}),{status:403});
  assert.equal(changes(),denied);

  const before=changes(),then=performance.now();
  pool.db.exec('PRAGMA query_only=ON');
  assert.equal(scan(master,{},any),rows.length);
  assert.equal(scan(master,{starred:true},any),0);
  for(const warning of ['any','empty','truncated','omitted','invalid']){
    scan(staff,{warning},any);
    scan(staff,{warning,starred:true},any);
    scan(alice,{warning},any);
  }
  assert.equal(scan(staff,{starred:true},any),stars.get(staff.id).size);
  for(const user of employees){
    assert.equal(scan(user,{},any),523);
    assert.equal(scan(user,{starred:true},any),30);
    const oldest=rows.findLast(r=>mine(user,r));
    assert.deepEqual(getResult(pool,user,oldest.item.id),expected(user,oldest,true));
  }
  for(const [period,days] of [['24h',1],['7d',7],['30d',30]]){
    const cutoff=now-days*day;
    scan(alice,{period},r=>r.item.updatedAt>=cutoff);
    scan(alice,{period,source:'schedule',q:'edIT'},r=>r.item.source==='schedule'&&r.item.updatedAt>=cutoff);
  }
  for(const source of sourceNames){
    assert.equal(scan(staff,{source},r=>r.item.source===source),41);
    assert.throws(()=>listResults(pool,alice,{source}),{status:400});
  }
  scan(staff,{q:' diGEST '},r=>r.item.source==='app');
  scan(staff,{q:'WRITER-',warning:'any'},r=>r.item.byRole);
  scan(staff,{source:'manual',period:'7d',warning:'empty'},r=>r.item.source==='manual'&&r.item.updatedAt>=now-7*day);
  scan(staff,{q:'MAC-2',starred:true},r=>r.route.node.startsWith('Mac-2'));
  scan(staff,{q:'WrIter-1',period:'24h'},r=>r.route.assignedAgent==='Writer-1'&&r.item.updatedAt>=now-day);
  for(const q of ['MAC-2','WRITER-1',peer.item.id,prompt,answer])assert.equal(scan(alice,{q},()=>false),0);
  assert.deepEqual(getResult(pool,bob,peer.item.id),expected(bob,peer,true));
  assert.throws(()=>listResults(pool,viewer,{}),{status:403});
  assert.throws(()=>getResult(pool,viewer,peer.item.id),{status:403});
  assert.equal(changes(),before);
  console.log('PASS '+rows.length+' successful, '+failures.length+' failed, '+employees.length+
    ' employees, '+pages+' pages checked, no writes from reads, largest page '+largest+' bytes, '+
    Math.round(performance.now()-then)+' ms');
}finally{
  pool.close();
}
