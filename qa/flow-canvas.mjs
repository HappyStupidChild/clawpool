// Each browser owns a disposable demo with three mock Macs and a real HTTP controller.
// Exercise native mouse/pointer input. Never call editor internals to move or sort steps.
// Run once with --screenshots and again with --webkit --screenshots for the mobile view.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {launchPhone} from './phone-browser.mjs';

const mobile=process.argv.includes('--webkit');
const viewport=mobile?{width:390,height:844}:{width:1440,height:960};
const root=join(import.meta.dirname,'..'),parent=join(root,'.local/tmp');
mkdirSync(parent,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(parent,'flow-canvas-'));
const env={PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,TMP:tmp,TEMP:tmp,XDG_CONFIG_HOME:tmp,XDG_CACHE_HOME:tmp};
Object.assign(process.env,env);
const demo=spawn(process.execPath,['demo.mjs'],{cwd:root,env:{...env,PORT:'0'},stdio:['ignore','pipe','pipe']});
const closed=once(demo,'close');
demo.stderr.on('data',data=>process.stderr.write(data));
let browser;
async function launchOrigin(){
  const lines=createInterface({input:demo.stdout});
  const timer=setTimeout(()=>lines.close(),12000);
  try{
    for await(const line of lines){
      const url=line.match(/http:\/\/127\.0\.0\.1:(\d+)\s*$/);
      if(url&&Number(url[1])>0&&Number(url[1])!==4311)return url[0].trim();
    }
    throw Error('No ephemeral demo URL');
  }finally{clearTimeout(timer);lines.close();}
}

const center=rect=>({x:rect.x+rect.width/2,y:rect.y+rect.height/2});
const shift=(p,x,y)=>({x:p.x+x,y:p.y+y});
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const delta=(a,b)=>shift(b,-a.x,-a.y);

async function exercise(base){
  const api=async path=>{
    const response=await fetch(base+'/api/'+path,{redirect:'error',signal:AbortSignal.timeout(5000)});
    assert.equal(response.status,200,path);
    return response.json();
  };
  const state=await api('state');
  assert(state.demo&&state.nodes.length===3&&state.nodes.every(n=>n.mock));
  assert.deepEqual(state.workflows,[]);

  const p=await browser.newPage({viewport,isMobile:mobile,hasTouch:mobile,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(12000);
  const errors=[],starts=[];
  p.on('pageerror',error=>errors.push(error.message));
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin===base){
      if(req.method()==='GET')return route.continue();
      if(req.method()==='POST'&&!url.search){
        if(url.pathname==='/api/workflows/history'||url.pathname==='/api/dispatch/preview')return route.continue();
        if(url.pathname==='/api/workflows'){
          starts.push({body:req.postDataJSON(),key:req.headers()['idempotency-key']});
          return route.continue();
        }
      }
    }
    errors.push('Unexpected request '+req.method()+' '+url.pathname);
    return route.abort();
  });
  const press=selector=>mobile?p.locator(selector).tap():p.locator(selector).click();
  const scene=p.locator('#fcScene');
  const node=i=>scene.locator('g[data-fc-node="'+i+'"]');
  const rows=p.locator('#steps .flowStep');
  const field=(i,name)=>rows.nth(i).locator('[name='+name+']');
  const draft=()=>rows.evaluateAll(rows=>rows.map(row=>{
    const value=name=>row.querySelector('[name='+name+']').value;
    return {agent:value('agent'),byRole:value('route')==='role',tag:value('tag'),pin:value('pin'),
      skill:value('skill'),desktop:row.querySelector('[name=desktop]').checked,prompt:value('prompt')};
  }));
  const frame=()=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  const box=async locator=>{
    const rect=await locator.boundingBox();
    assert(rect&&rect.width&&rect.height,'Missing visible '+locator);
    return rect;
  };
  const position=async i=>center(await box(node(i)));
  const selected=async i=>{
    await frame();
    const card=node(i),row=rows.nth(i);
    assert(await card.evaluate(el=>el.classList.contains('isActive')),'Incorrect selected node');
    assert(await row.evaluate(el=>el.classList.contains('fcActive')),'Incorrect selected form');
    const panel=await box(p.locator('#fcInspector'));
    const rect=await box(row);
    assert(rect.y>=panel.y-2&&rect.y<panel.y+panel.height-32,'The selected step header is outside the settings panel');
  };
  // Headless macOS WebKit can offset mouse coordinates on scaled multi-display hosts.
  // Measure only native pointer events, then verify the mapping before dragging.
  const nativePoint=async()=>{
    if(!mobile)return p=>p;
    const sample=async(x,y)=>{
      await p.evaluate(()=>{window.lastPointer=null;document.addEventListener('pointerdown',e=>{
        window.lastPointer={x:e.clientX,y:e.clientY};
      },{capture:true,once:true});});
      await p.mouse.click(x,y);
      await p.waitForFunction(()=>window.lastPointer!==null);
      return p.evaluate(()=>window.lastPointer);
    };
    const a=await sample(-2000,-2000),b=await sample(4000,4000);
    const map=({x,y})=>({x:-2000+(x-a.x)*6000/(b.x-a.x),y:-2000+(y-a.y)*6000/(b.y-a.y)});
    const center={x:4,y:4},point=map(center);
    assert(distance(await sample(point.x,point.y),center)<3,'WebKit input coordinates unavailable');
    return map;
  };
  let mousePoint;
  const drag=async(start,end)=>{
    const from=mousePoint(start),to=mousePoint(end);
    await p.mouse.move(from.x,from.y);
    await p.mouse.down();
    try{await p.mouse.move(to.x,to.y,{steps:12});}
    finally{await p.mouse.up();}
    await frame();
  };
  const fit=async()=>{
    await press('#fcFit');
    await scene.scrollIntoViewIfNeeded();
    await frame();
    const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#editor[open],#editForm,#fields,#wfEditor,#steps,.flowStep')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(overflow,[],'Horizontal overflow at '+viewport.width+'px');
  };
  const capture=async()=>{
    if(!process.argv.includes('--screenshots'))return;
    await p.evaluate(async()=>{
      await document.fonts.ready;
      document.activeElement?.blur();
      for(const el of document.querySelectorAll('#editor,#fields,#wfEditor,#steps'))el.scrollTop=0;
    });
    await p.mouse.move(1,1);await delay(400);
    assert.equal(await p.evaluate(()=>innerWidth),viewport.width);
    assert.doesNotMatch(await p.locator('body').innerText(),/cp_[a-zA-Z0-9_-]{43}/);
    const name='flow-canvas'+(mobile?'-mobile':'')+'.png';
    await p.screenshot({path:join(root,'docs/images',name),animations:'disabled',scale:'css'});
  };

  await p.goto(base+'/#workflows');
  mousePoint=await nativePoint();
  await press('#wfDemo');
  await p.waitForSelector('#wfEditor');
  await p.waitForSelector('#fcMode');
  if(!await scene.isVisible())await press('#fcMode');
  await scene.waitFor();
  await fit();
  const original=await draft();
  assert.deepEqual(original.map(s=>[s.agent,s.byRole,s.pin]),[['brief',true,'mini-03'],['writer',false,'mini-02']]);
  assert.equal(await scene.locator('[data-fc-node]').count(),2);
  const before=(await box(node(0))).width;
  await press('#fcMinus');await frame();
  const small=(await box(node(0))).width;
  assert(small<before-1,'Zoom out must shrink a node');
  await press('#fcPlus');await frame();
  assert((await box(node(0))).width>small+1,'Zoom in must enlarge a node');
  await fit();

  // Moving one card must not translate the other card. Dragging the background must move both.
  const a=await position(0),b=await position(1);
  await drag(a,shift(a,22,8));
  const moved=await position(0);
  assert(distance(a,moved)>8,'Node did not move');
  assert(distance(b,await position(1))<3,'Dragging one node moved another node');
  await press('#fcLayout');await fit();
  assert(distance(delta(a,b),delta(await position(0),await position(1)))<4,'Layout did not restore the two nodes');
  const blank=await scene.evaluate(el=>{
    const svg=el.ownerSVGElement||el,r=svg.getBoundingClientRect();
    for(const f of [.1,.9,.3,.7])for(const g of [.15,.85,.35,.65]){
      const x=r.x+r.width*f,y=r.y+r.height*g;
      const hit=document.elementFromPoint(x,y);
      if(hit&&svg.contains(hit)&&!hit.closest('g[data-fc-node],g[data-insert],button,path,circle'))
        return {x,y,dx:f<.5?28:-28,dy:g<.5?14:-14};
    }
    return null;
  });
  assert(blank,'No unobstructed canvas background');
  const from=await position(0),other=await position(1);
  await drag(blank,shift(blank,blank.dx,blank.dy));
  const pan=delta(from,await position(0));
  assert(Math.hypot(pan.x,pan.y)>8,'Background drag did not pan');
  assert(distance(pan,delta(other,await position(1)))<3,'Pan changed relative positions');
  assert.deepEqual(await draft(),original);
  await fit();

  await press('#fcScene g[data-insert="1"]');
  assert.equal(await rows.count(),3);
  const inserted=await draft();
  assert.deepEqual([inserted[0],inserted[2]],original);
  const title='门店反馈 · 周报与跟进';
  await p.fill('#wfEditor [name=name]',title);
  const extra={agent:'main',pin:'mini-01',tag:'research',skill:'',byRole:false,desktop:false,
    prompt:'根据周报整理门店跟进清单，标明负责人和完成时间。'};
  await field(1,'route').selectOption('agent');
  await field(1,'pin').selectOption(extra.pin);
  for(const key of ['agent','tag','prompt'])await field(1,key).fill(extra[key]);
  await fit();
  assert.deepEqual(await draft(),[original[0],extra,original[1]]);

  // Link 1 to 3 so the previously inserted task becomes the final step.
  const handle=node(0).locator('circle[data-out]');
  await drag(center(await box(handle)),await position(2));
  const expected=[...original,extra];
  assert.deepEqual(await draft(),expected,'Connecting the output must reorder the form');
  await press('#fcMode');
  await scene.waitFor({state:'hidden'});
  assert.deepEqual(await draft(),expected);
  extra.prompt='将周报中的两条反馈整理成跟进清单，列明负责人和截止日期。';
  await field(2,'prompt').fill(extra.prompt);
  await press('#fcMode');
  await scene.waitFor();
  await selected(2);
  await press('#fcLayout');await fit();
  assert.equal(await p.inputValue('#wfEditor [name=name]'),title);
  assert.deepEqual(await draft(),expected,'Switching modes lost a step setting');
  assert.equal(await scene.locator('g[data-fc-node]').count(),3);
  for(const [i,{agent}] of expected.entries())assert((await node(i).textContent()).includes(agent));
  await press('#fcScene g[data-fc-node="0"]');
  await selected(0);
  assert.deepEqual(starts,[]);
  assert.deepEqual((await api('state')).workflows,[]);
  await capture();

  const [reply]=await Promise.all([p.waitForResponse(r=>r.url()===base+'/api/workflows'&&r.request().method()==='POST'),press('#save')]);
  assert.equal(reply.status(),201);
  const {id}=await reply.json();
  assert.equal(starts.length,1);
  const [{body,key}]=starts;
  assert(key&&body.requestId===key);
  assert.equal(body.name,title);
  assert.deepEqual(body.steps,expected.map((s,i)=>({...s,handoff:{steps:i?[i]:[],includeShared:true,jobs:[],files:[]}})));
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForSelector('.wfRow[data-id="'+id+'"]');
  let flow;
  for(let i=0;i<150;i++){
    flow=await api('workflows/'+id);
    if(flow.status==='succeeded')break;
    assert.equal(flow.status,'running');
    await delay(250);
  }
  assert.equal(flow.status,'succeeded');
  assert.deepEqual(flow.steps.map(step=>step.node),expected.map(s=>s.pin));
  assert.deepEqual(flow.steps.map(step=>step.agent),expected.map(s=>s.agent));
  let output='';
  for(const [i,step] of flow.steps.entries()){
    assert.equal(step.attempts,1);
    const job=await api('jobs/'+step.jobId);
    if(i===0)assert.equal(job.prompt,expected[0].prompt);
    else assert(job.prompt.startsWith(expected[i].prompt)&&job.prompt.endsWith(output),'Missing handoff to step '+(i+1));
    assert(job.output.includes('[模拟执行]'));
    output=job.output;
  }
  assert.equal(starts.length,1);
  assert.deepEqual(errors,[]);
  await p.close();
  console.log('PASS',mobile?'390px WebKit':'1440px Chrome','flow canvas, native drag/pan, zoom, layout, insert, reorder, form round trip and two handoffs across three demo Macs');
}

try{
  const base=await launchOrigin();
  browser=await launchPhone(tmp);
  await exercise(base);
}finally{
  try{await browser?.close();}
  finally{
    if(demo.exitCode===null&&demo.signalCode===null)demo.kill('SIGTERM');
    const timer=setTimeout(()=>demo.kill('SIGKILL'),10000);
    try{await closed;}finally{clearTimeout(timer);rmSync(tmp,{recursive:true,force:true});}
  }
}
