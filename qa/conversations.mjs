import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const temp=mkdtempSync(join(root,'qa-chat-'));
const key=()=>randomBytes(32).toString('base64url'),admin=key(),workers={'mini-01':key(),'mini-02':key()};
const now=Date.now();
const {server,pool,fleet}=createPoolServer({file:':memory:',admin,workers,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
function beat(id){
  pool.transaction(()=>fleet.heartbeat({id,instance:'qa',mock:false,cpu:12,memory:25,slots:3,agents:['main'],tags:[],running:[],acceptsAttachments:true,chatProtocol:1,
    machine:{fingerprint:createHash('sha256').update(id).digest('hex'),hostname:id,agents:[{id:'main',name:id==='mini-01'?'市场调研员':'质量审核员'}],
      checkedAt:now,skills:[],ready:true,gateway:true,managed:true,model:'internal/research',
      delegation:{create:false,agents:false,slots:false,models:false,skills:false,upgrades:false,allowedAgents:['main'],
        allowedSkills:[],removable:[],availableModels:[],allowedModels:['internal/research']}}}));
}
let browser;
try{
  for(const id of Object.keys(workers))beat(id);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await launchPhone(temp);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({hasTouch:touch,viewport:{width:1400,height:960},serviceWorkers:'block'});
  const press=s=>touch?p.tap(s):p.click(s);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(7500);
  const origin='http://127.0.0.1:'+server.address().port;
  await p.goto(origin+'/#chat');
  await p.fill('#login [name=token]',admin);
  await press('#login [type=submit]');
  await p.waitForSelector('#ccRoster .ccPerson');
  await press('[data-c=star][data-id="mini-01/main"]');
  await p.waitForSelector('[aria-label^="取消收藏"]');
  await press('aside [data-c=create]');
  await p.fill('[name=roomTitle]','产品调研小组');
  for(const id of Object.keys(workers))await press('[name=member][value="'+id+'/main"]');
  await press('#save');
  const input='#ccForm textarea';
  await p.waitForSelector(input);
  await press('[data-c=mention][data-id="mini-01/main"]');
  await p.selectOption('#ccModel','internal/research');
  await p.fill(input,'整理企业客户访谈的核心问题，列出三点。');
  await press('#ccForm [type=submit]');
  await p.waitForSelector('.ccTurn');
  assert.equal(await p.locator('.ccTurn article').count(),1);
  assert.equal(pool.claim('mini-02',[],true,true).job,null);
  const first=pool.claim('mini-01',[],true,true).job;
  assert.equal(first.chat.model,'internal/research');
  const finish=async(id,j,output)=>{
    const r=await fetch(origin+'/api/worker/finish',{method:'POST',headers:{authorization:'Bearer '+workers[id],'content-type':'application/json'},
      body:JSON.stringify({jobId:j.id,id,instance:'qa',lease:j.lease,ok:true,output,tools:['read']})});
    assert.equal(r.status,200);
  };
  await finish('mini-01',first,'建议从三个方面访谈。\n1. 目前哪些环节最耗时？\n2. 谁参与购买决策？\n3. 如何衡量试点效果？');
  await p.waitForSelector('#ccForm [type=submit]:enabled',{timeout:12000});
  await press('[data-c=everyone]');
  await press('[data-c=mention][data-id="mini-02/main"]');
  await p.fill(input,'请复核上面的访谈提纲，提出修改建议。');
  await press('#ccForm [type=submit]');
  await p.waitForFunction(()=>document.querySelectorAll('.ccTurn').length===2);
  const second=pool.claim('mini-02',[],true,true).job;
  assert.match(second.prompt,/试点效果/);
  await finish('mini-02',second,'建议补充可量化的追问，例如每周投入多少工时、试点前后的平均处理时间分别是多少。');
  await p.waitForSelector('#ccForm [type=submit]:enabled',{timeout:12000});
  await press('#ccThread section:first-of-type details summary');
  assert.match(await p.innerText('#ccThread'),/工具调用 · read/);
  for(const [width,height] of [[320,660],[390,844],[768,940],[1440,980]]){
    await p.setViewportSize({width,height});
    await p.evaluate(()=>{window.scrollTo(0,0);const list=document.querySelector('#ccThread');list.scrollTop=innerWidth===390?list.querySelector('section:last-of-type').getBoundingClientRect().top-list.getBoundingClientRect().top+list.scrollTop-6:list.scrollHeight;});
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1&&
      document.querySelector('#ccForm').getBoundingClientRect().right<=innerWidth+1),'layout '+width);
    if(process.argv.includes('--preview')&&[390,1440].includes(width)){
      await p.waitForSelector('#toast',{state:'hidden'});
      await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/conversations'+(width===390?'-mobile':'')+'.png')});
    }
  }
  await press('#ccTopics');await press('[data-topic=new]');
  await p.fill('[name=topicTitle]','交付方案');await press('#save');
  await p.waitForSelector('#ccHeading:has-text("交付方案")');
  await press('#ccTopics');await press('[data-topic=resume]');await press('#save');
  await p.waitForSelector('#ccHeading:has-text("初始话题")');
  await press('[data-c=attach]');
  await p.setInputFiles('[name=upload]',{name:'提纲.txt',mimeType:'text/plain',buffer:Buffer.from('三条问题')});
  await press('#save');
  await p.waitForSelector('#ccFiles [data-c=detach]');
  await press('#ccFiles [data-c=detach]');
  await press('#ccSettings');
  await press('[name=pinned]');await press('#save');
  await p.waitForSelector('.ccRow:has-text("置顶")');
  await p.setViewportSize({width:390,height:844});
  await press('[data-c=back]');await press('.ccRow');
  await p.waitForSelector('#ccForm');
  await p.fill(input,'保留群聊草稿');
  await press('[data-c=back]');await press('[data-c=new][data-id="mini-01/main"]');
  await p.fill('[name=roomTitle]','单聊对照');await press('#save');
  await p.waitForSelector('#ccHeading:has-text("单聊对照")');
  await press('#more');await press('#moreLinks a[href="#chat/groups"]');
  await p.waitForSelector('.ccRow:has-text("产品调研小组")');
  assert.equal(await p.locator('#ccList .ccRow').count(),1);
  await press('aside [data-c=create]');await p.fill('[name=roomTitle]','备用评审组');
  await press('[name=member][value="mini-01/main"]');await press('#save');
  await p.waitForSelector('#editError:has-text("至少")');
  await press('[name=member][value="mini-02/main"]');await press('#save');
  await p.waitForSelector('#ccHeading:has-text("备用评审组")');
  await press('[data-c=back]');
  await press('.ccRow:has-text("产品调研小组")');await p.waitForSelector('#ccHeading:has-text("产品调研小组")');
  assert.equal(await p.inputValue(input),'保留群聊草稿');await p.fill(input,'');
  await press('[data-c=back]');
    for(const width of [320,390,741,1440]){
      await p.setViewportSize({width,height:width<741?844:980});
      await p.evaluate(()=>scrollTo(0,0));
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'overflow '+width);
      if(process.argv.includes('--preview')&&[390,1440].includes(width)){
        await p.waitForSelector('#toast',{state:'hidden'});
        await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/group-chat'+(width===390?'-mobile':'')+'.png')});
      }
    }
  await press('nav a[href="#chat"]');
  await p.waitForSelector('.ccRow:has-text("单聊对照")');
  assert.equal(await p.locator('#ccList .ccRow').count(),3);
  const group='.ccRow:has-text("产品调研小组")',solo='.ccRow:has-text("单聊对照")',send='#ccForm [type=submit]';
  const jobs=()=>pool.sql('SELECT count(*) n FROM jobs').get().n;
  const sent=[];
  p.on('request',r=>{if(r.url()===origin+'/api/chat/send')sent.push(r.headers()['idempotency-key']);});
  await press(group);
  await p.waitForSelector(input);
  await p.fill(input,'群聊未发送的草稿');
  const selected=await p.getAttribute(solo,'data-id');
  const view=origin+'/api/chat/view',hold=Promise.withResolvers();
  await p.route(view,async route=>{
    if(route.request().postDataJSON().room!==selected)return route.continue();
    await hold.promise;
    await route.abort();
  });
  await press(solo);
  await p.waitForSelector('#ccSwitch:has-text("单聊对照")');
  assert(await p.isHidden(input));
  assert(await p.isDisabled(send));
  await p.evaluate(()=>document.querySelector('#ccForm').requestSubmit());
  hold.resolve();
  await p.waitForSelector('#ccSwitch:has-text("未能打开")');
  assert(await p.isHidden(input));
  await p.evaluate(()=>document.querySelector('#ccForm').requestSubmit());
  assert.equal(sent.length,0);
  await p.setViewportSize({width:390,height:844});
  await press('[data-c=back]');
  await press('aside [data-c=create]');
  await p.waitForSelector('#editor[open] [name=roomTitle]');
  await p.keyboard.press('Escape');
  await p.waitForSelector('#editor',{state:'hidden'});
  await press(solo);
  await p.waitForSelector('#ccSwitch:has-text("未能打开")');
  await p.setViewportSize({width:1440,height:980});
  await p.unroute(view);
  await press('[data-c=retryRoom]');
  await p.waitForSelector('#ccHeading:has-text("单聊对照")');
  assert.equal(await p.inputValue(input),'');
  assert.equal(await p.locator('#ccPeers button').count(),1);
  await press(group);
  await p.waitForSelector('#ccHeading:has-text("产品调研小组")');
  assert.equal(await p.inputValue(input),'群聊未发送的草稿');

  // A transport failure must preserve both the pending message and the next draft.
  await p.setViewportSize({width:390,height:844});
  await press('[data-c=everyone]');
  await press('[data-c=mention][data-id="mini-01/main"]');
  await press('[data-c=attach]');
  await press('#ccPick label:has-text("提纲.txt") input');
  await press('#save');
  await p.waitForSelector('#ccFiles [data-c=detach]');
  const sendURL=origin+'/api/chat/send',pause=Promise.withResolvers(),startJobs=jobs();
  await p.route(sendURL,async r=>{await pause.promise;await r.abort();},{times:1});
  await p.fill(input,'上一条提问');
  await press(send);
  await p.waitForSelector('.ccAsk:has-text("上一条提问")');
  await p.fill(input,'下一条草稿');
  pause.resolve();
  await p.waitForSelector('.ccSaved:has-text("上一条提问")');
  assert.equal(await p.inputValue(input),'下一条草稿');
  assert.equal(await p.locator('#ccFiles button').count(),0);
  assert.equal(jobs(),startJobs);
  await press('[data-c=back]');
  await press(solo);
  await p.waitForSelector('#ccHeading:has-text("单聊对照")');
  assert.equal(await p.locator('.ccSaved').count(),0);
  await press('[data-c=back]');
  await press(group);
  await press('[data-c=restore]');
  assert.equal(await p.inputValue(input),'上一条提问');
  assert.equal(await p.locator('#ccFiles button').count(),1);
  assert.match(await p.innerText('.ccSaved'),/下一条草稿/);
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));

  // Drop an accepted response. Even after a poll advances the room revision,
  // resubmitting the same message must recover the original server receipt.
  await p.route(sendURL,async r=>{await r.fetch();await r.abort();},{times:1});
  await press(send);
  await p.waitForSelector('#ccError:has-text("发送结果未确认")');
  await p.waitForSelector('.ccTurn:has-text("上一条提问")',{timeout:12000});
  const accepted=pool.claim('mini-01',[],true,true).job;
  await finish('mini-01',accepted,'已收到上条问题');
  await p.waitForSelector(send+':enabled',{timeout:12000});
  const reply=p.waitForResponse(sendURL);
  await press(send);
  assert.equal((await (await reply).json()).duplicate,true);
  assert.equal(sent.length,3);
  assert.equal(new Set(sent).size,1);
  assert.equal(jobs(),startJobs+1);
  await press('[data-c=restore]');
  assert.equal(await p.inputValue(input),'下一条草稿');
  assert.equal(await p.locator('#ccFiles button').count(),0);

  await p.setViewportSize({width:1400,height:960});
  const convertURL=origin+'/api/chat/convert';
  for(const kind of ['task','flow','changed']){
    const results=[],count=jobs();
    await p.route(convertURL,async route=>{
      const response=await route.fetch();
      results.push(await response.json());
      if(results.length===1)return route.abort();
      await route.fulfill({response});
    });
    await press('#ccThread section:first-of-type [data-c=convert]');
    if(kind==='flow')await p.selectOption('#fields [name=kind]','flow');
    await p.fill('[name=next]','交接验证');
    await press('[name=member][value="mini-01/main"]');
    if(kind==='flow')await press('[name=member][value="mini-02/main"]');
    await press('#save');
    await p.waitForSelector('#editError:has-text("交接结果未确认")');
    if(kind==='changed')await p.fill('[name=next]','改为另一项交接');
    await press('#save');
    await p.waitForSelector('#editor',{state:'hidden'});
    await p.unroute(convertURL);
    const field=kind==='flow'?'flow':'job';
    assert.equal(results.length,2);
    assert.ok(results[0][field]&&results[1][field]);
    assert.equal(results[0][field]===results[1][field],kind!=='changed');
    assert.equal(!!results[1].duplicate,kind!=='changed');
    assert.equal(jobs(),count+(kind==='changed'?2:1));
  }
  assert.deepEqual(errors,[]);
  console.log('PASS chat group, @, model, job delivery, handoff, tools, attachment, pin, mobile, switching, draft recovery, retry receipts');
}finally{
  if(browser)await browser.close();
  server.close();rmSync(temp,{recursive:true,force:true});
}
