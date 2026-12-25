'use strict';

function renderMarketplace(force=false){
  if(page!=='marketplace'||!canOpen(page))return;
  if($('#mpHome')?.here?.())return $('#mpHome').tick(force);
  const host=$('#content'),hash=location.hash,owner=pool.user.id,token=activeToken,admin=isAdmin();
  const route=hash.split('/')[1]||'',tab=route==='history'||admin&&route==='approval'?route:'',runId=tab?'':route;
  const starter=[
    ['合同审核','法务','上传合同，梳理风险条款和修改建议。','标出合同条款位置、风险和修改建议，列出需专业人员复核的内容。','审核重点','required'],
    ['市场调研','市场','填写产品名称，整理市场机会与竞品差异。','分析目标客户、竞品、需求和风险，区分已知事实与待验证假设。','产品名称','optional'],
    ['财务分析','财务','上传 Excel，核对关键指标与异常波动。','核对表格口径和单位，说明主要指标、变化和需人工复核的异常。如无法读取文件请明确指出。','分析期间','required'],
    ['简历筛选','人事','对照岗位要求，汇总相关经验和待核实信息。','仅按岗位相关的经验证据列出匹配度、差距和待核实信息，排除与岗位无关的个人属性，留给招聘人员复核。','岗位要求','required'],
    ['内容创作','市场','输入主题，生成适合不同渠道的文案。','按目标渠道调整文风和长度，提供标题、正文和行动建议。','创作主题','optional'],
    ['数据采集','数据','描述采集需求，整理为可核对的结构化数据。','仅使用授权资料，返回字段、数据表、来源和缺失项，无法核实时不要猜测。','采集需求','optional'],
    ['会议纪要','办公','从会议材料中提取决议、负责人和截止日期。','归纳议题和结论，列出行动项、负责人、截止日期与未决问题。','会议主题','required'],
    ['周报生成','办公','汇总本周工作记录，整理进展与下周计划。','仅根据提交的工作记录整理本周进展、阻碍与下周计划，保留可量化的交付结果。','本周工作记录','optional']
  ];
  const types={text:'短文本',long:'多行文本',select:'下拉选择',number:'数字',date:'日期'};
  const attachments={off:'不收附件',optional:'可选附件',required:'必传附件'};
  const status={draft:'草稿',offline:'已下架',live:'已上架',active:'处理中',approval:'待审批',stopped:'已停止',failed:'失败',
    done:'已完成',job:'已派单',pending:'等待前序',timer:'等待定时',skipped:'已跳过',detached:'已发出，单独核查'};
  const kinds={agent:'智能体',role:'岗位',workflow:'工作流'};
  const icons={法务:'file',办公:'jobs',市场:'usage',财务:'usage',人事:'people',数据:'flow',研发:'controls',其他:'plug'};
  const when=at=>new Date(at).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
  const empty=s=>`<p class="mpEmpty">${esc(s)}</p>`;
  const flex=s=>`<div class="mpFlex">${s}</div>`;
  const badge=k=>`<small class="mpState mp-${k}">${status[k]}</small>`;
  const btn=(op,label,id='',primary=false,disabled=false)=>`<button type="button" data-mp="${op}" data-key="${esc(id)}"
    ${primary?'class="primary"':''} ${disabled?'disabled':''}>${label}</button>`;
  const choices=(obj,val)=>Object.entries(obj).map(([k,v])=>`<option value="${esc(k)}" ${k===val?'selected':''}>${esc(v)}</option>`).join('');
  const tabs={catalog:'发现应用',stars:'我的收藏',history:'运行记录',...(admin?{approval:'待我审批',manage:'发布管理'}:{})};
  views.delete(host);
  host.innerHTML=`<div id="mpHome">
    <div class="mpBar" id="mpTop"><div class="mpFlex" id="mpTabs"></div><div class="mpFlex">${btn('refresh','刷新')}${admin?btn('new',icon('add')+'新建应用','',true):''}</div></div>
    <div id="mpAlert" role="status">正在加载应用市场…</div><div id="mpBody"></div></div>`;
  const root=$('#mpHome'),box=$('#mpBody'),notice=$('#mpAlert');
  const here=root.here=()=>root.isConnected&&page==='marketplace'&&hash===location.hash&&pool?.user.id===owner&&
    canOpen(page)&&activeToken===token&&token===sessionStorage.getItem(tokenKey);
  let view=runId?'detail':tab||'catalog',data,detail,form,options,record,draft,preview,historyPage=1;
  let last=0,busy=false,query='',category='',pendingKey='',lastWrite='';
  const read=async(op,d={})=>{
    const result=await request('marketplace/'+op,d);
    if(!here())throw Error('登录或页面已变化');
    return result;
  };
  async function write(op,d){
    const body=JSON.stringify([op,d]);
    if(body!==lastWrite){pendingKey=crypto.randomUUID();lastWrite=body;}
    const receipt=await request('marketplace/'+op,d,pendingKey);
    pendingKey='';lastWrite='';
    if(!here())throw Error('登录或页面已变化');
    return receipt;
  }
  async function action(fn,auto=false){
    if(!here()||busy)return;
    busy=true;
    if(!auto){notice.textContent='';root.setAttribute('aria-busy','true');}
    try{await fn();last=Date.now();}
    catch(e){if(here()){notice.textContent=e.message;notice.scrollIntoView({block:'nearest'});}}
    finally{busy=false;root.removeAttribute('aria-busy');}
  }
  function top(simple=false){
    $('#mpTop').hidden=simple;
    $('#mpTabs').innerHTML=Object.entries(tabs).map(([k,v])=>`<button data-mp="tab" data-key="${k}" aria-pressed="${view===k}">${v}${k==='approval'&&data?.approvals?' · '+data.approvals:''}</button>`).join('');
  }
  function heading(title,back='catalog'){
    top(true);
    return `<div class="mpBar"><h2>${esc(title)}</h2>${btn('back','返回'+tabs[back],back)}</div>`;
  }
  function runs(items){
    return items.map(x=>`<a class="mpRow" href="#marketplace/${x.id}"><div><strong>${esc(x.name)}</strong><small>v${x.version} · ${esc(x.owner)} · ${when(x.created)}</small></div>
      ${flex(badge(x.status)+icon('next'))}</a>`).join('')||empty(view==='approval'?'暂时没有待审批的应用。':'还没有运行记录。');
  }
  function cards(){
    const items=data.items.filter(x=>(view!=='stars'||x.star)&&(!category||category===x.category)&&
      (x.name+' '+x.description).toLowerCase().includes(query.trim().toLowerCase()));
    $('#mpGrid').innerHTML=items.map(x=>`<article class="mpCard">
      <div class="mpBar"><div class="mpFlex"><span class="mpMark" data-tone="${x.category}">${icon(icons[x.category])}</span>
        <div><small>${x.category} · ${kinds[x.kind]}</small><h3>${esc(x.name)}</h3></div></div>
        <button class="mpStar" data-mp="star" data-key="${x.id}" aria-pressed="${x.star}" aria-label="${x.star?'取消收藏':'收藏'}${esc(x.name)}">${x.star?'★':'☆'}</button></div>
      <p>${esc(x.description)}</p>
      ${x.reason||!x.ready?`<small>${esc(x.reason||'目标暂忙或离线，可排队')}</small>`:''}
      <div class="mpBar mpEnd"><small>v${x.version} · ${attachments[x.attachments]}</small>${btn('open','打开应用'+icon('next'),x.id,false,!!x.reason)}</div>
    </article>`).join('')||empty(data.items.length?'没有匹配的应用，请检查筛选条件和收藏。':admin?'还没有应用。点击「新建应用」选择业务模板和执行目标。':'暂无可见应用，请联系管理员发布或检查可见部门。');
  }
  function catalog(){
    const groups=[...new Set(data.items.map(x=>x.category))];
    if(!groups.includes(category))category='';
    box.innerHTML=`<div class="mpHero"><div><h2>${view==='stars'?'我的收藏':'企业应用'}</h2><p>填写表单或提交文件，在运行记录中查看进度与结果。</p></div>
      <div class="mpFlex"><input id="mpQuery" type="search" aria-label="搜索应用" placeholder="搜索名称或用途" value="${esc(query)}">
      <select id="mpGroup" aria-label="业务分类">${choices(Object.fromEntries([['','全部分类'],...groups.map(x=>[x,x])]),category)}</select></div></div>
      <div id="mpGrid"></div>${data.recent.length?`<section class="mpPanel"><div class="mpBar"><h3>最近运行</h3>${btn('tab','查看全部','history')}</div>${runs(data.recent)}</section>`:''}`;
    cards();
  }
  function management(){
    box.innerHTML=`<section class="mpPanel"><h2>应用管理</h2><p>保存草稿不影响在架版本。下架会停止未执行的步骤，已发出的任务需单独核查。</p>
      ${data.managed.map(x=>`<div class="mpRow"><div><strong>${esc(x.name)}</strong><small>${esc(x.owner)} · v${x.current} · 已运行 ${x.uses} 次 · ${when(x.updated)}${x.draft?' · 有草稿':''}</small></div>
        ${flex(badge(x.status)+btn('edit','编辑',x.id)+btn('clone','复制',x.id)+(x.current?btn('versions','版本',x.id):'')+(x.status==='live'?btn('withdraw','下架',x.id):''))}</div>`).join('')||empty('点击「新建应用」，可从八种常用模板开始。')}</section>`;
  }
  async function load(){
    if(view==='detail'){
      detail=await read('detail',{id:runId});
      return progress();
    }
    data=await read('list');
    top();
    if(view==='history'||view==='approval'){
      const res=await read('history',{page:historyPage,approval:view==='approval'});
      box.innerHTML=`<section class="mpPanel"><div class="mpBar"><h2>${tabs[view]} · ${res.total}</h2>
        ${flex(btn('prev','上一页','',false,historyPage<=1)+btn('next','下一页','',false,res.total<=20*historyPage))}</div>${runs(res.items)}</section>`;
    }else if(view==='manage')management();
    else catalog();
  }
  function progress(){
    const r=detail;
    box.innerHTML=heading(r.name,r.mine?'history':'approval')+`<section class="mpPanel">
      <div class="mpBar">${flex(badge(r.status)+`<span>${esc(r.owner)} · v${r.version} · ${when(r.created)}</span>`)}
        ${flex(btn('refresh','刷新进度')+(r.mine&&['active','approval'].includes(r.status)?btn('stop','停止后续步骤'):''))}</div>
      ${r.files.length?`<p>材料 · ${r.files.map(esc).join('、')}</p>`:''}
      ${r.note?`<p>${esc(r.note)}</p>`:''}
      ${r.steps.map(s=>`<div class="mpStage"><div class="mpBar"><strong>${esc(s.name)}</strong>${flex(badge(s.status)+
        (s.job?`<button data-action="job" data-id="${s.job}">原任务</button>`:''))}</div>
        ${s.approver?`<small>审批人 · ${esc(s.approver)}</small>`:''}${s.due&&['timer','pending'].includes(s.status)?`<p>等待至 ${when(s.due)}</p>`:''}
        ${s.review!==undefined?`<pre>${esc(s.review)}</pre>${flex(btn('agree','批准',s.id,true)+btn('reject','驳回',s.id))}`:''}</div>`).join('')}
      ${r.results.length?`<h3>运行结果</h3>${r.results.map(value=>`<pre>${esc(value)}</pre>`).join('')}`:''}
      <small>运行编号 · ${r.id}</small></section>`;
  }
  function entry(){
    const c=form.form;
    const control=(f,i)=>{
      const a=`id="mpA${i}" ${f.required?'required':''}`;
      if(f.type==='select')return `<select ${a}>${option('','请选择')}${f.options.map(v=>option(v,v)).join('')}</select>`;
      if(f.type==='long')return `<textarea ${a} rows="4" maxlength="6000"></textarea>`;
      return `<input ${a} type="${f.type}" step="any" maxlength="400">`;
    };
    box.innerHTML=heading(c.name,backTo)+`<form id="mpEntry" class="mpPanel mpForm">
      <div class="mpFlex"><span class="mpMark" data-tone="${c.category}">${icon(icons[c.category])}</span>
        <div><strong>${c.category} · v${form.version}</strong><p>${esc(c.description)}</p></div></div>
      <div class="mpPath"><strong>处理流程</strong><p>${form.steps.map(esc).join(' → ')}</p>
        <small>按你的账号权限派单。${form.ready?'':'当前目标未就绪，提交后可能排队。'}${form.approval?'审批人可查看待审批内容。':''}</small></div>
      ${c.fields.map((f,i)=>`<label>${esc(f.label)}${f.required?' *':'（选填）'}${control(f,i)}</label>`).join('')}
      ${c.attachments==='off'?'':`<label>${attachments[c.attachments]}<input id="mpFile" type="file"></label>
        <small>新文件将保存在个人文件根目录。已有同名文件请改名或直接勾选。共限 6 份、5 MiB，具体格式需目标智能体支持。</small>
        ${form.items.length?`<details><summary>从最近的个人文件选择</summary>${form.items.map(x=>`<label class="mpCheck"><input type="checkbox" name="mpDoc" value="${x.id}">${esc(x.name)} · ${x.id.slice(-6)}</label>`).join('')}</details>`:''}`}
      <label class="mpCheck"><input id="mpConsent" type="checkbox" required>确认将以上内容交给应用处理，不含密钥或密码。</label>
      <div>${btn('launch','提交运行','',true)}</div></form>`;
  }
  async function launch(){
    if(!$('#mpEntry').reportValidity())return;
    const file=$('#mpFile')?.files[0],files=[...root.querySelectorAll('[name=mpDoc]:checked')].map(x=>x.value);
    if(form.form.attachments==='required'&&!file&&!files.length)throw Error('请选择或上传附件');
    if(file&&(!file.size||file.size>5242880))throw Error('请选择不超过 5 MiB 的非空文件');
    const answers=form.form.fields.map((_,i)=>$('#mpA'+i).value);
    const upload=file?{name:file.name,data:await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=()=>reject(Error('文件读取失败'));
      reader.readAsDataURL(file);
    })}:null;
    const {id,revision,version}=form;
    if(!here())return;
    const r=await write('launch',{id,revision,version,files,answers,upload,confirmed:true});
    location.hash='marketplace/'+r.id;
  }
  function preset(idx){
    const [name,category,description,instructions,label,attachments]=starter[idx]||['','其他','','','需求','optional'];
    const field=(label,type,required=true,options=[])=>({label,type,required,options});
    const fields=[field(label,[1,4,6].includes(idx)?'text':'long',attachments!=='required')];
    if(idx===1)fields.push(field('目标市场','text',false),field('希望重点了解什么','long',false));
    if(idx===4)fields.push(field('目标渠道','select',true,['公众号','社交短文','产品介绍','多平台']));
    if(idx===7)fields.push(field('周末日期','date',false));
    return {name,category,description,instructions,target:'',fields,attachments,departments:[]};
  }
  const fieldRows=()=>draft.fields.map((f,i)=>`<div class="mpField">
    <div class="mpPair"><label>字段 ${i+1}<input class="mpLabel" value="${esc(f.label)}" maxlength="32" required></label>
    <label>类型<select class="mpType">${choices(types,f.type)}</select></label></div>
    <label ${f.type==='select'?'':'hidden'}>选项，每行一项<textarea class="mpOpts" rows="3">\n${esc(f.options.join('\n'))}</textarea></label>
    <div class="mpBar"><label class="mpCheck"><input class="mpRequired" type="checkbox" ${f.required?'checked':''}>必填</label>
      ${flex(btn('up','上移',i,false,!i)+btn('down','下移',i,false,i===draft.fields.length-1)+btn('remove','删除',i))}</div></div>`).join('');
  function edit(){
    const targets={'':'请选择应用的执行目标',...Object.fromEntries(options.targets.map(x=>[x.value,x.label]))};
    if(draft.target&&!Object.hasOwn(targets,draft.target))targets[draft.target]='原目标已失效，请更换';
    box.innerHTML=heading(record.id?'编辑应用':'新建应用','manage')+`<form class="mpPanel mpForm" id="mpEditor">
      ${record.id?'':`<label>选择业务模板<select id="mpPreset">${option('','自定义应用')+starter.map(([name],i)=>option(i,name)).join('')}</select></label>`}
      <div class="mpPair"><label>应用名称<input id="mpName" maxlength="40" required value="${esc(draft.name)}"></label>
        <label>分类<select id="mpCategory">${choices(Object.fromEntries(options.categories.map(v=>[v,v])),draft.category)}</select></label></div>
      <label>应用简介<textarea id="mpDescription" rows="2" required maxlength="180">\n${esc(draft.description)}</textarea></label>
      <label>执行目标<select id="mpTarget" required>${choices(targets,draft.target)}</select></label>
      <small>同名智能体可按设备固定。流程在发布时保存快照。支持智能体、文本处理、条件、审批、并行、汇合、定时与通知画布节点。指令会进入原任务，请勿填写凭据。</small>
      <label>应用指令<textarea id="mpInstructions" rows="3" maxlength="2400" required>\n${esc(draft.instructions)}</textarea></label>
      <label>附件设置<select id="mpAttachments">${choices(attachments,draft.attachments)}</select></label>
      <div><strong>可见部门</strong><p>不勾选表示全部部门可见。员工仍需具备相应派单权限。</p>
        <div class="mpFlex">${[...new Set([...options.departments,...draft.departments])].map(v=>`<label class="mpCheck"><input type="checkbox" name="mpDept" value="${esc(v)}" ${draft.departments.includes(v)?'checked':''}>${esc(v)}${options.departments.includes(v)?'':'（已失效）'}</label>`).join('')}</div></div>
      <div class="mpBar"><h3>员工表单</h3>${btn('add',icon('add')+'添加字段')}</div><div id="mpFields">${fieldRows()}</div>
      ${flex(btn('draft','保存草稿')+btn('preview','预览发布','',true))}</form>`;
  }
  function collect(){
    draft.fields=[...root.querySelectorAll('.mpField')].map(row=>{
      const el=c=>row.querySelector(c),type=el('.mpType').value;
      return {type,label:el('.mpLabel').value.trim(),required:el('.mpRequired').checked,
        options:type==='select'?el('.mpOpts').value.split('\n').map(x=>x.trim()).filter(Boolean):[]};
    });
    for(const name of ['Name','Category','Description','Instructions','Target','Attachments'])draft[name[0].toLowerCase()+name.slice(1)]=$('#mp'+name).value.trim();
    draft.departments=[...root.querySelectorAll('[name=mpDept]:checked')].map(el=>el.value);
  }
  function review(){
    box.innerHTML=heading('发布前核对','manage')+`<section class="mpPanel mpForm"><h2>${esc(draft.name)}</h2><p>${esc(draft.description)}</p>
      <strong>可见范围 · ${draft.departments.map(esc).join('、')||'全部部门'}</strong>
      <p>${attachments[draft.attachments]} · ${draft.fields.map(f=>esc(f.label)+(f.required?' *':'')).join(' / ')}</p>
      <div class="mpPath"><strong>执行步骤</strong>${preview.steps.map(x=>`<p>${esc(x)}</p>`).join('')}</div>
      ${preview.ready?'':'<p>部分目标尚未就绪，提交后可能排队。</p>'}
      <pre>${esc(draft.instructions)}</pre><small>发布后将替换在架版本并清空草稿。进行中的申请沿用原版本，超出新可见范围的申请会停止。</small>
      ${flex(btn('revise','继续编辑')+btn('publish','确认发布','',true))}</section>`;
  }
  async function versions(id,v){
    const info=await read('manage',{id,...(v?{version:Number(v)}:{})});
    record={id,revision:info.app.revision};
    if(!v)return versions(id,info.app.current);
    const c=info.config;
    view='versions';
    box.innerHTML=heading('版本记录','manage')+`<section class="mpPanel mpForm">
      <label>选择历史版本<select id="mpVersion">${choices(Object.fromEntries(info.versions.map(x=>['v'+x.version,'v'+x.version+' · '+x.name+' · '+when(x.created)])),'v'+v)}</select></label>
      <h3>${esc(c.name)} · ${esc(c.category)}</h3><p>${esc(c.description)}</p>
      <p>${esc(c.target)} · ${c.departments.map(esc).join('、')||'全部部门'}</p>
      <p>${attachments[c.attachments]} · ${c.fields.map(f=>esc(f.label)).join(' / ')}</p>
      <pre>${esc(c.instructions)}</pre><div>${btn('restore','将此快照发布为新版本',v,true)}</div></section>`;
  }
  let backTo='catalog';
  async function go(next){
    if(runId){location.hash='marketplace/'+next;return;}
    if(next!==view){query='';category='';historyPage=1;}
    view=next;await load();
  }
  async function dispatch(op,key){
    switch(op){
      case 'refresh':return load();
      case 'tab':case 'back':return go(key);
      case 'prev':case 'next':historyPage+=op==='next'?1:-1;return load();
      case 'star':{
        const item=data.items.find(x=>x.id===key);
        await write('star',{id:key,star:!item.star});
        item.star=!item.star;cards();return;
      }
      case 'open':form=await read('form',{id:key});backTo=view;view='open';entry();break;
      case 'launch':return launch();
      case 'stop':
        if(!confirm('停止后续步骤并取消排队任务？已发出的任务可能继续执行。'))return;
        await write('stop',{id:runId,revision:detail.revision});return load();
      case 'agree':case 'reject':
        if(!confirm(op==='agree'?'确认通过该步骤？':'驳回并停止后续步骤？'))return;
        await write('decide',{id:runId,revision:detail.revision,step:key,accept:op==='agree'});
        return detail.mine?load():go('approval');
      case 'edit':case 'new':case 'clone':{
        options=await read('editor');
        const info=key?await read('manage',{id:key}):null;
        record=op==='edit'?{id:key,revision:info.app.revision}:{id:'',revision:0};
        draft=info?.config||preset(-1);
        if(op==='clone')draft.name+=' 副本';
        view='editor';edit();break;
      }
      case 'add':case 'remove':case 'up':case 'down':{
        collect();
        const fs=draft.fields,i=Number(key),j=i+(op==='up'?-1:1);
        if(op==='add'){
          if(fs.length>=10)throw Error('表单最多设置 10 个字段');
          fs.push({label:'',type:'text',required:true,options:[]});
        }else if(op==='remove')fs.splice(i,1);
        else [fs[i],fs[j]]=[fs[j],fs[i]];
        $('#mpFields').innerHTML=fieldRows();return;
      }
      case 'preview':case 'draft':
        if(!$('#mpEditor').reportValidity())return;
        collect();
        if(op==='draft'){await write('draft',{...record,config:draft});return go('manage');}
        preview=await read('preview',{...record,config:draft});view='review';review();break;
      case 'revise':view='editor';edit();break;
      case 'publish':
        await write('publish',{...record,config:draft,confirmation:preview.confirmation});return go('manage');
      case 'versions':await versions(key);break;
      case 'restore':
        if(!confirm('核对历史配置后发布为新版本？当前草稿会被清空。'))return;
        await write('restore',{...record,version:Number(key),confirmed:true});return go('manage');
      case 'withdraw':
        if(!confirm('下架应用并停止所有用户未完成的申请？已发出的任务需单独核查。'))return;
        await write('withdraw',{id:key,revision:data.managed.find(x=>x.id===key).revision});return load();
    }
    root.scrollIntoView({block:'start'});
  }
  root.addEventListener('submit',e=>e.preventDefault());
  root.addEventListener('click',e=>{
    const el=e.target.closest('[data-mp]');
    if(el)action(()=>dispatch(el.dataset.mp,el.dataset.key));
  });
  root.addEventListener('input',e=>{if(e.target.id==='mpQuery'){query=e.target.value;cards();}});
  root.addEventListener('change',({target:el})=>{
    if(el.id==='mpGroup'){category=el.value;cards();}
    if(el.classList.contains('mpType'))el.closest('.mpField').querySelector('.mpOpts').parentElement.hidden=el.value!=='select';
    if(el.id==='mpPreset'&&!busy){
      if($('#mpName').value&&!confirm('使用模板替换当前表单？')){el.value='';return;}
      const value=el.value;
      draft=preset(value===''?-1:Number(value));edit();$('#mpPreset').value=value;
    }
    if(el.id==='mpVersion')action(()=>versions(record.id,el.value.slice(1)));
  });
  root.tick=refresh=>{
    if(!['catalog','stars','history','approval','manage','detail'].includes(view))return;
    if(!refresh&&(Date.now()-last<12000||root.querySelector('input:focus,select:focus,button:focus')||view==='detail'&&!['active','approval'].includes(detail?.status)))return;
    return action(load,true);
  };
  action(load);
}
