// A second admin starts maintenance after the paused device page was rendered.
// Only an in-memory controller and synthetic heartbeats are involved.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(process.env.TMPDIR?.startsWith(root+'/')?process.env.TMPDIR:root,'resume-review-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
let browser;

async function exercise(mobile){
  let now=Date.parse('2027-04-16T01:50:00Z');
  const node='mini-01',admin=key(),workers={[node]:key()};
  const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',
    clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  const peer=pool.access.issue({id:'second',role:'admin'},master).token;
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const api=async(path,body,token=admin)=>{
    const headers={authorization:'Bearer '+token,'content-type':'application/json'};
    const r=await fetch(base+'/api/'+path,{method:body?'POST':'GET',headers,
      body:JSON.stringify(body),redirect:'error'});
    const result=await r.json();
    assert.ok(r.ok,path+' HTTP '+r.status+' '+(result.error||''));
    return result;
  };
  const beat=()=>fleet.heartbeat({id:node,instance:node,mock:false,cpu:10,memory:35,
    agents:['main'],tags:[],running:[],slots:1,machine:{fingerprint:'1'.repeat(64),
      managed:true,ready:true,gateway:true,checkedAt:now,agents:[{id:'main'}],skills:[]}});
  const resumePath='nodes/'+node+'/resume';
  const check=async(paused,maintenance,resumes)=>{
    const n=(await api('state')).nodes.find(n=>n.id===node);
    assert.equal(n.online,true);assert.equal(n.ready,true);
    assert.equal(n.paused,paused);assert.equal(n.maintenance,maintenance);
    assert.equal((await api('audit/history?action='+resumePath)).rows.length,resumes);
    if(paused)assert.equal(pool.claim(node).job,null);
  };
  let p;
  try{
    beat();await api('nodes/'+node+'/pause',{});
    const job=await api('jobs',{pin:node,agent:'main',prompt:'仅回复测试成功'});
    await check(true,false,0);
    p=await browser.newPage({viewport:mobile?{width:320,height:658}:{width:1360,height:900},
      hasTouch:mobile,isMobile:mobile,timezoneId:'Asia/Shanghai'});
    p.setDefaultTimeout(9400);
    const errors=[],dialogs=[],replies=[];
    let operation='',reads=0;
    const wait=s=>p.locator(s).first().waitFor({state:'visible'});
    const click=s=>p.locator(s).first()[mobile?'tap':'click']();
    const resume='.machineTitle [data-action=resume]',pause='.machineTitle [data-action=pause]';
    p.on('pageerror',e=>errors.push(e.message));
    p.on('dialog',async dialog=>{dialogs.push(dialog.message());await dialog.accept();});
    // Disable periodic polling so it cannot mask a missing refresh after a conflict.
    await p.addInitScript(()=>{
      const interval=window.setInterval;
      window.setInterval=(cb,ms,...args)=>ms===3000?0:interval(cb,ms,...args);
    });
    await p.route('**/*',async route=>{
      const r=route.request();
      if(!r.url().startsWith(base+'/')){errors.push('external request');return route.abort();}
      const endpoint=r.url().slice((base+'/api/').length);
      if(endpoint==='state'&&r.method()==='GET'&&replies.length===1)reads++;
      if(endpoint===resumePath&&r.method()==='POST'&&!operation){
        try{
          const result=await api('commands',{kind:'backup',nodes:[node],args:{}},peer);
          operation=result.ids[0];
          assert.equal(beat().command?.id,operation);
          // No simulated completion. Move past the lease and bring the device back online.
          now+=16*60000;fleet.expire();beat();
          assert.equal((await api('commands/'+operation)).status,'review');
        }catch(error){errors.push(error.message);return route.abort();}
      }
      return route.continue();
    });
    p.on('response',r=>{
      if(r.url()===base+'/api/'+resumePath&&r.request().method()==='POST')replies.push(r.status());
    });
    await p.goto(base+'/#nodes/'+node);
    await p.fill('#login [name=token]',admin);await click('#login [type=submit]');
    await wait(resume);
    assert.equal(await p.locator(resume).innerText(),'恢复接单');
    await click(resume);await wait('#toast');
    assert.deepEqual(errors,[]);assert.deepEqual(replies,[409]);
    assert.match(await p.innerText('#toast'),/核对运维记录/);
    assert.ok(reads>0,'missing state refresh after conflict');
    assert.match(await p.innerText('.machineTitle'),/维护中/);
    assert.equal(await p.locator(resume+','+pause).count(),0);
    await check(true,true,0);

    await click('.deviceTabs a[href="#nodes/'+node+'/commands"]');
    const row='.opRow[data-id="'+operation+'"]';
    await click(row+'[data-status=review] [data-action=resolve]');
    await wait(row+'[data-status=failed]');await wait(resume);
    assert.equal(dialogs.length,1);assert.match(dialogs[0],/另行恢复接单/);
    assert.match(await p.innerText('.machineTitle'),/已暂停/);
    assert.deepEqual(replies,[409]);await check(true,false,0);
    assert.equal((await api('commands/'+operation)).status,'failed');

    await click(resume);await wait(pause);
    assert.deepEqual(replies,[409,200]);await check(false,false,1);
    const claimed=pool.claim(node).job;
    assert.equal(claimed.id,job.id);
    pool.finish({id:node,jobId:job.id,lease:claimed.lease,ok:true,output:'测试成功'});
    assert.deepEqual(errors,[]);
    console.log('PASS '+(mobile?'touch':'desktop')+' stale resume 409, refresh, resolve still paused, explicit resume and claim');
  }finally{
    await p?.close();
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  }
}

try{
  browser=await launchPhone(tmp);
  for(const mobile of [true,false])await exercise(mobile);
}finally{
  await browser?.close();
  rmSync(tmp,{recursive:true,force:true});
}
