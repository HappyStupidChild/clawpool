import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,writeFileSync,symlinkSync,linkSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {localShare} from '../lib/worker-share.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
const key=()=>randomBytes(32).toString('base64url');
function setup(t){
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true,mode:0o700});
  const home=mkdtempSync(join(tmp,'share-')),dir=join(home,'ops');
  mkdirSync(dir,{mode:0o700});
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const root=join(home,'ClawPool-Shared-mini'),token=key();
  return {share:localShare(dir,'mini','https://example.test',token),home,dir,root,token};
}
test('Device folders require local grants, reject stale versions and never follow links or overwrite existing files',t=>{
  const {share,root,dir}=setup(t);
  assert.equal(share.report(),undefined);
  share.save('initial','write');
  const api=(op,d)=>share.handle({op,revision:share.report().revision,path:[],...d});
  assert.equal(localShare(dir,'mini','https://example.test',key()).report(),undefined);
  const sample=Buffer.from('旧内容').toString('base64');
  const name='交接.md';
  api('put',{name,data:sample});
  assert.throws(()=>api('put',{name,data:sample}));
  assert.throws(()=>api('put',{name:'../other.md',data:sample}));
  assert.throws(()=>api('put',{name:'script.sh',data:sample}));
  api('mkdir',{name:'材料'});
  const first=api('list').items.find(a=>a.name===name);
  assert.equal(api('read',first).data,sample);
  writeFileSync(join(root,name),'新内容更长');
  assert.throws(()=>api('read',first));
  writeFileSync(join(dir,'private.md'),'outside');
  symlinkSync(join(dir,'private.md'),join(root,'shortcut.md'));
  symlinkSync(dir,join(root,'other'));
  linkSync(join(dir,'private.md'),join(root,'copy.md'));
  assert.equal(api('list').items.length,2);
  assert.throws(()=>api('list',{path:['other']}));
  const revision=share.report().revision;
  share.save(share.state().revision,'read');
  assert.throws(()=>api('list',{revision}));
  assert.throws(()=>api('mkdir',{name:'禁止'}));
  share.save(share.state().revision,'off');
  assert.equal(share.report(),undefined);
});
test('Authenticated heartbeat delivers a one-use file request, checks identity and returns file bytes outside inventory',async t=>{
  const {share,root,token}=setup(t),admin=key();
  share.save('initial','write');
  const {server,pool}=createPoolServer({file:':memory:',admin,workers:{mini:token},accountingEnv:{},recoveryEnv:{}});
  const operator=pool.access.issue({id:'op',role:'operator'},master).token;
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const api=async(path,body,auth,status=200)=>{
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{method:'POST',headers:{
      'content-type':'application/json',authorization:'Bearer '+auth},body:JSON.stringify(body)});
    const v=await r.json();
    assert.equal(r.status,status,path+' '+(v.error||''));
    return v;
  };
  const endpoint={id:'mini',instance:'worker1'};
  const beat=()=>api('worker/heartbeat',{...endpoint,agents:['main'],tags:[],slots:1,cpu:10,memory:20,mock:false,
    share:share.report(),running:[],machine:{managed:true,ready:true,gateway:true,fingerprint:'a'.repeat(64),agents:[{id:'main'}],
      skills:[],hostname:'mini',checkedAt:Date.now()}},token);
  await beat();
  const devices={op:'devices'};
  await api('drive/device',devices,operator,403);
  const {identity}=(await api('drive/device',devices,admin)).devices[0];
  const route={node:'mini',identity,path:[]};
  await api('drive/device',{...route,identity:'outdated',op:'list'},admin,409);
  const call=async d=>{
    const req=api('drive/device',{...route,...d},admin);
    let ticket;
    for(let i=0;i<8&&!ticket;i++)ticket=(await beat()).shareTicket;
    assert.ok(ticket);
    const take={...endpoint,ticket,step:'take'};
    const {task}=await api('worker/drive',take,token);
    await api('worker/drive',take,token,409);
    const result=share.handle(task);
    await api('worker/drive',{...endpoint,ticket,step:'finish',result},token);
    await api('worker/drive',take,token,409);
    return req;
  };
  const name='研究.md',data=Buffer.from('测试材料仅在授权共享目录').toString('base64');
  assert.equal((await call({op:'put',name,data})).created,true);
  assert.equal(readFileSync(join(root,name)).toString('base64'),data);
  const {items}=await call({op:'list'});
  assert.equal(items.length,1);
  assert.equal((await call({op:'read',name,version:items[0].version})).data,data);
  assert.ok(!JSON.stringify(pool.nodes()).includes(data));
});

test('workspace folders have separate grants, exclude unrelated agent files and withdraw on directory drift',t=>{
  const {home,dir,token}=setup(t);
  const workspace=join(home,'workspace'),second=join(home,'other');
  for(const path of [workspace,second])mkdirSync(path,{mode:0o700});
  const entries=[{id:'main',workspace},{id:'other',workspace:second}];
  const share=localShare(dir,'mini','https://example.test',token,()=>entries);
  writeFileSync(join(workspace,'IDENTITY.md'),'private');
  const grant=share.save('initial','off',['main'],'write');
  const task={revision:share.report().revision,path:[],op:'list'};
  assert.throws(()=>share.handle(task));
  assert.throws(()=>share.handle({...task,agent:'other'}));
  assert.deepEqual(share.handle({...task,agent:'main'}).items,[]);
  const put={...task,agent:'main',op:'put',name:'study.md',data:Buffer.from('report').toString('base64')};
  share.handle(put);
  assert.equal(readFileSync(join(workspace,'ClawPool-Shared-mini','study.md'),'utf8'),'report');
  assert(!JSON.stringify(share.report()).includes(workspace));
  share.save(grant.revision,'write',['main'],'read');
  assert.throws(()=>share.handle({...put,revision:share.report().revision,name:'update.md'}));
  entries[0].workspace=second;
  assert.equal(share.report().spaces,undefined);
  assert.throws(()=>share.save(share.state().revision,'off',['main'],'read'));
  assert.throws(()=>share.handle({...task,revision:share.report().revision,agent:'main'}));
});
