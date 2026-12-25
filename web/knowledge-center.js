'use strict';
function renderKnowledgeCenter(){
  if(page!=='knowledge'||!canOpen('knowledge'))return;
  const owner=pool.user.id,token=activeToken,hash=location.hash;
  if($('#kcRoot')?.here?.())return;
  const host=$('#content');
  views.delete(host);
  host.innerHTML=`<div id="kcRoot"><aside class="panel"><header><h3>知识空间</h3><button data-kc="create">新建</button></header>
    <select id="kcPicker" aria-label="切换知识库"></select><div id="kcBases">正在加载…</div><footer id="kcQuota"></footer><a href="#files">打开资料库 ↗</a></aside>
    <div id="kcBody"><div id="kcError" role="alert"></div><div id="kcMain"></div></div></div>`;
  const root=$('#kcRoot');
  const here=()=>root.isConnected&&hash===location.hash&&page==='knowledge'&&owner===pool?.user.id&&
    token===activeToken&&token===sessionStorage.getItem(tokenKey)&&canOpen('knowledge');
  root.here=here;
  const get=id=>root.querySelector('#kc'+id);
  const ready=()=>here()&&operationOnline();
  const btn=(op,label,id='',primary=false)=>`<button type="button" data-kc="${op}" data-id="${esc(id)}" class="${primary?'primary':''}">${esc(label)}</button>`;
  const time=ms=>new Date(ms).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  const kinds={private:'个人知识库',company:'企业公共库',department:'部门知识库',agent:'智能体专属库'};
  const requestKey=()=>Array.from(crypto.getRandomValues(new Uint32Array(4)),v=>v.toString(16).padStart(8,'0')).join('');
  let view,b,hidden=false,busy=false,query='',matches,seq=0,answerTimer;
  const source=r=>r.source?`<small>${esc(r.source)}</small>`:'';
  const ref=()=>({base:b.id,baseRevision:b.revision});
  const note=e=>{if(here())get('Error').textContent=e?.message||'';};
  async function read(op,body={},id){
    if(!ready())throw Error('请检查连接和当前登录账号');
    const data=await request(op.startsWith('drive/')?op:'library/'+op,body,id);
    if(!here())throw Error('页面或账号已切换');
    return data;
  }
  const nameInput=(s='')=>`<label>名称<input name="name" maxlength="120" value="${esc(s)}" required></label>`;
  function draw(){
    const {bases,usage:q,docs,page:n,more}=view;
    get('Bases').innerHTML=bases.map(x=>`<button data-kc="choose" data-id="${x.id}" aria-pressed="${b===x}">
      <b>${esc(x.title)}</b><small>${esc(x.department||kinds[x.kind])} · ${x.total} 份</small></button>`).join('')||'<p>还没有可用的知识库</p>';
    const picker=get('Picker');
    picker.innerHTML=bases.map(x=>option(x.id,x.title+' · '+(x.department||kinds[x.kind])+' · '+x.total+' 份')).join('')||option('','暂无知识库');
    if(b)picker.value=b.id;
    picker.onchange=()=>{if(!busy)load(picker.value).catch(note);};
    get('Quota').innerHTML=`<small>我的资料配额</small><progress value="${q.used}" max="${q.limit}"></progress>
      <small>${formatSize(q.used)} / ${formatSize(q.limit)}</small>`;
    if(!b){
      get('Main').innerHTML=`<section class="panel kcEmpty">${icon('file')}<h2>把资料变成可核对的答案</h2>
        <p>创建知识库后导入文档，先检索原文，再决定把哪些资料发给智能体。</p>${btn('create','新建知识库','',true)}</section>`;
      return;
    }
    get('Main').innerHTML=`<section class="panel kcHead">
      <header><div><small>${esc(kinds[b.kind])} ${esc(b.department)} · ${b.canManage?'管理':b.canEdit?'编辑':'只读'}${b.restricted?' · 限定接收人':''}</small>
        <h2>${esc(b.title)}</h2></div><div class="kcActions">${btn('refresh','刷新')}${b.canManage?btn('settings','访问设置'):''}${btn('history','问答记录')}</div></header>
      <form id="kcQuery"><input name="question" aria-label="检索问题" maxlength="600" placeholder="输一个问题，先查原文和出处" required value="${esc(query)}">
      <button type="submit" class="primary">检索</button></form>
      <small>本库检索在调度端完成。确认提问后才会发送资料片段。</small>
      <div id="kcHits"></div><div id="kcAnswer" aria-live="polite"></div></section>
      <section class="panel kcDocs"><header><h3>${hidden?'回收站':'文档 · '+b.total}</h3>
      <div class="kcActions">${b.canEdit?btn('bin',hidden?'返回文档':'回收站')+(hidden?'':btn('sync','同步文件夹')+btn('add','导入文档','',true)):''}</div></header>
      ${docs.map(r=>`<article><div><strong>${esc(r.title)}</strong>
        <small>第 ${r.number} 版 · ${formatSize(r.size)} · ${esc(r.owner)} · ${time(r.updated)}</small></div>
        <div class="kcActions">${btn('read','查看版本',r.id)}${b.canEdit?hidden?
          btn('restore','还原',r.id)+(b.canManage?btn('purge','彻底删除',r.id):''):btn('edit','编辑',r.id)+btn('trash','移入回收站',r.id):''}</div></article>`).join('')||
          `<p class="kcPlaceholder">${hidden?'回收站为空':b.canEdit?'导入文本、表格或 Office 文件，也可以从资料库复制。':'暂无可读文档'}</p>`}
      <div class="kcActions">${n>1?btn('prev','上一页'):''}${more?btn('next','下一页'):''}</div></section>`;
    get('Query').onsubmit=async e=>{
      e.preventDefault();if(busy)return;
      const current=++seq;
      query=new FormData(e.currentTarget).get('question').trim();matches=null;
      get('Hits').textContent='正在检索…';get('Answer').replaceChildren();note();
      try{
        const response=await read('search',{base:b.id,question:query});
        if(seq!==current)return;
        matches=response;hits();
      }catch(err){if(here()&&current===seq){get('Hits').replaceChildren();note(err);}}
    };
    get('Query').oninput=()=>{
      seq++;matches=null;get('Hits').replaceChildren();get('Answer').replaceChildren();
    };
  }
  async function load(id,n=1,bin=false){
    const current=++seq;
    const v=await read('view',{base:id||undefined,page:n,hidden:bin});
    if(current!==seq)return;
    if(n>1&&!v.docs.length)return load(id,n-1,bin);
    view=v;b=v.bases.find(x=>x.id===v.base);hidden=bin;matches=null;query='';note();draw();
  }
  const excerpts=rows=>rows.map((r,i)=>r.removed?`<p>[${r.index}] 原文已移除</p>`:`<details class="kcRef" ${i?'':'open'}>
    <summary>[${i+1}] ${esc(r.title)} · 第 ${r.number} 版</summary>
    <div>${esc(r.text)}</div>${source(r)}<small>原文区间 ${r.start} – ${r.end}</small></details>`).join('');
  function hits(){
    const rows=matches.results;
    get('Hits').innerHTML=rows.length?`<h3>可引用片段 · ${rows.length}</h3>${excerpts(rows)}
      <div class="kcActions"><select id="kcTarget"  aria-label="选择接收人">
      ${view.receivers.map(t=>option('a:'+t.key,t.label+(t.ready?'':' · 排队'))).join('')}
      ${view.templates.map(t=>option('f:'+t.id,'工作流 · '+t.name)).join('')}</select>
      ${view.receivers.length||view.templates.length?btn('ask','核对并提问','',true):'<p>暂无可用接收人，请核对设备与授权。</p>'}</div>`:
      '<p class="kcPlaceholder">没有找到账户可读的相关原文，请调整关键词。</p>';
  }
  function editorFor(heading,html,label,prepare){
    const key=requestKey();
    edit(heading,'<div class="kcEditor">'+html+'</div>',label,async f=>{
      if(!ready()||busy)throw Error('请等当前操作完成并核对连接');
      busy=true;
      try{
        const action=await prepare(f);
        if(!action)return false;
        const [op,body]=action;
        const result=await read(op,body,key);
        if(op==='ask'){await answer(result.id);return '已提交。可在问答记录中查看进度';}
        await load(result.base||undefined,op==='save'||op==='remove'?1:view.page,op==='save'||op==='remove'?false:hidden);
        return result.unchanged?'没有内容变化':result.count?'已同步 '+result.count+' 份文档':'已保存';
      }finally{busy=false;}
    });
  }
  async function answer(id){
    const current=++seq;
    clearTimeout(answerTimer);
    const q=await read('answer',{base:b.id,id});
    if(current!==seq)return;
    const labels={queued:'排队中',running:'正在处理',succeeded:'已完成',failed:'失败',review:'待核查',cancelled:'已取消'};
    get('Answer').innerHTML=`<h3>${esc(q.question)}</h3><small>${esc(labels[q.status]||q.status)} · ${q.flow?'工作流首步':'智能体回答'}</small>
      <div class="kcReply">${esc(q.output||'等待执行结果…')}</div>
      ${q.flow?'<a href="#workflows">查看工作流进度 ↗</a>':''}
      <h3>提交时的来源</h3>${excerpts(q.refs)}`;
    if(['queued','running'].includes(q.status))answerTimer=setTimeout(()=>{
      if(ready()&&current===seq)answer(id).catch(note);
    },3000);
  }
  function settings(old){
    const admin=isAdmin();
    const people=(view.members||[]).map(m=>{
      const g=old?.grants.find(v=>v.id===m.id);
      return `<label data-member="${esc(m.id)}">${esc(m.displayName||m.id)} · ${esc(m.department||m.role)}
      <select name="user:${esc(m.id)}"><option value="">跟随知识库范围</option><option value="read" ${g&&!g.edit?'selected':''}>可读</option>
      <option value="edit" ${g?.edit?'selected':''}>可编辑</option></select></label>`;
    });
    editorFor(old?'访问设置':'新建知识库',nameInput(old?.title)+`<label>类型<select name="kind" ${old?'disabled':''}>
      ${(admin?Object.keys(kinds):['private']).map(k=>option(k,kinds[k])).join('')}</select></label>
      <label id="kcDept">所属部门<select name="department" ${old?'disabled':''}>${(view.departments||[]).map(v=>option(v.id,v.name)).join('')}</select></label>
      <p id="kcHint"></p>
      <details id="kcGrants"><summary>指定成员与编辑权</summary>${people.join('')||'暂无可选成员'}</details>
      <details id="kcBindings"><summary>限定接收资料的智能体</summary>
        <p>未勾选时可发给自己有权使用的智能体。限定设备后，按岗位派单的员工只能检索，无法发送。</p>
        ${view.targets.filter(t=>t.device).map(t=>`<label class="kcCheck"><input type="checkbox" name="bindings" value="${esc(t.key)}"
          ${old?.targets.some(x=>x.key===t.key&&x.device===t.device)?'checked':''}>${esc(t.label)}</label>`).join('')||'暂无已登记设备'}
      </details>`,'保存设置',async f=>{
      const kind=old?.kind||f.get('kind');
      const grants=(view.members||[]).flatMap(m=>{
        const v=f.get('user:'+m.id);
        return kind!=='private'&&v?[{id:m.id,edit:v==='edit'}]:[];
      });
      const bindings=f.getAll('bindings');
      if(old?.targets.length&&!bindings.length&&!f.has('release'))throw Error('请明确确认解除接收范围限制');
      return ['save',{id:old?.id,revision:old?.revision,title:f.get('name').trim(),kind,
        department:old?.department||(kind==='department'?f.get('department'):''),bindings,grants}];
    });
    const type=editForm.elements.kind,dept=editForm.elements.department;
    if(old){type.value=old.kind;dept.value=old.department;}
    if(old?.targets.length)$('#kcBindings').insertAdjacentHTML('beforeend',
      '<label class="kcCheck"><input type="checkbox" name="release">取消所有勾选时，允许解除限制</label>');
    if(old&&!old.total)$('#fields .kcEditor').insertAdjacentHTML('beforeend',btn('remove','删除空知识库'));
    type.onchange=()=>{
      $('#kcDept').hidden=type.value!=='department';
      $('#kcGrants').hidden=type.value==='private';
      $('#kcBindings').hidden=!view.targets.some(x=>x.device)&&!old?.targets.length;
      $('#kcBindings').open=type.value==='agent'||!!old?.targets.length;
      $('#kcHint').textContent=({private:'仅本账号在当前身份下访问。',company:'全体员工、运维和管理员可读，指定成员可编辑。',
        department:'本部门员工和管理员可读，可另授权运维人员。',agent:'仅管理员和指定运维人员可访问，必须绑定一名智能体。'})[type.value];
      for(const el of document.querySelectorAll('#fields [data-member]')){
        const m=view.members.find(x=>x.id===el.dataset.member);
        el.hidden=m.role==='employee'&&(type.value==='agent'||type.value==='department'&&m.department!==dept.value);
        el.querySelector('select').disabled=el.hidden;
      }
    };
    dept.onchange=type.onchange;type.onchange();
  }
  function write(r={}){
    editorFor(r.doc?'编辑文档':'核对导入内容',nameInput(r.name)+`<label>正文<textarea name="body" rows="10" required>\n${esc(r.body||'')}</textarea></label>
      ${source(r)}<p>保存到「${esc(b.title)}」，正文上限 512 KiB。${r.doc?'原版本会保留。':'保存后按本库的访问设置共享。'}</p>`,
      '保存并建立索引',async f=>['write',{...ref(),name:f.get('name').trim(),body:f.get('body'),doc:r.doc?.id,revision:r.doc?.revision,source:r.url}]);
  }
  function add(){
    const rr=view.readers;
    const recent=pool.files.filter(f=>f.kind==='knowledge');
    const formats=['.txt','.md','.json','.csv','.html','.docx','.pptx','.xlsx',...(rr.pdf?['.pdf']:[]),...(rr.ocr?['.png','.jpg','.jpeg','.webp']:[])];
    editorFor('导入文档',`<label>来源<select name="from"><option value="file">本地文件</option><option value="text">手动录入</option>
      ${recent.length?option('old','资料库中的知识资料'):''}${rr.hosts.length?option('url','公开网页'):''}</select></label>
      <div data-src="file"><label>选择文件<input type="file" name="document" accept="${formats.join(',')}"></label>
        <p>最多 5 MiB。支持 ${formats.join(' ')}。${rr.pdf?'PDF 提取文字层。':'当前调度端未安装 pdftotext。'}
        ${rr.ocr?'图片使用本地 OCR。':'当前调度端未安装 Tesseract。'}</p>
        ${rr.ocr?'<label>图片识别语言<select name="lang"><option value="chi_sim+eng">简体中文和英语</option><option value="chi_tra+eng">繁体中文和英语</option><option value="eng">英语</option></select></label>':''}</div>
      <div data-src="old"><label>最近资料<select name="file">${recent.map(f=>option(f.id,f.name)).join('')}</select></label>
        <p>将建立独立副本，原文档的权限和后续变更不会自动同步。</p></div>
      <div data-src="url"><label>公开网页地址<input name="url" placeholder="https://"></label><p>可采集域名 · ${esc(rr.hosts.join('、'))}</p></div>
      ${isAdmin()&&!rr.hosts.length?'<small>采集公开网页需在调度端设置 CLAWPOOL_KNOWLEDGE_HOSTS，也可直接上传 HTML 文件。</small>':''}`,
      '下一步',async f=>{
        const from=f.get('from');
        if(from==='old')return ['import',{...ref(),file:f.get('file')}];
        if(from==='text')return write();
        if(from==='url'){
          const url=f.get('url').trim();
          if(!url)throw Error('请输入网页地址');
          const v=await read('parse',{...ref(),url});write({...v,url:v.source});return;
        }
        const file=f.get('document');
        if(!file?.size||file.size>5242880)throw Error('请选择不超过 5 MiB 的非空文件');
        const data=await new Promise((resolve,reject)=>{
          const r=new FileReader();r.onerror=()=>reject(Error('读取文件失败'));r.onload=()=>resolve(r.result.split(',')[1]);r.readAsDataURL(file);
        });
        const v=await read('parse',{...ref(),name:file.name,lang:f.get('lang')||undefined,data});
        write(v);
      });
    const from=editForm.elements.from;
    from.onchange=()=>{
      for(const el of document.querySelectorAll('#fields [data-src]'))el.hidden=el.dataset.src!==from.value;
      $('#save').textContent=from.value==='old'?'复制到本库':'下一步';
    };from.onchange();
  }
  async function sync(space,parent='',n=1){
    const m=await read('drive/list',{space,parent,page:n});
    info('选择文件夹',`<div class="kcEditor"><label>文件空间<select id="kcSpace">${m.spaces.map(s=>option(s.id,s.name)).join('')}</select></label>
      <small>${esc([m.space.name,...m.path.map(x=>x.name)].join(' / '))}</small>
      <p>只复制本层选中的 UTF-8 文本。再次同步会生成新版本。移除源文件不会删除知识副本。</p>
      <div class="kcActions">${parent?btn('folder','上一级',m.path.at(-2)?.id||'')+btn('plan','同步当前文件夹',parent,true):''}</div>
      ${m.items.filter(x=>x.kind==='folder').map(x=>btn('folder',x.name,x.id)).join('')||'<p>没有下级文件夹</p>'}
      <div class="kcActions">${n>1?btn('foldersPrev','上一页',parent):''}${n*50<m.total?btn('foldersNext','下一页',parent):''}</div></div>`);
    const sel=$('#kcSpace');sel.value=m.space.id;sel.dataset.page=n;
    sel.onchange=()=>sync(sel.value).catch(e=>$('#editError').textContent=e.message);
  }
  async function plan(folder){
    const v=await read('folders',{...ref(),folder});
    editorFor('同步到「'+b.title+'」',`<p>最多 30 份，合计不超过 512 KiB。勾选后将按本库权限共享。</p>`+
      (v.plan.map(r=>`<label class="kcCheck"><input type="checkbox" name="items" value="${r.id}" ${r.skip?'disabled':''}>
        ${esc(r.name)} · ${formatSize(r.size)} · ${r.skip||(r.doc?'更新':'新增')}</label>`).join('')||'<p>没有可同步的文件</p>'),
      '同步已选文件',async f=>['sync',{...ref(),folder,items:f.getAll('items'),preview:v.preview}]);
  }
  async function versions(doc,edition){
    const v=await read('read',{base:b.id,doc,edition}),e=v.edition;
    info('版本记录',`<div class="kcEditor"><label>文档版本<select id="kcVersion">${v.versions.map(x=>
      option(x.id,'第 '+x.number+' 版 · '+time(x.created)+' · '+x.owner+(x.id===v.doc.head?' · 当前':''))).join('')}</select></label>
      <strong>${esc(e.title)}</strong>${source(e)}
      <pre>${esc(e.body)}</pre>
      ${b.canEdit&&!hidden&&e.id!==v.doc.head?'<div class="kcActions">'+btn('revert','恢复为新版本',doc)+(b.canManage?btn('prune','删除此版',doc):'')+'</div>':''}</div>`);
    const sel=$('#kcVersion');sel.value=e.id;sel.onchange=()=>versions(doc,sel.value).catch(err=>$('#editError').textContent=err.message);
  }
  async function act(btnEl){
    if(!ready()||busy||!view)return;
    const {kc:op,id}=btnEl.dataset;
    if(op==='create'||op==='settings')return settings(op==='create'?null:b);
    if(op==='choose')return load(id);
    if(op==='refresh')return load(b.id,view.page,hidden);
    if(op==='next'||op==='prev')return load(b.id,view.page+(op==='prev'?-1:1),hidden);
    if(op==='bin')return load(b.id,1,!hidden);
    if(op==='add')return add();
    if(op==='sync')return sync();
    if(op==='folder')return sync($('#kcSpace').value,id);
    if(op==='foldersNext'||op==='foldersPrev')return sync($('#kcSpace').value,id,Number($('#kcSpace').dataset.page)+(op==='foldersNext'?1:-1));
    if(op==='plan')return plan(id);
    if(op==='read')return versions(id);
    if(op==='edit'){
      const {doc,edition}=await read('read',{base:b.id,doc:id});
      return write({name:doc.title,body:edition.body,doc});
    }
    if(op==='history'){
      const m=await read('view',{base:b.id});
      return info('最近 30 次问答',`<div class="kcEditor">${m.history.map(q=>btn('answer',time(q.created)+' · '+q.question,q.id)).join('')||'暂无提问记录'}</div>`);
    }
    if(op==='answer'){editor.close();return answer(id);}
    if(op==='ask'){
      const sel=get('Target'),v=sel.value.slice(2),t=sel.value.startsWith('f:')&&view.templates.find(x=>x.id===v);
      const body={...ref(),question:query,preview:matches.preview,...(t?{template:t.id,templateRevision:t.revision}:{target:v})};
      const trail=t?await request('workflow-templates/'+t.id):null;
      if(!here())return;
      if(trail&&trail.revision!==t.revision)throw Error('模板已更新，请刷新后重试');
      return editorFor('确认资料接收范围',`<strong>${esc(sel.selectedOptions[0].textContent)}</strong>
        <p>本次会创建真实任务。将以下问题和 ${matches.results.length} 个片段交给${t?'流程首步，后续步骤可能获得前序回答':'所选接收人'}。
        任务及回答遵循现有业务可见范围。</p><p>${esc(query)}</p>
        ${trail?trail.steps.map((s,i)=>`<p>${i+1}. ${esc(s.pin||'未指定')}/${esc(s.agent)} · ${esc(s.prompt)}</p>`).join(''):''}${excerpts(matches.results)}`,
        t?'启动工作流':'发送问题',async()=>['ask',body]);
    }
    const doc=view.docs.find(x=>x.id===id),edition=$('#kcVersion')?.value;
    const label={trash:'移入回收站',restore:'还原文档',purge:'彻底删除',remove:'删除空知识库',prune:'删除历史版本',revert:'恢复为新版本'}[op];
    if(!label)return;
    const name=doc?.title||b.title;
    return editorFor(label,`<strong>${esc(name)}</strong>
      ${['purge','remove','prune'].includes(op)?'<p>此操作不可撤销。旧回答可能无法继续查看原始引用。</p>':''}
      ${['purge','remove'].includes(op)?'<label>输入完整名称确认<input required name="confirm"></label>':''}`,
      label,async f=>[op,{...ref(),doc:id,revision:doc?.revision,edition,confirm:f.get('confirm')}]);
  }
  const click=e=>{
    const button=e.target.closest('button[data-kc]');
    if(!button||!here())return;
    note();
    act(button).catch(err=>{
      if(!here())return;
      if(editor.open)$('#editError').textContent=err.message;
      else note(err);
    });
  };
  root.addEventListener('click',click);
  const bind=new AbortController();
  $('#fields').addEventListener('click',click,{signal:bind.signal});
  const observer=new MutationObserver(()=>{
    if(root.isConnected)return;
    bind.abort();observer.disconnect();clearTimeout(answerTimer);
  });
  observer.observe(host,{childList:true});
  load(hash.split('/')[1]).catch(e=>{if(here())note(e);});
}
