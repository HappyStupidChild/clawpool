'use strict';

function approvalNoticesEntry(){
  return isAdmin()?`<button type="button" class="simple" data-action="approvalNotices"
    aria-haspopup="dialog" aria-controls="approvalNoticesDialog">${icon('bell')}审批提醒</button>`:'';
}

function expiryNoticesEntry(){
  return isAdmin()?`<button type="button" class="simple" data-action="expiryNotices"
    aria-haspopup="dialog" aria-controls="expiryNoticesDialog">${icon('clock')}到期提醒</button>`:'';
}

function outageNoticesEntry(){
  return canOperate()?`<button type="button" class="simple" data-action="outageNotices"
    aria-haspopup="dialog" aria-controls="outageNoticesDialog">${icon('bell')}离线提醒</button>`:'';
}

function staffNoticeDialog(pages,eligible,settings){
  const live=()=>pool&&eligible()&&pages.includes(page)&&!document.hidden&&
    $('#warning').hidden&&activeToken===sessionStorage.getItem(tokenKey);
  const panel=notificationDialog({...settings,live});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)panel.close();});
  window.addEventListener('pagehide',panel.close);
  window.addEventListener('storage',e=>{if(e.key===tokenKey||e.key===null)panel.close();});
  return {close:panel.close,open(){
    if(!pool||!eligible())return;
    if(!$('#warning').hidden)return toast('正在重连，恢复后请重新打开'+settings.title+'。');
    panel.open();
  }};
}

function initializeApprovalNotices(){
  const apps=$('#anApps'),operations=$('#anOperations');
  return staffNoticeDialog(['apps','commands'],isAdmin,{
    dialog:$('#approvalNoticesDialog'),prefix:'an',title:'审批提醒',path:'approval-notifications',
    kind:{test:'测试提醒',apps:'应用审批',operations:'运维审批',both:'应用与运维审批'},
    defaults:{apps:false,operations:false},
    validChoice:d=>typeof d.apps==='boolean'&&typeof d.operations==='boolean',
    choice:()=>({apps:apps.checked,operations:operations.checked}),
    select:d=>{
      apps.checked=d?.apps??false;
      operations.checked=d?.operations??false;
    },
    question:'向本账号的企业 ntfy 私有主题发送一条审批测试提醒？每 60 秒最多一次，不更改设置或审批请求。'
  });
}

function inspectionNoticeDialog(destination,eligible,settings){
  const {prefix,title}=settings;
  const enabled=$('#'+prefix+'Enabled'),review=$('#'+prefix+'Review'),save=$('#'+prefix+'Save');
  const panel=staffNoticeDialog([destination],eligible,{
    ...settings,
    defaults:{enabled:false},
    validChoice:d=>typeof d.enabled==='boolean',
    choice:()=>({enabled:enabled.checked}),
    select:d=>{enabled.checked=d?.enabled??false;}
  });
  review.addEventListener('click',event=>{
    if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();
    if(!pool||!eligible()||page!==destination||!$('#warning').hidden||
       activeToken!==sessionStorage.getItem(tokenKey)||document.hidden)return;
    if(!save.disabled&&!confirm(title+'尚未保存，放弃本次选择并打开'+review.textContent+'？'))return;
    panel.close();
    // Notices cover the entire list. Drop any earlier filters even when
    // navigating back to the very same fragment.
    if(location.hash===review.hash)history.replaceState(null,'',review.hash);
    else{
      if(destination==='apps')history.replaceState(appMarker(location.hash),'',location.hash);
      history.pushState(null,'',review.hash);
    }
    route();
  });
  return panel;
}

function initializeExpiryNotices(){
  return inspectionNoticeDialog('apps',isAdmin,{
    dialog:$('#expiryNoticesDialog'),prefix:'en',title:'到期提醒',path:'expiry-notifications',
    kind:{test:'测试提醒',expiry:'应用到期'},
    question:'向本账号的企业 ntfy 私有主题发送一条到期测试提醒？每 60 秒最多一次，不更改提醒设置或应用令牌。'
  });
}

function initializeOutageNotices(){
  return inspectionNoticeDialog('connections',canOperate,{
    dialog:$('#outageNoticesDialog'),prefix:'on',title:'离线提醒',path:'outage-notifications',
    kind:{test:'测试提醒',outage:'设备离线'},
    question:'向本账号的企业 ntfy 私有主题发送一条离线测试提醒？每 60 秒最多一次，不更改设置或设备状态。'
  });
}
