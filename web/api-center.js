'use strict';

// Builds handoff files locally. This page never accepts a token, probes a
// platform, calls a worker, reads task contents or submits an example.
function renderApiCenter(){
  if(page!=='apiCenter'||!canOpen(page))return;
  if($('#acRoot')?.here?.())return $('#acRoot').sync();
  const host=$('#content'),hash=location.hash,user=pool.user.id,token=activeToken;
  views.delete(host);
  const paths=hash.split('/');
  const apps=()=>pool.apps.filter(a=>boundAppId(a.id));
  const appId=paths.length>1?paths[1]:apps().find(a=>appStatus(a)==='active')?.id||apps()[0]?.id;
  const app=()=>appId&&boundAppId(appId)?appById(appId):null;
  const capId=paths.length>2?paths[2]:app()?.capabilities[0]?.id;
  const cap=()=>app()?.capabilities?.find(c=>c.id===capId);
  const link=(app,cap)=>'#apiCenter/'+app+(cap?'/'+cap:'');
  const opts=list=>Object.entries(list).map(([k,v])=>option(k,v)).join('');
  const modes={optional:'表单和文本',required:'仅表单',text:'仅文本'};
  const types={text:'文本',integer:'整数',choice:'下拉选择',boolean:'是 / 否'};
  const clients={dify:'Dify',n8n:'n8n',coze:'扣子 / Coze',openclaw:'OpenClaw',mcp:'MCP 客户端',stdio:'MCP 本机适配器',
    langchain:'LangChain / LangGraph',python:'Python',node:'Node.js',cli:'命令行',http:'HTTP / OpenAPI'};
  const callers={local:'调度主机上的进程',network:'局域网或专网',container:'独立 Docker 容器',cloud:'外部云平台'};
  const button=(k,title,cls='',extra='')=>`<button type="button" data-ac="${k}" class="${cls}" ${extra}>${esc(title)}</button>`;
  const appChoices=()=>apps().map(a=>option(a.id,a.name+' · '+a.id)).join('');
  if(paths.length>4||paths.length===4&&paths[3]!=='form'||!app()||!cap()||!boundAppId(capId)){
    host.innerHTML=`<div class="panel acEmpty"><h2>${apps().length?'该应用或能力不可用':'先创建应用并分配能力'}</h2>
      <p>在应用接入中核对授权，再选择要交付的接口。</p><a href="#apps">前往应用接入 ↗</a></div>`;
    return;
  }
  const a=app(),c=cap(),origin=apiOrigin();
  let client=Object.hasOwn(clients,a.platform)?a.platform:'http';
  let caller=['dify','n8n'].includes(client)?'container':client==='coze'?'cloud':'network';
  let tab=paths[3]==='form'?'form':'handoff',draft,doc,busy=false,invalid=false,dirty=false,retry,section='body',files={};
  const binding=x=>JSON.stringify([x?.id,x?.tokenVersion,x?.settingsVersion,x?.revision,x?.revokedAt,x?.expiresAt,x?.submissionsPaused,apiOrigin()]);
  const initial=binding(a);
  host.innerHTML=`<div id="acRoot">
    <div id="acHead" class="panel">
      <div class="acBar"><div class="acControls">
        <label>调用应用<select id="acApp">${appChoices()}</select></label>
        <label>授权能力<select id="acCap">${a.capabilities.map(s=>option(s.id,s.id+' · '+s.description)).join('')}</select></label>
      </div><div class="acActions"><a href="#apps/${esc(appId)}">管理授权 ↗</a><a href="#appOrders/${esc(appId)}">应用工单 ↗</a></div></div>
      <div id="acFacts"></div>
    </div>
    <div id="acMessage" role="status" aria-live="polite">正在读取接口版本…</div>
    <div class="acBar" id="acMenu" hidden><div class="acSwitcher">
      ${button('handoff','平台接入')}${button('form','业务表单')}${button('history','版本记录')}</div>
      <small id="acStamp"></small></div>
    <div id="acArea"></div>
    <dialog id="acConfirm" aria-labelledby="acTitle"></dialog>
  </div>`;
  const root=$('#acRoot'),el=k=>root.querySelector('#ac'+k),dialog=el('Confirm');
  const here=root.here=()=>root.isConnected&&location.hash===hash&&page==='apiCenter'&&pool?.user.id===user&&canOpen(page)&&
    activeToken===token&&token===sessionStorage.getItem(tokenKey);
  const fresh=()=>here()&&operationOnline()&&binding(app())===initial&&!!cap();
  const live=()=>fresh()&&doc&&!invalid&&appStatus(app())==='active'&&
    doc.base===(doc.versions[0]?.version||0)&&['revision','tokenVersion','settingsVersion'].every(k=>doc[k]===app()[k]);
  const warn=s=>{if(here())el('Message').textContent=s;};
  const current=()=>doc.versions[0]?.definition||{mode:'text'};
  const stale=()=>current().mode!=='text'&&doc.versions[0].revision!==doc.revision;
  function reset(){
    if(root.isConnected){if(dialog.open)dialog.close();root.remove();renderApiCenter();}
  }
  function expire(){
    if(!here()||invalid)return;
    invalid=true;files={};
    if(dialog.open)dialog.close();
    el('Menu').hidden=true;
    el('Area').innerHTML=`<div class="panel acEmpty">应用、登录或授权已变化。请重新读取对应应用和权限。${button('reload','重新读取')}</div>`;
    warn('');
  }
  el('App').value=appId;el('Cap').value=capId;
  function facts(){
    const active=appStatus(app())==='active',q=appQuota(app()),ready=cap().availability==='ready';
    const intake=app().submissionsPaused?'暂停新单':'允许新单';
    const row=(label,v,ok)=>`<div><small>${label}</small><b class="${ok?'acGood':'acWait'}">${esc(v)}</b></div>`;
    el('Facts').innerHTML=row('应用令牌',appStatusNames[appStatus(app())],active)+
      row('绑定清单',catalogRead(app())?'已读取':'待调用方读取',!!catalogRead(app()))+
      row('接单策略',intake,!app().submissionsPaused)+row('设备状态',capStatusNames[cap().availability]||'未知',ready)+
      row('今日余量',q?q.dailyRemaining+' / '+app().dailyLimit:'未知',q?.dailyRemaining)+
      row('未完成任务余量',q?q.activeRemaining+' / '+app().maxActive:'未知',q?.activeRemaining);
  }
  root.sync=()=>{
    if(!here()||busy||invalid)return;
    if(binding(app())!==initial||!cap())return expire();
    facts();
    if(doc&&(!operationOnline()||doc.active!==(appStatus(app())==='active')))expire();
  };
  const description=()=>`<div class="acBar acSubject"><h3>${esc(capId)}</h3><span class="acTag">${c.approval?'逐次审批':'自动排队'} · ${c.timeoutSec} 秒</span></div>
    <p>${esc(c.description)}</p>`;
  const idHeader=()=>({appId,capability:capId});
  async function read(){
    facts();
    if(!fresh())return expire();
    const d=await request('app-forms/view',idHeader());
    if(!here())return;
    if(!fresh()||d.appId!==appId||d.capability!==capId||!['revision','tokenVersion','settingsVersion'].every(k=>d[k]===a[k]))return expire();
    doc={...d,active:appStatus(app())==='active'};
    draft=structuredClone(current());
    warn('');draw();
  }
  function sample(def){
    const requestId='REPLACE_WITH_BUSINESS_ID';
    if(def.mode==='text')return {capability:capId,requestId,prompt:'请填写已获批准的业务内容'};
    return {capability:capId,requestId,formVersion:doc.base,input:Object.fromEntries(def.fields.map(f=>[f.id,
      f.type==='text'?('示例内容').slice(0,f.maxLength):f.type==='integer'?f.min:f.type==='boolean'?false:f.options[0]]))};
  }
  const asJSON=o=>JSON.stringify(o,null,2);
  function build(base){
    const def=current(),spec=structuredClone(doc.openapi),body=sample(def),form=def.mode!=='text',api=base+'/api/v1/apps/'+appId;
    const catalog=api+'/capabilities',submit=api+'/jobs',receipts=api+'/receipts',mcp=api+'/mcp';
    const tool=form?'clawpool_submit_form':'clawpool_submit',code=asJSON(body);
    const urls={catalog,submit,receipts,job:submit+'/{id}',cancel:submit+'/{id}/cancel',mcp};
    const config={CLAWPOOL_URL:base,CLAWPOOL_EXPECT_APP_ID:appId};
    const env=Object.entries(config).map(([k,v])=>k+'='+v).join('\n');
    const json=(title,value)=>({title,ext:'json',content:asJSON(value)});
    const plan={
      http:'按顺序查询能力、提交业务、查询任务。将令牌保存在调用服务的密钥管理器中。',
      coze:'导入本页的 OpenAPI 文件，配置 Bearer 凭据。先检查绑定的应用 ID 和字段版本。若平台不支持嵌套对象，请使用 HTTP 节点。',
      dify:'在 HTTP 请求节点选择 POST 和 JSON 正文。用变量选择器把业务编号和每个字段映射到上游输出，保留数字与布尔值的类型。按返回的 id 进入查询分支。',
      n8n:'在 HTTP Request 节点使用 HTTP Header Auth 凭据，选择 JSON 正文。把字段和稳定业务编号映射到输入。关闭提交节点自动重试，按 id 查询。',
      openclaw:'将配置合并到调用方 OpenClaw 的 MCP 设置，令牌由调用方安全注入。导出默认只开放只读工具。核对授权后，可在 toolFilter.include 增加 '+tool+'。',
      mcp:'使用远程 Streamable HTTP 和 Bearer 认证，先调用 clawpool_capabilities。将此处请求体传给 '+tool+'，再用 clawpool_get 读取任务。',
      stdio:'解压应用接入包，在调用方填入 node 和 integrations/mcp.mjs 的绝对路径。将环境变量及令牌注入进程，先调用 clawpool_capabilities。',
      cli:'在应用接入包根目录运行，先检查 capacity。把完整 JSON 保存为 request.json，文本方式仅将正文放入 prompt.txt。请替换业务请求号。',
      node:'在应用接入包根目录使用 Node.js。令牌通过环境变量注入，调用方负责保存业务编号和查询回执。',
      python:'在 integrations/examples 下引用 Python 客户端。先读取清单，再由业务后端确认和提交。',
      langchain:'在 integrations/examples 使用 bind_tools 将应用、能力和请求号绑定到单笔业务。只给模型开放已批准的业务字段。'
    };
    const cmd='node integrations/agent-cli.mjs ',flag=' --app-id '+appId;
    const snippets={
      openclaw:json('MCP 配置',{mcp:{servers:{['clawpool-'+appId]:{url:mcp,transport:'streamable-http',headers:{Authorization:'Bearer \x24{CLAWPOOL_APP_TOKEN}'},
        enabled:true,connectionTimeoutMs:5000,requestTimeoutMs:15000,toolFilter:{include:['clawpool_capabilities','clawpool_get','clawpool_receipts']}}}}}),
      mcp:json('远程 MCP',{url:mcp,transport:'streamable-http',tool,arguments:body}),
      stdio:json('本机适配器',{command:'node',args:['/absolute/path/to/ClawPool-Apps/integrations/mcp.mjs'],env:config}),
      dify:json('HTTP 请求节点',{method:'POST',url:submit,contentType:'application/json',body}),
      n8n:json('HTTP Request 参数',{method:'POST',url:submit,sendBody:true,contentType:'json',specifyBody:'json',jsonBody:code}),
      cli:{title:'CLI 说明',ext:'txt',content:cmd+'capacity'+flag+' --capability '+capId+'\n'+cmd+
        (form?'submit-form'+flag+' < request.json':'submit'+flag+' --capability '+capId+' --request-id '+body.requestId+' < prompt.txt')+
        '\n'+cmd+'receipts'+flag+' --request-id '+body.requestId+' --include-output-warnings'},
      node:{title:'Node.js 调用',ext:'txt',content:'import {appClient} from "./integrations/agent-client.mjs";\nconst client=appClient();\nconst body='+code+';\nconst info=await client.capacity(body.capability);\n// 人工确认后替换业务请求号并提交\n// const job=await client.'+(form?'submitForm':'submit')+'(body);'},
      python:{title:'Python 调用',ext:'txt',content:'from clawpool import Client\napi = Client.from_env()\ninfo = api.capacity("'+capId+'")\n# 人工确认后填入稳定的 request_id 和业务内容\n# job = api.'+(form?'submit_form("'+capId+'", request_id, '+doc.base+', fields)':'submit("'+capId+'", prompt, request_id)')},
      langchain:{title:'工具绑定',ext:'txt',content:'from langchain_tools import bind_tools\n# 由业务后端传入已确认的 request_id\ntools = bind_tools("'+capId+'", request_id, include_receipt=True, include_capacity=True'+(form?', form_version='+doc.base:'')+')'}
    };
    spec.servers=[{url:base}];
    const endpoints=json('绑定地址',urls);
    const receipt=json('回执查询',{requestIds:[body.requestId],includeOutputWarnings:true});
    const kit=json('交付清单',{format:'clawpool-api-v1',appId,capability:capId,client,caller,urls,
      credential:{type:'Bearer',environment:'CLAWPOOL_APP_TOKEN'},mode:def.mode,
      ...(form?{formVersion:doc.base,fields:def.fields}:{}),approval:c.approval,desktop:c.desktop,timeoutSec:c.timeoutSec,
      example:body,lookup:JSON.parse(receipt.content)});
    return {plan:plan[client],urls,files:{body:json('请求正文',body),config:snippets[client]||endpoints,
      ...(snippets[client]?{endpoints}:{}),receipt,env:{title:'环境变量',content:env,ext:'txt'},schema:json('OpenAPI',spec),kit}};
  }
  function code(){
    if(!Object.hasOwn(files,section))section='body';
    const file=files[section];
    el('Kit').innerHTML=`<div id="acTabs" class="acActions">${Object.entries(files).map(([k,v])=>button('part',v.title,'',`data-part="${k}" aria-pressed="${k===section}"`)).join('')}</div>
      <pre tabindex="0" dir="ltr">${esc(file.content)}</pre>
      <div class="acBar"><small>${esc(file.title)} · ${file.ext.toUpperCase()}</small>
        <div class="acActions">${button('copy','复制内容')}${button('download','下载文件','primary')}</div></div>`;
  }
  function kit(){
    files={};
    const {origin:base,problem,hint}=applicationEntry(caller);
    const reason=!live()?'应用已失效或需要刷新版本。':stale()?'授权已变更，请在「业务表单」中复核字段，重新发布或切回文本。':problem;
    el('Guide').innerHTML=`<h2>${icon('plug')} 接入配置</h2>
      <div class="acControls"><label>调用平台<select id="acClient">${opts(clients)}</select></label>
        <label>实际发请求的位置<select id="acCaller">${opts(callers)}</select></label></div>
      ${reason?`<div class="acNote acWarn">${esc(reason)}</div>`:`<div class="acOrigin">${icon('server')}<b>${esc(base)}</b></div>
        <small>${esc(hint)} 此处只核对配置，不发起网络探测。</small>`}`;
    el('Client').value=client;el('Caller').value=caller;
    el('KitPanel').innerHTML=`<h2>${icon('file')} 配置与示例</h2><div id="acKit"></div>`;
    if(reason){el('Kit').innerHTML=`<div class="acEmpty">${esc(reason)}<p>可以继续查阅授权和表单版本。</p></div>`;return;}
    const result=build(base);
    files=result.files;
    el('Guide').insertAdjacentHTML('beforeend',`<ol class="acPlan"><li>用应用专用令牌配置 Bearer 认证。令牌由调用方从密钥管理器注入，交付文件中不含令牌。</li>
      <li>${esc(result.plan)}</li><li>替换示例请求号和业务内容。新单前核对清单、额度和授权。结果不明时用原号查回执，勿自动重投。</li></ol>
      ${a.platform==='paperclip'?'<small>如使用独立 Paperclip 工单桥接，请沿用桥接凭据。本页仅适用于应用 API。</small>':''}`);
    el('KitPanel').insertAdjacentHTML('afterbegin',`<div class="acMeta">${description()}</div>`);
    el('KitPanel').insertAdjacentHTML('beforeend',`<p class="acNote">示例不执行任务。配置文件包含绑定地址和业务字段，交付给对应应用的负责人。下载的 OpenAPI 只限定示例格式，实际授权以应用接入为准。</p>`);
    if(current().mode!=='text')el('KitPanel').insertAdjacentHTML('beforeend',fieldsTable(current()));
    code();
  }
  const summary=f=>f.type==='choice'?f.options.join(' / '):f.type==='integer'?f.min+' 至 '+f.max:f.type==='text'?'最多 '+f.maxLength+' 字符':'true / false';
  function fieldsTable(def){
    return `<div class="acList">${(def.fields||[]).map(f=>`<div class="acBar"><span><b>${esc(f.label)}</b>　<code>${esc(f.id)}</code></span>
      <small>${f.required?'必填':'选填'} · ${types[f.type]} · ${esc(summary(f))}</small></div>`).join('')}</div>`;
  }
  const field=(id='',label='',type='text',limits={maxLength:1500})=>({id,label,type,required:true,...limits});
  const templates={
    weekly:{name:'销售周报',instruction:'根据本周资料整理业绩、风险与下一步行动，标出资料中缺失的指标。',
      fields:[field('week','统计周期','text',{maxLength:80}),field('notes','业务进展'),field('format','交付形式','choice',{options:['管理摘要','详细报告']})]},
    contract:{name:'合同审阅',instruction:'按风险类别提取需要复核的条款并引用原句，提交人工审核。不得代表任何一方确认或签约。',
      fields:[field('body','合同条款','text',{maxLength:6000}),field('side','审核立场','choice',{options:['采购方','供应方']})]},
    research:{name:'市场调研',instruction:'围绕指定产品整理所给材料，区分可核实事实和假设，按指定数量列出结论。',
      fields:[field('product','产品名称','text',{maxLength:120}),field('source','调研材料'),field('count','结论数量','integer',{min:1,max:10})]}
  };
  function drawForm(){
    const d=draft,on=d.mode!=='text';
    el('Area').innerHTML=`<form id="acEdit" class="panel">
      <div class="acBar"><h2>${icon('controls')} 输入规则</h2>
        <div class="acActions">${button('restore','放弃草稿')}${button('review','核对并发布','primary',live()?'':'disabled')}</div></div>
      <div class="acControls"><label>允许的请求方式<select id="acMode">${opts(modes)}</select></label>
        <label>常用模板<select id="acTemplate"><option value="">选用模板替换当前草稿</option>${Object.entries(templates).map(([k,v])=>option(k,v.name)).join('')}</select></label></div>
      ${on?`<label>固定任务说明<textarea id="acInstruction" rows="3" maxlength="2000" required placeholder="说明执行目的和预期结果，请勿填写凭据">\n${esc(d.instruction)}</textarea></label>
      <div class="acBar"><h3>业务字段 · ${d.fields.length} / 12</h3>${button('add','添加字段','',d.fields.length>=12?'disabled':'')}</div>
      <div class="acFields">${d.fields.map((f,i)=>`<fieldset data-row="${i}"><legend>字段 ${i+1}</legend>
        <div class="acControls"><label>字段 ID<input name="id" required pattern="[A-Za-z][A-Za-z0-9_]{0,31}" maxlength="32" value="${esc(f.id)}" placeholder="subject"></label>
        <label>显示名称<input name="label" required maxlength="48" value="${esc(f.label)}" placeholder="主题"></label>
        <label>类型<select name="type">${Object.entries(types).map(([k,n])=>option(k,n)).join('')}</select></label></div>
        <div class="acBar">${f.type==='text'?`<label>最大长度<input name="maxLength" type="number" min="1" max="8000" required value="${f.maxLength}"></label>`:
          f.type==='integer'?`<div class="acControls">${['min','max'].map(k=>`<label>${k==='min'?'最小值':'最大值'}<input type="number" name="${k}" required min="-1000000000" max="1000000000" value="${f[k]}"></label>`).join('')}</div>`:
          f.type==='choice'?`<label>选项，每行一项<textarea name="options" rows="2" required maxlength="800">\n${esc(f.options.join('\n'))}</textarea></label>`:'布尔值'}
          <div class="acActions"><label class="acCheck"><input type="checkbox" name="required" ${f.required?'checked':''}>必填</label>
            ${button('remove','移除','','data-rowid="'+i+'" '+(d.fields.length===1?'disabled':''))}</div></div>
        </fieldset>`).join('')}</div>`:'<p class="acNote">仅文本使用原有 prompt。发布后，之前版本的表单不能再提交新单。</p>'}
      </form>
      <section id="acPreview" class="panel">
        ${description()}<h3>发布前核对</h3><p>${d.mode==='required'?'现有纯文本调用将停止接单。请先更新调用方。':on?'保留原文本调用，同时接收结构化字段。':'保留纯文本提交。'}</p>
        <p>字段名称、规则和选项会出现在绑定清单和导出的接口文件中。固定说明随任务交给执行机，审批人可见。请勿填写密钥或个人机密。</p>
        <p>至少一个字段必填。字段 ID 以英文字母开头，可包含数字和下划线。选项不能重复，每项最多 48 个字符。组合后正文上限为 16,000 个 UTF-16 码元。</p>
        <div class="acNote">表单约束输入格式。工具与设备权限仍由应用授权和执行机控制。外部输入需要审批或额外核实。</div>
        <small id="acDirty">${dirty?'草稿未发布，离开页面会丢失。':'正在查看当前版本。'}</small></section>`;
    el('Mode').value=d.mode;
    el('Edit').querySelectorAll('[data-row]').forEach(row=>row.elements.namedItem('type').value=d.fields[row.dataset.row].type);
    el('Edit').onsubmit=e=>{e.preventDefault();review();};
  }
  function collect(){
    if(!el('Edit')||draft.mode==='text')return;
    draft.instruction=el('Instruction').value;
    draft.fields=[...el('Edit').querySelectorAll('[data-row]')].map(row=>{
      const e=k=>row.elements.namedItem(k);
      const type=e('type').value;
      const f={id:e('id').value,label:e('label').value,type,required:e('required').checked};
      if(type==='text')f.maxLength=e('maxLength')?.value??1500;
      if(type==='integer'){f.min=e('min')?.value??0;f.max=e('max')?.value??100;}
      if(type==='choice')f.options=(e('options')?.value??'').split('\n');
      return f;
    });
  }
  function review(){
    if(!live())return expire();
    if(!el('Edit').reportValidity())return;
    collect();
    const definition=structuredClone(draft);
    if(definition.fields){
      const names=new Set();
      for(const f of definition.fields){
        f.label=f.label.trim();
        if(!f.label||names.has(f.id.toLowerCase()))return warn('显示名称不能为空，字段 ID 不可重名。');
        names.add(f.id.toLowerCase());
        if(f.type==='integer'){
          f.min=Number(f.min);f.max=Number(f.max);
          if(f.min>f.max)return warn('最小值不能大于最大值。');
        }
        if(f.type==='text')f.maxLength=Number(f.maxLength);
        if(f.type==='choice'){
          f.options=f.options.map(v=>v.trim()).filter(Boolean);
          if(!f.options.length||f.options.length>16||f.options.some(v=>v.length>48)||new Set(f.options).size!==f.options.length)return warn('每个下拉框需 1 到 16 项不重复的选项。');
        }
      }
      if(!definition.fields.some(f=>f.required))return warn('请至少设置一个必填字段。');
    }
    const body={...idHeader(),base:doc.base,tokenVersion:doc.tokenVersion,revision:doc.revision,settingsVersion:doc.settingsVersion,definition,confirmed:true};
    if(JSON.stringify(retry?.body)!==JSON.stringify(body))retry={body,key:crypto.randomUUID()};
    dialog.innerHTML=`<h2 id="acTitle">发布接口规则 · v${doc.base+1}</h2><p>${esc(a.name)} · ${esc(appId)} / ${esc(capId)} · ${esc(appLabels(a).slice(0,2).join(' · '))}</p>
      <b>${modes[current().mode]} → ${modes[definition.mode]}</b>
      ${definition.instruction?`<p class="acWrap">${esc(definition.instruction)}</p>${fieldsTable(definition)}`:''}
      <p class="acNote acWarn">此操作会立即改变后续新单的输入规则。${definition.mode==='required'?'仅表单模式会拒绝文本新单。':''}旧任务继续按原内容处理。请通知调用方更新接口文件并重读绑定清单。</p>
      <p role="alert" id="acError"></p><div class="acActions">${button('close','返回编辑')}${button('publish','确认发布','primary')}</div>`;
    dialog.showModal();
  }
  function draw(){
    if(!here()||invalid||!doc)return;
    files={};
    el('Menu').hidden=false;
    el('Menu').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.ac===tab)));
    el('Stamp').textContent='授权 v'+doc.revision+' · '+modes[current().mode]+(doc.base?' v'+doc.base:'')+(stale()?' · 需复核':'')+(dirty?' · 有未发布草稿':'');
    if(tab==='handoff'){
      el('Area').innerHTML='<div class="panel" id="acGuide"></div><div class="panel" id="acKitPanel"></div>';
      kit();
    }else if(tab==='form')drawForm();
    else{
      el('Area').innerHTML=`<div class="panel" id="acVersions"><h2>${icon('clock')} 最近 20 次发布</h2>
        <p>恢复历史内容会创建一份草稿，需复核当前授权后另发新版本。原审批和执行记录不变。</p>
        ${doc.versions.map((v,i)=>`<details><summary>v${v.version} · ${modes[v.definition.mode]} · ${esc(date(v.createdAt))} · ${esc(v.actor)} · 授权 v${v.revision}</summary>
          <p class="acWrap">${esc(v.definition.instruction||'仅接受文本')}</p>${fieldsTable(v.definition)}
          ${button('reuse','复制到草稿','',`data-version="${i}"`)}</details>`).join('')||'<p>尚未发布业务表单。</p>'}</div>`;
    }
  }
  function dirtyForm(){
    dirty=true;
    if(el('Dirty'))el('Dirty').textContent='草稿未发布，离开页面会丢失。';
  }
  function leave(){
    return !dirty||window.confirm('切换将丢弃当前表单草稿，是否继续？');
  }
  root.oninput=e=>{if(e.target.closest('#acEdit'))dirtyForm();};
  root.onchange=e=>{
    const {id,value,name}=e.target;
    if(id==='acApp'||id==='acCap'){
      if(busy||!leave()){el('Cap').value=capId;el('App').value=appId;return;}
      location.hash=id==='acApp'?link(value):link(appId,value);
    }else if(id==='acClient'||id==='acCaller'){
      client=el('Client').value;caller=el('Caller').value;section=id==='acClient'?'config':'body';kit();
    }else if(id==='acMode'){
      collect();
      if(value==='text'){
        if(draft.fields&&!window.confirm('切回文本会清空草稿中的字段和任务说明，是否继续？')){el('Mode').value=draft.mode;return;}
        draft={mode:'text'};
      }else if(draft.mode==='text')draft={mode:value,instruction:'',fields:[field()]};
      else draft.mode=value;
      dirtyForm();draw();
    }else if(id==='acTemplate'&&Object.hasOwn(templates,value)){
      if(draft.fields&&!window.confirm('用模板替换当前草稿中的字段和说明？')){e.target.value='';return;}
      const {fields,instruction}=templates[value];
      draft={mode:draft.mode==='text'?'optional':draft.mode,fields:structuredClone(fields),instruction};
      dirtyForm();draw();
    }else if(name==='type'){collect();dirtyForm();draw();}
  };
  async function perform(b){
    const k=b.dataset.ac;
    if(k==='reload')return reset();
    if(k==='close')return dialog.close();
    if(!fresh())return expire();
    warn('');
    if(['handoff','form','history'].includes(k)){collect();tab=k;return draw();}
    if(k==='part'){section=b.dataset.part;return code();}
    if(k==='copy'||k==='download'){
      if(!live()||stale()||applicationEntry(caller).problem||!files[section])return expire();
      if(!origin||apiOrigin()!==origin||binding(app())!==initial)return expire();
      const {content,ext}=files[section];
      if(k==='copy'){
        await navigator.clipboard.writeText(content);
        return warn('已复制，示例不含应用令牌。');
      }
      const url=URL.createObjectURL(new Blob([content+'\n'],{type:ext==='json'?'application/json':'text/plain;charset=utf-8'}));
      const anchor=document.createElement('a');
      anchor.href=url;anchor.download=['ClawPool',appId,capId,'v'+doc.base,client,section].join('-')+'.'+ext;
      root.append(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);return;
    }
    if(k==='review')return review();
    if(k==='publish'){
      if(!dialog.open||!live()||!retry)return expire();
      busy=true;
      dialog.querySelectorAll('button').forEach(b=>b.disabled=true);
      try{
        const r=await request('app-forms/publish',retry.body,retry.key);
        if(!here())return;
        if(r.appId!==appId||r.capability!==capId||r.version!==doc.base+1)throw Error('版本回执不匹配，请刷新核查');
        dirty=false;dialog.close();
        await refresh();
        if(here()){toast('已发布 v'+r.version+'，请更新调用方配置。');reset();}
      }finally{
        busy=false;dialog.querySelectorAll('button').forEach(b=>b.disabled=false);
      }
      return;
    }
    if(k==='reuse'||k==='restore'){
      if(!leave())return;
      draft=structuredClone(k==='reuse'?doc.versions[b.dataset.version].definition:current());
      tab='form';dirty=k==='reuse';draw();return;
    }
    if(k==='add'||k==='remove'){
      collect();
      if(k==='add'&&draft.fields.length<12)draft.fields.push(field());
      if(k==='remove'&&draft.fields.length>1)draft.fields.splice(Number(b.dataset.rowid),1);
      dirtyForm();draw();
    }
  }
  root.onclick=e=>{
    const b=e.target.closest('[data-ac]');
    if(!b||!here()||busy)return;
    perform(b).catch(err=>{
      if(here()&&dialog.open)el('Error').textContent=err.message;
      else warn(err.message||'操作失败，请核对版本和浏览器权限。');
    });
  };
  dialog.oncancel=e=>{if(busy)e.preventDefault();};
  read().catch(e=>{
    if(!here())return;
    warn(e.message);
    el('Area').innerHTML=`<div class="panel">${button('reload','重新读取')}</div>`;
  });
}
