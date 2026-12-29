'use strict';

// Preview is a read-only snapshot. Only the exact reviewed values can be
// applied, and the controller compares their revision again at commit time.
const renderResourcePolicy=(()=>{
  const names={
    cpu:['CPU 阈值','%'],memory:['内存阈值','%'],retain:['降载时保留并发','%'],diskGB:['可用磁盘提醒','GiB'],
    slotWeight:['并发占用权重','%'],cpuWeight:['CPU 权重','%'],memoryWeight:['内存权重','%'],preferenceMs:['优先窗口','毫秒'],
    documentsMiB:['知识资料与共享文件','MiB'],artifactsMiB:['任务产出文件','MiB']
  };
  const list=(rows)=>rows.map(([label,value])=>`<div><small>${label}</small><strong>${esc(value)}</strong></div>`).join('');
  const cell=(name,value)=>`<span><small>${name}</small>${esc(value)}</span>`;

  function impact(data,values){
    const {section,impact:i}=data;
    const dispatch=section==='dispatch';
    const stats=dispatch?
      [['在线设备',i.online+' 台'],['启用自动降载',i.auto+' 台'],['资源紧张',i.pressure+' 台'],['并发变化',i.changed+' 台']]:
      [['占用空间的账号',i.accounts],['知识与文件',formatSize(i.documents)],['产出文件',formatSize(i.artifacts)],['任务已预留',formatSize(i.reserved)]];
    const description=dispatch?
      '按最近的心跳计算，'+i.disk+' 台在线设备的可用磁盘低于提醒值。并发取整后至少保留 1 个，单台实际接单仍受授权、暂停状态和现有任务限制。':
      '按所列配额，'+i.documentFull+' 个账号的资料已满，'+i.artifactFull+' 个账号没有足够空间再预留一份产出。停用账号的存量也计入统计。';
    const rows=i.rows.map(row=>{
      if(dispatch){
        const flags=[row.auto?'自动降载开启':'自动降载关闭',row.pressure?'资源紧张':'',row.disk?'磁盘不足':''].filter(Boolean);
        return `<div class="rpRow" data-change="${row.current!==row.next}">
          <a href="#nodes/${esc(row.id)}">${esc(row.id)}</a>
          ${cell('CPU / 内存 · 预计负载分',row.cpu+'% / '+row.memory+'% · '+row.score.toFixed(2))}
          ${cell('当前 → 预计并发',row.current+' → '+row.next)}
          ${cell('预计状态',flags.join(' · '))}</div>`;
      }
      const full=row.documents>=values.documentsMiB*1048576||row.artifacts+row.reserved+1048576>values.artifactsMiB*1048576;
      return `<div class="rpRow" data-change="${full}">
        <b>${esc(row.actor)}</b>${cell('知识与文件',formatSize(row.documents))}
        ${cell('产出文件',formatSize(row.artifacts))}${cell('已预留',formatSize(row.reserved))}</div>`;
    }).join('');
    return `<div class="rpStats">${list(stats)}</div>
      <p>${description}</p>${rows||'<p>暂时没有可展示的记录。</p>'}
      ${(dispatch?i.online:i.accounts)>i.rows.length?'<p>仅列前 30 项，优先显示'+(dispatch?'并发变化的设备':'配额使用率较高的账号')+'。</p>':''}`;
  }

  // Transfer limits are a separate revision from account quotas. A preview or
  // save in one form must never submit or discard edits in the other.
  function transferEditor(root,current,offline){
    const get=id=>root.querySelector('#rpTx'+id);
    const MiB=2**20,GiB=2**30,TiB=2**40;
    const amounts=[
      ['maxBytes','设备传输单文件',MiB,TiB],
      ['storageBytes','平台存储单文件',MiB,TiB],
      ['attachmentBytes','单次任务附件合计',MiB,5*MiB],
      ['uploadKiB','上传速率上限',64,MiB,true],
      ['downloadKiB','下载速率上限',64,MiB,true]
    ];
    const units=rate=>rate?[[1,'KiB/s'],[1024,'MiB/s'],[MiB,'GiB/s']]:[[MiB,'MiB'],[GiB,'GiB'],[TiB,'TiB']];
    const display=(v,rate)=>rate?v?formatSize(v*1024)+'/s':'不限':formatSize(v);
    const groups=[
      ['文档与表格','txt md pdf docx xlsx pptx rtf odt ods odp'],
      ['数据','csv json tsv jsonl ndjson'],
      ['图片','png jpg jpeg webp gif bmp tif tiff heic heif avif'],
      ['音频','mp3 m4a aac wav flac ogg opus'],
      ['视频','mp4 m4v mov avi mkv webm'],
      ['压缩包','zip 7z rar tar gz bz2 xz']
    ];
    const amount=([key,label,,max,rate])=>{
      const options=units(rate).filter(([unit])=>unit<=max);
      return `<div class="rpTxField"><label for="rpTx-${key}">${label}</label>
        <div class="rpTxAmount"><input id="rpTx-${key}" type="number" inputmode="decimal" name="${key}" required step="any" aria-describedby="rpTxHint-${key}">
          ${options.length===1?'<span>MiB</span>':`<select id="rpTxUnit-${key}" aria-label="${label}单位">
            ${options.map(([unit,name])=>`<option value="${unit}">${name}</option>`).join('')}</select>`}</div>
          <small id="rpTxHint-${key}"></small></div>`;
    };
    root.innerHTML=`<div class="rpLine"><h2>${icon('controls')}文件传输策略</h2>
      <button type="button" id="rpTxRead">${icon('refresh')}刷新策略</button></div>
      <p>设备与平台互传时，单文件不能超过两端上限中的较小值。写入平台还需有足够的账号配额和磁盘空间。</p>
      <form id="rpTxForm" hidden>
        <div class="rpTxFields">
          ${amounts.slice(0,3).map(amount).join('')}
          <div class="rpTxField"><label for="rpTx-concurrency">每批并发文件数</label>
            <select name="concurrency" id="rpTx-concurrency">${[1,2,3,4,5,6].map(n=>`<option value="${n}">${n} 个文件</option>`).join('')}</select>
            <small id="rpTxHint-concurrency"></small></div>
          ${amounts.slice(3).map(amount).join('')}
        </div>
        <p id="rpTxRate"></p>
        <details id="rpTxKinds"><summary>允许传输的文件类型 <strong id="rpTxCount"></strong></summary>
          <p>适用于设备互传和平台大文件写入。平台独立上传不超过 5 MiB 的文件沿用原有类型规则。调整类型不会影响已存文件下载。</p>
          <div id="rpTxGroups"></div></details>
        <div class="rpSafety">任务交接另有附件限制。每次任务的全部附件合计上限可设为 1–5 MiB。大文件请通过文件管理传输。</div>
        <div class="rpLine"><div><button type="button" id="rpTxDefault">填入默认值</button><button type="button" id="rpTxUndo">撤销编辑</button></div>
          <div><button type="submit" class="primary" id="rpTxSave">保存传输策略</button></div></div>
      </form>
      <p id="rpTxNote" role="status"></p>`;
    let report=null,busy=false,stale=false,reading=false,due=0,seq=0;
    const field=k=>get('-'+k),boxes=()=>[...get('Groups').querySelectorAll('input')];
    const number=f=>f.valueAsNumber*Number(f.dataset.factor);
    const amountValue=(k,v,scale)=>{
      const f=field(k),unit=get('Unit-'+k),rate=k.endsWith('KiB');
      const factor=scale??units(rate).filter(([size])=>v>=size).at(-1)?.[0]??(rate?1:MiB);
      f.dataset.factor=unit?factor:MiB;
      if(unit)unit.value=factor;
      f.value=Number.isFinite(v)?String(v/Number(f.dataset.factor)):'';
    };
    const values=()=>({
      ...Object.fromEntries(amounts.map(([k])=>[k,number(field(k))])),
      concurrency:Number(field('concurrency').value),
      extensions:boxes().filter(f=>f.checked).map(f=>f.value)
    });
    const different=(draft,base)=>Object.keys(draft).some(k=>k==='extensions'?
      draft[k].length!==base[k].length||draft[k].some(ext=>!base[k].includes(ext)):draft[k]!==base[k]);
    function note(message,error=false){
      get('Note').textContent=message;
      get('Note').classList.toggle('rpError',error);
    }
    function paint(draft){
      for(const [k] of amounts)amountValue(k,draft[k]);
      field('concurrency').value=draft.concurrency;
      for(const box of boxes())box.checked=draft.extensions.includes(box.value);
    }
    function apply(data,retain){
      const draft={...data};
      if(retain&&report){
        const local=values();
        for(const [k,v] of Object.entries(local))if(k!=='extensions'&&v!==report[k])draft[k]=v;
        // Merge only locally toggled checkboxes into the refreshed policy.
        draft.extensions=data.availableExtensions.filter(x=>local.extensions.includes(x)!==report.extensions.includes(x)?
          local.extensions.includes(x):data.extensions.includes(x));
      }
      report=data;stale=false;
      const remaining=new Set(data.availableExtensions);
      get('Groups').innerHTML=[...groups,['其他',[...remaining].join(' ')]].map(([label,text])=>{
        const names=text.split(' ').filter(ext=>remaining.delete(ext));
        return !names.length?'':`<fieldset><legend>${label}</legend><div>${names.map(ext=>
          `<label><input type="checkbox" value="${esc(ext)}">${esc(ext)}</label>`).join('')}</div></fieldset>`;
      }).join('');
      get('Rate').textContent='浏览器写入调度端算上传，读取算下载。调度端按 '+formatSize(data.chunkBytes)+' 分块分别限速，填 0 表示不限速。';
      get('Form').hidden=false;
      paint(draft);
    }
    function sync(){
      const locked=busy||offline()||!current();
      get('Read').disabled=locked;
      if(!report)return;
      const draft=values(),changed=different(draft,report);
      let valid=draft.extensions.length>0;
      get('Count').textContent=valid?'已选 '+draft.extensions.length+' / '+report.availableExtensions.length:'至少选择一种类型';
      get('Count').classList.toggle('rpError',!valid);
      for(const [k,,min,max,rate] of amounts){
        const v=draft[k],step=rate?1:MiB;
        const reason=!Number.isSafeInteger(v/step)?'请输入可换算为整数 '+(rate?'KiB/s':'MiB')+' 的数值':
          (v<min&&!(rate&&v===0)||v>max)?'范围 '+display(min,rate)+' – '+display(max,rate)+(rate?'，或填 0':''):'';
        if(reason)valid=false;
        field(k).setCustomValidity(reason);
        const baseline=report[k]===report.defaults[k]?'默认 ':'当前 ';
        get('Hint-'+k).textContent=reason||baseline+display(report[k],rate)+' · 范围 '+display(min,rate)+' – '+display(max,rate);
        get('Hint-'+k).classList.toggle('rpError',!!reason);
      }
      get('Hint-concurrency').textContent=(report.concurrency===report.defaults.concurrency?'默认 ':'当前 ')+report.concurrency+' 个 · 范围 1 – 6 个';
      for(const f of get('Form').querySelectorAll('input,select'))f.disabled=busy;
      get('Undo').disabled=busy||!changed;
      get('Default').disabled=busy||!different(draft,report.defaults);
      get('Save').disabled=locked||!changed||stale||!valid;
    }
    function edit(){
      if(!report||busy)return;
      sync();
      note(stale?'策略可能已变更，请刷新策略并核对保留的编辑。':different(values(),report)?'有未保存的策略调整。':'',stale);
    }
    async function run(save=false){
      if(!current()||offline()||busy)return;
      if(save&&(!report||stale||get('Save').disabled||!get('Form').reportValidity()))return;
      const id=++seq,payload=save?{revision:report.revision,values:values()}:{};
      busy=true;sync();note(save?'正在保存传输策略…':'正在读取传输策略…');
      try{
        const next=await request('drive/transfer-policy',payload);
        if(id!==seq||!current())return;
        apply(next,!save);
        note(save?'传输策略已保存。':different(values(),report)?'已刷新策略并保留本地编辑，请核对后保存。':'');
      }catch(e){
        if(id!==seq||!current())return;
        stale=!save||!e.status||e.status===409||e.status>=500;
        note(save&&(!e.status||e.status>=500)?'未收到保存回执，请刷新策略核对当前值。':e.message,true);
      }finally{
        busy=false;due=Date.now()+30000;
        if(current())sync();
      }
    }
    async function poll(){
      if(!current()||offline()||document.hidden||busy||reading||stale||Date.now()<due)return;
      if(!report)return run();
      const id=++seq;
      reading=true;
      try{
        const next=await request('drive/transfer-policy',{});
        if(id!==seq||!current()||next.revision===report.revision)return;
        stale=true;
        note('策略已在其他页面更新。请刷新策略，核对后再保存。',true);
        sync();
      }catch{
        if(id===seq&&current()){
          stale=true;note('暂时无法核对最新策略，请恢复连接后刷新。',true);sync();
        }
      }
      finally{reading=false;due=Date.now()+30000;}
    }
    get('Read').onclick=()=>run();
    get('Form').onsubmit=e=>{e.preventDefault();void run(true);};
    get('Form').oninput=e=>{
      if(e.target.id.startsWith('rpTxUnit-')){
        const f=e.target.previousElementSibling;
        amountValue(f.name,number(f),Number(e.target.value));
      }
      edit();
    };
    get('Form').addEventListener('focusout',e=>{
      const group=e.target.closest('.rpTxAmount');
      if(!group||group.contains(e.relatedTarget))return;
      const f=group.querySelector('input'),v=number(f);
      if(f.validity.valid)amountValue(f.name,v);
    });
    get('Undo').onclick=()=>{paint(report);edit();};
    get('Default').onclick=()=>{paint(report.defaults);edit();};
    void run();
    return ()=>{sync();void poll();};
  }

  let session;
  function mount(panel,section){
    const dispatch=section==='dispatch';
    const transfers=!dispatch&&isAdmin()&&!pool.demo;
    const title=dispatch?'调度策略':'存储配额';
    const actor=pool.user.id,token=activeToken;
    let report=null,reviewed=null,busy=false,stale=false;
    panel.innerHTML=`<div id="rpPage">
      <section class="panel">
        <div class="rpLine"><h2>${icon(dispatch?'controls':'file')}${title}</h2>
          <button id="rpRead" type="button">${icon('refresh')}刷新设置</button></div>
        <p>${dispatch?
          'CPU 或内存达到阈值时，自动降载的设备按保留比例降低并发。负载回落后自动恢复。磁盘低于提醒值只产生告警。':
          '每个账号分开计算两类额度，按上传者或任务发起人归属。排队和运行中的每份产出预留 1 MiB，完成后按实际大小结算。'}</p>
        <div class="rpLinks">${dispatch?
          '<button type="button" class="simple" data-action="policy" data-id="">配置集群与分组降载开关</button><a href="#nodes">单机设置 ›</a><a href="#management/elastic">动态并发与资源画像 ›</a>':
          '<a href="#files">管理资料 ›</a><a href="#results/files">我的产出文件 ›</a>'}</div>
        ${dispatch?'':'<div id="rpDisk">正在读取数据卷空间…</div>'}
        <form id="rpForm">
          <div id="rpFields"></div>
          ${dispatch?'<p id="rpWeights"></p><p>优先窗口内，符合条件且负载分低的设备先接单。填 0 毫秒关闭偏好，任意符合条件的设备可直接领取。固定设备不受影响。</p>':''}
          <p id="rpOrigin"></p>
          <p class="rpSafety">${dispatch?
            '保存后影响后续派单。正在进行的任务继续执行，不会提高执行机已授权的上限。':
            '下调配额会限制新增上传和新产出，不会删除已有资料或取消已预留的产出。每类上限随可分配空间更新，空间不足时仍可保留或调低现有额度。单位可切换，精确到 1 MiB。'}</p>
          <div class="rpLine">
            <div><button type="button" id="rpDefault">填入默认值</button><button type="button" id="rpUndo">撤销编辑</button></div>
            <div><button type="submit" id="rpPreview">预览影响</button><button type="button" class="primary" id="rpSave">确认保存</button></div>
          </div>
          <p id="rpNote" role="status"></p>
        </form>
      </section>
      ${transfers?'<section class="panel" id="rpTransfer"></section>':''}
      <section class="panel" id="rpImpact" hidden>
        <div class="rpLine"><h2 id="rpHeading"></h2><small id="rpTime"></small></div>
        <div id="rpRows"></div>
      </section>
    </div>`;
    const root=panel.querySelector('#rpPage'),get=id=>root.querySelector('#rp'+id);
    const current=()=>root.isConnected&&page==='management'&&location.hash.split('?')[0]==='#management/'+section&&
      pool&&pool.user.id===actor&&isAdmin()&&!pool.demo&&activeToken===token&&sessionStorage.getItem(tokenKey)===token;
    const offline=()=>!$('#warning').hidden;
    const inputs=()=>[...get('Fields').querySelectorAll('input')];
    const readField=f=>f.valueAsNumber*Number(f.dataset.factor||1);
    const value=()=>Object.fromEntries(inputs().map(f=>[f.name,readField(f)]));
    const changed=()=>!!report&&inputs().some(f=>readField(f)!==report.values[f.name]);
    const factor=v=>v>=1048576?1048576:v>=1024?1024:1;
    const text=v=>formatSize(v*1048576);
    function setUnit(f,v,scale=factor(v)){
      f.dataset.factor=scale;
      get('Unit-'+f.name).value=scale;
      f.value=Number.isFinite(v)?String(v/scale):'';
    }
    function limits(){
      if(!report||dispatch)return true;
      let valid=true;
      for(const f of inputs()){
        const k=f.name,v=readField(f),[min,max]=report.ranges[k];
        const reason=!Number.isSafeInteger(v)?'请输入能换算为整数 MiB 的数值，如 1.5 GiB':
          v<min||v>max?'本项可设范围为 '+text(min)+' 至 '+text(max):'';
        f.setCustomValidity(reason);
        get('Hint-'+k).textContent=reason||'当前 '+text(report.values[k])+' · 默认 '+text(report.defaults[k])+' · 范围 '+text(min)+' – '+text(max);
        get('Hint-'+k).classList.toggle('rpError',!!reason);
        if(reason)valid=false;
      }
      return valid;
    }
    const exact=(a,b)=>!!a&&Object.entries(b).every(([k,v])=>a[k]===v);
    function note(message,error=false){
      get('Note').textContent=message;
      get('Note').classList.toggle('rpError',error);
    }
    let diskDue=0,reading=false,sequence=0;
    function capacity(data){
      if(dispatch)return;
      diskDue=Date.now()+15000;
      const disk=data?.disk,box=get('Disk');
      const size=formatSize;
      if(report&&data?.ranges&&report.revision===data.revision)report.ranges=data.ranges;
      if(!disk){
        box.textContent='暂时无法读取调度端数据卷容量，请稍后刷新。';
        return;
      }
      const host=disk.host;
      box.innerHTML='<div class="rpStats">'+list([
        ['当前最大可分配空间',disk.allocatable==null?'待体检':size(disk.allocatable)],
        host===undefined?['数据卷总容量',size(disk.total)]:['宿主机系统盘可用',host?size(host.free):'未知'],
        ['数据卷可用',size(disk.free)],['任务已预留',size(data.impact.reserved)]
      ])+'</div><small></small>';
      box.querySelector(':scope > small').textContent=(pool.ha?'当前主节点本地数据卷，不含外部数据库。':'调度端数据库所在卷。')+
        (host?'按系统盘与数据卷较小余量估算。系统盘每分钟体检 · '+date(host.checkedAt)+'。':
          host===null?'宿主机体检缺失或已过期，无法估算。':'按卷内可用空间估算。')+
        (disk.haRemaining!=null?'同时受主备工作库剩余空间限制。':'')+
        '已扣除任务预留，所有账号共享。配额不预占磁盘，还需留出数据库与备份空间。数据卷约每 15 秒刷新 · '+date(data.now);
    }
    async function refreshDisk(){
      if(dispatch||!report||reading||busy||!current()||offline()||document.hidden||Date.now()<diskDue)return;
      const id=++sequence;
      reading=true;
      try{
        const {storage}=await request('resource-policy');
        if(id!==sequence||!current())return;
        capacity(storage);
        if(storage.revision!==report.revision&&!stale){
          stale=true;reviewed=null;note('配额已在其他页面更新。请刷新设置，保留编辑后重新预览。',true);
        }
        sync();
      }catch{if(id===sequence&&current()){capacity(null);sync();}}
      finally{reading=false;}
    }
    function sync(){
      const locked=offline()||busy;
      let valid=limits();
      if(dispatch&&report){
        const {slotWeight,cpuWeight,memoryWeight}=value();
        const sum=slotWeight+cpuWeight+memoryWeight;
        valid=sum===100;
        get('Weights').textContent=valid?'负载权重合计 100%。':(Number.isFinite(sum)?'当前合计 '+sum+'%。':'')+'三项权重合计须为 100%。';
        get('Weights').classList.toggle('rpError',!valid);
      }
      get('Read').disabled=locked;
      for(const f of get('Fields').querySelectorAll('input,select'))f.disabled=busy;
      for(const b of get('Fields').querySelectorAll('[data-limit]'))
        b.disabled=locked||stale||!report||readField(get('-'+b.dataset.limit))===report.ranges[b.dataset.limit][1];
      get('Default').disabled=!report||busy||exact(report?.defaults,value());
      get('Undo').disabled=busy||!changed();
      get('Preview').disabled=locked||!report||stale||!valid||!changed();
      get('Save').disabled=locked||!valid||!report||stale||!changed()||!exact(reviewed,value());
      const toggle=root.querySelector('[data-action=policy]');
      if(toggle)toggle.disabled=locked;
    }
    function show(data,draft){
      get('Heading').textContent=draft?'保存后的预计影响':'当前使用情况';
      get('Time').textContent=date(data.now);
      get('Rows').innerHTML=impact(data,draft||data.values);
      get('Impact').hidden=false;
    }
    function apply(data,retain=false){
      // Carry forward only locally edited fields. A conflicting save may
      // have changed other fields that the operator never touched.
      const draft=retain&&changed()?Object.fromEntries(Object.entries(value()).filter(
        ([key,v])=>v!==report.values[key])):null;
      report=data;reviewed=null;stale=false;
      get('Fields').innerHTML=Object.entries(data.values).map(([key,v])=>{
        const [label,unit]=names[key],[min,max]=data.ranges[key];
        const initial=Number.isSafeInteger(draft?.[key])?draft[key]:v;
        if(!dispatch){
          const scale=factor(initial);
          return `<div class="rpQuota"><div class="rpQuotaHead"><label for="rp-${key}">${label}</label>
              <button type="button" data-limit="${key}" aria-label="${label}填入上限">填入上限</button></div>
            <div class="rpAmount"><input type="number" id="rp-${key}" name="${key}" inputmode="decimal"
              data-factor="${scale}" value="${initial/scale}" step="any" required aria-describedby="rpHint-${key}">
              <select id="rpUnit-${key}" aria-label="${label}单位">
                ${['MiB','GiB','TiB'].map((u,i)=>`<option value="${1024**i}" ${scale===1024**i?'selected':''}>${u}</option>`).join('')}
              </select></div>
            <small id="rpHint-${key}"></small></div>`;
        }
        return `<label for="rp-${key}">${label}（${unit}）
          <input type="number" id="rp-${key}" name="${key}" inputmode="numeric" value="${esc(initial)}"
            required min="${min}" max="${max}" step="1">
          <small>当前 ${v} · 默认 ${data.defaults[key]} · 范围 ${min}–${max}</small></label>`;
      }).join('');
      get('Origin').textContent=data.revision?'第 '+data.revision+' 版 · '+data.actor+' 更新于 '+date(data.updatedAt):'当前使用系统默认值';
      show(report);
    }
    function edited(){
      if(reviewed)show(report);
      reviewed=null;
      note(stale?'设置需要刷新。刷新后会保留填写的数字，请重新核对。':changed()?'有未保存的修改。请先预览影响。':'',stale);
      sync();
    }
    async function run(kind){
      if(!current()||offline()||busy)return;
      const read=kind==='read',save=kind==='save',values=value();
      if(!read&&(!report||!changed()||stale||!get('Form').reportValidity()||save&&!exact(reviewed,values)))return;
      const payload=read?undefined:{section,revision:report.revision,values};
      sequence++;busy=true;sync();note(read?'正在读取设置…':save?'正在保存…':'正在预览…');
      try{
        const response=await request(kind==='preview'?'resource-policy/preview':'resource-policy',payload);
        if(!current())return;
        capacity(read?response[section]:response);
        if(read){
          apply(response[section],true);
          note(changed()?'已读取最新设置。请核对保留的数字并重新预览。':'');
        }else if(save){
          apply(response);
          note(title+'已保存。');
          void refresh(false);
        }else{
          reviewed=values;
          show(response,values);
          note('请核对下方影响，再确认保存。');
        }
      }catch(e){
        if(!current())return;
        reviewed=null;
        if(report)show(report);
        if(read)capacity(null);
        stale=stale||read||e.status===409||save&&!e.status;
        note(save&&!e.status?'未收到保存回执。请刷新设置核对当前值后再决定是否修改。':e.message,true);
      }finally{
        busy=false;
        if(current())sync();
      }
    }
    get('Form').onsubmit=e=>{e.preventDefault();void run('preview');};
    get('Read').onclick=()=>run('read');
    get('Save').onclick=()=>run('save');
    get('Fields').onclick=e=>{
      const key=e.target.closest('[data-limit]')?.dataset.limit;
      if(!key||!report||busy||stale||offline()||!current())return;
      setUnit(get('-'+key),report.ranges[key][1]);
      edited();
    };
    get('Fields').oninput=e=>{
      if(e.target.matches('select')){
        const f=e.target.previousElementSibling;
        setUnit(f,readField(f),Number(e.target.value));
        sync();
      }else edited();
    };
    get('Fields').addEventListener('focusout',e=>{
      const amount=e.target.closest('.rpAmount');
      if(!amount||amount.contains(e.relatedTarget))return;
      const f=amount.querySelector('input'),v=readField(f);
      if(Number.isSafeInteger(v)&&v>0)setUnit(f,v);
    });
    for(const [id,source] of [['Default','defaults'],['Undo','values']])get(id).onclick=()=>{
      if(!current()||busy||!report)return;
      for(const f of inputs()){
        const v=report[source][f.name];
        if(dispatch)f.value=v;
        else setUnit(f,v);
      }
      edited();
    };
    const syncTransfers=transfers&&transferEditor(get('Transfer'),current,offline);
    sync();void run('read');
    return {root,current,sync(){sync();void refreshDisk();if(syncTransfers)syncTransfers();}};
  }
  return (panel,section)=>{
    if(session?.current()&&session.root.parentNode===panel)session.sync();
    else session=mount(panel,section);
  };
})();
