'use strict';
function renderDrive(){
  if(page!=='drive'||!canOpen('drive'))return;
  const initialSpace=location.hash.split('/')[1]||'';
  if($('#driveRoot')?.refreshDrive&&$('#driveRoot').dataset.from===initialSpace)return $('#driveRoot').refreshDrive();
  const host=$('#content'),owner=pool.user.id,auth=activeToken;
  views.delete(host);
  host.innerHTML=`<section id="driveRoot" class="panel">
    <aside><h3>文件空间</h3><div id="drSpaces"></div>
      <div id="drStorage"></div>
      <div class="drActions"><button data-dr="bin">回收站</button>${isAdmin()?'<button data-dr="project">新建项目</button>':''}</div>
      ${isAdmin()?'<button type="button" id="drDevice" data-dr="devices">设备与工作区</button>':''}
      <a href="#knowledge">企业知识库与问答 ↗</a><a href="#files">资料库 ↗</a></aside>
    <div class="drMain">
      <div id="drTools"></div>
      <form id="drSearch"><input type="search" placeholder="按名称搜索当前空间" maxlength="120" aria-label="搜索当前空间"><button>搜索</button><button type="button" data-dr="reload" aria-label="刷新">${icon('refresh')}</button></form>
      <div id="drPath"></div><div role="alert" id="drError"></div>
      <div id="drList">正在读取文件…</div><div id="drPages"></div>
    </div></section>`;
  const root=$('#driveRoot'),get=id=>root.querySelector('#dr'+id);
  const current=()=>root.isConnected&&page==='drive'&&canOpen('drive')&&owner===pool?.user.id&&auth===activeToken&&auth===sessionStorage.getItem(tokenKey);
  const ready=()=>current()&&operationOnline();
  const btn=(op,text,id='',extra='')=>`<button type="button" data-dr="${op}" data-id="${esc(id)}" ${extra}>${text}</button>`;
  const date=t=>new Date(t).toLocaleString('zh-CN',{hour12:false});
  const ref=r=>({id:r.id,revision:r.revision});
  const fileType=name=>name.includes('.')?name.split('.').at(-1).toUpperCase().slice(0,6):'文件';
  const scopeName=s=>({private:'本人',project:'项目',department:'部门'})[s.type];
  const roleLabel={manage:'管理',edit:'读写',read:'只读'};
  root.dataset.from=initialSpace;
  let data,state={...(initialSpace?{space:initialSpace}:{}),parent:'',trash:false,page:1,q:''},sequence=0,busy=false,next=0,loading=false;
  function draw(){
    const {space:s,spaces,quota:q,items,path,trash,total}=data;
    const write=s.role!=='read'&&!trash;
    update(get('Spaces'),spaces.map(a=>btn('space',`<b>${esc(a.name)}</b><small>${scopeName(a)} · ${roleLabel[a.role]}${a.department&&a.department!==a.name?' · '+esc(a.department):''}</small>`,a.id,'aria-pressed="'+(a.id===s.id)+'"')).join(''));
    update(get('Storage'),`<small>我的资料用量</small><progress value="${Math.min(q.used,q.limit)}" max="${q.limit}"></progress><small>${formatSize(q.used)} / ${formatSize(q.limit)}<br>含资料库、旧版本和回收站</small>`);
    update(get('Tools'),`<div class="drHeading"><h2>${esc(s.name)}${trash?' · 回收站':''}</h2><div class="drActions">
      ${s.type==='project'&&isAdmin()?btn('project','共享设置',s.id):''}
      ${write?btn('mkdir','新建文件夹')+btn('import','从资料库复制')+btn('upload','上传文件','','class="primary"'):''}</div></div>
      <small>${trash?'还原将放回原目录。永久删除会同时清除历史版本。':s.type==='private'?'仅当前账号可见。':s.type==='project'?'项目成员按授权访问。编辑者可以整理项目中的所有文件。':'本部门成员及运维人员可以读取。上传者与管理员可以修改。'}</small>`);
    root.querySelector('[data-dr=bin]').textContent=trash?'返回文件':'回收站';
    update(get('Path'),trash?'':btn('open','根目录')+path.map(a=>' / '+btn('open',esc(a.name),a.id)).join('')+(state.q?' · 搜索结果':''));
    const row=r=>{
      const folder=r.kind==='folder',actions=trash?(r.canEdit?btn('restore','还原',r.id)+btn('purge','永久删除',r.id):''):
        (folder?'':btn('send','发给智能体',r.id)+btn('download','下载',r.id))+btn('more',folder?'整理':'更多',r.id);
      const label=`<span class="drIcon ${folder?'drFolder':''}">${folder?icon('file'):esc(fileType(r.name))}</span>
        <span><b>${esc(r.name)}</b><small>${folder?'文件夹':formatSize(r.size)+' · '+r.versions+' 版'} · ${esc(r.owner)} · ${date(r.updated)}</small></span>`;
      return `<article>${trash?'<div class="drName">'+label+'</div>':btn(folder?'open':'preview',label,r.id,'class="drName"')}<div class="drActions">${actions}</div></article>`;
    };
    update(get('List'),items.map(row).join('')||`<p class="drEmpty">${state.q?'未找到匹配的项目':trash?'回收站为空':write?'文件夹为空，可以上传文件或从资料库复制。':'暂无共享文件'}</p>`);
    update(get('Pages'),`<small>共 ${total} 项</small>`+(state.page>1?btn('prev','上一页'):'')+(state.page*50<total?btn('next','下一页'):''));
  }
  async function read(op,body){
    if(!ready())throw Error('请先恢复连接');
    const v=await request('drive/'+op,body);
    if(!current())throw Error('账号或页面已切换');
    return v;
  }
  async function load(change={}){
    const i=++sequence;
    loading=true;
    const query={...state,...change};
    try{
      const v=await read('list',query);
      if(i!==sequence)return;
      if(!v.items.length&&query.page>1)return load({...query,page:Math.max(1,Math.ceil(v.total/50))});
      data=v;state={...query,space:v.space.id};
      if('q' in change)get('Search').querySelector('input').value=query.q;
      get('Error').textContent='';draw();
    }catch(e){
      if(i!==sequence||!current())return;
      get('Error').textContent=e.message;
      if(e.status===404&&query.space){
        data=null;state={parent:'',q:'',trash:false,page:1};
        get('List').replaceChildren();get('Spaces').replaceChildren();
        await load();
      }
    }finally{if(i===sequence){loading=false;next=Date.now()+12000;}}
  }
  const jump=changes=>load({parent:'',q:'',trash:false,page:1,...changes});
  function editor(title,html,label,submit){
    const id=Array.from(crypto.getRandomValues(new Uint32Array(4)),v=>v.toString(16).padStart(8,'0')).join('');
    edit(title,'<div class="drEditor">'+html+'</div>',label,async f=>{
      if(!ready()||busy)throw Error('请等待其他操作完成并核对连接');
      busy=true;sequence++;loading=false;
      try{
        const [op,body]=await submit(f);
        if(!ready())throw Error('连接已变化，请重新核对');
        const form=$('#fields .drEditor');
        let result;
        try{result=await request('drive/'+op,body,id);}
        catch(e){
          if(e.status!==409||!['trash','restore','purge'].includes(op))throw e;
          // A retry of this confirmation would still carry the stale revision.
          // Reload the list but require a new explicit choice before resubmission.
          if(current())await load();
          if(current()&&form?.isConnected&&$('#editor').open)
            info('操作未执行','<p>'+esc(e.message)+'</p><p>请关闭此窗口，核对最新列表后重新选择。</p>');
          return false;
        }
        if(!current())return;
        if(result.room){location.hash='chat/'+result.room;return '已提交，可在统一对话跟进';}
        if(op==='project')await jump({space:result.space});
        else await load();
        return '已完成';
      }finally{busy=false;}
    });
  }
  const nameField=name=>`<label>名称<input name="name" required maxlength="160" value="${esc(name)}"></label>`;
  const fileField='<label>选择文件<input type="file" name="file" required></label><p>单个文件上限 5 MiB。每次上传都会占用本人资料配额。</p>';
  const bytes=file=>new Promise((resolve,reject)=>{
    if(!file?.size||file.size>5242880)return reject(Error('请选择不超过 5 MiB 的非空文件'));
    const r=new FileReader();r.onerror=()=>reject(Error('无法读取所选文件'));
    r.onload=()=>resolve(r.result.split(',')[1]);r.readAsDataURL(file);
  });
  async function project(s){
    const {members}=await read('members',{});
    const grants=s?.grants||[];
    const rows=members.map(m=>{
      const role=grants.find(g=>g.id===m.id&&g.department===m.department)?.role;
      return `<label>${esc(m.name)} · ${esc(m.id)}${m.department?' · '+esc(m.department):''}
        <select name="grant-${esc(m.id)}"><option value="">不共享</option><option value="read" ${role==='read'?'selected':''}>只读</option>
        <option value="edit" ${role==='edit'?'selected':''}>编辑</option></select></label>`;
    });
    editor(s?'项目共享设置':'新建项目空间',nameField(s?.name||'')+'<p>管理员管理项目。编辑者可修改和删除项目内所有文件。成员转部门后需重新授权。</p>'+
      rows.join('')+(s?'<label><input name="remove" type="checkbox">删除空项目（需要先清空回收站）</label>':''),'保存',f=>['project',{
        ...(s?ref(s):{}),name:f.get('name'),remove:f.has('remove'),grants:members.flatMap(m=>{
          const role=f.get('grant-'+m.id);return role?[{id:m.id,department:m.department,role}]:[];
        })}]);
  }
  async function destination(r,copy){
    const spaces=data.spaces.filter(a=>a.role!=='read'&&(copy||a.id===r.space));
    const chosen=spaces.some(a=>a.id===r.space)?r.space:spaces[0].id;
    editor(copy?'复制文件':'移动或重命名',nameField(r.name)+`<label>目标空间<select name="space">${spaces.map(a=>`<option value="${esc(a.id)}" ${a.id===chosen?'selected':''}>${esc(a.name)} · ${scopeName(a)}</option>`).join('')}</select></label>
      <div id="drDest"></div><p>目标空间的成员将按该空间的权限访问文件。复制只包含当前版本。</p>`,copy?'确认复制':'确认移动',f=>{
        if(!f.has('folder'))throw Error('请先选择目标目录');
        return [copy?'copy':'move',{...ref(r),space:f.get('space'),parent:f.get('folder'),name:f.get('name')}];
      });
    const select=$('#fields [name=space]'),box=$('#drDest');
    let step=0;
    const browse=async (parent='',page=1)=>{
      const i=++step;
      box.textContent='正在读取目录…';
      try{
        const v=await read('list',{space:select.value,parent,page});
        if(i!==step||!box.isConnected)return;
        box.innerHTML=`<input type="hidden" name="folder" value="${esc(parent)}"><b>选中目录</b><div class="drActions">${btn('folder','根目录')}${v.path.map(d=>btn('folder',esc(d.name),d.id)).join(' / ')}</div>
          <div class="drActions">${v.items.filter(d=>d.kind==='folder'&&d.id!==r.id).map(d=>btn('folder','进入 '+esc(d.name),d.id)).join('')}
          ${page>1?btn('prev','上一页'):''}${v.total>page*50?btn('next','下一页'):''}</div>`;
        box.onclick=e=>{
          const b=e.target.closest('button');if(!b)return;
          if(b.dataset.dr==='folder')void browse(b.dataset.id);else void browse(parent,page+(b.dataset.dr==='next'?1:-1));
        };
      }catch(e){box.textContent=e.message;}
    };
    select.onchange=()=>browse();
    await browse(chosen===r.space?r.parent:'');
  }
  async function showFile(version,download=false,currentName){
    const v=await read('read',{version});
    if(currentName)v.name=currentName;
    const buf=Uint8Array.from(atob(v.data),c=>c.charCodeAt(0)),blob=new Blob([buf],{type:'application/octet-stream'});
    if(download){
      const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=v.name;
      a.click();setTimeout(()=>URL.revokeObjectURL(a.href),20000);return;
    }
    info(v.name,`<div class="drPreview"><div id="drBody"></div>${btn('download','下载此版本')}</div>`);
    const body=$('#drBody');
    $('#fields [data-dr=download]').onclick=()=>showFile(version,true,v.name).catch(e=>toast(e.message));
    try{
      if(/\.(txt|md|json|csv|log|yaml|yml)$/i.test(v.name)){
        const text=new TextDecoder('utf-8',{fatal:true}).decode(buf);
        body.textContent=text.slice(0,24000)+(text.length>24000?'\n…仅显示前 24000 字':'');
      }else if(/\.(png|jpe?g|webp|gif)$/i.test(v.name)){
        const bitmap=await createImageBitmap(blob,{resizeWidth:800});
        if(!body.isConnected){bitmap.close();return;}
        const canvas=document.createElement('canvas');
        canvas.width=bitmap.width;canvas.height=bitmap.height;canvas.getContext('2d').drawImage(bitmap,0,0);
        bitmap.close();body.append(canvas);
      }else body.textContent='此格式请下载后查看。';
    }catch{body.textContent='无法预览，请下载后查看。';}
  }
  async function versions(r){
    const v=await read('history',{id:r.id});
    info('文件版本 · '+r.name,'<div class="drVersions">'+v.versions.map((a,i)=>`<article>
      <b>第 ${v.versions.length-i} 版 ${a.id===v.item.head?'· 当前':''}</b> · ${esc(a.name)}<small>${esc(a.owner)} · ${formatSize(a.size)} · ${date(a.created)}</small>
      <div class="drActions">${btn('preview','查看',a.id)}${a.id!==v.item.head&&v.item.canEdit?btn('revert','恢复为新版',a.id)+btn('prune','永久删除',a.id):''}</div></article>`).join('')+'</div>');
    $('#fields .drVersions').onclick=e=>{
      const b=e.target.closest('button');if(!b)return;
      const {dr,id}=b.dataset;
      if(dr==='preview')return showFile(id).catch(e=>toast(e.message));
      const a=v.versions.find(x=>x.id===id);
      editor(b.textContent,'<p>'+esc(a.name)+' · '+date(a.created)+'</p><p>'+(dr==='prune'?'不可撤销。将阻止尚未下发的交接任务。':'保留所有版本，新增一个文件副本。')+'</p>',
        '确认',()=>[dr,{...ref(v.item),version:id,confirm:true}]);
    };
  }
  async function remote(source){
    const {devices}=await read('device',{op:'devices'});
    if(!current())return;
    const options=devices.flatMap(n=>[{...n,key:n.id},...(n.spaces||[]).map(s=>({...n,...s,key:n.id+'/'+s.agent,
      label:n.agents.find(a=>a.id===s.agent)?.name||s.agent}))]).filter(n=>n.mode!=='off'&&(!source||n.mode==='write'));
    info(source?'复制到设备 · '+source.name:'设备与智能体工作区',`<div class="drRemote">
      <p>在执行机控制台开启「设备文件共享」。工作区只显示本机明确共享的子目录。支持预览 UTF-8 文本并编辑另存，不覆盖原件。每次操作等待心跳确认。</p>
      <label>${source?'可写设备':'已授权设备'}<select id="drNode"><option value="">${options.length?'请选择设备':'暂无可用设备'}</option>
      ${options.map(n=>`<option value="${esc(n.key)}" ${n.online?'':'disabled'}>${esc(n.key)} · ${esc(n.agent?'工作区 · '+n.label:n.name||'设备目录')} · ${n.mode==='read'?'只读':'可新增'}${!n.online?' · 离线':''}</option>`).join('')}</select></label>
      <div id="drFolder"></div><p role="status" id="drFeedback"></p>
      <div id="drRemoteRows"></div></div>`);
    const box=$('#fields .drRemote'),select=$('#drNode'),folder=$('#drFolder'),feedback=$('#drFeedback'),rows=$('#drRemoteRows');
    const live=()=>current()&&box.isConnected&&$('#editor').open;
    let node,path=[],items=[],running=false;
    const call=(target,route,op,other={})=>read('device',{node:target.id,agent:target.agent,identity:target.identity,path:route,op,...other});
    const contents=src=>src.node?call(src.node,src.path,'read',{name:src.name,version:src.version}):read('read',{version:src.version});
    const perform=async fn=>{
      if(running||!live())return;
      box.setAttribute('aria-busy','true');
      select.disabled=running=true;
      feedback.textContent='正在等待执行机响应…';
      try{const message=await fn();if(live())feedback.textContent=message||'';}
      catch(e){if(live())feedback.textContent=e.message;}
      finally{select.disabled=running=false;box.removeAttribute('aria-busy');}
    };
    async function list(parts){
      rows.replaceChildren();folder.replaceChildren();items=[];
      const result=await call(node,parts,'list');
      if(!live())return;
      path=parts;items=result.items;
      folder.innerHTML=`<div class="drActions">${btn('dir',node.agent?esc(node.agent)+' · 工作区共享目录':'共享根目录','0')}${path.map((part,i)=>btn('dir',esc(part),String(i+1))).join(' / ')}</div>
        ${node.mode==='write'?`<label>新目录名称<input id="drNewName" maxlength="140" list="drAgentFolders" placeholder="输入名称或选择智能体编号"></label>
        <datalist id="drAgentFolders">${node.agents.map(a=>`<option value="${esc(a.id)}">${esc(a.name||a.id)}</option>`).join('')}</datalist>
        <div class="drActions">${btn('newdir','新建文件夹')}${source?btn('commit','确认复制到此目录','','class="primary"'):btn('put','从电脑上传')}<input type="file" id="drLocalFile" hidden></div>`:''}`;
      rows.innerHTML=items.map((r,i)=>`<article><b>${esc(r.name)}</b> <small>${r.folder?'文件夹':formatSize(r.size)+' · '+date(r.updated)}</small>
        <div class="drActions">${r.folder?btn('enter','进入',String(i)):source?'':(/\.(txt|md|csv|json)$/i.test(r.name)&&r.size<=262144?btn('text',node.mode==='write'?'预览与编辑':'预览',String(i)):'')+btn('receive','下载',String(i))+btn('keep','存到个人文件',String(i))+btn('forward','复制到设备',String(i))}</div></article>`).join('')||'<p>目录中没有可显示的文件。</p>';
      const f=$('#drLocalFile');
      if(f)f.onchange=()=>{
        const file=f.files[0];
        if(!file)return;
        void perform(async()=>{
          const data=await bytes(file);
          if(!live())return;
          await call(node,path,'put',{name:file.name,data});
          await list(path);
          return '已上传到设备共享目录。';
        });
      };
    }
    select.onchange=()=>{
      node=options.find(a=>a.key===select.value);
      if(node)void perform(()=>list([]));
      else{folder.replaceChildren();rows.replaceChildren();feedback.textContent='';}
    };
    box.onclick=e=>{
      const b=e.target.closest('button[data-dr]');
      if(!b||!node||running)return;
      const {dr,id}=b.dataset,item=items[+id];
      if(dr==='put')return $('#drLocalFile').click();
      if(dr==='forward')return void perform(()=>remote({...item,node,path}));
      void perform(async()=>{
        if(dr==='dir')return list(path.slice(0,+id));
        if(dr==='enter')return list([...path,item.name]);
        if(dr==='newdir'){
          await call(node,path,'mkdir',{name:$('#drNewName').value});
          await list(path);return '已在设备上创建目录。';
        }
        if(dr==='commit'){
          const {data}=await contents(source);
          if(!live())return;
          await call(node,path,'put',{name:source.name,data});
          await list(path);return '目标设备已确认写入 '+source.name;
        }
        const {data}=await contents({...item,node,path});
        if(!live())return;
        if(dr==='text'){
          const content=new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(data),c=>c.charCodeAt(0)));
          if(content.includes('\0'))throw Error('无法作为文本打开，请下载核对。');
          const writable=node.mode==='write',label=node.key+' · '+item.name;
          const body=`<div class="drRemote"><label>文本内容<textarea id="drRemoteText" rows="12" name="text" ${writable?'':'readonly'}></textarea></label>
            ${writable?`<label>另存文件名<input name="copyName" required maxlength="140" value="${esc(item.name.replace(/(\.[^.]+)$/,'-修订$1'))}"></label>
            <small>在相同目录创建新文件。不会替换原件，保存前请核对文件名和内容。</small>`:''}</div>`;
          if(writable)edit(label,body,'另存到当前目录',async f=>{
            const name=f.get('copyName').trim(),text=f.get('text');
            if(!name||!text||name===item.name||!/\.(txt|md|csv|json)$/i.test(name))throw Error('请输入新的文本文件名和正文。');
            if(!ready())throw Error('请检查登录和网络');
            const data=await bytes(new File([text],name,{type:'text/plain'}));
            if(!ready())return;
            await call(node,path,'put',{name,data});return '已另存 '+name;
          });
          else info(label,body);
          $('#drRemoteText').value=content;
          return;
        }
        if(dr==='receive'){
          const a=document.createElement('a');
          a.href=URL.createObjectURL(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:'application/octet-stream'}));
          a.download=item.name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),20000);
          return '已开始下载。';
        }
        if(dr==='keep'){
          const space=await read('list',{});
          if(!live())return;
          const key=Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
          await request('drive/upload',{space:space.space.id,name:item.name,data},key);
          await load();return '已存到个人文件根目录，可从那里发给智能体。';
        }
      });
    };
  }
  async function act(op,id,r){
    if(op==='devices')return remote();
    if(op==='export')return remote({name:r.name,version:r.head,size:r.size});
    if(op==='reload')return load();
    if(op==='space')return jump({space:id});
    if(op==='open')return jump({parent:id});
    if(op==='bin')return jump({trash:!state.trash});
    if(op==='prev'||op==='next')return load({page:state.page+(op==='next'?1:-1)});
    if(op==='project')return project(id?data.space:null);
    const place={space:state.space,parent:state.parent};
    if(op==='mkdir')return editor('新建文件夹',nameField(''),'创建',f=>[op,{...place,name:f.get('name')}]);
    if(op==='upload'||op==='replace')return editor(op==='upload'?'上传文件':'添加新版本',fileField,'上传',async f=>{
      const file=f.get('file');
      return [op,{...(r?ref(r):{...place,name:file.name}),data:await bytes(file)}];
    });
    if(op==='import'){
      const catalog=await request('files/search',{kind:'',mine:false,q:'',offset:0});
      if(!current())return;
      editor('复制资料库文件',`<label>选择资料<select name="doc" required><option value="">请选择</option>${catalog.items.map(a=>`<option value="${esc(a.id)}">${esc(a.name)} · ${esc(a.owner)}</option>`).join('')}</select></label>
        <p>最近 ${catalog.items.length} 项，复制后使用目标空间的权限，源资料删除不影响此副本。</p>`,'确认复制',f=>[op,{...place,document:f.get('doc')}]);
      return;
    }
    if(!r)return;
    if(op==='preview'||op==='download')return showFile(r.head,op==='download',r.name);
    if(op==='move'||op==='copy')return destination(r,op==='copy');
    if(op==='history')return versions(r);
    if(op==='send'){
      const {targets}=await read('targets',{});
      return editor('发给智能体 · '+r.name,`<label>接收者<select name="target" required><option value="">请选择接收者</option>
        ${targets.map(a=>`<option value="${esc(a.key)}">${esc(a.label)} · ${a.ready?'可接单':'需等待'}</option>`).join('')}</select></label>
        <label>处理要求<textarea name="text" rows="4" maxlength="6000" required></textarea></label><p>向所选智能体发送当前版本并新建会话。已接单的副本无法撤回。</p>`,'提交并查看对话',f=>{
          const a=targets.find(t=>t.key===f.get('target'));
          return [op,{...ref(r),target:a.key,device:a.device??null,text:f.get('text')}];
        });
    }
    if(op==='more'){
      const file=r.kind==='file';
      info(r.name,'<div class="drActions">'+(file?btn('history','版本记录')+btn('copy','复制到')+(isAdmin()?btn('export','复制到设备'):''):'')+
        (r.canEdit?(file?btn('replace','上传新版'):'')+btn('move','移动或重命名')+btn('trash','移到回收站'):'')+'</div>');
      $('#fields .drActions').onclick=e=>{
        const b=e.target.closest('button');if(!b)return;
        act(b.dataset.dr,r.id,r).catch(e=>toast(e.message));
      };
      return;
    }
    const action={trash:'移到回收站',restore:'还原',purge:'永久删除'}[op];
    if(action)return editor(action+' · '+r.name,'<p>'+(op==='purge'?'将永久删除该项目和所有版本，无法撤销。':op==='trash'?'包含所有子目录和版本，停止尚未下发的交接任务。回收站仍占配额。':'还原到原目录。不会恢复已取消的交接任务。')+'</p>',action,()=>[op,{...ref(r),confirm:true}]);
  }
  root.onclick=e=>{
    const b=e.target.closest('button[data-dr]');
    if(!b||busy||!data)return;
    const {dr,id}=b.dataset;
    act(dr,id,data.items.find(r=>r.id===id)).catch(e=>{if(current())get('Error').textContent=e.message;});
  };
  get('Search').onsubmit=e=>{e.preventDefault();if(!busy)void load({q:e.target.elements[0].value.trim(),page:1});};
  root.refreshDrive=()=>{if(ready()&&!busy&&!loading&&!$('#editor').open&&!document.hidden&&Date.now()>=next)void load();};
  void load();
}
