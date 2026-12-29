import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {randomBytes,createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,existsSync,renameSync,rmSync,symlinkSync,linkSync} from 'node:fs';
import {join} from 'node:path';
import {folderId,localShare,parseLocalVolumes} from '../lib/worker-share.mjs';
import {shareReport,DeviceShares} from '../lib/device-shares.mjs';

const key=()=>randomBytes(32).toString('hex');
const policy={maxBytes:10*2**30,extensions:['txt','pdf']};
const content=Buffer.from('测试数据'),data=content.toString('base64');
const part={offset:0,data,sha256:createHash('sha256').update(content).digest('hex')};
const file=name=>({name,size:content.length,transfer:key()});
const mkdir=path=>{mkdirSync(path,{mode:0o700});return path;};

// Fake mounts only. No lookup of the actual user home, attached disks or live service.
function fixture(t){
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true,mode:0o700});
  const area=mkdtempSync(join(tmp,'inventory-'));
  t.after(()=>rmSync(area,{recursive:true,force:true}));
  const worker=mkdir(join(area,'worker')),ops=mkdir(join(worker,'ops'));
  const home=mkdir(join(area,'private-home')),disk=mkdir(join(area,'private-disk'));
  const mounts=[
    {path:home,label:'启动磁盘 · 当前用户',home:true,readOnly:false},
    {path:disk,label:'外置盘',home:false,readOnly:false}
  ];
  const token=key(),workspaces=[];
  const connect=(secret=token)=>localShare(ops,'mini','https://example.test',secret,()=>workspaces,()=>mounts);
  const share=connect();
  const save=(mode,folders=[])=>share.save(share.state().revision,'off',[],'off',folders,mode);
  const route=(mount=mounts[0])=>{
    const {revision,folders}=share.report();
    const folder=folders.find(v=>v.volume&&v.label===mount.label);
    assert.ok(folder&&folderId(folder.id));
    return {revision,path:[],folder:folder.id,policy};
  };
  const call=(op,fields={})=>share.handle({...route(),op,...fields});
  return {area,worker,home,disk,mounts,share,connect,save,route,call,workspaces};
}

function controller(share){
  const machine={managed:true,agents:[],fingerprint:key(),share:shareReport(share.report())};
  const user={id:'admin',role:'admin'},n={id:'mini',online:true,machine};
  const shares=new DeviceShares({enabled:new Set([n.id]),nodes:()=>[n],ensureIntake(){},access:{audit(){}}});
  const request=where=>shares.request(user,{...where,node:n.id,identity:shares.devices()[0].identity,op:'list'},
    ()=>user,new EventEmitter());
  return {shares,request,refresh(){machine.share=shareReport(share.report());}};
}

test('automatic disk inventory exposes labels only, without content permissions or server tickets',async t=>{
  const {area,home,share,route,call}=fixture(t);
  writeFileSync(join(home,'personal.txt'),content);
  const report=share.report();
  assert.deepEqual(share.report(),report);
  assert.equal(report.folders.length,2);
  for(const f of report.folders){
    assert.equal(f.volume,true);
    assert.equal(f.mode,'off');
    assert.ok(folderId(f.id));
  }
  assert.equal(new Set(report.folders.map(f=>f.id)).size,2);
  const sanitized=shareReport({...report,folders:report.folders.map(f=>({...f,path:home}))});
  assert.deepEqual(sanitized.folders,report.folders);
  for(const hidden of [area,'private-home','private-disk','personal.txt',data])
    assert.ok(!JSON.stringify([report,sanitized]).includes(hidden));
  for(const op of ['list','scan'])assert.throws(()=>call(op));
  await assert.rejects(call('space'));
  const {shares,request}=controller(share);
  assert.throws(()=>request(route()),{status:403});
  assert.equal(shares.pending.size,0);
});

test('device-wide access persists for the same enrollment, coexists with custom folders and can be revoked',t=>{
  const {area,share,connect,save,call,route}=fixture(t);
  const folder={path:mkdir(join(area,'custom')),label:'部门目录',mode:'write'};
  const permission=save('read',[folder]);
  const saved=share.report();
  assert.equal(saved.folders.filter(f=>f.volume&&f.mode==='read').length,2);
  const legacy=saved.folders.filter(f=>!f.volume);
  assert.equal(legacy.length,1);
  assert.deepEqual(connect().report(),saved);
  assert.ok(connect(key()).report()?.folders.every(f=>f.mode==='off')??true);
  assert.throws(()=>share.save(permission.revision,'off',[],'off',legacy,'admin'));
  share.save(permission.revision,'off',[],'off',legacy);
  assert.equal(share.state().volumeMode,'read');
  const before=route();
  assert.deepEqual(call('list').items,[]);
  assert.throws(()=>call('put',{name:'report.txt',data}));
  save('off',legacy);
  assert.throws(()=>call('list',before));
  assert.throws(()=>call('list'));
  assert.equal(call('put',{folder:legacy[0].id,name:'report.txt',data}).created,true);
  assert.deepEqual(readFileSync(join(folder.path,'report.txt')),content);
});

test('unmount and same-path remount invalidate previously selected disks',async t=>{
  const {area,disk,mounts,share,save,route,call}=fixture(t);
  save('write');
  const selected=route(mounts[1]),target={...selected,...file('incoming.txt')};
  await call('chunkOpen',target);
  const external=mounts.pop();
  assert.ok(!share.report().folders.some(f=>f.id===selected.folder));
  assert.throws(()=>call('scan',selected));
  renameSync(disk,join(area,'removed'));
  mkdir(disk);mounts.push(external);
  const fresh=route(external);
  assert.notEqual(fresh.revision,selected.revision);
  assert.notEqual(fresh.folder,selected.folder);
  assert.throws(()=>call('put',{...selected,name:target.name,data}));
  assert.throws(()=>call('list',{...fresh,folder:selected.folder}));
  await assert.rejects(call('chunkWrite',{...target,...part}));
  assert.equal(existsSync(join(disk,target.name)),false);
});

test('disk scans omit Library, hidden items, links and Worker data, including direct path attempts',async t=>{
  const {home,worker,save,call}=fixture(t);
  const docs=mkdir(join(home,'Documents')),visible='sample.txt';
  writeFileSync(join(docs,visible),content);
  for(const name of ['Library','.private'])writeFileSync(join(mkdir(join(home,name)),'hidden.txt'),content);
  const privateFile=join(worker,'config.txt');
  writeFileSync(privateFile,content);
  symlinkSync(worker,join(home,'worker-link'));
  symlinkSync(privateFile,join(home,'linked.txt'));
  linkSync(privateFile,join(home,'copy.txt'));
  save('write');
  const scan=call('scan',{query:'txt'});
  assert.deepEqual(scan.items.map(f=>[f.path,f.name]),[[['Documents'],visible]]);
  assert.equal(JSON.stringify(scan).includes(data),false);
  const read={path:['Documents'],name:visible,version:scan.items[0].version};
  assert.equal(call('read',read).data,data);
  for(const path of [['Library'],['.private'],['worker-link'],['..','worker']]){
    for(const op of ['list','scan','put'])assert.throws(()=>call(op,{path,name:'new.txt',data}));
    await assert.rejects(call('chunkOpen',{path,...file('new.txt')}));
  }
  assert.equal(existsSync(join(worker,'new.txt')),false);
  assert.deepEqual(readFileSync(privateFile),content);
});

test('read-only volumes stay read-only under write mode, even for single-block uploads',async t=>{
  const {mounts,disk,share,save,route,call}=fixture(t);
  mounts[1].readOnly=true;
  writeFileSync(join(disk,'sample.txt'),content);
  save('write');
  const selected=route(mounts[1]);
  assert.equal(share.report().folders.find(f=>f.id===selected.folder).mode,'read');
  const [item]=call('list',selected).items;
  assert.equal(call('read',{...selected,name:item.name,version:item.version}).data,data);
  assert.throws(()=>call('put',{...selected,name:'new.txt',data}));
  assert.throws(()=>call('mkdir',{...selected,name:'new'}));
  await assert.rejects(call('chunkOpen',{...selected,...file('new.txt')}));
  assert.equal(existsSync(join(disk,'new.txt')),false);
});

test('writable disk transfers are create-only and revocation invalidates a pending commit',async t=>{
  const {disk,mounts,save,route,call}=fixture(t);
  save('write');
  const selected=route(mounts[1]),first={...selected,...file('sample.txt')};
  assert.equal(call('put',{...selected,name:first.name,data}).created,true);
  assert.throws(()=>call('put',{...selected,name:first.name,data:'YQ=='}));
  await assert.rejects(call('chunkOpen',first));
  assert.deepEqual(readFileSync(join(disk,first.name)),content);
  const stage=async target=>{
    await call('chunkOpen',target);
    assert.equal((await call('chunkWrite',{...target,...part})).offset,target.size);
  };
  const second={...selected,...file('new.txt')};
  await stage(second);
  assert.equal((await call('chunkCommit',{...second,sha256:part.sha256})).created,true);
  assert.deepEqual(readFileSync(join(disk,second.name)),content);
  const third={...selected,...file('pending.txt')};
  await stage(third);
  save('off');
  await assert.rejects(call('chunkCommit',{...third,sha256:part.sha256}));
  assert.equal(existsSync(join(disk,third.name)),false);
});

test('a disk unplugged after a list request was taken cannot deliver the old response',async t=>{
  const {share,save,route,mounts}=fixture(t);
  save('read');
  const {shares,request,refresh}=controller(share);
  const pending=request(route(mounts[1]));
  const worker={id:'mini',instance:'sample',ticket:shares.ticket('mini')};
  const {task}=shares.exchange({...worker,step:'take'});
  const result=share.handle(task);
  mounts.pop();
  refresh();
  assert.throws(()=>shares.exchange({...worker,step:'finish',result}),{status:409});
  await assert.rejects(pending,{status:409});
  assert.equal(shares.pending.size,0);
});

test('macOS mount parsing includes local volumes once and excludes internal system paths and network mounts',()=>{
  const mounts=[
    '/dev/disk1s1s1 on / (apfs, local, read-only, journaled)',
    '/dev/disk1s2 on /System/Volumes/Data (apfs, local, journaled)',
    '/dev/disk3s1 on /Volumes/资料 01 (apfs, local, journaled)',
    '/dev/disk3s1 on /Volumes/资料 01 (apfs, local, journaled)',
    '/dev/disk3s2 on /Volumes/第二分区 (apfs, local, read-only)',
    '/dev/disk4s1 on /Volumes/Hidden (apfs, local, nobrowse)',
    '/dev/disk4s2 on /Volumes/Other/Nested (apfs, local)',
    '//staff@host.local/team on /Volumes/Team (smbfs, nodev, nosuid)',
    '/dev/disk5s1 on /Volumes/.. (apfs, local)'
  ].join('\n');
  const home='/Users/sample';
  const volumes=parseLocalVolumes(mounts,home);
  assert.deepEqual(volumes.map(v=>v.path),[home,'/Volumes/资料 01','/Volumes/第二分区']);
  assert.equal(volumes[0].home,true);
  assert.equal(volumes[1].label,'资料 01');
  assert.equal(volumes[2].readOnly,true);
});

test('automatic volumes do not consume the eight custom folder slots or expose ambiguous names',t=>{
  const {area,save,share,mounts}=fixture(t);
  for(let i=0;i<8;i++)mounts.push({path:mkdir(join(area,'extra-'+i)),label:'外置盘',home:false,readOnly:false});
  const grants=Array.from({length:8},(_,i)=>({path:mkdir(join(area,'project-'+i)),mode:'read',label:'项目'+i}));
  save('read',grants);
  const {folders}=shareReport(share.report());
  assert.equal(folders.filter(f=>f.volume).length,10);
  assert.equal(folders.filter(f=>!f.volume).length,8);
  assert.equal(new Set(folders.map(f=>f.label)).size,folders.length);
});

test('disk-level writes cannot override a narrower folder grant or reveal an agent workspace',async t=>{
  const {home,save,workspaces,share,call}=fixture(t);
  const project=mkdir(join(home,'Reports')),workspace=mkdir(join(home,'Work'));
  workspaces.push({id:'main',workspace});
  for(const path of [project,workspace])writeFileSync(join(path,'notes.txt'),content);
  save('write',[{path:project,label:'只读报表',mode:'read'}]);
  assert.deepEqual(call('list').items,[]);
  assert.deepEqual(call('scan').items,[]);
  for(const path of [['Reports'],['Work']]){
    assert.throws(()=>call('list',{path}));
    assert.throws(()=>call('put',{path,name:'new.txt',data}));
    await assert.rejects(call('chunkOpen',{...file('new.txt'),path}));
  }
  const folder=share.report().folders.find(f=>!f.volume).id;
  assert.equal(call('list',{folder}).items[0].name,'notes.txt');
  assert.throws(()=>call('put',{folder,name:'new.txt',data}));
});
