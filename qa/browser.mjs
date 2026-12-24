import {navTarget} from './nav-target.mjs';
const { chromium }=await import('playwright-core');
const { createPoolServer }=await import('../lib/http.mjs');
const { randomBytes }=await import('node:crypto');
const { once }=await import('node:events');
const {default:assert}=await import('node:assert/strict');
const {mkdtempSync,mkdirSync,rmSync}=await import('node:fs');
const {join}=await import('node:path');

const token = ()=>randomBytes(32).toString('base64url');
const admin=token(), worker=token(), id='lab-01', instance='worker1';
const {server}=createPoolServer({workers:{[id]:worker},admin,file:':memory:'});
server.listen(0,'127.0.0.1');await once(server,'listening');
const base=`http://127.0.0.1:${server.address().port}`;
const workerRequest=async(verb,body={})=>{
 const r=await fetch(`${base}/api/worker/${verb}`,{method:'POST',headers:{Authorization:'Bearer '+worker,'Content-Type':'application/json'},body:JSON.stringify({id,instance,...body})});
 if(!r.ok)throw Error('worker '+verb+' '+await r.text());return r.json()
};
const state=async(token=admin)=>{const r=await fetch(base+'/api/state',{headers:{Authorization:'Bearer '+token}});assert.equal(r.status,200);return r.json()};
const heartbeat=async receipt=>workerRequest('heartbeat',{
 agents:['main','writer'],slots:2,tags:['docs'],cpu:12,memory:42,mock:false,running:[],receipt,
 machine:{fingerprint: 'a'.repeat(64),hostname:'mac-mini-01',chip:'Apple M4',os:'macOS',version:'2026.12.14',model:'openai/gpt',cores:10,ramGB:24,diskFreeGB:180,ready:true,managed:true,gateway:true,checkedAt:Date.now(),agents:[{id:'main',model:'openai/gpt'},{id:'writer'}],skills:[{name:'sample',enabled:true}],backups:[]}
});
const done=async(expected,output)=>{
 const {job}=await workerRequest('claim');assert.ok(job,'missing job');
 assert.match(job.prompt,expected);
 const r=await workerRequest('finish',{jobId:job.id,lease:job.lease,ok:true,output});
 assert.equal(r.ok,true);return job.id;
};
const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'ui-smoke-'));
process.env.TMPDIR=tmp;
let browser, p;
try{
 await heartbeat();
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,XDG_CACHE_HOME:tmp,XDG_CONFIG_HOME:tmp},
    args:['--disk-cache-dir='+tmp,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
 p=await browser.newPage({viewport:{width:1360,height:850}});
 await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
 const errors=[];
 p.setDefaultTimeout(5500);
 p.on('pageerror',err=>errors.push(err.message));
 p.on('dialog',d=>d.accept());
 p.on('response',r=>{if (r.status()>=400 && r.status()!==401 && !r.url().endsWith('/favicon.ico')) errors.push(new URL(r.url()).pathname+' '+r.status())});
 const click=sel=>p.locator(sel).first().click();
 const fill=(sel,text)=>p.locator(sel).fill(text);
 const wait=sel=>p.waitForSelector(sel,{state:'visible'});
 const signIn=async key=>{await fill('#login [name=token]',key);await click('#login [type=submit]');await wait('#shell')};
 const goto=async key=>{await click(await navTarget(p,`nav [href="#${key}"]`));await wait(`nav [href="#${key}"][aria-current]`)};
 const submit=async (path,keep=false,btn='#save')=>{
   const result=p.waitForResponse(r=>r.url()===base+'/api/'+path&&r.request().method()==='POST');
   await click(btn);
   const response=await result;
   assert.ok(response.ok(),'POST '+path+' HTTP '+response.status());
   if(!keep) await p.waitForSelector('dialog[open]',{state:'hidden'});
   await p.waitForFunction(()=>!document.getElementById('reload').disabled);
   return response.json();
 };
 const close=async()=>{await p.keyboard.press('Escape');await p.waitForSelector('dialog[open]',{state:'hidden'})};
 const user=async (uid,role)=>{
   await goto('users');await click('#contextAction');
   await fill('#editor [name=id]',uid);await p.selectOption('#editor [name=role]',role);
   if(role==='employee'){await fill('#editor [name=department]','销售部');await fill('#editor [name=agents]','main')}
   const created=await submit('users',true);await wait('#editor .secret');
   assert.equal(await p.textContent('#editor .secret'),created.token);
   await close();return created.token;
 };
 const upload=async(type,filename,body,department)=>{
   await goto('files');await click('#contextAction');await p.selectOption('#editor [name=kind]',type);
   if(department)await fill('#editor [name=department]',department);
   await p.setInputFiles('#editor input[type=file]',{name:filename,mimeType:'text/plain',buffer:Buffer.from(body)});
   return (await submit('files')).id;
 };
 await p.goto(base+'/'); await signIn(admin);await wait('[data-action=node]');await click('[data-action=node]');
 await click('[data-action=settings]');await fill('#editor [name=name]','测试设备');await fill('#editor [name=department]','销售部');await fill('#editor [name=group]','一组');
 await submit('nodes/'+id+'/settings');
 assert.equal((await state()).nodes[0].name,'测试设备');
 console.log('PASS admin sign-in and settings');
 await click('[data-action=command]');await p.selectOption('#editor [name=kind]','probe');await submit('commands');
 const op=(await heartbeat()).command;assert.equal(op.kind,'probe');
 await heartbeat({id:op.id,ok:true,message:'status refreshed'});
 assert.equal((await state()).commands[0].status,'done');
 console.log('PASS probe request, worker heartbeat and receipt');
 await click('.deviceTabs a[href$="/summary"]');
 await click('[data-action=remote]');await fill('#editor [name=remoteId]','123456789');await submit('nodes/'+id+'/remote');
 await click('[data-action=connect]');await fill('#editor [name=reason]','仅测试链接不启动客户端');
 await submit('nodes/'+id+'/connect',true);
 await wait('a.launch');
 assert.equal(await p.getAttribute('a.launch','href'),'rustdesk://connection/new/123456789');
 assert.ok((await state()).events.some(e=>e.kind==='申请远程桌面'&&e.detail.includes('仅测试链接')));
 await close();
 console.log('PASS RustDesk binding, audit and validated href, no app launch');
 const staff=await user('employee1','employee');
 const operator=await user('ops1','operator');
 const viewer=await user('readonly1','viewer');
 await upload('file','secret.txt','不可见','其他部门');
 const kb=await upload('knowledge','terms.md','公开产品约定：产品 A 仅限测试','销售部');
 console.log('PASS account issue and department documents');
 await click('#logout');await signIn(staff);await goto('files');
 const docs=(await state(staff)).files;
 assert.equal(docs.length,1);assert.equal(docs[0].id,kb);
 assert.equal(await p.locator('nav [href="#nodes"]').isVisible(),false);
 await p.selectOption('#libMode','content');await fill('#libQ','产品约定');await click('#libSubmit');
 const hit='#libRows [data-match="excerpt"] [data-action=cite]';
 await wait(hit);await click(hit);
 await fill('#composer [name=prompt]','生成测试草稿'); const employeeJob=await submit('jobs',false,'#composer [type=submit]');
 await heartbeat();
 assert.equal(await done(/产品 A 仅限测试/,'测试草稿完成'),employeeJob.id);
 await click('#reload');await click('[data-action=job]');await wait('#detailBody');
 assert.ok((await p.textContent('#detailBody')).includes('测试草稿完成'));await close();
 console.log('PASS employee scope, knowledge search, citation, job lease and result read');
 await click('#logout');await signIn(operator);await goto('commands');await click('#contextAction');
 await p.check('#editor input[name=nodes]');await p.selectOption('#editor [name=kind]','backup');
 const request=await submit('commands');assert.equal(request.status,'pending');
 assert.equal(await p.locator('[data-action=approve]').count(),0);
 await click('#logout');await signIn(admin);await goto('commands');
 await click('[data-action=approve]');await wait('.commands .queued');
 const backup=(await heartbeat()).command;assert.equal(backup.kind,'backup');
 await heartbeat({id:backup.id,ok:true,message:'fake worker backup'});
 console.log('PASS operator request, admin approval and worker receipt');
 await goto('workflows');await click('#contextAction');await fill('#editor [name=name]','串联工作流');
 for(const field of await p.locator('#editor [name=agent]').all())await field.fill('main');
 await p.locator('#editor [name=prompt]').nth(0).fill('起草');
 await p.locator('#editor [name=prompt]').nth(1).fill('复核');
 const flow=await submit('workflows');
 await heartbeat();
 await done(/起草/,'第一步摘要');
 await new Promise(r=>setTimeout(r,3300));
 await done(/第一步摘要/,'第二步完成');
 await new Promise(r=>setTimeout(r,3300));
 const f=(await state()).workflows.find(w=>w.id===flow.id);assert.equal(f.status,'succeeded');assert.equal(f.output,'第二步完成');
 await click('#reload');await wait('.flows .succeeded');await click('.flows [data-action=job]');
 await wait('#detailBody');assert.ok((await p.textContent('#detailBody')).includes('第二步完成'));await close();
 assert.equal((await state(staff)).jobs.length,1);
 console.log('PASS two real workflow steps, scheduler propagation, employee job isolation');
 await click('#logout');await signIn(viewer);await goto('jobs');
 assert.equal(await p.isVisible('#create'),false);
 assert.equal(await p.isVisible('nav [href="#files"]'),false);
 assert.ok(!(await p.textContent('#content')).includes('生成测试草稿'));
 assert.deepEqual(errors,[]);
 console.log('PASS viewer restrictions, zero unexpected page or HTTP errors');
} catch(err) {
 console.error('Fail at',p?.url(),(await p?.locator('#editError').textContent().catch(()=>'')),(await p?.locator('#formError').textContent().catch(()=>'')));
 throw err;
} finally {
 await browser?.close();
 server.closeAllConnections();server.close();
 rmSync(tmp,{force:true,recursive:true,maxRetries:3});
}
