'use strict';

// Account-scoped controls. The browser never receives a service address,
// subscription topic or credential, and never talks to ntfy directly.
function followNotices(live){
  const modes=$('#noticeModes');
  return notificationDialog({
    dialog:$('#noticesDialog'),prefix:'notice',title:'手机提醒',path:'follows/notifications',
    live:()=>live()&&followOnline(),
    kind:{test:'测试提醒',finished:'任务结果',attention:'异常提醒'},
    defaults:{mode:'off'},
    validChoice:d=>['off','attention','finished'].includes(d.mode),
    choice:()=>({mode:modes.querySelector('input:checked')?.value}),
    select:d=>{for(const input of modes.querySelectorAll('input'))input.checked=input.value===d?.mode;},
    question:'向本账号的企业 ntfy 私有主题发送一条测试提醒？每 60 秒最多一次，不会更改提醒设置。'
  });
}

// Both account settings have independent revisions and cooldowns, but the
// same delivery states, lost-reply handling and lifecycle on mobile.
function notificationDialog({dialog,prefix,title,path,live,kind,defaults,validChoice,choice,select,question}){
  const el=id=>dialog.querySelector('#'+prefix+id);
  const modes=el('Modes'),setup=el('Setup'),guide=el('Guide'),delivery=el('Delivery');
  const last=el('Last'),status=el('Status'),hint=el('Hint'),actions=el('Actions');
  const test=el('Test'),save=el('Save'),reload=el('Reload');
  const settings=Object.keys(defaults);
  const matches=(a,b)=>settings.every(k=>a[k]===b[k]);
  const help={
    queued:'尚未发送，可以稍后刷新核对。',
    sending:'发送已开始，关闭提醒无法撤回本次投递。',
    accepted:'服务受理后，仍需在手机上确认是否收到。',
    rejected:'请管理员检查提醒服务与发布权限。',
    unknown:'请先核对手机，系统不会自动重发。'
  };
  const state={queued:'已排队',sending:'发送中',accepted:'服务已受理',rejected:'服务拒绝',unknown:'结果未确认'};
  const exact=(d,keys)=>d&&Object.keys(d).length===keys.length&&keys.every(k=>Object.hasOwn(d,k));
  const time=n=>fwCount(n)&&n<=8640000000000000;
  const valid=d=>{
    if(!exact(d,['available',...settings,'revision','last','testAfter','now'])||!time(d.now))return false;
    if(d.available===false)return matches(d,defaults)&&d.revision===null&&d.last===null&&d.testAfter===0;
    const line=d.last;
    return d.available===true&&!pool.demo&&fwToken(d.revision)&&validChoice(d)&&
      time(d.testAfter)&&(line===null||(exact(line,['kind','status','at'])&&time(line.at)&&
        typeof line.kind==='string'&&Object.hasOwn(kind,line.kind)&&typeof line.status==='string'&&Object.hasOwn(state,line.status)));
  };
  let session=null;

  function close(){
    if(!session)return;
    session.abort();
    session=null;
    if(dialog.open)dialog.close();
    guide.open=false;
    guide.hidden=modes.hidden=delivery.hidden=setup.hidden=last.hidden=status.hidden=actions.hidden=true;
    select(null);
    modes.disabled=test.disabled=save.disabled=reload.disabled=true;
    status.textContent=last.textContent=hint.textContent=setup.querySelector('h3').textContent='';
    test.textContent='发送测试';
    delete last.dataset.status;
  }
  function open(){
    if(!live()||dialog.open)return;
    close();
    const {signal}=session=new AbortController();
    const current=()=>!signal.aborted&&dialog.open&&live();
    let data=null,busy=false,until=0,remaining=5,poll,cooldown;
    const dirty=()=>data?.available&&!matches(choice(),data);
    function message(text='',error=false){
      status.textContent=text;
      status.hidden=!text;
      status.classList.toggle('noticeWarn',error);
    }
    function clearTimers(){
      clearTimeout(poll);
      clearTimeout(cooldown);
    }
    function buttons(){
      clearTimeout(cooldown);
      const seconds=Math.max(0,Math.ceil((until-performance.now())/1000));
      const disabled=busy||!data?.available;
      modes.disabled=disabled;
      save.disabled=disabled||!dirty();
      reload.disabled=busy||!!dirty();
      test.disabled=disabled||!!dirty()||seconds>0;
      test.textContent=seconds?seconds+' 秒后可测':'发送测试';
      if(seconds)cooldown=setTimeout(buttons,1000);
    }
    function schedule(){
      clearTimeout(poll);
      if(!dirty()&&remaining&&['queued','sending'].includes(data?.last?.status)){
        poll=setTimeout(()=>{remaining--;void sync(null,true);},3000);
      }
    }
    function render(result){
      data=result;
      until=data?.available?performance.now()+Math.max(0,data.testAfter-data.now):0;
      modes.hidden=delivery.hidden=last.hidden=actions.hidden=!data?.available;
      guide.hidden=!data;
      setup.hidden=!data||data.available;
      setup.querySelector('h3').textContent=setup.hidden?'':pool.demo?'演示环境不发送手机提醒':'当前账号尚未配置手机提醒';
      select(data?.available?data:null);
      hint.textContent=!data?.available?'':data.last?help[data.last.status]:'即使关闭提醒，也可以单独发送测试。';
      if(!data?.last){
        delete last.dataset.status;
        last.textContent=data?.available?'还没有投递记录':'';
        return;
      }
      const entry=data.last;
      last.dataset.status=entry.status;
      last.innerHTML=`<strong>${state[entry.status]}</strong> <span>${kind[entry.kind]} · ${esc(date(entry.at))}</span>`;
    }
    async function sync(body=null,automatic=false){
      if(!current()||busy||(!body&&dirty()))return;
      clearTimers();
      busy=true;
      if(!automatic)remaining=5;
      buttons();
      if(!automatic)message(body?'正在提交…':'正在核对'+title+'…');
      let warning='';
      try{
        if(body){
          try{
            const result=await request(path,body);
            if(!current())return;
            if(!valid(result)||!result.available||result.revision===body.revision||
              !matches(result,body.action==='test'?data:body)||
              (body.action==='test'&&(result.last?.kind!=='test'||result.testAfter<=result.now)))throw Error();
            render(result);
            message(body.action==='set'?'提醒设置已保存。':'测试请求已提交，请在手机上确认是否收到。');
            return;
          }catch(e){
            if(!current())return;
            warning=e.status===409?'设置已变化，请核对最新状态。':e.status===429?'测试过于频繁，请稍后再试。':
              '未能确认提交结果，请核对最新状态。';
            message(warning,true);
            // A write might already have committed. Only read back once.
          }
        }
        const result=await request(path);
        if(!current())return;
        if(!valid(result))throw Error();
        render(result);
        if(!automatic)message(warning,!!warning);
      }catch{
        if(!current())return;
        render(null);
        message(warning?'未能确认提交结果。请刷新核对，避免重复操作。':'暂时无法读取'+title+'，请刷新重试。',true);
      }finally{
        if(current()){
          busy=false;
          buttons();
          schedule();
        }
      }
    }

    signal.addEventListener('abort',clearTimers,{once:true});
    dialog.addEventListener('close',()=>{if(!dialog.open)close();},{signal});
    el('Close').addEventListener('click',close,{signal});
    reload.addEventListener('click',()=>void sync(),{signal});
    modes.addEventListener('change',()=>{
      if(busy||!current()||!data?.available)return;
      message(dirty()?'尚未保存。关闭窗口会放弃本次选择。':'',dirty());
      buttons();
      schedule();
    },{signal});
    save.addEventListener('click',()=>{
      if(current()&&!busy&&dirty())void sync({action:'set',...choice(),revision:data.revision});
    },{signal});
    test.addEventListener('click',()=>{
      if(!current()||busy||!data?.available||dirty()||test.disabled)return;
      if(confirm(question))
        void sync({action:'test',revision:data.revision});
    },{signal});
    dialog.showModal();
    dialog.scrollTop=0;
    void sync();
  }
  return {open,close};
}
