// Exercise the same drive operations as the transfer dialog, without a Mac or a live database.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

const key=()=>randomBytes(32).toString('base64url');
const bytes=text=>Buffer.from(text).toString('base64');
function lab(t){
  const {server,pool}=createPoolServer({file:':memory:',admin:key(),workers:{mini:key()},accountingEnv:{},recoveryEnv:{}});
  t.after(()=>server.close());
  return (op,data={},request=randomUUID())=>pool.drive.handle(master,op,data,request);
}
function destination({space:{id,type,name,revision},path,parent}){
  return {space:id,parent,expected:{type,name,revision,path}};
}
const source=({id,revision,space,parent,name})=>({id,revision,space,parent,name});
const conflict=action=>assert.throws(action,{status:409});

test('guarded mkdir is idempotent and cannot write into renamed folders or changed project grants',t=>{
  const drive=lab(t);
  const {space}=drive('project',{name:'共享资料',grants:[]});
  const root=destination(drive('list',{space}));
  const request=randomUUID(),spec={...root,name:'交接'};
  const first=drive('mkdir',spec,request);
  assert.deepEqual(drive('mkdir',spec,request),{...first,duplicate:true});
  conflict(()=>drive('mkdir',{...spec,name:'其他'},request));
  conflict(()=>drive('mkdir',spec));
  assert.equal(drive('list',{space}).total,1);
  const folder=destination(drive('list',{space,parent:first.id}));
  drive('mkdir',{...folder,name:'图片'});
  drive('upload',{...folder,name:'说明.md',data:bytes('样例')});
  const {revision}=drive('list',{space}).items[0];
  drive('move',{id:first.id,revision,name:'改名后的交接'});
  conflict(()=>drive('mkdir',{...folder,name:'不应写入'}));
  conflict(()=>drive('upload',{...folder,name:'拒绝.md',data:bytes('已变更')}));
  const current=drive('list',{space,parent:first.id});
  assert.equal(current.total,2);
  drive('project',{id:space,name:current.space.name,revision:current.space.revision,grants:[]});
  conflict(()=>drive('mkdir',{...destination(current),name:'旧授权'}));
  const refreshed=drive('list',{space,parent:first.id});
  drive('mkdir',{...destination(refreshed),name:'已核对'});
  assert.equal(drive('list',{space,parent:first.id}).total,3);
});

test('a change under a nested folder invalidates a paged source listing',t=>{
  const drive=lab(t),space=drive('list').space.id;
  const {id:parent}=drive('mkdir',{space,name:'资料'});
  const {id:child}=drive('mkdir',{space,parent,name:'子目录'});
  for(let i=0;i<50;i++)drive('upload',{space,parent,name:i+'.txt',data:bytes('样例')});
  const query={space,parent,parentRevision:drive('list').items[0].revision};
  assert.equal(drive('list',query).items.length,50);
  assert.equal(drive('list',{...query,page:2}).items.length,1);
  conflict(()=>drive('list',{...query,parentRevision:String(query.parentRevision)}));
  drive('mkdir',{space,parent:child,name:'新增下层'});
  conflict(()=>drive('list',{...query,page:2}));
  assert.equal(drive('list',{space,parent}).total,51);
  const fresh=drive('list').items[0].revision;
  assert.notEqual(fresh,query.parentRevision);
  assert.equal(drive('list',{...query,parentRevision:fresh,page:2}).items.length,1);
});

test('guarded reads pin every source field and its head while historical reads remain available',t=>{
  const drive=lab(t),space=drive('list').space.id;
  const {id:parent}=drive('mkdir',{space,name:'源目录'});
  const old=bytes('原文'),next=bytes('修订');
  const {version}=drive('upload',{space,parent,name:'说明.md',data:old});
  const current=()=>source(drive('list',{space,parent}).items[0]);
  const expected=current();
  assert.equal(drive('read',{version,expected}).data,old);
  for(const k of ['id','revision','space','parent','name']){
    const altered={...expected,[k]:k==='revision'?expected.revision+1:'不同'};
    conflict(()=>drive('read',{version,expected:altered}));
    delete altered[k];
    conflict(()=>drive('read',{version,expected:altered}));
  }
  const updated=drive('replace',{id:expected.id,revision:expected.revision,data:next});
  conflict(()=>drive('read',{version,expected}));
  conflict(()=>drive('read',{version,expected:current()}));
  assert.equal(drive('read',{version}).data,old);
  const latest=current();
  assert.equal(drive('read',{version:updated.version,expected:latest}).data,next);
  drive('move',{id:latest.id,revision:latest.revision,parent:''});
  conflict(()=>drive('read',{version:updated.version,expected:latest}));
  assert.equal(drive('read',{version:updated.version}).data,next);
});
