import assert from 'node:assert/strict';
import {join} from 'node:path';
import {launchPhone} from './phone-browser.mjs';
import {workerFixture} from './worker-fixture.mjs';

const {panel,config,code,home,read,close}=await workerFixture();
let browser;
try{
  browser=await launchPhone(home);
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const errors=[];
  p.on('pageerror',()=>errors.push('pageerror'));
  p.setDefaultTimeout(10000);
  const ready=async()=>{
    await p.waitForSelector('#workspace:not([aria-busy])');
    if(await p.isVisible('#error'))throw Error(await p.textContent('#error'));
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  };
  await p.goto(panel.url);
  await ready();
  assert.equal(p.url(),panel.origin+'/');
  assert.ok(await p.isChecked('#agents input[value=main]'));
  await p.fill('#agentSearch','质量');
  assert.equal(await p.locator('#agents input').count(),1);
  assert.match(await p.textContent('#agents'),/质量检查qc/);
  await p.fill('#agentSearch','example/quality');
  assert.equal(await p.locator('#agents input').count(),1);
  await p.fill('#json',JSON.stringify(config));
  await p.tap('#applyJson');
  await ready();
  assert.equal(await p.inputValue('#nodeId'),config.id);
  await p.tap('#check');
  await ready();
  assert.match(await p.textContent('#summary'),/前台|登录项/);
  await p.fill('#code',code);
  await p.tap('#enroll');
  await p.waitForSelector('#save');
  await ready();
  assert.equal(await p.inputValue('#code'),'');
  assert.equal(await p.isChecked('#agents input[value=qc]'),false);
  const token=read().WORKER_TOKEN;
  await p.tap('#agents input[value=qc]');
  await p.fill('#slots','4');
  await p.fill('#tags','office，review');
  await p.tap('#save');
  await ready();
  const saved=read();
  assert.ok(token&&token===saved.WORKER_TOKEN);
  assert.equal(saved.AGENTS,'main,qc');
  assert.equal(saved.TAGS,'office,review');
  assert.equal(saved.SLOTS,'4');
  await p.reload();
  await ready();
  assert.equal(await p.inputValue('#slots'),'4');
  assert.ok(await p.isChecked('#agents input[value=qc]'));
  assert.ok(await p.isVisible('#probe'));
  await p.tap('#probe');
  await ready();
  assert.match(await p.textContent('#probeResult'),/握手通过/);
  if(await p.isVisible('#install')){
    await p.tap('#install');
    await p.tap('#serviceCancel');
  }
  const html=await p.content();
  assert.ok(!html.includes(token)&&!html.includes(code)&&!html.includes('private-path'));
  for(const width of [320,768,1220]){
    await p.setViewportSize({width,height:1120});
    await ready();
  }
  if(process.argv.includes('--preview')){
    await p.evaluate(()=>{document.querySelector('#deviceName').textContent='Mac mini';window.scrollTo(0,0)});
    await p.screenshot({fullPage:false,path:join(import.meta.dirname,'../.local/tmp/worker-panel.png')});
  }
  await p.tap('#close');
  await p.waitForSelector('#workspace',{state:'hidden'});
  assert.equal(errors.length,0);
  console.log('Worker 控制台接入、复查、编辑、握手与关闭通过。');
}finally{
  await browser?.close();
  await close();
}
