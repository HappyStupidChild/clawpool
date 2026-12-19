import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {request} from 'node:http';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {snapshot,recover} from '../lib/snapshot.mjs';

const key=()=>randomBytes(32).toString('hex');
const edit={revision:0,dailyLimit:25,maxActive:4,capabilities:[
  {id:'revised',agent:'writer',nodes:['a'],description:'future description',approval:true}
]};
function open(t,options={}){
  const admin=key(),workers={a:key()};
  const f=createPoolServer({workers,admin,recoveryEnv:{},accountingEnv:{},...options});
  t.after(()=>new Promise(done=>{f.server.closeAllConnections();f.server.close(done);}));
  const {pool:p,apps,server,fleet}=f;
  const beat=(id,i)=>fleet.heartbeat({id,instance:'fixture',running:[],agents:['writer'],mock:false,
    cpu:3,memory:12,slots:2,tags:[],machine:{fingerprint:i.toString(16).padStart(64,'0'),
      ready:true,gateway:true,checkedAt:p.clock(),agents:[{id:'writer'}],skills:[]}});
  const issue=()=>{
    beat('a',1);
    const {token}=apps.issue({id:'news',name:'News',capabilities:[
      {id:'old',agent:'writer',nodes:['a'],description:'old description',approval:false}
    ]});
    return token;
  };
  const preview=()=>apps.grants.change(master,'news',edit,false);
  const intent=()=>({...edit,confirmation:preview().confirmation,changeId:randomUUID(),confirm:true,confirmId:'news'});
  const apply=body=>apps.grants.change(master,'news',body,true);
  const history=()=>apps.grants.history(master,'news',new URLSearchParams());
  const listen=async()=>{
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    return 'http://127.0.0.1:'+server.address().port;
  };
  return {...f,admin,preview,intent,apply,issue,history,listen,beat};
}

test('audit failure rolls back grants, cancellations and the change receipt together',t=>{
  const {pool,issue,apps,intent,apply,history,preview}=open(t);
  const token=issue();
  const actor=()=>apps.authenticate('Bearer '+token);
  const job=apps.submit(actor(),{capability:'old',requestId:'one',prompt:'private content'});
  const body=intent();
  assert.equal(preview().impact.queued,1);
  pool.db.exec(`CREATE TEMP TRIGGER deny_audit BEFORE INSERT ON main.audits
    WHEN NEW.action='修改应用授权' BEGIN SELECT RAISE(ABORT,'simulated audit failure'); END;`);
  assert.throws(()=>apply(body),/simulated audit failure/);
  assert.equal(preview().confirmation,body.confirmation);
  assert.equal(actor().capabilities[0].id,'old');
  assert.equal(pool.get(job.id).status,'queued');
  assert.equal(history().total,0);
  pool.db.exec('DROP TRIGGER deny_audit');
  assert.equal(apply(body).revision,1);
  assert.equal(pool.get(job.id).status,'cancelled');
  assert.equal(actor().capabilities[0].id,'revised');
  assert.equal(history().total,1);
  const recorded=pool.sql('SELECT * FROM app_grant_changes').get();
  assert.doesNotMatch(JSON.stringify(recorded),/description|private content|cp_/);
});

test('restored history is readable but old app access cannot be revived through an edit',async t=>{
  const base=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(base,{recursive:true,mode:0o700});
  const root=mkdtempSync(join(base,'grant-restore-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const f=open(t,{file:join(root,'primary.db')});
  const token=f.issue();
  f.apply(f.intent());
  const previous=f.history();
  const env={SNAPSHOT_DIR:join(root,'backup'),SNAPSHOT_KEY:key()};
  const file=await snapshot(f.pool.db,env);
  const {output}=await recover(file,join(root,'isolated'),env);
  const restored=open(t,{file:output});
  assert.deepEqual(restored.history(),previous);
  assert.throws(()=>restored.apps.authenticate('Bearer '+token),{status:401});
  assert.throws(()=>restored.apps.grants.change(master,'news',{...edit,revision:1},false),{status:409});
  assert.throws(()=>restored.apps.rotate('news',{days:1}),{status:409});
});

test('an in-flight external submission checks the current grant after its request body arrives',{timeout:7000},async t=>{
  const {issue,server,listen,intent,apply,pool}=open(t);
  const base=await listen(),token=issue();
  const body=JSON.stringify({capability:'old',requestId:'one',prompt:'fixture'});
  // Let the controller consume the request headers, then use the normal
  // grant change path while the caller is still uploading the JSON body.
  const reading=once(server,'request');
  const req=request(base+'/api/v1/jobs',{method:'POST',headers:{authorization:'Bearer '+token,
    'content-type':'application/json','content-length':Buffer.byteLength(body)}});
  const received=once(req,'response');
  req.write(body.slice(0,10));
  await reading;
  apply(intent());
  req.end(body.slice(10));
  const [res]=await received;
  res.resume();
  assert.equal(res.statusCode,403);
  assert.equal(pool.sql('SELECT count(*) n FROM app_jobs').get().n,0);
});

test('the advertised 32 capabilities and 256 long device IDs fit create, preview and apply',async t=>{
  const ids=Array.from({length:256},(_,i)=>'worker-'+String(i).padStart(57,'0'));
  const workers=Object.fromEntries(ids.map(id=>[id,key()]));
  const {admin,beat,listen}=open(t,{workers});
  ids.forEach(beat);
  const base=await listen();
  async function post(path,body,status=200){
    const res=await fetch(base+'/api/apps'+path,{method:'POST',headers:{authorization:'Bearer '+admin,
      'content-type':'application/json'},body:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,status,data.error);
    return data;
  }
  const capabilities=Array.from({length:32},(_,i)=>({id:'brief-'+i,agent:'writer',nodes:ids,description:'简'.repeat(240)}));
  assert.ok(Buffer.byteLength(JSON.stringify(capabilities))>512*1024);
  await post('',{id:'large',name:'large',capabilities},201);
  const proposal={revision:0,dailyLimit:90,maxActive:3,capabilities:capabilities.map(c=>({...c,nodes:ids.toReversed(),tag:'news'}))};
  const preview=await post('/large/grants/preview',proposal);
  assert.equal(preview.changes.length,32);
  assert.ok(preview.changes.every(c=>c.fields.length===1&&c.fields[0]==='tag'));
  const update=await post('/large/grants/apply',{...proposal,changeId:randomUUID(),
    confirmation:preview.confirmation,confirm:true,confirmId:'large'});
  assert.equal(update.revision,1);
});
