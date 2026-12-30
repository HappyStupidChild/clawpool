import assert from 'node:assert/strict';
import {randomBytes,createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {components,reportFormat,hostMatchKey} from '../lib/local-status.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {localShare} from '../lib/worker-share.mjs';
import {mkdirSync,mkdtempSync,rmSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const projectTmp=join(import.meta.dirname,'../.local/tmp');
const root=process.env.TMPDIR&&resolve(process.env.TMPDIR).startsWith(projectTmp+'/')?resolve(process.env.TMPDIR):projectTmp;
mkdirSync(root,{recursive:true,mode:0o700});
const temp=mkdtempSync(join(root,'qa-drive-'));
const key=()=>randomBytes(32).toString('base64url'),admin=key(),workers={'mini-01':key(),'mini-02':key()};
const now=Date.now(),localStatusFile=join(temp,'diagnostics.json');
const {server,pool,fleet}=createPoolServer({file:':memory:',localStatusFile,admin,workers,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const folders=new Map(),volumes=[],hostVolumes=[];
let pulse,holdRead;
const tasks=[],chunks=[],legacy=new Set();
let pauseAfterFirst,held=false;
const isRead=op=>op==='read'||op==='chunkRead';
const waitFor=async(check,name)=>{
  for(let i=0;i<300;i++){
    if(await check())return;
    await new Promise(r=>setTimeout(r,50));
  }
  assert.fail('Timed out waiting for '+name);
};
const report=id=>{
  const share=folders.get(id)?.report();
  if(legacy.has(id))delete share.chunks;
  return share;
};
const beat=id=>({id,share:report(id),instance:'qa',workerVersion:releaseVersion,mock:false,cpu:12,memory:25,slots:3,agents:['main'],tags:[],running:[],acceptsAttachments:true,chatProtocol:1,
    machine:{fingerprint:createHash('sha256').update(id).digest('hex'),hostname:id,chip:'Apple M4',cores:10,ramGB:16,diskFreeGB:147,version:'2026.12.18',agents:[{id:'main',name:id==='mini-01'?'市场调研员':'质量审核员'}],
      checkedAt:now,skills:[],ready:true,gateway:true,managed:true,model:'internal/research',
      delegation:{create:false,agents:false,slots:false,models:false,skills:false,upgrades:false,allowedAgents:['main'],
        allowedSkills:[],removable:[],availableModels:[],allowedModels:['internal/research']}}});
let browser;
try{
  for(const id of Object.keys(workers)){
    const dir=join(temp,id,'ops');
    mkdirSync(dir,{recursive:true,mode:0o700});
    const workspace=join(temp,id,'workspace');
    mkdirSync(workspace,{mode:0o700});
    const s=localShare(dir,id,'http://127.0.0.1:4310',workers[id],()=>[{id:'main',workspace}],()=>id==='mini-02'?volumes:hostVolumes);
    const grants=join(temp,'reports-'+id);
    mkdirSync(grants,{mode:0o700});
    if(id==='mini-01'){
      const nested=join(grants,'华东区');mkdirSync(nested,{mode:0o700});
      writeFileSync(join(nested,'调研回执一.txt'),'访谈');
      writeFileSync(join(nested,'调研回执二.txt'),'更新');
      writeFileSync(join(grants,'不匹配.txt'),'忽略');
    }else writeFileSync(join(grants,'调研回执一.txt'),'原件');
    s.save('initial','write',['main'],'write',[{path:grants,label:'调研资料',mode:id==='mini-01'?'read':'write'}]);folders.set(id,s);
    pool.transaction(()=>fleet.heartbeat(beat(id)));
  }
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await launchPhone(temp);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({hasTouch:touch,viewport:{width:1400,height:960},serviceWorkers:'block'});
  const press=s=>touch?p.tap(s):p.click(s);
  const selectFile=async field=>{
    if(!touch)return field.check();
    if(!await field.isChecked())await field.tap();
    assert.ok(await field.isChecked());
  };
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(7500);
  const origin='http://127.0.0.1:'+server.address().port;
  let active=false;
  pulse=setInterval(async()=>{
    if(active||held)return;
    active=true;
    try{
      for(const [id,share] of folders){
        const post=async (endpoint,body)=>{
          const res=await fetch(origin+'/api/worker/'+endpoint,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+workers[id]},
            body:JSON.stringify({id,instance:'qa',...body})});
          const v=await res.json();assert.ok(res.ok,v.error);return v;
        };
        const {shareTicket:ticket}=await post('heartbeat',beat(id));
        if(!ticket)continue;
        const {task}=await post('drive',{ticket,step:'take'});
        tasks.push(task.op);
        if(isRead(task.op)&&holdRead)await holdRead;
        const result=await share.handle(task);
        if(task.op.startsWith('chunk'))chunks.push({name:task.name,op:task.op,offset:task.offset,next:result.offset,removed:result.removed});
        if(task.op==='chunkWrite'&&task.name===pauseAfterFirst&&task.offset===0){
          held=true;pauseAfterFirst=null;
        }
        await post('drive',{ticket,step:'finish',result});
      }
    }catch(e){errors.push(e.message);}
    finally{active=false;}
  },100);
  await p.goto(origin+'/#drive');await p.fill('#login [name=token]',admin);await press('#login [type=submit]');
  const click=action=>press('[data-dr="'+action+'"]');
  const settled=()=>p.waitForFunction(()=>{
    const panel=document.querySelector('#drTransfer');
    return panel&&panel.dataset.running!=='true'&&!panel.querySelector('[data-loading="true"]')&&
      panel.querySelector('.ftLeft .ftSource')?.value&&panel.querySelector('.ftRight .ftSource')?.value;
  });
  const openTransfer=async()=>{await click('devices');await settled();};
  const advanced=async()=>{await openTransfer();await press('#drMore');};
  const save=async()=>{await press('#save');await p.waitForSelector('#editor',{state:'hidden'});};
  await p.waitForSelector('#drSpaces button',{timeout:20000});
  // Open the actual dialog over the requested device, without ever reading
  // from the first online machine when this one has no accessible directories.
  {
    const id='mini-02',worker=folders.get(id),entry='[data-action=deviceTransfer][data-id=mini-02]';
    const path=join(temp,'volume');
    mkdirSync(path,{mode:0o700});
    const accessible=join(temp,'active-volume');
    mkdirSync(accessible,{mode:0o700});
    for(const dir of [path,accessible]){
      for(const folder of ['交付资料','市场调研','项目文档'])mkdirSync(join(dir,folder),{mode:0o700});
      writeFileSync(join(dir,'季度盘点.csv'),'区域,数量');
      writeFileSync(join(dir,'采购访谈提纲.md'),'采购流程与决策标准');
    }
    const sync=mode=>{
      worker.save(worker.state().revision,'off',[],'off',[],mode);
      pool.transaction(()=>fleet.heartbeat(beat(id)));
    };
    const leave=async()=>{
      await press('#editor [data-action=close]');await p.waitForSelector('#editor',{state:'hidden'});
      assert.equal(new URL(p.url()).hash,'#nodes/mini-02');
      await p.waitForSelector(entry);
    };
    volumes.push({path,label:'启动磁盘 · 当前用户',home:true});
    sync('off');
    await p.goto(origin+'/#nodes/'+id);
    await p.waitForSelector(entry);
    const snapshot=async name=>{
      if(!process.argv.includes('--device-screenshots'))return;
      const out=join(projectTmp,'rc116');mkdirSync(out,{recursive:true});
      await p.waitForSelector('#toast',{state:'hidden'});
      await p.screenshot({animations:'disabled',path:join(out,name+'.png')});
    };
    await snapshot('device-entry');
    const before=tasks.length;
    await press(entry);await settled();
    assert.match(await p.innerText('#editorTitle'),/mini-02/);
    assert.match(await p.innerText('.ftRight .ftTable'),/磁盘访问/);
    assert.equal(await p.locator('.ftRight option').count(),1);
    assert.equal(await p.isEnabled('.ftRight .ftScan'),false);
    assert.equal(await p.isEnabled('.ftRight .ftNew'),false);
    assert.equal(await p.isEnabled('#drMore'),false);
    assert.equal(tasks.length,before);
    await snapshot('device-inventory');
    // The stable label can outlive the initial opaque inventory handle.
    const inventoryKey=await p.inputValue('.ftRight .ftSource');
    volumes[0].path=accessible;
    sync('read');
    await press('.ftRight .ftReload');await settled();
    await p.waitForSelector('.ftRight .ftTable:has-text("季度盘点.csv")');
    assert.notEqual(await p.inputValue('.ftRight .ftSource'),inventoryKey);
    assert.equal(await p.isEnabled('.ftRight .ftNew'),false);
    assert.equal(await p.isEnabled('.ftRight .ftScan'),true);
    assert.equal(await p.locator('.ftRight option').count(),1);
    await press('#drMore');await p.waitForSelector('#drRemoteRows:has-text("季度盘点.csv")');
    assert.equal(await p.locator('#drNode option[value^="mini-01"]').count(),0);
    await leave();
    // An earlier Worker may not have shared any directories.
    volumes.length=0;sync('off');
    await press(entry);await p.waitForSelector('.ftNotice a[href="#management/versions"]');
    assert.equal(await p.isEnabled('.ftLeft .ftSend'),false);
    assert.equal(await p.locator('.ftRight option[value^="mini-01"]').count(),0);
    await leave();
    volumes.push({path,label:'启动磁盘 · 当前用户',home:true});
    sync('write');
    await p.setViewportSize({width:390,height:844});
    await snapshot('device-entry-mobile');
    await press(entry);await settled();
    assert.equal(await p.isEnabled('.ftRight .ftNew'),true);
    assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth+1));
    await selectFile(p.locator('.ftRight .ftRow:has-text("季度盘点.csv") input'));
    await p.setViewportSize({width:1400,height:960});
    await press('.ftRight .ftSend');
    await p.waitForSelector('#ftQueue:has-text("已完成")');
    await settled();
    const item=pool.drive.listing(master,{}).items.find(row=>row.name==='季度盘点.csv');
    assert.ok(item);
    pool.drive.handle(master,'trash',{id:item.id,revision:item.revision,confirm:true},randomUUID());
    const trashed=pool.drive.item(master,item.id,true);
    pool.drive.handle(master,'purge',{id:item.id,revision:trashed.revision,confirm:true},randomUUID());
    await leave();
    // Use a real controller health report, not a browser-side override. Both
    // Macs, including their system roots, are disposable, local fixtures.
    const hostId='mini-01',host=folders.get(hostId);
    const mac=join(temp,'host-disk'),home=join(mac,'Users','fixture'),external=join(mac,'Volumes','项目归档盘');
    for(const where of [home,external,join(mac,'Applications'),join(mac,'Library'),join(mac,'System'),
      join(mac,'Users','other-user'),join(home,'桌面'),join(home,'业务资料','交付'),join(home,'下载'),
      join(home,'.归档资料'),join(home,'.ssh')])mkdirSync(where,{recursive:true,mode:0o700});
    const block=randomBytes(4194304+517);
    writeFileSync(join(home,'业务资料','交付','样稿.pdf'),block);
    writeFileSync(join(home,'业务资料','.隐藏附注.txt'),'保留');
    writeFileSync(join(home,'采购需求.md'),'需求核对');
    writeFileSync(join(home,'交接清单.csv'),'名称,数量');
    writeFileSync(join(home,'.季度计划.txt'),'内部计划');
    writeFileSync(join(home,'.归档资料','样本.md'),'样本');
    writeFileSync(join(home,'.ssh','说明.txt'),'保留');
    writeFileSync(join(home,'.env'),'示例');
    writeFileSync(join(path,'.调研备忘.txt'),'摘要');
    writeFileSync(join(external,'外接盘.txt'),'只读盘');
    const diskRows=[{path:mac,label:'启动磁盘 · 根目录',systemRoot:true,readOnly:true},
      {path:home,label:'启动磁盘 · 当前用户',home:true},{path:external,label:'项目归档盘',readOnly:true}];
    const hostGrants=host.state().folders.map(({id,mode,label})=>({id,mode,label}));
    const publish=mode=>{
      host.save(host.state().revision,'write',['main'],'write',hostGrants,mode);
      pool.transaction(()=>fleet.heartbeat(beat(hostId)));
    };
    hostVolumes.push(...diskRows);
    publish('write');
    const hostReport=checkedAt=>writeFileSync(localStatusFile,JSON.stringify({
      format:reportFormat,version:releaseVersion,checkedAt,hostMatch:hostMatchKey(beat(hostId).machine.fingerprint),
      checks:components.map(id=>({id,state:'ok',detail:'检测通过'}))
    }),{mode:0o600});
    hostReport(now);
    const volume=(node,label)=>node+'/folder/'+report(node).folders.find(f=>f.label===label).id;
    const homeKey=volume(hostId,diskRows[1].label),rootKey=volume(hostId,diskRows[0].label),
      archiveKey=volume(hostId,diskRows[2].label),remoteKey=volume(id,volumes[0].label);
    const left='.ftLeft',right='.ftRight',space=pool.drive.listing(master,{}).space.id;
    const source=side=>p.inputValue(side+' .ftSource');
    const select=async(side,key)=>{
      await p.selectOption(side+' .ftSource',key);await settled();
      assert.equal(await source(side),key);
    };
    const pick=async(side,title)=>selectFile(p.locator(side+' .ftRow:has-text("'+title+'") input[type=checkbox]'));
    const showHidden=async side=>{await press(side+' .ftHidden');await settled();};
    const rows=side=>p.innerText(side+' .ftTable');
    const send=async(side,name)=>{
      await pick(side,name);
      await press(side+' .ftSend');
      await p.waitForSelector('#ftQueue .ftJob:has-text("'+name+'"):has-text("已完成")');
      await settled();
      assert.equal(await source(left),homeKey);
      assert.equal(await source(right),remoteKey);
    };
    await press(entry);await settled();
    assert.equal(await source(left),homeKey,'Verified host should default to its accessible home disk');
    assert.equal(await source(right),remoteKey,'Selected remote Mac should remain pinned');
    assert.equal(await p.locator(right+' option[value^="mini-01"]').count(),0);
    assert.match(await rows(left),/交接清单/);
    assert.doesNotMatch(await rows(left),/季度计划|归档资料|[.]ssh|[.]env/);
    assert.doesNotMatch(await rows(right),/调研备忘/);
    assert.equal(await p.isChecked(left+' .ftHidden'),false);
    assert.equal(await p.isChecked(right+' .ftHidden'),false);
    assert.equal(await p.locator(left+' option[value="'+space+'"]').count(),1);
    assert.equal(await p.locator(left+' option[value="'+remoteKey+'"]').count(),1);
    for(const width of [320,390,740,741,820,1024,1440]){
      await p.setViewportSize({width,height:width===1440?980:760});
      assert.ok(await p.evaluate(()=>['#editor','#fields','#drTransfer','.ftLeft','.ftRight'].every(s=>{
        const box=document.querySelector(s);
        return box.scrollWidth<=box.clientWidth+1&&box.getBoundingClientRect().right<=innerWidth+1;
      })),'Disk picker overflow at '+width);
    }
    await select(left,'$computer');
    assert.equal(await p.isVisible(left+' .ftFiles'),true);
    assert.equal(await p.isVisible(left+' .ftHidden'),false);
    assert.equal(await source(right),remoteKey);
    await select(left,hostId+'/main');
    assert.equal(await p.isVisible(left+' .ftScan'),true);
    assert.equal(await p.isVisible(left+' .ftFiles'),false);
    await select(left,space);
    assert.equal(await p.locator(left+' .ftRow').count(),0);
    assert.equal(await source(right),remoteKey);
    await select(left,archiveKey);
    assert.match(await rows(left),/外接盘/);
    assert.equal(await p.isEnabled(left+' .ftNew'),false);
    await pick(right,'季度盘点.csv');
    assert.equal(await p.isEnabled(right+' .ftSend'),false,'Read-only disk cannot accept incoming files');
    await select(left,remoteKey);
    await pick(left,'季度盘点.csv');
    assert.equal(await p.isEnabled(left+' .ftSend'),false,'Do not copy the same file onto itself');
    await select(left,rootKey);
    assert.equal(await p.isEnabled(left+' .ftNew'),false);
    const users=left+' .ftRow:has-text("Users")';
    await p.waitForSelector(users+' .ftOpen');
    assert.equal(await p.isEnabled(users+' input'),false,'The system root is for browsing, not whole-disk transfers');
    assert.match(await rows(left),/Volumes/);
    await snapshot('device-root');
    await press(users+' .ftOpen');await settled();
    assert.match(await rows(left),/fixture/);
    assert.doesNotMatch(await rows(left),/other-user/);
    await press(left+' .ftRow:has-text("fixture") .ftOpen');await settled();
    assert.match(await rows(left),/采购需求/);
    assert.equal(await p.isEnabled(left+' .ftNew'),false);
    await select(left,homeKey);
    await showHidden(left);
    assert.match(await rows(left),/季度计划/);
    assert.match(await rows(left),/归档资料/);
    assert.doesNotMatch(await rows(left),/[.]ssh|[.]env/);
    assert.doesNotMatch(await rows(right),/调研备忘/);
    await showHidden(right);
    assert.match(await rows(right),/调研备忘/);
    await pick(left,'交接清单.csv');
    await p.waitForSelector(left+' .ftSend:enabled');
    if(process.argv.includes('--device-screenshots')){
      for(const width of [1440,390]){
        await p.setViewportSize({width,height:width===1440?980:1310});
        await p.evaluate(()=>{
          document.querySelector('#editor').scrollTop=0;
          for(const e of document.querySelectorAll('.ftTable'))e.scrollTop=innerWidth===390?e.scrollHeight:0;
        });
        await snapshot('device-volumes'+(width===390?'-mobile':''));
      }
      await p.setViewportSize({width:1440,height:980});
    }
    await press(left+' .ftRow:has-text("交接清单.csv") input');
    await send(left,'.季度计划.txt');
    assert.equal(readFileSync(join(path,'.季度计划.txt'),'utf8'),'内部计划');
    await send(right,'季度盘点.csv');
    assert.equal(readFileSync(join(home,'季度盘点.csv'),'utf8'),'区域,数量');
    assert.equal(pool.drive.listing(master,{}).total,0);
    await showHidden(left);
    assert.doesNotMatch(await rows(left),/季度计划|归档资料/);
    await send(left,'业务资料');
    assert.deepEqual(readFileSync(join(path,'业务资料','交付','样稿.pdf')),block);
    assert.ok(!readdirSync(join(path,'业务资料')).includes('.隐藏附注.txt'));
    await showHidden(left);
    await press(left+' .ftRow:has-text(".归档资料") .ftOpen');await settled();
    assert.match(await rows(left),/样本.md/);
    await showHidden(left);
    assert.doesNotMatch(await rows(left),/样本.md|归档资料/);
    assert.match(await rows(left),/采购需求/);
    await showHidden(left);
    await p.fill(left+' .ftQuery','样本');await press(left+' .ftScan');await settled();
    assert.match(await rows(left),/样本.md/);
    await press(left+' .ftUp');await settled();
    // Removing the selected mount must not select any other recipient, even
    // if another writable Worker is still available in the drop-down.
    await pick(right,'采购访谈提纲.md');
    hostVolumes.splice(1,1);
    pool.transaction(()=>fleet.heartbeat(beat(hostId)));
    await press(left+' .ftReload');
    await p.waitForFunction(()=>!document.querySelector('#drTransfer [data-loading="true"]'));
    assert.equal(await p.isEnabled(right+' .ftSend'),false);
    assert.equal(await p.locator(right+' .ftRow input[type=checkbox]:checked').count(),0);
    assert.ok(!readdirSync(join(temp,hostId,'ClawPool-Shared-'+hostId)).includes('采购访谈提纲.md'));
    await leave();
    hostReport(now-86400000);
    await press(entry);await settled();
    assert.equal(await source(left),space,'A stale host report cannot select another Mac');
    assert.equal(await source(right),remoteKey);
    await leave();
    hostVolumes.length=0;
    publish('off');
    rmSync(localStatusFile,{force:true});
    console.log('PASS controller Mac, alternate machines and spaces, scoped hidden files, root browsing, two-way direct copies and unavailable mounts');
    worker.save(worker.state().revision,'write',['main'],'write',
      [{path:join(temp,'reports-'+id),label:'调研资料',mode:'write'}],'off');
    pool.transaction(()=>fleet.heartbeat(beat(id)));
    await press(entry);await settled();
    assert.equal(await p.inputValue('.ftRight .ftSource'),id,'Inactive volumes must not hide active legacy directories');
    await leave();
    volumes.length=0;
    pool.transaction(()=>fleet.heartbeat(beat(id)));
    await p.goto(origin+'/#drive');await p.waitForSelector('#drSpaces button');
    console.log('PASS device-scoped dialog, disk inventory, access changes, unavailable devices and legacy shares');
  }
  await click('project');await p.fill('#fields [name=name]','市场调研小组');await save();
  await click('mkdir');await p.fill('#fields [name=name]','调研材料');await save();
  await press('#drList [data-dr=open]');
  await click('upload');
  const upload=async body=>{
    await p.setInputFiles('#fields [name=file]',{name:'市场调研计划.md',mimeType:'text/markdown',buffer:Buffer.from(body)});
    await save();
  };
  await upload('本周先梳理同类产品');
  await click('preview');
  assert.equal(await p.innerText('#drBody'),'本周先梳理同类产品');
  await press('#editor [data-action=close]');
  await click('more');await click('replace');await upload('补充采购方访谈');
  await click('more');await click('history');
  await p.waitForSelector('.drVersions article');
  assert.equal(await p.locator('.drVersions article').count(),2);
  await click('revert');await save();
  await click('more');await click('move');
  await p.waitForSelector('#drDest [name=folder]',{state:'attached'});
  await p.fill('#fields [name=name]','调研提纲.md');
  await save();
  await click('more');await click('trash');await save();
  await click('bin');await click('restore');await save();
  await click('bin');
  await press('#drList [data-dr=open]');
  await p.waitForSelector('#drList [data-dr=send]');
  assert.match(await p.innerText('#drList'),/调研提纲/);
  await click('mkdir');await p.fill('#fields [name=name]','访谈记录');await save();
  await click('mkdir');await p.fill('#fields [name=name]','周报与交付');await save();
  await click('upload');
  await p.setInputFiles('#fields [name=file]',{name:'竞品清单.csv',mimeType:'text/csv',buffer:Buffer.from('产品,目标客群\n甲,中小团队')});
  await save();
  for(const [width,height] of [[320,650],[390,844],[768,900],[1440,980]]){
    await p.setViewportSize({width,height});await p.evaluate(()=>window.scrollTo(0,0));
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1&&
      document.querySelector('#drList').getBoundingClientRect().right<=innerWidth+1),'Drive layout '+width);
    if(process.argv.includes('--preview')&&[390,1440].includes(width)){
      await p.waitForSelector('#toast',{state:'hidden'});
      await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/drive'+(width===390?'-mobile':'')+'.png')});
    }
  }
  await press('article:has-text("调研提纲") [data-dr=more]');
  await click('export');
  await p.selectOption('#drNode','mini-01');await click('commit');
  await p.waitForFunction(()=>document.querySelector('#drFeedback')?.textContent.includes('目标设备已确认'));
  await press('#editor [data-action=close]');
  await advanced();await p.selectOption('#drNode','mini-01');
  await p.waitForSelector('#drRemoteRows [data-dr=forward]');
  await click('forward');await p.waitForFunction(()=>document.querySelector('#drNode')?.value==='');
  await p.selectOption('#drNode','mini-02');
  await p.fill('#drNewName','main');await click('newdir');
  await click('enter');await p.waitForSelector('#drFolder button:has-text("main")');
  await click('commit');
  await p.waitForFunction(()=>document.querySelector('#drFeedback')?.textContent.includes('目标设备已确认'));
  assert.equal(readFileSync(join(temp,'mini-02','ClawPool-Shared-mini-02','main','调研提纲.md'),'utf8'),'本周先梳理同类产品');
  await press('#editor [data-action=close]');
  await advanced();await p.selectOption('#drNode','mini-01');
  await click('forward');await p.waitForFunction(()=>document.querySelector('#drNode')?.value==='');
  await p.selectOption('#drNode','mini-02/main');await click('commit');
  await p.waitForFunction(()=>document.querySelector('#drFeedback')?.textContent.includes('目标设备已确认'));
  await press('#editor [data-action=close]');
  await advanced();await p.selectOption('#drNode','mini-02/main');
  await press('#drRemoteRows [data-dr=text]');
  assert.equal(await p.inputValue('#drRemoteText'),'本周先梳理同类产品');
  await p.fill('#drRemoteText','补充访谈提纲');await save();
  const sub=join(temp,'mini-02','workspace','ClawPool-Shared-mini-02');
  assert.equal(readFileSync(join(sub,'调研提纲-修订.md'),'utf8'),'补充访谈提纲');
  assert.equal(readFileSync(join(sub,'调研提纲.md'),'utf8'),'本周先梳理同类产品');
  // Use real loopback tickets and isolated temporary folders for each device.
  const deviceKey=id=>id+'/folder/'+folders.get(id).state().folders[0].id;
  const selectDir=async id=>{
    await advanced();await p.selectOption('#drNode',deviceKey(id));
    await p.waitForSelector('#drQuery:enabled');
    assert.doesNotMatch(await p.innerText('#fields'),/qa-drive-|[.]local[/]tmp/);
  };
  const close=()=>press('#editor [data-action=close]');
  const transferred=()=>p.waitForSelector('#drReport button');
  const checkFit=async width=>{
    await p.setViewportSize({width,height:width===320?640:940});
    assert.ok(await p.evaluate(()=>['#editor','#fields','.drRemote'].every(s=>{
      const box=document.querySelector(s);return box.scrollWidth<=box.clientWidth+1;
    })),'Transfer overflow at '+width);
  };
  const scans=async()=>{
    await selectDir('mini-01');
    assert.equal(await p.locator('#drLocalFile').count(),0);
    const before=tasks.length;
    await p.fill('#drQuery','调研');await click('scan');
    await p.waitForSelector('.drScanResult');
    assert.equal(await p.locator('#drRemoteRows input:enabled').count(),2);
    assert.match(await p.innerText('#drRemoteRows'),/华东区/);
    assert.deepEqual(tasks.slice(before),['scan']);
    for(const width of [320,390,768,1440])await checkFit(width);
  };
  await scans();
  await click('locate');await p.waitForSelector('#drFolder button:has-text("华东区")');
  await close();
  const selectReports=async()=>{
    await scans();
    for(const name of ['调研回执一.txt','调研回执二.txt'])await selectFile(p.locator('#drRemoteRows article:has-text("'+name+'") input[type=checkbox]'));
    await click('collect');
    await p.waitForSelector('#drScope [data-dr=commit]:enabled');
  };
  await selectReports();
  const reportsSpace=await p.getAttribute('#drSpaces button[aria-pressed=true]','data-id');
  await p.selectOption('#drNode',reportsSpace);
  await click('enterPool');
  await p.waitForSelector('#drFolder button:has-text("调研材料")');
  await press('#drRemoteRows article:has-text("访谈记录") button');
  await p.waitForSelector('#drFolder button:has-text("访谈记录")');
  await checkFit(320);await click('commit');await transferred();
  assert.match(await p.innerText('#drFeedback'),/调度端已确认写入 2 项/);
  await click('openPool');await p.waitForSelector('#drList article:has-text("调研回执一")');
  await click('batchExport');
  for(const name of ['调研回执一.txt','调研回执二.txt'])await selectFile(p.locator('#drPicks label:has-text("'+name+'") input[type=checkbox]'));
  await click('chooseDevice');
  await p.selectOption('#drNode',deviceKey('mini-02'));
  assert.equal(await p.locator('#drNode option[value="'+deviceKey('mini-01')+'"]').count(),0);
  await click('commit');await transferred();
  assert.match(await p.innerText('#drFeedback'),/写入 1 项，跳过 1 项/);
  assert.equal(readFileSync(join(temp,'reports-mini-02','调研回执一.txt'),'utf8'),'原件');
  assert.equal(readFileSync(join(temp,'reports-mini-02','调研回执二.txt'),'utf8'),'更新');
  await click('openDevice');
  await p.setInputFiles('#drLocalFile',['导入一.csv','导入二.csv'].map(name=>({name,mimeType:'text/csv',buffer:Buffer.from('区域,华东')})));
  assert.equal(await p.locator('#drPicks input:checked').count(),2);
  await click('chooseDevice');
  await click('commit');await transferred();
  assert.match(await p.innerText('#drFeedback'),/写入 2 项/);
  assert.equal(readFileSync(join(temp,'reports-mini-02','导入二.csv'),'utf8'),'区域,华东');
  await close();
  await p.setViewportSize({width:1440,height:980});
  // Local folder selection must not read or send files automatically.
  const sample=join(temp,'本机资料');mkdirSync(sample,{mode:0o700});
  for(const file of ['演示.txt','不发出.txt','secret.txt','.隐藏.txt'])writeFileSync(join(sample,file),'测试');
  await selectDir('mini-02');
  const beforePick=tasks.length;
  await p.setInputFiles('#drLocalFolder',sample);
  await p.waitForSelector('#drPicks');
  assert.equal(await p.locator('#drPicks input').count(),2);
  assert.equal(await p.locator('#drPicks input:checked').count(),0);
  assert.equal(tasks.length,beforePick);
  await selectFile(p.locator('#drPicks label:has-text("演示") input'));
  await click('chooseDevice');await click('commit');await transferred();
  assert.match(await p.innerText('#drFeedback'),/写入 1 项/);
  assert.equal(readFileSync(join(temp,'reports-mini-02','演示.txt'),'utf8'),'测试');
  await close();
  // A changed project grant must invalidate the pending transfer.
  await selectReports();
  await p.selectOption('#drNode',reportsSpace);
  await p.waitForSelector('#drScope [data-dr=commit]:enabled');
  const project=pool.drive.space(master,reportsSpace);
  pool.transaction(()=>pool.drive.project(master,{id:reportsSpace,revision:project.revision,name:project.name,grants:[]}));
  await click('commit');await transferred();
  assert.match(await p.innerText('#drReport'),/共享范围或目录已变化/);
  assert.match(await p.innerText('#drFeedback'),/写入 0 项/);
  await close();
  await selectReports();
  let resume;
  holdRead=new Promise(resolve=>{resume=resolve;});
  await click('commit');await press('#drStop');resume();holdRead=null;await transferred();
  assert.match(await p.innerText('#drFeedback'),/写入 0 项，跳过 2 项/);
  assert.equal(pool.drive.listing(master,{}).items.length,0);
  await close();
  // Do not write after the operator closes a pending transfer while reading.
  await selectReports();
  const reads=tasks.filter(isRead).length;
  let release;
  holdRead=new Promise(resolve=>{release=resolve;});
  await click('commit');
  await waitFor(()=>tasks.filter(isRead).length>reads,'a pending Worker read');
  await p.waitForSelector('#drReport small:has-text("读取中")');
  await close();release();holdRead=null;
  await p.waitForFunction(()=>!document.querySelector('#editor[open]'));
  await waitFor(()=>!active,'Worker read completion');
  await new Promise(r=>setTimeout(r,400));
  assert.ok([1,2].includes(tasks.filter(isRead).length-reads),'Only in-flight reads may complete');
  assert.equal(pool.drive.listing(master,{}).items.length,0);
  await press('#drPath button:has-text("调研材料")');await p.waitForSelector('#drList article:has-text("访谈记录")');

  // The primary transfer panel must complete both directions without leaving
  // the controller. Use the real heartbeat bridge and temporary local folders.
  await p.setViewportSize({width:1440,height:980});
  await openTransfer();
  const left='.ftLeft',right='.ftRight';
  const row=(side,name)=>side+' .ftTable .ftRow:has-text("'+name+'")';
  const enterDir=async(side,name)=>{await press(row(side,name)+' .ftOpen');await settled();};
  const pickItem=async(side,name)=>selectFile(p.locator(row(side,name)+' input[type=checkbox]'));
  const switchDevice=async id=>{
    await p.selectOption(right+' .ftSource',deviceKey(id));await settled();
    assert.equal(await p.inputValue(right+' .ftSource'),deviceKey(id));
  };
  const send=async(side,status)=>{
    await press(side+' .ftSend');
    await p.waitForSelector('#ftQueue:has-text("'+status+'")');
    await settled();
  };
  const verifySize=async(width,height)=>{
    await p.setViewportSize({width,height});
    assert.ok(await p.evaluate(()=>{
      const panels=['#editor','#fields','#drTransfer','.ftLeft','.ftRight','.ftLeft .ftTable','.ftRight .ftTable']
        .map(s=>document.querySelector(s));
      const [,,,left,right,a,b]=panels;
      if(innerWidth>=1360&&(left.getBoundingClientRect().right>right.getBoundingClientRect().left+1||
        Math.abs(a.getBoundingClientRect().top-b.getBoundingClientRect().top)>1))return false;
      return panels.every(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth+1);
    }),'File transfer layout '+width);
  };
  assert.equal(await p.inputValue(left+' .ftSource'),reportsSpace);
  if(await p.isVisible(row(left,'调研材料')+' .ftOpen'))await enterDir(left,'调研材料');
  await p.waitForSelector(row(left,'竞品清单.csv'));
  await switchDevice('mini-02');
  await p.waitForSelector(row(right,'调研回执二.txt'));
  assert.doesNotMatch(await p.innerText('#drTransfer'),/qa-drive-|[.]local[/]tmp/);
  await pickItem(left,'竞品清单.csv');
  await p.waitForSelector(left+' .ftSend:enabled');
  for(const width of [320,390,740,741,820,1024,1440])await verifySize(width,width===1440?980:760);
  if(process.argv.includes('--preview')){
    await p.waitForSelector('#toast',{state:'hidden'});
    await p.evaluate(()=>{document.querySelector('#editor').scrollTop=0;});
    await pickItem(left,'周报与交付');
    await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/drive-devices.png')});
    await press(row(left,'周报与交付')+' input[type=checkbox]');
  }
  const copied=join(temp,'reports-mini-02','竞品清单.csv');
  await send(left,'已完成');
  assert.equal(readFileSync(copied,'utf8'),'产品,目标客群\n甲,中小团队');
  await p.waitForSelector(row(right,'竞品清单.csv'));
  writeFileSync(copied,'目标设备的新版');
  await press(right+' .ftReload');await settled();
  await pickItem(left,'竞品清单.csv');await send(left,'已跳过');
  assert.equal(readFileSync(copied,'utf8'),'目标设备的新版');
  await switchDevice('mini-01');
  await enterDir(right,'华东区');
  await p.waitForSelector(row(right,'调研回执一.txt'));
  await press(right+' .ftUp');await settled();
  await p.waitForSelector(row(right,'华东区')+' .ftOpen');
  if(await p.isEnabled(row(left,'调研提纲.md')+' input[type=checkbox]'))await pickItem(left,'调研提纲.md');
  assert.equal(await p.isEnabled(left+' .ftSend'),false,'Read-only target cannot accept writes');
  await enterDir(left,'周报与交付');
  const scanAt=tasks.length;
  await p.fill(right+' .ftQuery','调研');await press(right+' .ftScan');await settled();
  await p.waitForSelector(row(right,'调研回执一.txt'));
  assert.deepEqual(tasks.slice(scanAt),['scan']);
  assert.match(await p.innerText(right+' .ftTable'),/华东区/);
  for(const n of ['调研回执一.txt','调研回执二.txt'])await pickItem(right,n);
  await verifySize(390,844);
  let go;
  holdRead=new Promise(resolve=>{go=resolve;});
  try{
    await press(right+' .ftSend');await p.waitForSelector('#drTransfer[data-running=true]');
    assert.equal(await p.isEnabled('#drMore'),false);
    assert.equal(await p.isEnabled(left+' .ftSource'),false);
    await press('.ftStop');
  }finally{go();holdRead=null;}
  await settled();
  assert.match(await p.innerText('#ftQueue'),/已停止/);
  assert.equal(await p.locator(left+' .ftRow').count(),0);
  for(const n of ['调研回执一.txt','调研回执二.txt'])await pickItem(right,n);
  await send(right,'已完成');
  await p.waitForSelector(row(left,'调研回执二.txt'));
  const listing=parent=>pool.drive.listing(master,{space:reportsSpace,parent}).items;
  const materials=listing('').find(r=>r.name==='调研材料');
  const destination=listing(materials.id).find(r=>r.name==='周报与交付');
  const received=listing(destination.id).map(r=>[r.name,Buffer.from(pool.drive.version(master,r.head,true).data,'base64').toString('utf8')]);
  assert.deepEqual(Object.fromEntries(received),{'调研回执一.txt':'访谈','调研回执二.txt':'更新'});
  await press(left+' .ftUp');await settled();
  await p.waitForSelector(row(left,'访谈记录'));
  // Add the tree only after screenshots and scan results have been checked.
  // The read-only grant is a valid source, including empty subdirectories.
  const sourceRoot=join(temp,'reports-mini-01','华东区'),outRoot=join(temp,'reports-mini-02');
  mkdirSync(join(sourceRoot,'整理','留空'),{recursive:true,mode:0o700});
  writeFileSync(join(sourceRoot,'整理','引用.md'),'第二级正文');
  await press(right+' .ftUp');await settled();
  await p.waitForSelector(row(right,'华东区')+' .ftOpen');
  assert.equal(await p.isEnabled(right+' .ftNew'),false);
  const chooseMixed=async side=>{
    await pickItem(side,'华东区');
    await pickItem(side,'不匹配.txt');
    assert.ok(await p.isChecked(row(side,'华东区')+' input[type=checkbox]'));
    assert.ok(await p.isChecked(row(side,'不匹配.txt')+' input[type=checkbox]'));
  };
  await chooseMixed(right);
  await send(right,'已完成');
  await p.waitForSelector(row(left,'华东区')+' .ftOpen');
  const child=(item,name)=>{
    const found=listing(item.id).find(r=>r.name===name);
    assert.ok(found,'Missing '+name+' under '+item.name);
    return found;
  };
  const content=r=>Buffer.from(pool.drive.version(master,r.head,true).data,'base64').toString('utf8');
  const folderCopy=child(materials,'华东区'),nestedCopy=child(folderCopy,'整理');
  assert.equal(content(child(materials,'不匹配.txt')),'忽略');
  assert.equal(content(child(folderCopy,'调研回执一.txt')),'访谈');
  assert.equal(content(child(nestedCopy,'引用.md')),'第二级正文');
  const emptyCopy=child(nestedCopy,'留空');
  assert.equal(emptyCopy.kind,'folder');
  assert.deepEqual(listing(emptyCopy.id),[]);
  // A same-name target blocks the entire folder, including new descendants.
  writeFileSync(join(sourceRoot,'整理','引用.md'),'源端新版');
  writeFileSync(join(sourceRoot,'追加.txt'),'不可合并');
  await press(right+' .ftReload');await settled();
  await pickItem(right,'华东区');await send(right,'已跳过');
  assert.deepEqual(listing(folderCopy.id).map(r=>r.name).sort(),['整理','调研回执一.txt','调研回执二.txt'].sort());
  assert.equal(content(child(nestedCopy,'引用.md')),'第二级正文');
  await p.setViewportSize({width:1440,height:980});
  await switchDevice('mini-02');
  await chooseMixed(left);
  await send(left,'已完成');
  await p.waitForSelector(row(right,'华东区')+' .ftOpen');
  const outFolder=join(outRoot,'华东区'),outFile=join(outFolder,'整理','引用.md');
  assert.equal(readFileSync(join(outRoot,'不匹配.txt'),'utf8'),'忽略');
  assert.equal(readFileSync(join(outFolder,'调研回执二.txt'),'utf8'),'更新');
  assert.equal(readFileSync(outFile,'utf8'),'第二级正文');
  assert.deepEqual(readdirSync(join(outFolder,'整理','留空')),[]);
  writeFileSync(outFile,'设备侧新版');
  pool.transaction(()=>pool.drive.create(master,{space:reportsSpace,parent:folderCopy.id,name:'不可合并.md'},'file',Buffer.from('补充')));
  await press(left+' .ftReload');await settled();
  await pickItem(left,'华东区');await send(left,'已跳过');
  assert.equal(readFileSync(outFile,'utf8'),'设备侧新版');
  assert.deepEqual(readdirSync(outFolder).sort(),['整理','调研回执一.txt','调研回执二.txt'].sort());

  if(!touch){
    // Give the browser picker an isolated origin-private directory. Reads,
    // writes and change checks use genuine File System Access handles.
    await p.evaluate(async()=>{
      const root=await navigator.storage.getDirectory();
      const dir=await root.getDirectoryHandle('本地往来',{create:true});
      const sub=await dir.getDirectoryHandle('往来资料',{create:true});
      for(const name of ['付款说明.txt','secret.txt','.隐藏.txt','程序.sh']){
        const file=await sub.getFileHandle(name,{create:true}),writer=await file.createWritable();
        await writer.write('电脑上的原始内容');await writer.close();
      }
      window.showDirectoryPicker=async opts=>{
        if(opts.mode!=='readwrite')throw Error('Read/write selection required');
        return dir;
      };
    });
    await switchDevice('mini-02');
    await press(left+' .ftDisk');await settled();
    await enterDir(left,'往来资料');
    await p.waitForSelector(row(left,'付款说明.txt'));
    assert.doesNotMatch(await p.innerText(left+' .ftTable'),/secret[.]txt|隐藏[.]txt|程序[.]sh/);
    await pickItem(left,'付款说明.txt');await send(left,'已完成');
    assert.equal(readFileSync(join(temp,'reports-mini-02','付款说明.txt'),'utf8'),'电脑上的原始内容');
    await pickItem(right,'调研回执二.txt');await send(right,'已完成');
    await p.waitForSelector(row(left,'调研回执二.txt'));
    assert.equal(await p.evaluate(async()=>{
      const root=await navigator.storage.getDirectory();
      const dir=await root.getDirectoryHandle('本地往来'),sub=await dir.getDirectoryHandle('往来资料');
      const file=await sub.getFileHandle('调研回执二.txt');
      return (await file.getFile()).text();
    }),'更新');
    await pickItem(right,'调研回执二.txt');await send(right,'已跳过');
    await press(left+' .ftUp');await settled();
    await p.waitForSelector(row(left,'往来资料'));
    // An earlier snapshot must remain readable when a later subdirectory
    // is inspected before any bytes are sent.
    await p.evaluate(async()=>{
      const root=await navigator.storage.getDirectory();
      const dir=await root.getDirectoryHandle('本地往来'),sub=await dir.getDirectoryHandle('往来资料');
      for(const name of ['春季','秋季']){
        const d=await sub.getDirectoryHandle(name,{create:true}),h=await d.getFileHandle('清单.md',{create:true});
        const writer=await h.createWritable();await writer.write(name);await writer.close();
      }
    });
    await pickItem(left,'往来资料');await send(left,'已完成');
    for(const name of ['春季','秋季'])assert.equal(readFileSync(join(outRoot,'往来资料',name,'清单.md'),'utf8'),name);
    assert.equal(readFileSync(join(outRoot,'往来资料','付款说明.txt'),'utf8'),'电脑上的原始内容');
    assert.doesNotMatch(readdirSync(join(outRoot,'往来资料')).join(','),/secret|隐藏|程序/);
    await pickItem(right,'华东区');await send(right,'已完成');
    assert.equal(await p.evaluate(async()=>{
      const root=await navigator.storage.getDirectory(),dir=await root.getDirectoryHandle('本地往来');
      const region=await dir.getDirectoryHandle('华东区'),nested=await region.getDirectoryHandle('整理');
      await nested.getDirectoryHandle('留空');
      return (await (await nested.getFileHandle('引用.md')).getFile()).text();
    }),'设备侧新版');
  }

  await switchDevice('mini-02');
  const localTree=join(temp,'本机整夹');
  mkdirSync(join(localTree,'财务','季度'),{recursive:true,mode:0o700});
  writeFileSync(join(localTree,'导言.md'),'首页');
  writeFileSync(join(localTree,'财务','季度','清单.csv'),'物品,数量');
  const priorTasks=tasks.length;
  await p.setInputFiles(left+' .ftTreeInput',localTree);
  await p.waitForSelector(row(left,'本机整夹')+' input[type=checkbox]:checked');
  assert.equal(await p.locator(left+' .ftRow').count(),1);
  assert.equal(tasks.length,priorTasks,'Selecting a folder does not start a transfer');
  await send(left,'已完成');
  assert.equal(readFileSync(join(outRoot,'本机整夹','导言.md'),'utf8'),'首页');
  assert.equal(readFileSync(join(outRoot,'本机整夹','财务','季度','清单.csv'),'utf8'),'物品,数量');

  const large=join(temp,'超出上限');mkdirSync(large,{mode:0o700});
  for(let i=0;i<500;i++)writeFileSync(join(large,i+'.md'),'记录');
  const before=tasks.length;
  await p.setInputFiles(left+' .ftTreeInput',large);
  await p.waitForSelector(row(left,'超出上限')+' input[type=checkbox]:checked');
  await send(left,'超过 500 项');
  assert.equal(tasks.length,before,'Preflight rejects an oversized tree before writing anything');
  await p.setInputFiles(left+' input[type=file]:not([webkitdirectory])',['说明甲.md','说明乙.md'].map(name=>({name,mimeType:'text/markdown',buffer:Buffer.from(name)})));
  await p.waitForSelector(left+' .ftSend:enabled');
  assert.equal(await p.locator(left+' .ftRow input:checked').count(),2);
  await send(left,'已完成');
  for(const name of ['说明甲.md','说明乙.md'])assert.equal(readFileSync(join(temp,'reports-mini-02',name),'utf8'),name);
  await press('.ftHistory');
  assert.match(await p.innerText('#ftQueue'),/已跳过/);
  assert.match(await p.innerText('#ftQueue'),/已停止/);
  await press('.ftPending');await press('.ftClear');
  assert.equal(await p.locator('#ftQueue .ftJob').count(),0);
  await close();await p.setViewportSize({width:1440,height:980});


  // Use actual Worker tickets and durable files. Hold the second chunk so
  // pause happens after an acknowledged write, even on a fast loopback link.
  p.setDefaultTimeout(20000);
  const chunk=4*1024*1024;
  const largeBody=randomBytes(2*chunk+177);
  const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
  const expectedDigest=digest(largeBody);
  const bigName='分块传输.pdf',bigSource=join(temp,bigName);
  writeFileSync(bigSource,largeBody);
  const fileInput=left+' input[type=file]:not([webkitdirectory])';
  const pickLarge=async path=>{
    await p.setInputFiles(fileInput,path);
    await p.waitForSelector(left+' .ftSend:enabled');
  };
  await openTransfer();await switchDevice('mini-02');
  assert.match(await p.innerText('#ftPolicy'),/并发/);
  await pickLarge(bigSource);
  pauseAfterFirst=bigName;
  await press(left+' .ftSend');
  await waitFor(()=>held,'first durable chunk');
  await p.waitForFunction(()=>document.querySelector('.ftMeter progress')?.value>0);
  await press('.ftPause');
  assert.match(await p.innerText('.ftStats'),/已暂停|暂停中/);
  await verifySize(390,844);
  await verifySize(1440,980);
  held=false;
  await new Promise(r=>setTimeout(r,450));
  assert.equal(readdirSync(outRoot).includes(bigName),false,'Do not expose partial files');
  await press('.ftPause');
  await settled();
  assert.match(await p.innerText('#ftQueue'),/已完成.*续传/);
  assert.equal(await p.locator('.ftMeter progress').evaluate(el=>el.value),100);
  assert.equal(digest(readFileSync(join(outRoot,bigName))),expectedDigest);
  const written=name=>chunks.filter(r=>r.name===name&&r.op==='chunkWrite').map(r=>r.offset);
  assert.deepEqual(written(bigName),[0,chunk,2*chunk]);
  assert.ok(chunks.some(r=>r.name===bigName&&r.op==='chunkOpen'&&r.next>0),'Resume must use an existing checkpoint');

  // Cancel an already paused copy. Ensure the Worker removes its staging
  // record, not merely that the dialog stops displaying the file.
  const stopName='停止分块.pdf',stopPath=join(temp,stopName);
  writeFileSync(stopPath,largeBody);
  await pickLarge(stopPath);
  pauseAfterFirst=stopName;
  await press(left+' .ftSend');
  await waitFor(()=>held,'first chunk before cancellation');
  await p.waitForFunction(()=>document.querySelector('.ftMeter progress')?.value>0);
  await press('.ftPause');await press('.ftStop');held=false;
  await settled();
  assert.match(await p.innerText('#ftQueue'),/已停止/);
  assert.ok(chunks.some(r=>r.name===stopName&&r.op==='chunkAbort'&&r.removed));
  assert.equal(readdirSync(outRoot).includes(stopName),false);

  // Re-open the panel after an interrupted request and re-select the exact
  // same source and destination. Only the unacknowledged suffix is sent.
  const retryName='断线恢复.pdf',retrySource=join(temp,retryName);
  writeFileSync(retrySource,largeBody);
  const transferRoute='**/api/drive/device';
  const dropSecond=async route=>{
    const body=route.request().postDataJSON();
    if(body?.op==='chunkWrite'&&body.name===retryName&&body.offset===chunk)return route.abort('failed');
    await route.continue();
  };
  await p.route(transferRoute,dropSecond);
  await pickLarge(retrySource);await press(left+' .ftSend');await settled();
  await p.unroute(transferRoute,dropSecond);
  await p.waitForSelector('.ftRetry');
  assert.deepEqual(written(retryName),[0]);
  assert.equal(readdirSync(outRoot).includes(retryName),false);
  await close();await openTransfer();await switchDevice('mini-02');
  await pickLarge(retrySource);await send(left,'续传');
  assert.deepEqual(written(retryName),[0,chunk,2*chunk]);
  assert.equal(digest(readFileSync(join(outRoot,retryName))),expectedDigest);

  // A Worker to pool transfer must be byte-identical, including the tail.
  await p.selectOption(left+' .ftSource',reportsSpace);await settled();
  await pickItem(right,bigName);await send(right,'已完成');
  const largeEntry=listing('').find(r=>r.name===bigName);
  assert.equal(pool.drive.version(master,largeEntry.head,false,true).sha256,expectedDigest);
  await close();
  await p.waitForSelector('#drList article:has-text("访谈记录")');

  // Exercise the main file-space editor separately from the dual panes.
  const storedName='空间分块.pdf',storedPath=join(temp,storedName);
  const mainRow='#drList article:has-text("'+storedName+'")';
  writeFileSync(storedPath,largeBody);
  await click('upload');await p.setInputFiles('#fields [name=file]',storedPath);await save();
  await p.waitForSelector(mainRow);
  const stored=child(materials,storedName);
  assert.equal(pool.drive.version(master,stored.head,false,true).sha256,expectedDigest);
  await press(mainRow+' [data-dr=preview]');await p.waitForSelector('.drPreview:has-text("下载后查看")');await close();
  await press(mainRow+' [data-dr=send]');await p.waitForSelector('#editorTitle:has-text("超过交接上限")');await close();
  const newBody=randomBytes(chunk+2*1024*1024+17);
  writeFileSync(storedPath,newBody);
  await press(mainRow+' [data-dr=more]');await click('replace');
  await p.setInputFiles('#fields [name=file]',storedPath);await save();
  const changed=child(materials,storedName);
  assert.equal(changed.versions,2);
  assert.equal(pool.drive.version(master,changed.head,false,true).sha256,digest(newBody));
  if(!touch){
    await p.evaluate(()=>{
      window.showSaveFilePicker=async opts=>(await navigator.storage.getDirectory()).getFileHandle(opts.suggestedName,{create:true});
    });
    await press(mainRow+' [data-dr=download]');
    // Wait for publication, not just creation of the empty picker handle.
    await waitFor(()=>p.evaluate(async ({name,size})=>{
      try{
        const h=await (await navigator.storage.getDirectory()).getFileHandle(name);
        return (await h.getFile()).size===size&&!document.querySelector('#editor').open;
      }catch{return false;}
    },{name:storedName,size:newBody.length}),'verified browser file download');
    assert.equal(await p.evaluate(async name=>{
      const h=await (await navigator.storage.getDirectory()).getFileHandle(name);
      const hash=await crypto.subtle.digest('SHA-256',await (await h.getFile()).arrayBuffer());
      return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
    },storedName),digest(newBody));
  }

  await openTransfer();await switchDevice('mini-02');
  await pickItem(left,storedName);await send(left,'已完成');
  assert.equal(digest(readFileSync(join(outRoot,storedName))),digest(newBody));
  await close();

  // A legacy capability report keeps small copies usable but must never
  // attempt to send a large request via the old base64 protocol.
  legacy.add('mini-02');
  pool.transaction(()=>fleet.heartbeat(beat('mini-02')));
  await openTransfer();await switchDevice('mini-02');
  assert.match(await p.innerText('#ftPolicy'),/旧版 Worker.*5 MiB/);
  const legacyStart=tasks.length;
  await p.setInputFiles(fileInput,bigSource);
  assert.match(await p.innerText(left+' .ftBottom'),/5 MiB/);
  assert.equal(await p.isEnabled(left+' .ftSend'),false);
  assert.deepEqual(tasks.slice(legacyStart),[]);
  const tiny='兼容传输.txt';
  await p.setInputFiles(fileInput,{name:tiny,mimeType:'text/plain',buffer:Buffer.from('兼容小文件')});
  await send(left,'已完成');
  assert.equal(readFileSync(join(outRoot,tiny),'utf8'),'兼容小文件');
  assert.ok(tasks.slice(legacyStart).includes('put'));
  assert.ok(!tasks.slice(legacyStart).some(s=>s.startsWith('chunk')));
  await close();


  // An upload made while the dialog is open invalidates the whole folder.
  const target='article:has-text("访谈记录")';
  const parent=await p.getAttribute(target+' [data-dr=open]','data-id');
  const {space}=pool.drive.item(master,parent);
  await press(target+' [data-dr=more]');await click('trash');
  const added=pool.transaction(()=>pool.drive.create(master,{parent,space,name:'新资料.md'},'file',Buffer.from('保留')));
  await press('#save');
  await p.waitForSelector('#editorTitle:has-text("操作未执行")');
  assert.match(await p.innerText('#fields'),/内容已变更/);
  assert.equal(await p.isVisible('#save'),false);
  assert.equal(pool.drive.item(master,added.id).trash,'');
  await press('#editor [data-action=close]');
  await press(target+' [data-dr=more]');await click('trash');await save();
  assert.equal(pool.drive.item(master,added.id,true).trash,parent);
  await press('article:has-text("调研提纲") [data-dr=send]');
  await p.selectOption('#fields [name=target]','mini-01/main');
  await p.fill('#fields [name=text]','按采购场景整理');
  await save();await p.waitForSelector('#ccForm');
  assert.match(await p.innerText('#ccThread'),/采购场景/);
  assert.deepEqual(errors,[]);
  console.log('PASS drive project, folder, versions, preview, rename, trash, dual pane, scan, mixed folder and file batches, nested and empty directories, duplicate protection, stale grants, chunked upload, pause, cancel, reconnect, replace, legacy compatibility, exit, agent handoff and responsive layout');
}finally{
  clearInterval(pulse);await browser?.close();server.close();rmSync(temp,{recursive:true,force:true});
}
