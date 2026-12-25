// Real pages served by a disposable loopback controller and synthetic worker reports.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'ui-consistency-'));
const key=()=>randomBytes(32).toString('base64url'),admin=key();
const ids=['ops-a','ops-b','ops-c','ops-d','ops-e'];
let now=Date.now(),browser;
const workers=Object.fromEntries(ids.map(id=>[id,key()]));
const {server,pool,fleet,workflows}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,
  accountingEnv:{},recoveryEnv:{},workerReleases:{}});
const beat=(i,receipt)=>fleet.heartbeat({id:ids[i],instance:ids[i],agents:['main'],running:[],tags:[],slots:3,
  cpu:10,memory:25,mock:false,receipt,machine:{ready:true,managed:true,gateway:true,agents:[{id:'main'}],
    hostname:ids[i],fingerprint:String(i+1).repeat(64),checkedAt:now,skills:[]}});
try{
  ids.forEach((_,i)=>beat(i));
  const [review]=fleet.submit({nodes:[ids[0]],kind:'backup',args:{}},master).ids;
  assert.equal(beat(0).command.id,review);
  now+=901000;
  fleet.expire();
  ids.forEach((_,i)=>beat(i));
  const steps=['汇总','核查'].map(prompt=>({prompt,agent:'main'}));
  workflows.start({name:'待核查案例',steps,requestId:'sample-review'},master.id);
  const {job}=pool.claim(ids[4]);
  pool.finish({id:ids[4],jobId:job.id,lease:job.lease,uncertain:true,output:'待确认'});
  workflows.tick();
  pool.create({agent:'main',prompt:'排队案例'});
  fleet.submit({nodes:[ids[1]],kind:'backup',args:{}},master);
  for(const i of [2,3]){
    const [id]=fleet.submit({nodes:[ids[i]],kind:'probe',args:{}},master).ids;
    assert.equal(beat(i).command.id,id);
    assert.equal(beat(i,{id,ok:i===2,message:'样例'}).ack,id);
  }

  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({hasTouch:touch,viewport:{width:1366,height:920},serviceWorkers:'block'});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(6800);
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const press=s=>touch?p.tap(s):p.click(s);
  const widths=[1366,1081,1080,741,740,390,320];
  const metrics=async(selector,label)=>{
    for(const width of widths){
      await p.setViewportSize({width,height:860});
      const result=await p.evaluate(selector=>{
        const elements=[...document.querySelectorAll(selector)].filter(el=>el.getClientRects().length);
        const heights=elements.map(el=>[el.id||el.className,el.getBoundingClientRect().height]);
        const issues=[document.documentElement,...document.querySelectorAll('dialog[open],dialog[open] .dialogFoot'),...elements]
          .filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName);
        return {heights,issues};
      },selector);
      const size=touch||width<=1080?44:40;
      assert.deepEqual(result.issues,[],label+' overflow at '+width);
      assert.ok(result.heights.length>=2,label+' missing controls');
      for(const [,h] of result.heights)assert.ok(h>=size-0.1&&h<=size+1,label+' at '+width+': '+JSON.stringify(result.heights));
    }
    await p.setViewportSize({width:1366,height:920});
  };
  const colors=async selector=>p.locator(selector).first().evaluate(el=>{
    const style=getComputedStyle(el);return [style.color,style.backgroundColor];
  });
  await p.goto(base+'/#commands');
  await p.fill('#login [name=token]',admin);await press('#login [type=submit]');
  await p.waitForSelector('#opPage .pill.review');
  const states={};
  for(const status of ['review','queued','done','failed']){
    const value=states[status]=await colors('#opPage .pill.'+status);
    assert.equal((await colors('#opSummary [data-state='+status+'] strong'))[0],value[0]);
  }
  assert.equal(new Set(Object.values(states).map(([color])=>color)).size,4);
  await metrics('.opText,#opSearch,#opReset,#opStatus,#opNode','operations');
  await press('.opRow[data-status=review] [data-action=inspect]');
  assert.deepEqual(await colors('#opDetail .pill.review'),states.review);
  await metrics('#opClose,.opFoot > button','operation dialog');
  await press('#opClose');await press('#contextAction');
  await p.waitForSelector('#editor[open] [name=kind]');
  await metrics('#editor .dialogHead button,#editor select[name=kind],#editor .dialogFoot button','editor');
  await press('#editor .dialogHead button');
  await p.evaluate(()=>{location.hash='workflows';});
  await p.waitForSelector('#wfPage .pill.review');
  assert.deepEqual(await colors('#wfPage .pill.review'),states.review);
  assert.equal((await colors('#wfSummary [data-state=review] strong'))[0],states.review[0]);
  await metrics('.wfFind,#wfStatus,#wfSearch,#wfReset','workflows');
  await p.evaluate(()=>{location.hash='jobs';});
  for(const state of ['queued','review'])assert.deepEqual(await colors('#content .pill.'+state),states[state]);
  assert.deepEqual(errors,[]);
  console.log('PASS operation and workflow filters, editor, operation detail, jobs and state colors at '+widths.length+' widths');
}finally{
  await browser?.close();
  server.closeAllConnections();server.close();
  rmSync(tmp,{recursive:true,force:true});
}
