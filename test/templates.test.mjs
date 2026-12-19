import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {Access,master} from '../lib/access.mjs';
import {Workflows} from '../lib/business.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {Pool} from '../lib/pool.mjs';
import {recover,snapshot} from '../lib/snapshot.mjs';
import {Templates} from '../lib/templates.mjs';

const draft={name:'周报摘要',prompt:'总结本周的三项成果。\n仅列明已经确认的事实。'};
function fixture(t) {
  const pool=new Pool({clock:()=>1800000000000});
  t.after(()=>pool.close());
  const access=new Access(pool),templates=new Templates(pool,access);
  new Fleet(pool);
  new Workflows(pool);
  const member=(id,role)=>{
    const {token}=access.issue({id,role,department:'调研',agents:['main']},master);
    return access.authenticate('Bearer '+token);
  };
  return {templates,pool,access,alice:member('Alice','employee'),bob:member('Bob','employee'),
    operator:member('Ops','operator'),admin:member('OtherAdmin','admin'),viewer:member('Reader','viewer')};
}

test('templates are private to their author, even from the primary administrator and department peers',t=>{
  const {templates,pool,alice,bob,operator,admin,viewer,access}=fixture(t);
  const head=templates.create(alice,draft);
  assert.deepEqual(Object.keys(head).sort(),['createdAt','id','name']);
  assert.deepEqual(templates.list(alice),[head]);
  assert.deepEqual(templates.get(alice,head.id),{...head,prompt:draft.prompt});
  for(const other of [master,bob,operator,admin]) {
    assert.deepEqual(templates.list(other),[]);
    assert.throws(()=>templates.get(other,head.id),{status:404});
    assert.throws(()=>templates.remove(other,head.id),{status:404});
    const own=templates.create(other,draft);
    assert.notEqual(own.id,head.id);
    assert.deepEqual(templates.remove(other,own.id),{ok:true});
    assert.throws(()=>templates.remove(other,own.id),{status:404});
  }
  for(const user of [viewer,null,{id:'missing',role:'employee'}]) {
    assert.throws(()=>templates.list(user),{status:403});
    assert.throws(()=>templates.get(user,head.id),{status:403});
    assert.throws(()=>templates.remove(user,head.id),{status:403});
    assert.throws(()=>templates.create(user,draft),{status:403});
  }
  for(const bad of [null,1,'',{},'../x',"' OR 1=1 --"]){
    assert.throws(()=>templates.get(alice,bad),{status:404});
    assert.throws(()=>templates.remove(alice,bad),{status:404});
  }
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,0);
  access.revoke(alice.id,master);
  assert.throws(()=>templates.get(alice,head.id),{status:403});
  assert.throws(()=>access.issue({id:'alice',role:'admin'},master),{status:409});
});

test('templates normalize names, roll back with their transaction and enforce a per-owner quota',t=>{
  const {pool,templates,alice,bob}=fixture(t);
  const first=templates.create(alice,{...draft,name:'  Ｒeport   １ '});
  assert.equal(first.name,'Ｒeport   １');
  for(const name of ['report 1','REPORT　1','Report  1']) {
    assert.throws(()=>templates.create(alice,{...draft,name}),{status:409});
  }
  assert.throws(()=>pool.transaction(()=>{
    templates.create(alice,{...draft,name:'不应提交'});
    throw Error('rollback');
  }),/rollback/);
  assert.deepEqual(templates.list(alice),[first]);
  for(let i=1;i<50;i++) templates.create(alice,{...draft,name:'摘要'+i});
  const items=templates.list(alice);
  assert.equal(items.length,50);
  assert.equal(items[0].name,'摘要49');
  assert.equal(items.at(-1).id,first.id);
  assert.throws(()=>templates.create(alice,draft),{status:409});
  templates.create(bob,draft);
  templates.remove(alice,first.id);
  templates.create(alice,draft);
  assert.equal(templates.list(alice).length,50);
  assert.equal(templates.list(bob).length,1);
});

test('only well-formed text is accepted, never delivery identity, routing, attachments or replay options',t=>{
  const {templates,alice}=fixture(t);
  const invalid=body=>assert.throws(()=>templates.create(alice,body),{status:400});
  for(const body of [null,[],42,'',{},Object.create(draft),{name:draft.name},{prompt:draft.prompt}]) invalid(body);
  for(const key of ['id','owner','user','role','department','agent','byRole','tag','pin','nodes','skill','desktop',
    'priority','timeoutSec','maxAttempts','safeToReplay','knowledge','files','requestId','requestKey','jobId','lease',
    'account','password','token','authorization','__proto__','constructor']) invalid({...draft,[key]:null});
  for(const name of ['','  ','x'.repeat(41),'换\n行','\u202e方向','\ud800',1,{}]) invalid({...draft,name});
  for(const prompt of ['','\u200b','  \r\n','\0','\udfff','x'.repeat(16001),42,[]]) invalid({...draft,prompt});
  assert.deepEqual(templates.list(alice),[]);
  const {id}=templates.create(alice,{name:'名'.repeat(40),prompt:'稿'.repeat(16000)});
  assert.equal(templates.get(alice,id).prompt.length,16000);
});

test('reject obvious credential pastes in both fields without echoing them or blocking ordinary instructions',t=>{
  const {pool,templates,alice}=fixture(t);
  const samples=['账号：fixture','用户名=fixture','密码 = fixture','接入码: fixture','api_key=fixture',
    '{"password": "fixture"}','Authorization: Basic fixture','Bearer fake.token.string',
    'cp_'+randomBytes(32).toString('base64url'),'sk-'+randomBytes(24).toString('hex'),
    randomBytes(32).toString('base64url'),randomBytes(32).toString('hex'),
    '-----BEGIN OPENSSH PRIVATE KEY-----','fixture@example.invalid','https://user:pass@example.invalid'];
  for(const text of samples) {
    const reject=body=>assert.throws(()=>templates.create(alice,body),err=>err.status===400&&!err.message.includes(text));
    reject({...draft,prompt:'说明\n'+text});
    if(text.length<=40) reject({...draft,name:text});
  }
  assert.deepEqual(templates.list(alice),[]);
  assert.equal(pool.sql('SELECT count(*) n FROM events').get().n,0);
  templates.create(alice,{name:'密码安全培训',prompt:'请用 Basic English 写一份密码管理建议，不包含账号、邮箱或密钥。'});
  templates.create(alice,{name:'资料整理',prompt:'整理标题为 task-summary-documentation 的文件，按来源排序。'});
});

test('upgrade and encrypted recovery preserve drafts without restoring revoked identities or starting jobs',async t=>{
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(tmp,'templates-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'before.db');
  const old=new Pool({file});
  try { old.event('旧版本','已有记录'); } finally { old.close(); }
  const p=new Pool({file});
  t.after(()=>p.close());
  const access=new Access(p),templates=new Templates(p,access);
  const {token}=access.issue({id:'former',role:'operator'},master);
  const former=access.authenticate('Bearer '+token);
  const userDraft=templates.create(former,draft);
  const primaryDraft=templates.create(master,{...draft,prompt:'仅主管理员可见的独立草稿'});
  assert.deepEqual(new Templates(p,access).list(master),[primaryDraft]);
  const env={SNAPSHOT_DIR:join(dir,'backups'),SNAPSHOT_KEY:randomBytes(32).toString('hex')};
  const archive=await snapshot(p.db,env);
  assert.ok(!readFileSync(archive).includes(Buffer.from(draft.prompt)));
  const {output}=await recover(archive,join(dir,'recovered'),env);
  const restored=new Pool({file:output});
  t.after(()=>restored.close());
  const after=new Access(restored),view=new Templates(restored,after);
  assert.equal(after.authenticate('Bearer '+token),null);
  assert.throws(()=>view.get(former,userDraft.id),{status:403});
  assert.throws(()=>view.get(master,userDraft.id),{status:404});
  assert.deepEqual(view.list(master),[primaryDraft]);
  assert.equal(view.get(master,primaryDraft.id).prompt,'仅主管理员可见的独立草稿');
  assert.equal(restored.sql('SELECT count(*) n FROM jobs').get().n,0);
  assert.ok(restored.sql("SELECT 1 FROM events WHERE kind='旧版本'").get());
});

test('HTTP templates respect isolation, redact audit trails and require fresh, separately authorized dispatch',async t=>{
  const admin=randomBytes(24).toString('base64url'),worker=randomBytes(32).toString('base64url');
  const {server,pool}=createPoolServer({admin,workers:{fixture:worker}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function call(token,path,body,expected=200) {
    const r=await fetch(base+path,{method:body===undefined?'GET':'POST',
      headers:{'Content-Type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body)});
    const text=await r.text();
    assert.equal(r.status,expected,path);
    assert.ok(!text.includes(token));
    assert.match(r.headers.get('cache-control'),/no-store/);
    return JSON.parse(text);
  }
  const {token:member}=await call(admin,'users',{id:'writer',role:'employee',department:'研究',agents:['main']},201);
  const {token:viewer}=await call(admin,'users',{id:'reader',role:'viewer'},201);
  await call(worker,'templates',undefined,401);
  await call(viewer,'templates',undefined,403);
  await call(viewer,'templates',draft,403);
  await call(admin,'templates',{...draft,prompt:'do not store '+admin},400);
  await call(member,'templates',{...draft,agent:'main'},400);
  const head=await call(member,'templates',draft,201);
  const path='templates/'+head.id;
  assert.deepEqual(Object.keys(head).sort(),['createdAt','id','name']);
  assert.deepEqual(await call(member,'templates'),[head]);
  assert.deepEqual(await call(admin,'templates'),[]);
  await call(member,'templates',draft,409);
  await call(viewer,path,undefined,403);
  await call(admin,path,undefined,404);
  await call(admin,path+'/delete',{},404);
  const applied=await call(member,path);
  assert.deepEqual(applied,{...head,prompt:draft.prompt});
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,0);
  const state=await call(admin,'state');
  const audit=await call(admin,'audit');
  for(const data of [state,audit]) {
    const json=JSON.stringify(data);
    for(const value of [draft.name,draft.prompt.split('\n')[0],member]) assert.ok(!json.includes(value));
  }
  assert.equal(audit.filter(r=>r.action==='templates' && r.target===head.id).length,1);
  await call(member,'jobs',applied,403);
  await call(member,'jobs',{agent:'retired',prompt:applied.prompt},403);
  await call(member,'jobs',{agent:'main',pin:'fixture',prompt:applied.prompt},403);
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,0);
  const receipt=await call(member,'jobs',{agent:'main',prompt:applied.prompt},201);
  assert.deepEqual(await call(member,path+'/delete',{}),{ok:true});
  await call(member,path,undefined,404);
  assert.equal(pool.get(receipt.id).status,'queued');
  assert.equal((await call(admin,'audit')).filter(r=>r.action===path+'/delete' && r.target===head.id).length,1);
  await call(admin,'users/writer/revoke',{});
  await call(member,'templates',undefined,401);
});
