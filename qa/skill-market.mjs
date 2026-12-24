import {once} from 'node:events';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {existsSync,mkdirSync} from 'node:fs';
import {skillFixture,first,second,reportSkill} from './skill-fixture.mjs';
import {launchPhone} from './phone-browser.mjs';

const f=skillFixture(),{admin,server}=f;
const dir=join(import.meta.dirname,'../docs/images/main');
let browser;
try{
  f.publish();await f.pass();await f.pass('install');
  f.publish({...reportSkill,changes:'新增责任人与跟进期限',body:reportSkill.body+'\n\n列出行动项、责任人和跟进期限。'},1);
  f.save({...reportSkill,slug:'cp-triage',title:'问题分诊',category:'技术',origin:'技术支持组',changes:'统一问题单要素',
    description:'从报障单提取软件版本、复现步骤和影响范围，给出待补充信息。',body:'对照报告，标出首次出现的时间、原因和证据。'});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await launchPhone(f.home);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({hasTouch:touch,viewport:{width:1440,height:1040},serviceWorkers:'block'});
  const press=s=>touch?p.tap(s):p.click(s);
  const errors=[];
  p.on('pageerror',e=>{errors.push(e.message);console.error('page',e.message);});
  p.setDefaultTimeout(7200);
  const origin='http://127.0.0.1:'+server.address().port;
  await p.goto(origin+'/#skillMarket');
  await p.fill('#login [name=token]',admin);await press('#login [type=submit]');
  const act=k=>press('[data-sm="'+k+'"]');
  const wait=async s=>p.waitForSelector(s).catch(async e=>{throw Error(s+' '+(errors[0]||await p.textContent('#smAlert',{timeout:200}).catch(()=>null)||e.message));});
  const check=async (width,page)=>{
    await p.setViewportSize({width,height:width>600?1180:920});
    await p.evaluate(()=>{document.activeElement?.blur();scrollTo(0,0);});
    await p.waitForTimeout(180);
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#smHome,#smPage,#smCards,#smHome .panel,#smHome button,#smDialog,#smHome .smLine,#smHome .smTarget')].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.className||el.id||el.tagName));
    assert.deepEqual(bad,[],String(width)+' '+bad.join(','));
    if(page==='distribution'&&width===390){
      await p.evaluate(()=>window.scrollBy(0,document.querySelector('#smTargets').getBoundingClientRect().top-340));
      await p.waitForTimeout(140);
    }
    if(process.argv.includes('--preview')&&page&&[390,1440].includes(width)){
      mkdirSync(dir,{recursive:true});
      await p.screenshot({animations:'disabled',path:join(dir,'skill-'+page+(width===390?'-mobile':'')+'.png')});
    }
  };
  await wait('#smCards article');
  for(const w of [1440,1024,390,320])await check(w,'market');
  await p.fill('#smSearch','周报');assert.equal(await p.locator('#smCards article').count(),1);
  await p.fill('#smSearch','');await p.selectOption('#smStatus','template');
  assert.equal(await p.locator('#smCards article').count(),5);
  await press('[data-slug="cp-brief"]');await wait('#smDialog[open]');
  await check(320);
  await p.check('#smForm [type=checkbox]');
  const submit=()=>press('#smForm [type=submit]');
  await submit();
  await wait('[data-sm=release]');
  await act('release');await wait('#smDialog[open]');await act('cancel');
  await act('release');await p.check('#smForm [type=checkbox]');await submit();
  await wait('#smPage .sm-released');
  await press('#smPage a[href="#skillMarket"]');await wait('#smCards');
  await act('new');await wait('#smDialog[open]');
  await p.setInputFiles('#smFile',{name:'SKILL.md',mimeType:'text/markdown',buffer:Buffer.from('---\nname: qa\ndescription: "内容审核"\n---\n\n检查说明')});
  await p.waitForFunction(()=>document.querySelector('#smForm [name=body]').value==='检查说明');
  assert.equal(await p.inputValue('#smForm [name=slug]'),'cp-qa');
  await act('cancel');
  await press('#smCards a[href="#skillMarket/cp-weekly"]');await wait('#smTargets label');
  await act('all');
  const dispatch=()=>p.waitForResponse(r=>r.url().endsWith('/skill-market/dispatch'));
  const send=async cb=>{const x=dispatch();await cb();const res=await x;assert.equal(res.status(),200,await res.text());await wait('#smPage .sm-queued');};
  await send(()=>act('scan'));
  for(const node of [first,second])assert((await f.run(node)).ok);
  await act('refresh');await wait('[data-sm=install]:enabled');await wait('#smTargets .sm-ready');
  await act('clear');await act('needed');
  assert.equal(await p.locator('#smTargets input:checked').count(),4);
  for(const w of [1440,1024,390,320])await check(w,'distribution');
  await p.fill('#smDevice','mini-01');
  await act('install');await wait('#smDialog[open]');
  assert.match(await p.innerText('#smDialog'),/筛选范围外/);
  assert.match(await p.innerText('#smDialog'),/v1 → v2/);
  await check(320);
  await act('cancel');
  await act('install');await send(submit);
  assert((await f.run()).ok);assert((await f.run(second)).ok);
  assert(existsSync(join(f.home,second,'qc','skills','cp-weekly','SKILL.md')));
  await act('refresh');
  await p.waitForFunction(()=>document.querySelector('#smPage .smOp .sm-done'));
  await press('#smText summary');await act('compare');
  await wait('#smDialog[open] pre');assert.equal(await p.locator('#smDialog pre').count(),2);
  await act('cancel');await p.selectOption('#smVersion','1');
  await wait('[data-sm=install]:has-text("v1")');
  assert.deepEqual(errors,[]);
  console.log('PASS skill catalog, import, release and comparison, multi-device scan, filtered confirmation, distribution and rollback selector');
}finally{
  await browser?.close();
  f.close();
}
