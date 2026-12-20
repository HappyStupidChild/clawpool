// One in-memory library, independent expected ordering, and a real loopback
// HTTP client. No Agent, deployment files, worker registrations or models.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
const key=()=>randomBytes(32).toString('base64url');
let now=Date.UTC(2026,9,1);
const admin=key(),users=[],rows=[];
const {server,pool}=createPoolServer({file:':memory:',workers:{},admin,
  clock:()=>now,recoveryEnv:{},accountingEnv:{}});
const access=pool.access,large='A'.repeat(510*1024);
const start=performance.now();
let pages=0,biggest=0;
try{
  for(let i=0;i<6;i++){
    const department='业务'+i,id='operator-'+i;
    const {token}=access.issue({id,role:'employee',department,agents:['office']},master);
    users.push({token,department,user:access.identity(id)});
  }
  pool.transaction(()=>{
    for(let i=0;i<3840;i++){
      const {department,user}=users[i%users.length];
      const kind=i>=3750||i%17===1?'file':'knowledge';
      const contains=kind==='knowledge'&&(i%43===0||i<24);
      const outside=contains&&i<24;
      const text=(outside?large:'')+(contains?'门店/统计,7月 · 提货量':'营业总时长')+'\n'+i;
      const data=Buffer.from(text);
      // Several uploads at once, with occasional controller clock changes.
      now+=i%137===0?-350:i%7===0?100:0;
      const {id}=access.upload(user,{name:'经营记录-'+i+'.csv',department,kind,data:data.toString('base64')});
      rows.push({id,department,kind,contains,outside,bytes:data.length,at:now,i});
    }
  });
  rows.sort((a,b)=>b.at-a.at||b.i-a.i);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  async function call(token,path,body,headers={}){
    const r=await fetch(url+path,{method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,
      headers:{authorization:'Bearer '+token,'content-type':'application/json',...headers},
      signal:AbortSignal.timeout(20000),redirect:'error'});
    assert.equal(r.status,200);
    const data=await r.text();
    if(body&&path==='files/search'){
      pages++;
      biggest=Math.max(biggest,Buffer.byteLength(data));
      assert.ok(Buffer.byteLength(data)<32768);
      assert.doesNotMatch(data,/A{500}|"(?:content|data|plain)"\s*:/);
    }
    return JSON.parse(data);
  }
  const previous=await call(admin,'state');
  assert.equal(previous.files.length,500);
  const small={'X-ClawPool-Files':'recent-knowledge'};
  const recent=await call(admin,'state',null,small);
  const ids=files=>files.map(f=>f.id);
  const short=files=>files.filter(f=>f.kind==='knowledge').slice(0,12);
  assert.deepEqual(ids(recent.files),ids(short(rows)));
  const bytes=list=>Buffer.byteLength(JSON.stringify(list));
  assert.ok(bytes(recent.files)*30<bytes(previous.files));
  const writes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=writes();
  const query={mode:'content',q:'门店/统计'};
  async function inspect({token,department}){
    const own=rows.filter(row=>row.department===department);
    const state=await call(token,'state',null,small);
    assert.deepEqual(ids(state.files),ids(short(own)));
    const usage={used:own.reduce((n,x)=>n+x.bytes,0),count:own.length,limit:536870912};
    for(let offset=0;offset<own.length;offset+=20){
      const page=await call(token,'files/search',{offset,mine:true});
      assert.deepEqual(page.usage,usage);
      assert.equal(page.total,own.length);
      assert.deepEqual(ids(page.items),ids(own.slice(offset,offset+20)));
    }
    const hits=own.filter(f=>f.contains);
    const found=await call(token,'files/search',query);
    assert.equal(found.total,hits.length);
    assert.deepEqual(ids(found.items),ids(hits));
    for(const [i,f] of found.items.entries()){
      assert.equal(f.match,hits[i].outside?'outside':'excerpt');
      assert.ok(f.snippet.includes(query.q));
    }
    const file=hits.find(f=>f.outside);
    const preview=await call(token,'files/'+file.id+'/reference');
    assert.ok(preview.truncated&&!preview.text.includes(query.q));
    assert.equal(preview.units,preview.text.length);
    const route='files/'+file.id+'/passage';
    const selected=await call(token,route,{q:query.q,span:400});
    assert.equal(selected.match.total,1);
    assert.equal(selected.text.slice(selected.match.offset,selected.match.offset+selected.match.length),query.q);
    assert.equal(selected.end,selected.length);
    assert.ok(selected.start>500000);
    const {start,end}=selected;
    assert.deepEqual(await call(token,route,{start,end}),{...selected,match:null});
    const estimate=await call(token,'jobs/knowledge',{knowledge:[{id:file.id,start,end}]});
    assert.equal(estimate.units,selected.units);
  }
  await Promise.all(users.map(inspect));
  const all=rows.filter(r=>r.contains),seen=[];
  for(let offset=0;offset<all.length;offset+=20){
    const found=await call(admin,'files/search',{...query,offset});
    assert.equal(found.total,all.length);
    seen.push(...ids(found.items));
  }
  assert.deepEqual(seen,ids(all));
  assert.equal(writes(),before);
  console.log('PASS 3840 files, 6 department scopes, '+pages+' library pages, '+all.length+
    ' exact hits, '+biggest+' peak response bytes, no writes, '+Math.round(performance.now()-start)+' ms');
  console.log('PASS 6 departments independently retrieved tail matches, exact ranges and matching budgets after concurrent scans');
  console.log('PASS compact mobile knowledge metadata '+bytes(recent.files)+' bytes vs '+bytes(previous.files)+' for legacy state');
}finally{
  if(server.listening)await new Promise(done=>server.close(done));
  else pool.close();
}
