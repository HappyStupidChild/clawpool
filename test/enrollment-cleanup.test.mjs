import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {Pool} from '../lib/pool.mjs';
import {Access,master} from '../lib/access.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {Devices} from '../lib/devices.mjs';
import {recover,snapshot} from '../lib/snapshot.mjs';

const start=Date.UTC(2027,4,5,10),ttl=30*60000;
const reference=({id,inviteId,expiresAt})=>({id,inviteId,expiresAt});
const request=(...items)=>({confirm:true,items:items.map(reference)});
const audit='invitations/clear-expired';
function fixture(t,{file=':memory:',workers={},demo=false}={}){
  let now=start;
  const pool=new Pool({file,demo,clock:()=>now,enabled:new Set(Object.keys(workers))});
  const access=new Access(pool),fleet=new Fleet(pool),devices=new Devices(pool,workers);
  const set=value=>{now=value;};
  t.after(()=>pool.close());
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const clear=(...items)=>devices.clearExpired(request(...items),master);
  const logs=()=>pool.sql('SELECT actor,action,target FROM audits WHERE action=? ORDER BY seq').all(audit);
  const issue=(...ids)=>devices.issue(ids).invitations;
  return {pool,devices,access,fleet,set,changes,clear,logs,issue};
}

test('only an active administrator outside demo can clear expired invitations',t=>{
  const {access,pool,devices,issue,set,changes}=fixture(t);
  const body=request(...issue('mini'));
  set(start+ttl);
  for(const role of ['operator','viewer','employee','admin'])
    access.issue({id:'qa-'+role,role,department:'qa',agents:['editor']},master);
  const former=access.identity('qa-admin');
  pool.sql("UPDATE members SET token=NULL,revokedAt=? WHERE id=?").run(start,former.id);
  const before=changes();
  for(const user of [null,{},access.identity('qa-operator'),access.identity('qa-employee'),
    access.identity('qa-viewer'),{role:'admin',id:'qa-operator'},former])
    assert.throws(()=>devices.clearExpired(body,user),{status:403});
  assert.equal(changes(),before);
  const demo=fixture(t,{demo:true});
  assert.throws(()=>demo.devices.clearExpired(body,master),{status:403});
});

test('confirmation, shape, unique IDs and 100 item limit are checked before writing',t=>{
  const {devices,issue,set,changes}=fixture(t);
  const [ticket]=issue('Upper');
  const item=reference(ticket),body=request(ticket);
  set(start+ttl);
  const before=changes();
  const invalid=[null,{},false,[],{items:[item]},{...body,confirm:false},{...body,confirm:1},
    {...body,confirm:'true'},{...body,extra:null},{...body,items:[]},{...body,items:item},
    request(ticket,ticket),request(ticket,{...item,id:'upper'}),
    request(...Array.from({length:101},(_,i)=>({...item,id:'item-'+i})))];
  for(const row of [null,1,[],{},ticket,{...item,claimed:false},{...item,inviteId:null},
    {id:item.id,expiresAt:item.expiresAt},{...item,inviteId:''},{...item,id:' bad'},
    {...item,id:'a'.repeat(65)},{...item,id:'Server'},{...item,id:'__proto__'},
    ...[null,'0',0,-1,2.5,8640000000000001,Number.MAX_SAFE_INTEGER+1].map(expiresAt=>({...item,expiresAt}))])
    invalid.push({...body,items:[row]});
  for(const bad of invalid)assert.throws(()=>devices.clearExpired(bad,master),{status:400});
  assert.equal(changes(),before);
});

test('at expiry, selected codes across batches clear in request order and history remains readable',t=>{
  const {pool,devices,access,set,changes,logs}=fixture(t);
  access.issue({id:'duty',role:'admin'},master);
  const user=access.identity('duty');
  const first=devices.issue(['Mini-A','keep','mini-Z']);
  const [a,keep,z]=first.invitations;
  const second=devices.issue(['b','later']);
  const [b,other]=second.invitations;
  const body=request(z,b,a);
  set(start+ttl-1);
  const before=changes();
  assert.throws(()=>devices.clearExpired(body,user),{status:409});
  assert.equal(changes(),before);
  set(start+ttl);
  const fresh=devices.issue([other.id]).invitations[0];
  const cleared=[z.id,b.id,a.id];
  assert.deepEqual(devices.clearExpired(body,user),{cleared});
  assert.deepEqual(devices.pending().map(reference),[keep,fresh].map(reference));
  assert.deepEqual(devices.history.get(first.batchId).items.map(t=>t.state),['inactive','expired','inactive']);
  assert.equal(devices.history.get(second.batchId).counts.inactive,2);
  assert.deepEqual(logs().map(r=>({...r})),cleared.map(target=>({actor:user.id,action:audit,target})));
  const events=pool.sql("SELECT detail FROM events WHERE kind='清理过期接入码' ORDER BY rowid").all();
  assert.deepEqual(events.map(e=>e.detail),cleared);
  const text=JSON.stringify(pool.sql('SELECT * FROM events').all());
  for(const {code,inviteId} of [...first.invitations,...second.invitations]){
    assert.ok(!text.includes(code)&&!text.includes(inviteId));
  }
  assert.throws(()=>devices.clearExpired(body,user),{status:409});
  assert.equal(logs().length,3);
  assert.equal(devices.preview([a.id]).items[0].state,'new');
  const next=devices.issue([a.id]).invitations[0];
  assert.throws(()=>devices.enroll(a),{status:401});
  devices.enroll(next);
  devices.enroll(fresh);
  assert.equal(devices.history.get(first.batchId).items[0].state,'inactive');
});

test('a single stale, active, revoked, mismatched or replaced code prevents every write',t=>{
  const {issue,devices,clear,set,changes}=fixture(t);
  const [a,b,c]=issue('a','MiNi','c');
  const [replacement]=issue(b.id);
  assert.equal(replacement.expiresAt,b.expiresAt);
  assert.notEqual(replacement.inviteId,b.inviteId);
  devices.revoke(c.id,{invitationOnly:true,expiresAt:c.expiresAt,inviteId:c.inviteId});
  set(start+ttl);
  const [active]=issue('active');
  const before=changes();
  for(const target of [b,c,active,{...replacement,id:'mini'},{...replacement,expiresAt:start},
    {...replacement,inviteId:a.inviteId},{...active,expiresAt:a.expiresAt},{...a,id:'unissued'}]){
    assert.throws(()=>clear(a,target),{status:409});
    assert.equal(changes(),before);
  }
  assert.deepEqual(clear(a,replacement),{cleared:[a.id,b.id]});
  devices.enroll(active);
});

test('registered devices before and after first heartbeat keep their binding, inventory and tasks',t=>{
  const {pool,devices,issue,fleet,clear,set,changes}=fixture(t);
  const [a,waiting,online]=issue('a','waiting','online');
  const tokens=[waiting,online].map(ticket=>devices.enroll(ticket).token);
  set(start+ttl);
  fleet.heartbeat({id:online.id,instance:'worker',mock:false,agents:['writer'],tags:[],cpu:2,memory:25,
    slots:2,running:[],machine:{fingerprint:'a'.repeat(64),checkedAt:pool.clock(),ready:true,managed:true,
      gateway:true,skills:[],agents:[{id:'writer'}]}});
  const job=pool.create({agent:'writer',pin:online.id,prompt:'example'});
  const running=pool.claim(online.id).job;
  assert.equal(running.id,job.id);
  const before=changes();
  const nodes=pool.nodes();
  for(const ticket of [waiting,online])assert.throws(()=>clear(a,ticket),{status:409});
  assert.equal(changes(),before);
  assert.deepEqual(clear(a),{cleared:['a']});
  assert.deepEqual(pool.nodes(),nodes);
  assert.deepEqual([...pool.enabled],[waiting.id,online.id]);
  for(const [i,id] of [waiting.id,online.id].entries())assert.ok(devices.authenticated(id,'Bearer '+tokens[i]));
  assert.equal(devices.pending().find(item=>item.id===waiting.id).claimed,true);
  assert.equal(pool.get(job.id).status,'running');
});

test('an audit failure on the last item rolls back all deletions, audit rows and events',t=>{
  const {pool,issue,set,clear,logs,devices}=fixture(t);
  const tickets=issue('a','b','c');
  set(start+ttl);
  const events=()=>pool.sql('SELECT * FROM events ORDER BY rowid').all();
  const previous=events();
  pool.db.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON audits WHEN NEW.target='c' BEGIN SELECT RAISE(ABORT,'audit failure'); END");
  assert.throws(()=>clear(...tickets),/audit failure/);
  assert.deepEqual(events(),previous);
  assert.deepEqual(logs(),[]);
  assert.deepEqual(devices.pending().map(reference),tickets.map(reference));
  pool.db.exec('DROP TRIGGER fail_audit');
  assert.deepEqual(clear(...tickets),{cleared:['a','b','c']});
});

test('100 expired invitations can be cleared together including a migrated hex generation',t=>{
  const {pool,devices,issue,set,clear,logs}=fixture(t);
  const ids=Array.from({length:100},(_,i)=>String(i).padStart(64,'a'));
  issue(...ids);
  pool.sql('UPDATE devices SET inviteId=lower(hex(randomblob(16))) WHERE id=?').run(ids[0]);
  set(start+ttl);
  const tickets=devices.pending().reverse();
  assert.deepEqual(clear(...tickets),{cleared:tickets.map(row=>row.id)});
  assert.equal(logs().length,100);
  assert.deepEqual(devices.pending(),[]);
});

test('static takeover and restore invalidate old cleanup requests, including same-ID replacements',async t=>{
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(root,'cleanup-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const env={SNAPSHOT_KEY:randomBytes(32).toString('hex'),SNAPSHOT_DIR:join(dir,'snapshots')};
  const {pool,devices,issue,set}=fixture(t);
  const [a,b,worker]=issue('a','Mini','online');
  devices.enroll(worker);
  pool.heartbeat({id:'online',agents:['editor'],tags:[],slots:1,cpu:1,memory:10,running:[],mock:false});
  pool.capacity('online',1);
  set(start+ttl);
  const path=await snapshot(pool.db,env);
  const workers={MINI:randomBytes(32).toString('hex')};
  const restarted=new Devices(pool,workers);
  assert.throws(()=>restarted.clearExpired(request(a,b),master),{status:409});
  assert.deepEqual(restarted.pending().map(reference),[reference(a)]);
  const {output}=await recover(path,join(dir,'restored'),env);
  const restored=fixture(t,{file:output});
  assert.deepEqual(restored.devices.pending(),[]);
  const [newA,newB,returned]=restored.issue(a.id,b.id,worker.id);
  restored.set(start+ttl);
  const held=restored.pool.nodes();
  assert.ok(held.length===1&&held[0].paused&&held[0].lastSeen===0);
  assert.deepEqual(restored.clear(returned),{cleared:[worker.id]});
  assert.deepEqual(restored.pool.nodes(),held);
  assert.equal(restored.pool.sql('SELECT cap FROM limits WHERE id=?').get(worker.id).cap,1);
  assert.equal(newB.expiresAt,b.expiresAt);
  assert.throws(()=>restored.clear(newA,b),{status:409});
  assert.deepEqual(restored.clear(newB,newA),{cleared:[b.id,a.id]});
});
