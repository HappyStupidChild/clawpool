import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync,lstatSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {master} from '../lib/access.mjs';
import {remoteFixture} from '../qa/remote-fixture.mjs';
import {remoteCommand} from '../lib/remote-worker.mjs';
import {remoteGrant,digest,validAction,validInventory} from '../lib/remote-contract.mjs';
import {localShare} from '../lib/worker-share.mjs';
import {availableUpdates} from '../lib/remote-mac.mjs';

const first='mini-01',second='mini-02';
function setup(t){
  const f=remoteFixture();
  t.after(()=>f.server.close());
  const c=f.contexts[first];
  const run=(topic,op='scan',row={},value,query={})=>remoteCommand({id:randomUUID(),kind:op==='scan'?'remote.scan':'remote.apply',
    args:{topic,op,query,value,ref:row.ref,fingerprint:c.fingerprint,revision:c.grant()?.revision}},c);
  const list=async(topic,q)=>{
    const res=await run(topic,'scan',{},undefined,q);
    assert(res.ok,res.message);
    return res.inventory;
  };
  const scanOne=async()=>{
    const {ids:[source]}=f.submit();
    assert((await f.run()).ok);
    return {source,...f.p.remote.result(master,source)};
  };
  const change=({source,rows})=>({...f.scan(),op:'disable',source,ref:rows[0].ref,confirmed:true});
  return {...f,c,runLocal:run,list,scanOne,change};
}
function files(t,c){
  mkdirSync('.local/tmp',{recursive:true});
  c.directory=mkdtempSync(resolve('.local/tmp/rc-test-'));
  t.after(()=>rmSync(c.directory,{recursive:true,force:true}));
  c.privateDir=(dir,k)=>{const p=join(dir,k);mkdirSync(p,{mode:0o700,recursive:true});return p;};
  c.writePrivate=(p,bytes)=>writeFileSync(p,bytes,{mode:0o600,flag:'wx'});
  c.readLocal=p=>{assert(lstatSync(p).isFile());return readFileSync(p);};
  const path=join(c.directory,'config.json'),dir=c.privateDir(c.directory,'ops');
  c.configFile=async()=>({path,bytes:readFileSync(path)});
  return {path,dir};
}
test('remote requests require live admin, known targets, bounded validated fields and local grant',t=>{
  const {p,scan,submit,grants,beat,view}=setup(t);
  p.access.issue({id:'ops',role:'operator'},master);
  assert.throws(()=>p.remote.read(p.access.identity('ops')),/管理员/);
  assert.throws(()=>submit(scan(),randomUUID(),{...master,id:'ops'}),/管理员/);
  for(const bad of [{shell:'true'},{query:null},{op:'delete'},{source:'test'},{topic:'__proto__'},
    {query:{command:'unknown'}},{targets:[...scan().targets,...scan().targets]},{targets:[{...scan().targets[0],path:'/'}]}])
    assert.throws(()=>submit({...scan(),...bad}));
  const prior=scan(first,second);
  grants[second]=null;beat(second);
  assert.throws(()=>submit(prior));
  assert.deepEqual(view().history,[]);
  assert.equal(remoteGrant({protocol:1,revision:digest(1),scopes:['claw','other']}),null);
  assert(!validAction({topic:'workspace',op:'scan',query:{agent:'main',file:'../AGENTS.md'}}));
  assert(!validInventory('agents',{rows:[],text:'restricted'}));
});
test('one batch, duplicate request, same names on different Macs and single-target commit',async t=>{
  const {submit,run,view,scan,change,plugins,p}=setup(t);
  const k=randomUUID(),body=scan(first,second),batch=submit(body,k);
  assert.deepEqual(submit(body,k).ids,batch.ids);
  assert.throws(()=>submit(scan(),k),/不同操作/);
  await run();await run(second);
  const [a,b]=batch.ids.map(source=>({source,...p.remote.result(master,source)}));
  assert.notEqual(a.rows[0].ref,b.rows[0].ref);
  const mutation=change(a);
  assert.throws(()=>submit({...mutation,confirmed:false}));
  assert.throws(()=>submit({...mutation,ref:b.rows[0].ref}));
  assert.throws(()=>submit({...mutation,targets:body.targets}));
  assert.throws(()=>submit({...mutation,targets:scan(second).targets}));
  const key=randomUUID();
  submit(mutation,key);assert.equal(submit(mutation,key).duplicate,true);
  assert.throws(()=>p.remote.result(master,a.source));
  assert((await run()).ok);
  assert.equal(view().history[0].status,'done');
  assert(!plugins[first][0].enabled&&plugins[second][0].enabled);
  assert.throws(()=>submit(mutation));
  assert(!JSON.stringify(view().history).includes(a.rows[0].title));
});
test('new grants invalidate old reports and cancel queued work',async t=>{
  const {scanOne,change,submit,grants,beat,view,p}=setup(t);
  const a=await scanOne();
  grants[first].revision=digest('next');beat();
  assert.throws(()=>p.remote.result(master,a.source));
  assert.throws(()=>submit(change(a)));
  submit();grants[first].scopes=[];assert(!beat().command);
  assert.equal(view().history[0].status,'cancelled');
  assert(!p.sql('SELECT * FROM remote_writes').get());
});
test('reports are private to their requesting account, expire, and require a new heartbeat',async t=>{
  const {scanOne,advance,view,p,beat}=setup(t);
  const a=await scanOne();
  p.access.issue({id:'peer',role:'admin'},master);
  assert.throws(()=>p.remote.result(p.access.identity('peer'),a.source));
  advance(61000);
  assert.equal(view().history[0].available,false);
  assert.throws(()=>p.remote.result(master,a.source));
  beat();assert(view().history[0].available);
  advance(539000);beat();
  assert.throws(()=>p.remote.result(master,a.source));
  assert.equal(p.sql('SELECT count(*) n FROM remote_rows').get().n,0);
});
test('malformed scan or lost receipt never pauses a Mac, uncertain change enters review',async t=>{
  const {submit,beat,view,p,advance,scanOne,change,c,run}=setup(t);
  const {ids:[id]}=submit();beat();
  beat(first,{id,ok:true,message:'invalid',inventory:{rows:[{ref:'bad'}]}});
  assert.equal(view().history[0].status,'failed');
  submit();beat();advance(920000);p.expire();beat();
  assert(!p.nodes()[0].paused);
  const a=await scanOne();submit(change(a));
  c.cli=async()=>{throw Error('no result');};
  assert.equal((await run()).uncertain,true);
  assert.equal(view().history[0].status,'review');
  assert(!beat().command);
});
test('local plugin inventory and revision are checked again before invocation',async t=>{
  const {c,list,runLocal,plugins}=setup(t);
  const a=await list('plugins');
  plugins[first][0].version='1.3.0';
  assert(!(await runLocal('plugins','disable',a.rows[0])).ok);
  c.grant().scopes=['claw'];
  const b=await list('plugins');
  assert(b.rows.every(r=>!r.ops.length));
  assert(!(await runLocal('plugins','disable',b.rows[0])).ok);
  assert(plugins[first][0].enabled);
});
test('agent identity retains scoped ID and checks the readback, cron excludes active or unowned changes',async t=>{
  const {c,list,runLocal}=setup(t);
  const agents=[{id:'main',name:'调研员'},{id:'qa',identityName:'调研员'}];
  const jobs=[{id:'weekly',name:'周报',enabled:true,agentId:'main',schedule:{kind:'every',everyMs:300000},payload:{text:'never upload'}},
    {id:'active',enabled:true,agentId:'main',state:{runningAtMs:90}},{id:'other',enabled:true,agentId:'qa'}];
  c.json=async(...a)=>{
    if(a[0]==='cron')return {jobs:structuredClone(jobs)};
    if(a[1]==='set-identity'){assert.equal(a[3],'main');agents[0].identityName=a.at(-1);return {};}
    return structuredClone(agents);
  };
  c.cli=async a=>{assert.deepEqual(a,['cron','disable','weekly']);jobs[0].enabled=false;};
  const {rows}=await list('agents');
  assert.equal(rows[1].ops.length,0);
  assert((await runLocal('agents','rename',rows[0],'市场调研')).ok);
  assert.equal(agents[0].identityName,'市场调研');
  const r=await list('cron');
  assert(!JSON.stringify(r).includes('never upload'));
  assert.deepEqual(r.rows.map(x=>x.ops),[['disable'],[],[]]);
  assert((await runLocal('cron','disable',r.rows[0])).ok);
});
test('native session archive is limited to old scoped sessions and rechecks after dry run',async t=>{
  const {c,list,runLocal}=setup(t);
  const key='agent:main:clawpool:job',s={key,agentId:'main',sessionId:'private',updatedAt:c.clock()-4600000};
  let race=true,writes=0;
  c.json=async(...a)=>{
    if(a[1]!=='archive')return {sessions:[{...s},{...s,key:'agent:main:main'},{...s,key:key+'-recent',updatedAt:c.clock()}]};
    const dryRun=a.includes('--dry-run');
    if(dryRun&&race)s.updatedAt++;
    if(!dryRun)writes++;
    return {ok:true,dryRun,results:[{key,status:dryRun?'would_archive':'archived',ok:true}]};
  };
  const {rows}=await list('sessions');
  assert(!JSON.stringify(rows).includes(key));
  assert.deepEqual(rows.map(x=>x.ops),[['archive'],[],[]]);
  assert(!(await runLocal('sessions','archive',rows[0])).ok);
  race=false;assert((await runLocal('sessions','archive',(await list('sessions')).rows[0])).ok);
  assert.equal(writes,1);
});
test('channel patches use a validated private copy, backup and readback; configuration diffs never export secrets',async t=>{
  const {c,list,runLocal}=setup(t);
  const {path,dir}=files(t,c);
  const cfg={channels:{chat:{accounts:{alice:{token:'sensitive-example'}},enabled:false}},models:{providers:{internal:{apiKey:'sensitive-example'}}}};
  c.writePrivate(path,JSON.stringify(cfg));
  const backup='cfg-'+randomUUID(),hash=x=>createHash('sha256').update(x).digest('hex');
  c.backups=()=>[backup];c.vault=()=>dir;
  c.save=({bytes})=>{
    c.writePrivate(join(dir,backup),JSON.stringify({digest:hash(bytes),body:bytes.toString('base64'),pathHash:hash(path)}));
    return backup;
  };
  let extra=true;
  c.cli=async(args,ms,candidate,input)=>{
    assert.notEqual(candidate,path);
    if(args[1]==='validate')return '{"valid":true}';
    assert.deepEqual(JSON.parse(input),{channels:{chat:{enabled:true}}});
    if(args.includes('--dry-run'))return '{"ok":true,"checks":{"schema":true}}';
    const v=structuredClone(cfg);v.channels.chat.enabled=true;
    if(extra)v.unrelated=true;
    writeFileSync(candidate,JSON.stringify(v));
  };
  const structure=await list('config'),{rows}=await list('channels');
  assert(!/alice|sensitive-example/.test(JSON.stringify([rows,structure])));
  assert(!(await runLocal('channels','enable',rows[0])).ok);
  assert.deepEqual(JSON.parse(c.readLocal(path)),cfg);
  extra=false;assert((await runLocal('channels','enable',rows[0])).ok);
  const diff=await list('config',{backup});
  assert.deepEqual(diff.rows.map(x=>x.title),['channels.chat.enabled']);
  assert.equal(diff.rows[0].state,'变化');
  writeFileSync(join(dir,backup),'{}');
  assert(!(await runLocal('config','scan',{},undefined,{backup})).ok);
});
test('workspace writes bind the document, both permissions and file revision',async t=>{
  const {c,list,runLocal}=setup(t);
  const {dir}=files(t,c),workspace=c.privateDir(c.directory,'workspace');
  c.env.POOL_URL='http://127.0.0.1:4310';
  c.workspaces=()=>[{id:'main',workspace}];
  const share=localShare(dir,first,c.env.POOL_URL,c.env.WORKER_TOKEN,c.workspaces);
  const q={file:'IDENTITY.md',agent:'main'},path=join(workspace,q.file);
  c.writePrivate(path,'调研');
  const scan=()=>runLocal('workspace','scan',{},undefined,q);
  assert(!(await scan()).ok);
  const read=share.save('initial','off',['main'],'read');
  assert.deepEqual((await list('workspace',q)).rows[0].ops,[]);
  const write=share.save(read.revision,'off',['main'],'write');
  const {rows,text}=await list('workspace',q);
  assert.equal(text,'调研');
  const edit=(row=rows[0],v='市场调研')=>runLocal('workspace','edit',row,v,q);
  assert(!(await edit(rows[0],'token: confidential')).ok);
  writeFileSync(path,'中途修改');assert(!(await edit()).ok);
  assert((await edit((await list('workspace',q)).rows[0])).ok);
  assert.equal(c.readLocal(path).toString(),'市场调研');
  const row=(await list('workspace',q)).rows[0];
  share.save(write.revision,'off',[],'off');
  assert(!(await edit(row,'调研')).ok);
  assert(!(await scan()).ok);
});
test('local Mac inventory exposes only address details and summaries, no arbitrary app or script paths',async t=>{
  const {c,list,runLocal}=setup(t);
  c.platform='darwin';
  c.network=()=>({en1:[{address:'192.0.2.10',family:'IPv4',netmask:'255.255.255.0',mac:'not shared'},
    {address:'fe80::11',family:'IPv6'}],lo0:[{address:'127.0.0.1',internal:true}]});
  c.drives=()=>[{name:'工作卷',total:'200 GiB',used:'80 GiB',free:'120 GiB'}];
  const net=await list('network');
  assert.equal(net.rows.length,1);assert(!JSON.stringify(net).includes('not shared'));
  assert.match((await list('storage')).rows[0].state,/120 GiB/);
  const path='/Applications/QA.app';
  c.applications=()=>[{path,name:'QA',trusted:true,stamp:[1,2]},{path:'/private/test.app',name:'test',trusted:false}];
  let opened=false,enabled=false;
  c.system=async(bin,args)=>{
    if(bin==='/usr/bin/open'){assert.deepEqual(args,[path]);opened=true;}
    else if(bin==='/usr/bin/osascript'){
      if(args[2]){assert.equal(args[2],path);enabled=!enabled;}
      return enabled?path:'';
    }else assert.equal(bin,'/usr/bin/codesign');
  };
  const apps=await list('apps');
  assert(!JSON.stringify(apps).includes(path));assert.deepEqual(apps.rows[1].ops,[]);
  assert((await runLocal('apps','open',apps.rows[0])).ok&&opened);
  assert((await runLocal('startup','add',(await list('startup')).rows[0])).ok&&enabled);
  assert((await runLocal('startup','remove',(await list('startup')).rows[0])).ok&&!enabled);
  c.platform='linux';assert(!(await runLocal('apps')).ok);
});
test('system update parser distinguishes empty, failure and exact download labels; no install',async t=>{
  const {c,list,runLocal}=setup(t);
  c.platform='darwin';
  assert.deepEqual(availableUpdates('No new software available.'),[]);
  assert.throws(()=>availableUpdates('Error contacting server'));
  assert.throws(()=>availableUpdates('* Label: --all'));
  const calls=[];
  c.system=async(bin,args)=>{
    calls.push([bin,...args]);
    return args[0]==='--list'?'Software Update Tool\n* Label: Safari 18.2\n    Title: Safari, Size: 500K':'Downloaded Safari';
  };
  const {rows}=await list('updates');
  assert.deepEqual(rows.map(x=>x.ops),[['download'],['settings']]);
  assert((await runLocal('updates','download',rows[0])).ok);
  assert.deepEqual(calls.at(-1),['/usr/sbin/softwareupdate','--download','Safari 18.2']);
  assert((await runLocal('updates','settings',rows[1])).ok);
  assert.equal(calls.at(-1)[0],'/usr/bin/open');
});
