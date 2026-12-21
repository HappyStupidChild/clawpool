import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {recover,snapshot} from '../lib/snapshot.mjs';

const list='invitations/batches',key=()=>randomBytes(32).toString('base64url');
const expected={agents:['main','writer'],tags:['reports','web'],slots:8};
const start=Date.parse('2026-06-18T09:30:00Z'),lifetime=30*60000;
const fingerprint=id=>createHash('sha256').update(id).digest('hex');

async function setup(t,persistent=false){
  const root=join(import.meta.dirname,'../.local/tmp');
  if(persistent)mkdirSync(root,{recursive:true,mode:0o700});
  const dir=persistent?mkdtempSync(join(root,'enrollment-history-')):null;
  const admin=key(),tokens=new Map(),workerUrl='https://workers.example.invalid';
  const privateValues=[admin,workerUrl,'internal-machine.invalid','192.0.2.44','private-model','private-instance'];
  let now=start,server,pool,base;
  const file=dir?join(dir,'live.db'):':memory:';
  const stop=async()=>{if(server?.listening)await new Promise(resolve=>server.close(resolve));};
  t.after(async()=>{
    await stop();
    if(dir)rmSync(dir,{recursive:true,force:true,maxRetries:3});
  });
  async function restart(workers={},target=file){
    await stop();
    ({server,pool}=createPoolServer({admin,workers,workerUrl,file:target,clock:()=>now,
      accountingEnv:{},recoveryEnv:{}}));
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    base='http://127.0.0.1:'+server.address().port+'/api/';
  }
  await restart();
  async function api(path,body,token=admin,status=200){
    const r=await fetch(base+path,{method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,
      headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
      redirect:'error',signal:AbortSignal.timeout(5000)});
    const data=await r.json();
    assert.equal(r.status,status,path);
    if(path==='users' && data.token)privateValues.push(data.token);
    if(path.startsWith(list)){
      assert.match(r.headers.get('cache-control'),/no-store/);
      const text=JSON.stringify(data);
      assert.ok(!/"(?:code|token|secret|inviteId|registrationId|workerUrl|hostname|fingerprint|remoteId|url)":/i.test(text));
      assert.ok(!privateValues.some(value=>text.includes(value)),'batch data contains private fixture fields');
    }
    return data;
  }
  async function issue(ids,settings=expected,token=admin){
    const fields={ids,...(settings?{expected:settings}:{})};
    const {revision,items}=await api('invitations/preview',fields,token);
    const {batchId,invitations}=await api('invitations',{...fields,revision,confirm:true,
      replace:items.some(item=>item.state==='active')},token,201);
    for(const ticket of invitations)privateValues.push(ticket.code,ticket.inviteId);
    const path=list+'/'+batchId;
    return {batchId,invitations,path,detail:()=>api(path)};
  }
  async function enroll({id,code}){
    const {token}=await api('enroll',{id,code},null);
    privateValues.push(token);
    tokens.set(id,token);
    return token;
  }
  const beat=(id,extra={},machine={})=>{
    const agents=extra.agents??expected.agents;
    privateValues.push(fingerprint(id));
    return api('worker/heartbeat',{...expected,id,instance:'private-instance',running:[],mock:false,cpu:25,memory:40,
      machine:{fingerprint:fingerprint(id),hostname:'internal-machine.invalid',model:'private-model',error:'192.0.2.44',
        gateway:true,ready:true,checkedAt:now,agents:[...agents,'local-only'].map(id=>({id})),skills:[],...machine},
      ...extra},tokens.get(id));
  };
  async function restore(){
    const env={SNAPSHOT_DIR:join(dir,'backups'),SNAPSHOT_KEY:randomBytes(32).toString('hex')};
    const path=await snapshot(pool.db,env);
    const {output}=await recover(path,join(dir,'restore'),env);
    await restart({},output);
  }
  return {api,issue,enroll,beat,restart,restore,advance:ms=>{now+=ms;}};
}

test('batch pages are administrator-only, stable at a shared timestamp and searchable by exact node ID',async t=>{
  const {api,issue,enroll,beat}=await setup(t);
  const member=async role=>(await api('users',{id:'user-'+role,role,agents:['main'],department:'QA'},undefined,201)).token;
  const manager=await member('admin');
  const first=await issue(['last-node','Middle','first-node'],expected,manager);
  const device=await enroll(first.invitations[0]);
  await beat('last-node');
  const record=await first.detail();
  assert.equal(record.actor,'user-admin');
  assert.deepEqual(record.items.map(n=>n.id),['last-node','Middle','first-node']);
  assert.deepEqual(await api(first.path,null,manager),record);
  for(const role of ['viewer','employee','operator']){
    const token=await member(role);
    for(const path of [list,list+'?node=Middle',first.path])await api(path,null,token,403);
    const state=await api('state',null,token);
    assert.ok(!('enrollmentRefs' in state || 'enrollments' in state));
  }
  for(const token of [null,device])for(const path of [list,first.path])await api(path,null,token,401);
  await api(list+'/unknown',null,manager,404);
  for(const query of ['?page=0','?node=','?page=1&page=2','?node=a&node=b','?extra=1'])
    await api(list+query,null,manager,400);
  await api(first.path+'?page=1',null,manager,400);

  const history=[first.batchId];
  for(let i=0;i<21;i++)history.push((await issue(['node-'+i,'Middle'])).batchId);
  await issue(['Middle-2']);
  const firstPage=await api(list,null,manager);
  assert.equal(firstPage.total,23);
  assert.equal(firstPage.items.length,20);
  assert.deepEqual(firstPage.items.map(row=>row.seq),Array.from({length:20},(_,i)=>23-i));
  const byNode=await api(list+'?node=middle'),second=await api(list+'?page=2&node=MIDDLE');
  assert.equal(byNode.total,22);
  assert.equal(second.page,2);
  assert.equal(second.total,22);
  assert.deepEqual([...byNode.items,...second.items].map(r=>r.id),history.reverse());
  assert.deepEqual(second.items.at(-1),{id:first.batchId,seq:1,firstNode:'last-node',actor:'user-admin',
    createdAt:start,expiresAt:start+lifetime,count:3});
  assert.deepEqual(await api(list+'?node=Mid'),{items:[],page:1,total:0});
  assert.deepEqual(await api(list+'?node=Middle&page=3'),{items:[],page:3,total:22});
  assert.equal((await first.detail()).items[1].state,'inactive');
  await api('users/user-admin/revoke',{});
  await api(first.path,null,manager,401);
  assert.equal((await first.detail()).actor,'user-admin');
});

test('batch compares local settings, separately showing policy, agent pause, CPU throttling and active capacity caps',async t=>{
  const {api,issue,enroll,beat}=await setup(t);
  const batch=await issue(['mini']);
  const read=async()=>(await batch.detail()).items[0];
  await enroll(batch.invitations[0]);
  assert.deepEqual(await read(),{id:'mini',state:'claimed'});
  await beat('mini',{agents:['writer','main'],tags:['web','reports']});
  const ready={id:'mini',state:'ready',lastSeen:start,reason:null,mismatch:false,localSlots:8,effectiveSlots:8,
    missingAgents:[],extraAgents:[],missingTags:[],extraTags:[],restricted:[]};
  assert.deepEqual(await read(),ready);
  await api('nodes/mini/capacity',{limit:6});
  assert.deepEqual(await read(),{...ready,effectiveSlots:6});
  await api('policies',{name:'*',maxSlots:4,autoThrottle:true});
  await beat('mini',{cpu:96});
  assert.deepEqual(await read(),{...ready,effectiveSlots:2});
  await api('nodes/mini/settings',{allowedAgents:['main']});
  const limited={...ready,effectiveSlots:2,state:'review',reason:'policy',restricted:['writer']};
  assert.deepEqual(await read(),limited);
  await api('nodes/mini/settings',{allowedAgents:null});
  await api('nodes/mini/agents/writer',{paused:true,limit:null,roles:[]});
  assert.deepEqual(await read(),limited);
  await api('nodes/mini/agents/writer',{paused:false,limit:null,roles:[]});
  await beat('mini',{slots:5});
  assert.deepEqual(await read(),{...ready,localSlots:5,effectiveSlots:4,mismatch:true,state:'review'});
  await beat('mini',{agents:['main','design'],tags:['reports','edit']});
  assert.deepEqual(await read(),{...ready,state:'review',mismatch:true,effectiveSlots:4,
    missingAgents:['writer'],extraAgents:['design'],missingTags:['web'],extraTags:['edit']});
  await beat('mini');
  assert.deepEqual(await read(),{...ready,effectiveSlots:4});
  assert.deepEqual((await batch.detail()).expected,expected);
});

test('counts reflect the current enrollment, availability, pauses and heartbeat health at the expiration boundary',async t=>{
  const {api,issue,enroll,beat,advance}=await setup(t);
  const ids=['waiting','claimed','stopped','worker','gateway','delivery','stale','older','paused','maint','gone'];
  const batch=await issue(ids);
  assert.equal((await batch.detail()).counts.waiting,ids.length);
  for(const item of batch.invitations.slice(1))await enroll(item);
  await beat('stopped');
  advance(20001);
  await beat('worker');
  await beat('gateway',{},{gateway:false});
  await beat('delivery',{delivery:{fault:true,blocked:false,oldestAt:null,expired:0,pending:0}});
  await beat('stale',{},{checkedAt:start-90000});
  await beat('older',{machine:null});
  await beat('paused');
  await api('nodes/paused/pause',{});
  await beat('maint',{},{power:{pendingPower:'power.restart'}});
  await beat('gone');
  await api('nodes/gone/revoke',{});
  const state=await batch.detail();
  assert.deepEqual(state.counts,{waiting:1,expired:0,claimed:1,offline:1,ready:1,review:6,inactive:1});
  assert.deepEqual(state.items.map(n=>n.reason||n.state),
    ['waiting','claimed','offline','ready','gateway','delivery','unready','inventory','paused','maintenance','inactive']);
  await api('nodes/paused/resume',{});
  await beat('gateway');
  assert.equal((await batch.detail()).counts.ready,3);
  advance(lifetime-20001);
  const expired=await batch.detail();
  assert.equal(expired.now,expired.expiresAt);
  assert.deepEqual(expired.counts,{waiting:0,expired:1,claimed:1,offline:8,ready:0,review:0,inactive:1});
  assert.deepEqual((await api('invitations/preview',{ids:['gone']})).items,[{id:'gone',state:'retired'}]);
});

test('withdrawal, revocation and same-ID reissue never populate an earlier batch, even at the same time',async t=>{
  const {api,issue,enroll,beat}=await setup(t);
  const ids=['one','two','three'];
  const old=await issue(ids);
  const [one,two]=old.invitations;
  await api('nodes/one/revoke',{invitationOnly:true,expiresAt:one.expiresAt,inviteId:one.inviteId});
  await enroll(two);
  const {registrationId}=(await api('state')).enrollments.find(row=>row.id===two.id);
  await api('nodes/two/withdraw',{confirm:two.id,registrationId});
  const next=await issue(ids,null);
  assert.equal((await next.detail()).expected,null);
  assert.equal((await next.detail()).expiresAt,(await old.detail()).expiresAt);
  for(const ticket of next.invitations){
    await enroll(ticket);
    await beat(ticket.id,{slots:3,agents:['design'],tags:['office']});
  }
  assert.equal((await next.detail()).counts.ready,ids.length);
  assert.deepEqual((await old.detail()).items,ids.map(id=>({id,state:'inactive'})));
});

test('restart retains membership, recovery retains history without carrying live access or linking replacement nodes',async t=>{
  const {api,issue,enroll,beat,restart,restore}=await setup(t,true);
  const ids=['unclaimed','registered','online'];
  const batch=await issue(ids);
  await enroll(batch.invitations[1]);
  const worker=await enroll(batch.invitations[2]);
  await beat('online');
  const previous=await batch.detail(),pages=await api(list);
  assert.deepEqual(previous.items.map(n=>n.state),['waiting','claimed','ready']);
  await restart();
  assert.deepEqual(await batch.detail(),previous);
  assert.deepEqual(await api(list),pages);
  await restore();
  assert.deepEqual(await api(list),pages);
  const archived=await batch.detail();
  assert.deepEqual(archived.expected,expected);
  assert.deepEqual(archived.items,ids.map(id=>({id,state:'inactive'})));
  await api('enroll',batch.invitations[0],null,401);
  await api('worker/claim',{id:'online'},worker,401);
  const replacement=await issue(ids);
  for(const ticket of replacement.invitations)await enroll(ticket);
  await beat('online');
  assert.equal((await replacement.detail()).items[2].reason,'paused');
  assert.deepEqual(await batch.detail(),archived);
});

test('adding a static node invalidates an outstanding invitation across restarts without affecting its peers',async t=>{
  const {api,issue,restart}=await setup(t,true);
  const batch=await issue(['Office','neighbor']);
  await restart({office:key()});
  const inspect=async()=>{
    assert.deepEqual((await batch.detail()).items,[{id:'Office',state:'inactive'},{id:'neighbor',state:'waiting'}]);
    const state=await api('state');
    assert.deepEqual(state.enrollments.map(n=>n.id),['neighbor']);
    assert.deepEqual(state.events.filter(e=>e.kind==='静态配置撤销接入码').map(e=>e.detail),['Office']);
    await api('enroll',batch.invitations[0],null,401);
  };
  await inspect();
  await restart();
  await inspect();
});

test('a former static Mac with a preserved heartbeat or fingerprint does not look like an unused ID',async t=>{
  const {restart,api}=await setup(t,true);
  const token=key();
  await restart({Office:token});
  await api('worker/heartbeat',{id:'Office',instance:'one',slots:1,cpu:0,memory:1,agents:['main'],tags:[],
    running:[],mock:false,machine:{fingerprint:fingerprint('Office'),ready:true,gateway:true,
      checkedAt:start,agents:[{id:'main'}],skills:[]}},token);
  await restart();
  for(const id of ['Office','office']){
    const fields={ids:[id]};
    const preview=await api('invitations/preview',fields);
    assert.equal(preview.items[0].state,'bound');
    await api('invitations',{...fields,revision:preview.revision,confirm:true,replace:false},undefined,409);
    await api('invitations',fields,undefined,409);
  }
  await restart({Office:token});
  assert.equal((await api('state')).nodes[0].id,'Office');
});

test('restored registrations use the original ID spelling and may be withdrawn before a new heartbeat',async t=>{
  const {api,issue,enroll,beat,restore}=await setup(t,true);
  const [first]=(await issue(['Office'])).invitations;
  await enroll(first);
  await beat('Office');
  await restore();
  assert.equal((await api('invitations/preview',{ids:['office']})).items[0].state,'bound');
  const batch=await issue(['Office']);
  const worker=await enroll(batch.invitations[0]);
  const {enrollments}=await api('state');
  assert.equal(enrollments[0].claimed,true);
  // The restored device has not reported in this registration. A stale
  // dashboard must not unpause its placeholder or prevent withdrawal.
  const [another]=(await issue(['Another'])).invitations;
  await enroll(another);await beat('Another');
  await api('nodes/Office/resume',{},undefined,409);
  await api('nodes/intake',{ids:['Another','Office'],paused:false},undefined,409);
  const blocked=await api('state');
  assert.ok(blocked.nodes.find(n=>n.id==='Another').paused);
  assert.ok(blocked.nodes.find(n=>n.id==='Office').paused);
  assert.deepEqual(blocked.enrollments,enrollments);
  const body={confirm:'Office',registrationId:enrollments[0].registrationId};
  await api('nodes/Office/withdraw',body);
  assert.equal((await batch.detail()).counts.inactive,1);
  await api('worker/claim',{id:'Office'},worker,401);
  await enroll((await issue(['Office'])).invitations[0]);
  const next=(await api('state')).enrollments[0];
  await beat('Office');
  await api('nodes/Office/withdraw',{confirm:'Office',registrationId:next.registrationId},undefined,409);
  await api('nodes/Office/resume',{});
  assert.equal((await api('state')).nodes.find(n=>n.id==='Office').paused,false);
  assert.equal((await api('state')).enrollments.length,0);
});

test('live node receipts are admin-only, immutable and bound to the exact redeemed generation',async t=>{
  const {api,issue,enroll,beat,restart,restore}=await setup(t,true);
  const path='nodes/mini/enrollment';
  await issue(['mini'],{agents:['old'],tags:[],slots:1});
  const second=await issue(['mini','another']);
  await api(path,null,undefined,404);
  const worker=await enroll(second.invitations[0]);
  const record={id:'mini',generation:second.invitations[0].inviteId,seq:2,createdAt:start,actor:'admin',expected};
  assert.deepEqual(await api(path),record);
  assert.equal((await api('state')).enrollmentRefs.mini,record.generation);
  await api('nodes/MINI/enrollment',null,undefined,404);
  await api(path+'?ignored=true',null,undefined,400);
  await api(path,{},undefined,405);
  for(const token of [worker,null])await api(path,null,token,401);
  for(const role of ['viewer','employee','operator']){
    const {token}=await api('users',{id:'user-'+role,role,agents:['main'],department:'QA'},undefined,201);
    await api(path,null,token,403);
  }
  await beat('mini',{tags:['other'],slots:3});
  await api('nodes/mini/capacity',{limit:2});
  await api('nodes/mini/settings',{allowedAgents:['main']});
  assert.deepEqual(await api(path),record);
  await restart();
  assert.deepEqual(await api(path),record);
  await restore();
  await api(path,null,undefined,404);
  const next=await issue(['mini'],null);
  await enroll(next.invitations[0]);
  assert.deepEqual(await api(path),{...record,generation:next.invitations[0].inviteId,seq:3,expected:null});
  await api('nodes/mini/revoke',{});
  await api(path,null,undefined,404);
  await restart({fixed:key()});
  await api('nodes/fixed/enrollment',null,undefined,404);
});
