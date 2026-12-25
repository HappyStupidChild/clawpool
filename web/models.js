'use strict';
function renderModels(){
  if(page!=='models'||!canOpen('models'))return;
  if(location.hash==='#models/alignment')return renderAlignment();
  if($('#mcRoot')?.refreshModels)return $('#mcRoot').refreshModels();
  const host=$('#content'),auth=activeToken,owner=pool.user.id;
  views.delete(host);
  host.innerHTML=`<section id="mcRoot">
    <div class="panel mcBar"><div><h2>业务模型</h2><p>渠道可供多台设备使用。值班助手独立配置。</p></div>
    <div class="mcActions"><button data-mc="reload">刷新</button><button data-mc="new" class="primary">新增渠道</button></div></div>
    <div id="mcNote" role="status"></div><div id="mcData">正在读取模型配置…</div></section>`;
  const root=$('#mcRoot'),body=$('#mcData'),note=$('#mcNote');
  const current=()=>root.isConnected&&page==='models'&&owner===pool?.user.id&&canOpen('models')&&auth===activeToken&&auth===sessionStorage.getItem(tokenKey);
  let data,busy=false,next=0,loading=0;
  const channel=id=>data.channels.find(c=>c.id===id);
  const ref=({id,revision})=>({id,revision});
  const btn=(id,text,key='',extra='')=>`<button type="button" data-mc="${id}" data-key="${esc(key)}" ${extra}>${text}</button>`;
  const option=(id,label,selected=false)=>`<option value="${esc(id)}" ${selected?'selected':''}>${esc(label)}</option>`;
  const device=(n,checked=false)=>`<label><input type="checkbox" name="nodes" value="${esc(n.id)}" ${checked?'checked':''}><span>${esc(n.name||n.id)}${n.name?' · '+esc(n.id):''} · ${!n.online?'离线':n.managed?'已受管':'仅探测'}</span></label>`;
  const granted=(c,n)=>c.devices.some(d=>d.id===n.id&&d.identity===n.identity);
  const matched=c=>data.nodes.filter(n=>granted(c,n));
  const routeName=a=>(channel(a.channel)?.provider||'失效')+'/'+a.model;
  const fmt=n=>n==null?'未上报':Number(n).toLocaleString('zh-CN');
  function card(c){
    const h=c.health,count=matched(c).length;
    return `<article class="panel mcCard"><div class="mcRow"><h3>${esc(c.label)}</h3><span class="mcPill ${c.enabled?'':'mcOff'}">${c.enabled?'已启用':'已停用'}</span></div>
      <p>${esc(c.provider)} · ${esc(c.base)}</p>
      <div class="mcChips">${c.models.slice(0,4).map(m=>`<span>${esc(m)}</span>`).join('')||'尚未登记模型'}${c.models.length>4?' 等 '+c.models.length+' 个':''}</div>
      <p>${c.hasKey?'已加密保存密钥':'未保存密钥'} · 授权 ${count} 台${count<c.devices.length?' · '+(c.devices.length-count)+' 台待重新确认':''}</p>
      <p class="${h&&!h.ok?'mcAlert':''}">${!h?'尚未检测':esc((h.kind==='test'?h.model:'模型发现')+' · '+(h.ok?'通过':h.error)+' · '+h.ms+' ms · '+new Date(h.at).toLocaleString('zh-CN',{hour12:false}))}</p>
      <div class="mcActions">${btn('edit','设置',c.id)}${c.enabled?btn('discover','发现模型',c.id)+(c.models.length?btn('test','测试',c.id)+btn('deploy','批量下发',c.id):''):''}${btn('remove','删除',c.id)}</div></article>`;
  }
  function draw(){
    const {channels,routes,groups,usage}=data;
    update(body,`${data.keyAvailable?'':'<p class="mcAlert">调度端未配置存储密钥。暂时无法保存或使用渠道密钥。</p>'}
      <div class="mcGrid">${channels.map(card).join('')||'<div class="panel mcEmpty"><h3>添加第一个兼容渠道</h3><p>先登记 API 地址和设备，再发现模型、测试并预览下发。支持 OpenAI 兼容服务和 LiteLLM。</p></div>'}</div>
      <section class="panel mcSection"><div class="mcRow"><h3>路由与备用顺序</h3><a href="#models/alignment">值班范围模型差异</a></div>
      <p>对话中可按用途选路由。设置通用组后可自动分类。选取设备上首个已登记且获准的模型。运行时故障切换需另行下发设备主备配置。</p>
      ${Object.entries(groups).map(([id,label])=>{
        const chain=routes.find(r=>r.id===id)?.chain||[];
        return `<div class="mcRoute"><strong>${esc(label)}</strong>
          <span>${chain.map(a=>esc(routeName(a))+(channel(a.channel)?.enabled?'':'（已停用）')).join(' → ')||'未设置'}</span>
          <div class="mcActions">${btn('route','编辑顺序',id)}${chain.length?btn('defaults','下发主备',id):''}</div></div>`;
      }).join('')}</section>
      <section class="panel mcSection"><div class="mcRow"><h3>近 30 天用量</h3><div class="mcActions">${btn('limits','月度执行限额')+btn('budget','部门预算')+btn('price','模型单价')+btn('ledger','月度账单')}</div></div>
        <p>按执行机回报的服务商和模型合并。每次回执计一次，耗时为整次任务执行时间。费用只合计可计价记录。</p>
        ${usage.map(x=>`<div class="mcUsage"><b>${esc(x.provider||'未上报')}/${esc(x.model||'未上报')}</b>
          <span>成功 ${fmt(x.successes)} / ${fmt(x.calls)} 次</span>
          <span>${fmt(x.tokens)} Token${x.metered<x.calls?'（不完整）':''}</span>
          <span>${x.usd==null?'未计价':'$'+x.usd.toFixed(4)+(x.priced<x.calls?'（部分）':'')}</span>
          <span>${x.ms==null?'无耗时':'平均 '+(x.ms/1000).toFixed(1)+' s'}</span></div>`).join('')||'<p>暂无执行回执</p>'}
      </section>`);
  }
  async function load(){
    const seq=++loading;
    try{
      const result=await request('models/view',{});
      if(current()&&seq===loading){data=result;draw();note.textContent='';}
    }catch(e){if(current()&&seq===loading)note.textContent=e.message;}
    next=Date.now()+12000;
  }
  async function call(op,args,id){
    if(!current()||!operationOnline()||busy)throw Error('请检查登录和连接状态，稍后重试');
    busy=true;loading++;
    try{
      const result=await request('models/'+op,args,id);
      if(!current())throw Error('页面已切换，请刷新核对');
      await load();
      return result;
    }finally{busy=false;}
  }
  function configure(c){
    const nodes=data.nodes;
    edit(c?'渠道设置与密钥轮换':'新增业务渠道',`<div class="mcForm">
      <label>渠道名称<input required name="label" maxlength="60" placeholder="例如 研发专线" value="${esc(c?.label||'')}"></label>
      <label>OpenClaw 服务商 ID<input name="provider" required maxlength="64" placeholder="clawpool-team" value="${esc(c?.provider||'')}"></label>
      <small>已安装的服务商使用原 ID。远程新增请用 clawpool- 前缀，并在执行机预先授权。</small>
      <label>OpenAI 兼容 API 基址<input type="url" required name="base" maxlength="320" value="${esc(c?.base||'')}" placeholder="https://api.example.com/v1"></label>
      <label>渠道密钥<input type="password" id="mcSecret" autocomplete="off" maxlength="1024" ${data.keyAvailable?'':'disabled'} placeholder="${c?.hasKey?'留空保留原密钥，填写则轮换':'可选，仅 HTTPS 可保存'}"></label>
      ${c?.hasKey?'<label><input type="checkbox" name="clear"> 清除调度端保存的密钥</label>':''}
      <label>登记模型，每行一个 ID<textarea name="models" rows="3" placeholder="留空可在保存后使用发现模型">\n${esc((c?.models||[]).join('\n'))}</textarea></label>
      <label><input type="checkbox" name="enabled" ${!c||c.enabled?'checked':''}> 启用渠道</label>
      <b>允许分发到以下设备</b><div class="mcChecks">${nodes.map(n=>device(n,c&&granted(c,n))).join('')||'尚无已确认设备'}</div>
      <small>身份或部门变动的授权会失效。保存、停用和删除仅影响调度端，已安装的模型与密钥需另行更新。</small></div>`, '保存渠道',async f=>{
        const input=$('#mcSecret'),secret=input.value;
        if(secret&&f.has('clear'))throw Error('请在轮换与清除之间选择一项');
        input.value='';
        if(secret)input.required=true;
        await call('save',{...(c?ref(c):{}),label:f.get('label').trim(),provider:f.get('provider').trim(),base:f.get('base').trim(),
          models:f.get('models').trim().split(/\s+/).filter(Boolean),devices:nodes.filter(n=>f.getAll('nodes').includes(n.id)).map(({id,identity})=>({id,identity})),
          enabled:f.has('enabled'),keep:!!c?.hasKey&&!secret&&!f.has('clear'),secret});
        return '渠道已保存，尚未更改执行机';
      });
  }
  function route(id){
    const existing=data.routes.find(r=>r.id===id);
    const options=data.channels.filter(c=>c.enabled).flatMap(c=>c.models.map(model=>({channel:c.id,model})));
    const chain=(existing?.chain||[]).slice();
    const redraw=()=>{
      const list=$('#mcChain');
      list.innerHTML=chain.map((a,i)=>`<div class="mcRow"><span>${i?'备用 '+i:'主模型'} · ${esc(routeName(a))}${channel(a.channel)?.enabled?'':'（已停用）'}</span>
        <div class="mcActions"><button type="button" data-up="${i}" ${i?'':'disabled'}>上移</button><button type="button" data-del="${i}">移除</button></div></div>`).join('')||'未设置模型';
    };
    edit('编辑路由 · '+data.groups[id],`<div class="mcForm"><div id="mcChain"></div>
      <label>按优先级依次添加<select id="mcPick">${options.map((a,i)=>option(i,channel(a.channel).label+' · '+routeName(a))).join('')||option('','暂无模型，请先登记')}</select></label>
      <button id="mcAppend" type="button">添加到末尾</button>
      <small>最多 1 个主模型和 10 个备用。移除全部可清空路由。保存不会改动设备。</small></div>`,'保存顺序',async()=>{
        await call('route',{id,revision:existing?.revision||'initial',chain});
        return '路由已更新';
      });
    redraw();
    $('#mcChain').onclick=e=>{
      const {up,del}=e.target.dataset;
      if(del!==undefined)chain.splice(+del,1);
      if(+up>0)[chain[+up-1],chain[+up]]=[chain[+up],chain[+up-1]];
      redraw();
    };
    $('#mcAppend').onclick=()=>{
      const item=options[$('#mcPick').value];
      if(!item||chain.length>=11||chain.some(a=>routeName(a)===routeName(item)))return $('#editError').textContent='请选择未添加的模型，最多 11 项';
      $('#editError').textContent='';chain.push(item);redraw();
    };
  }
  function deploy(c,r){
    const eligible=data.nodes.filter(n=>n.online&&n.managed&&(c?[c]:r.chain.map(a=>channel(a.channel))).every(ch=>ch?.enabled&&granted(ch,n)));
    const agents=[...new Set(eligible.flatMap(n=>n.agents.map(a=>a.id)))];
    edit(c?'预览下发 · '+c.label:'设备默认主备 · '+data.groups[r.id],`<div class="mcForm">
      ${c?`<label>渠道模型<select name="model">${c.models.map(m=>option(m,m)).join('')}</select></label>
      <label>下发内容<select name="agent">${option('','登记渠道与模型'+(c.hasKey?'并轮换密钥':'，保留设备密钥'))}${agents.map(id=>option(id,'只修改智能体 '+id+' 的模型')).join('')}</select></label>
      <small>指定智能体只更新其模型，设备需已登记所选地址和模型。同名智能体仅在勾选的设备上更新。</small>`:
      `<p>${r.chain.map(a=>esc(routeName(a))).join(' → ')}</p><small>将替换设备默认主模型及完整备用顺序，影响所有继承默认配置的智能体。</small>`}
      <b>在线且已授权渠道的受管设备</b><div class="mcChecks">${eligible.map(n=>device(n)).join('')||'无可用设备，请检查渠道授权、设备状态和本机管理设置。'}</div>
      <small>一次最多 50 台。预览时还会检查本机配置和授权。</small></div>`,'检查并预览',async f=>{
        const nodes=f.getAll('nodes');
        if(!nodes.length)throw Error('请选择目标设备');
        const args={nodes,...(c?{...ref(c),model:f.get('model'),agent:f.get('agent')}:{route:r.id,routeRevision:r.revision})};
        await reviewModelDeployment(args,call);
        return false;
      });
  }
  async function limits(){
    const report=await request('models/limits',{});
    if(!current()||editor.open)return;
    const labels={agent:'设备智能体',department:'部门',user:'账号'};
    const names={runs:'执行次数',tokens:'Token',usd:'费用（美元）'};
    const {items,targets,month}=report;
    function catalog(){
      info('月度执行限额 · '+month,`<div class="mcForm"><p>按上海时间每月自动重置用量，设置持续有效。任一限额触顶时暂停领取新任务，运行中的任务继续。部门预算仍只提醒。</p>
        <small>每次领取含重试计 1 次。费用与 Token 在收到可计量回执后才计入领取月份，并发和缺失回执可能造成超额。</small>
        <button type="button" class="primary" id="mcAddCap">添加限额</button>
        ${items.map((r,i)=>`<article class="mcCap"><b>${labels[r.type]} · ${esc(r.subject)}</b>
          <div>${Object.keys(names).filter(k=>r[k]!=null).map(k=>names[k]+' '+(k==='usd'?String(+r.used.usd.toFixed(6)):fmt(r.used[k]))+' / '+r[k]).join(' · ')}</div>
          ${r.reached.length?`<strong>已达 ${r.reached.map(k=>names[k]).join('、')} 上限</strong>`:''}
          <small>${r.used.missingTokens} 次缺 Token · ${r.used.missingCost} 次未计价（含执行中）</small>
          <div class="mcActions"><button type="button" data-cap-edit="${i}">调整</button><button type="button" data-cap-remove="${i}">解除</button></div></article>`).join('')||'<p>尚未设置执行限额。</p>'}</div>`);
      $('#mcAddCap').onclick=()=>form();
      for(const b of document.querySelectorAll('[data-cap-edit]'))b.onclick=()=>form(items[b.dataset.capEdit]);
      for(const b of document.querySelectorAll('[data-cap-remove]'))b.onclick=()=>{
        const {type,subject,revision}=items[b.dataset.capRemove];
        edit('解除限额 · '+subject,'<p>此项将立即失效。已排队的任务满足其余条件后可继续执行。</p>','确认解除',async()=>{
          await call('limit',{type,subject,revision,remove:true});return '执行限额已解除';
        });
      };
    }
    function form(r){
      edit(r?'调整限额 · '+r.subject:'添加月度执行限额',`<div class="mcForm">
        ${r?`<b>${labels[r.type]} · ${esc(r.subject)}</b>`:`<label>范围<select id="mcType" name="type">${Object.entries(labels).map(([id,name])=>option(id,name)).join('')}</select></label>
        <label>限额对象<select name="subject" id="mcTarget" required></select></label>`}
        <small>设备智能体按设备 ID 与智能体 ID 分别计量。部门采用账单归属。账号只累计以该账号派发的任务。</small>
        ${Object.entries(names).map(([k,label])=>`<label>${label}<input type="number" name="${k}" min="${k==='usd'?'0.000001':'1'}" step="${k==='usd'?'0.000001':'1'}" placeholder="留空不限" value="${r?.[k]??''}"></label>`).join('')}
        <small>本月已领取的任务也会计入。达到任意上限即暂停新领取，设置持续到手动解除。</small>
        <button type="button" id="mcCapsBack">返回限额列表</button></div>`,'确认保存',async f=>{
          const type=r?.type||f.get('type'),subject=r?.subject||f.get('subject');
          if(!subject)throw Error('请选择限额对象');
          const values=Object.fromEntries(Object.keys(names).map(k=>[k,f.get(k)===''?null:Number(f.get(k))]));
          await call('limit',{type,subject,revision:r?.revision||'initial',...values});return '执行限额已保存';
        });
      $('#mcCapsBack').onclick=catalog;
      if(!r){
        const type=$('#mcType');
        type.onchange=()=>{
          const list=targets[type.value].filter(t=>!items.some(x=>x.type===type.value&&x.subject===t.id));
          $('#mcTarget').innerHTML=list.map(t=>option(t.id,t.label)).join('')||option('','暂无可添加对象');
        };
        type.onchange();
      }
    }
    catalog();
  }
  function act(op,id){
    if(op==='reload')return void load();
    if(!data||!operationOnline())return;
    if(op==='limits')return limits().catch(e=>{if(current())note.textContent=e.message;});
    if(op==='budget')return openBudgets();
    if(op==='price')return openPricing();
    if(op==='ledger')return openLedger();
    if(op==='new')return configure();
    if(op==='route')return route(id);
    if(op==='defaults')return deploy(null,data.routes.find(r=>r.id===id));
    const c=channel(id);
    if(!c)return;
    if(op==='edit')return configure(c);
    if(op==='deploy')return deploy(c);
    if(op==='remove')return edit('删除渠道 · '+c.label,'<p>将删除调度端记录与密钥。不会撤销执行机已有配置或排队中的运维操作。</p>','确认删除',async()=>{
      await call('remove',{...ref(c),confirmed:true});return '渠道已删除';
    });
    if(op==='test')return edit('测试模型 · '+c.label,`<div class="mcForm"><label>选择模型<select name="model">${c.models.map(m=>option(m,m)).join('')}</select></label>
      <p>调度端向 ${esc(c.base)} 发一次简短请求，可能产生费用，不发送业务数据。</p></div>`,'开始测试',async f=>{
        const {health}=await call('test',{...ref(c),model:f.get('model')});
        if(!health.ok)throw Error(health.error);
        return '模型可用 · '+health.ms+' ms';
      });
    if(op==='discover')return edit('发现模型 · '+c.label,`<p>调度端将从 ${esc(c.base)}/models 读取可用模型。选择后才会登记。</p>`,'读取清单',async()=>{
      const {models,error}=await call('discover',ref(c));
      if(error)throw Error(error);
      const fresh=models.filter(m=>!c.models.includes(m));
      if(!fresh.length)return '已登记所有发现的模型';
      edit('选择新增模型',`<div class="mcChecks">${fresh.map(m=>`<label><input type="checkbox" name="model" value="${esc(m)}">${esc(m)}</label>`).join('')}</div>`,'加入渠道',async f=>{
        const add=f.getAll('model');
        if(!add.length)throw Error('请选择要登记的模型');
        const {label,provider,base,devices,enabled,hasKey}=c;
        await call('save',{...ref(c),label,provider,base,devices,enabled,keep:hasKey,models:[...c.models,...add]});
        return '模型已加入渠道';
      });
      return false;
    });
  }
  root.onclick=e=>{
    const b=e.target.closest('[data-mc]');
    if(b&&!busy&&current())act(b.dataset.mc,b.dataset.key);
  };
  root.refreshModels=()=>{
    if(!busy&&current()&&!document.hidden&&!editor.open&&Date.now()>=next){next=Date.now()+12000;void load();}
  };
  void load();
}

async function reviewModelDeployment(args,call){
  const {nodes}=args;
  const {preview,targets,change}=await call('deploy',args,crypto.randomUUID());
  const id=crypto.randomUUID();
  const target=change.type==='provider'?change.baseUrl+' · '+change.id+'/'+change.model.id+(change.keyAction==='rotate'?' · 同步轮换密钥':' · 保留设备密钥'):
    change.type==='runtime'?[change.model,...change.fallbacks].join(' → '):change.agent+' → '+change.model;
  edit('确认下发 · '+nodes.length+' 台',`<div class="mcForm"><b>${esc(target)}</b>
    ${targets.map(x=>`<p>${esc(x.node)} · 当前 ${esc(x.before||'未指定')}</p>`).join('')}
    <small>确认后创建运维批次，各台独立执行。请在操作记录核对结果。</small></div>`,'确认下发',async()=>{
      const result=await call('deploy',{...args,confirmed:true,preview},id);
      info('已提交运维批次',`<p>${result.ids.length} 台已排队。</p><a href="#commands" id="mcHistory">查看运维记录</a><p>批次号 ${esc(result.batchId)}</p>`);
      $('#mcHistory').onclick=()=>editor.close();
      return false;
    });
}

function renderAlignment(){
  if($('#mcAlign')?.ready)return;
  const owner=pool.user.id,auth=activeToken,host=$('#content');
  views.delete(host);
  host.innerHTML=`<section id="mcAlign">
    <div class="panel mcSection"><div class="mcRow"><h2>值班范围模型差异</h2><a href="#models">返回模型中心</a></div>
      <p>对照「通用」首选模型，检查设备清单、渠道和授权。只调整选中的智能体。确认后由管理员在模型中心提交运维批次。</p>
      <div id="maSummary" aria-live="polite"></div>
      <form class="mcActions" id="maFilters"><input type="search" name="q" maxlength="80" aria-label="搜索设备与智能体" placeholder="设备、智能体或当前模型">
        <select name="mode" aria-label="显示范围">
          ${[['difference','全部差异'],['change','建议调整'],['blocked','需核查'],['same','一致'],['all','全部智能体']].map(([v,n])=>option(v,n)).join('')}
        </select><button type="submit">查询</button><button type="button" id="maRefresh">刷新</button>
      </form></div>
    <p id="maError" role="alert"></p><div id="maList"></div>
    <div class="mcRow"><div class="mcActions"><button id="maPrev">上一页</button><span id="maPage"></span><button id="maNext">下一页</button></div>
      <button id="maDeploy" class="primary" disabled>检查并预览</button></div>
    <small>同一批可勾选本页最多 50 台设备上的同 ID 智能体。换页或查询会清空勾选。每批结束后刷新查看新清单。</small></section>`;
  const root=$('#mcAlign'),filters=$('#maFilters'),body=$('#maList'),error=$('#maError');
  const here=()=>root.isConnected&&location.hash==='#models/alignment'&&owner===pool?.user.id&&canOpen('models')&&
    auth===activeToken&&auth===sessionStorage.getItem(tokenKey);
  root.ready=true;
  let data,busy=false,seq=0;
  const chosen=()=>[...body.querySelectorAll('input:checked')].map(x=>data.items[Number(x.value)]);
  function selection(){
    const selected=chosen();
    for(const input of body.querySelectorAll('input')){
      input.disabled=busy||!!selected.length&&data.items[Number(input.value)].agent!==selected[0].agent;
    }
    $('#maDeploy').disabled=busy||!selected.length;
    $('#maDeploy').textContent='检查并预览'+(selected.length?' · '+selected.length+' 台':'');
  }
  async function load(page=1){
    if(!here()||busy)return;
    const ticket=++seq;
    body.replaceChildren();error.textContent='';
    $('#maSummary').textContent='正在读取值班设备…';
    $('#maPrev').disabled=$('#maNext').disabled=$('#maDeploy').disabled=true;
    $('#maPage').textContent='';
    try{
      const result=await request('models/alignment',{...Object.fromEntries(new FormData(filters)),page});
      if(!here()||ticket!==seq)return;
      data=result;
      if(data.reason){$('#maSummary').textContent=data.reason;return;}
      const {counts,expected,devices,missing,total,items,pages}=data;
      $('#maSummary').innerHTML=`<strong>目标 · ${esc(expected)}</strong>
        <p>${devices} 台设备 · ${total} 个智能体 · 建议调整 ${counts.change} · 需核查 ${counts.blocked} · 一致 ${counts.same}</p>
        ${missing?`<p>另有 ${missing} 台设备身份未核实，请检查值班范围。</p>`:''}`;
      const labels={change:'建议调整',same:'一致',blocked:'需核查'};
      body.innerHTML=items.map((x,i)=>`<article class="panel maRow"><label>
        ${x.status==='change'?`<input type="checkbox" value="${i}">`:''}
        <span><b>${esc(x.name||x.agent)}</b><small>${esc(x.node+'/'+x.agent)}</small></span></label>
        <span>${esc(x.current||'未上报')}${x.status==='change'?' → '+esc(expected):''}</span>
        <span data-state="${x.status}">${labels[x.status]}${x.issue?' · '+esc(x.issue):''}</span></article>`).join('')||'<p class="panel">暂无匹配记录。</p>';
      $('#maPage').textContent=String(data.page)+' / '+pages+' · '+data.matches+' 项';
      $('#maPrev').disabled=data.page<=1;$('#maNext').disabled=data.page>=pages;
      selection();
    }catch(e){if(here()&&ticket===seq){$('#maSummary').textContent='';error.textContent=e.message;}}
  }
  async function call(op,d,key){
    if(!here()||busy||!operationOnline())throw Error('请核对连接和登录身份');
    busy=true;selection();
    try{
      const result=await request('models/'+op,d,key);
      if(!here())throw Error('页面已变化，请核对运维记录');
      return result;
    }finally{busy=false;if(here())selection();}
  }
  filters.onsubmit=e=>{e.preventDefault();void load();};
  filters.elements.mode.onchange=()=>load();
  $('#maRefresh').onclick=()=>load();
  $('#maPrev').onclick=()=>load(data.page-1);
  $('#maNext').onclick=()=>load(data.page+1);
  body.onchange=selection;
  $('#maDeploy').onclick=async()=>{
    const rows=chosen();
    if(!rows.length)return;
    error.textContent='';
    const {id,revision,baseline,model}=data;
    try{
      await reviewModelDeployment({id,revision,baseline,model,nodes:rows.map(x=>x.node),agent:rows[0].agent},call);
    }catch(e){if(here()){error.textContent=e.message;error.scrollIntoView({block:'nearest'});}}
  };
  void load();
}
