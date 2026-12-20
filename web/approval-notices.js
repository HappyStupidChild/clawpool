'use strict';

function approvalNoticesEntry(){
  return isAdmin()?`<button type="button" class="simple" data-action="approvalNotices"
    aria-haspopup="dialog" aria-controls="approvalNoticesDialog">${icon('bell')}审批提醒</button>`:'';
}

function expiryNoticesEntry(){
  return isAdmin()?`<button type="button" class="simple" data-action="expiryNotices"
    aria-haspopup="dialog" aria-controls="expiryNoticesDialog">${icon('clock')}到期提醒</button>`:'';
}

function adminNoticeDialog(pages,settings){
  const live=()=>pool&&isAdmin()&&pages.includes(page)&&!document.hidden&&
    $('#warning').hidden&&activeToken===sessionStorage.getItem(tokenKey);
  const panel=notificationDialog({...settings,live});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)panel.close();});
  window.addEventListener('pagehide',panel.close);
  window.addEventListener('storage',e=>{if(e.key===tokenKey||e.key===null)panel.close();});
  return {close:panel.close,open(){
    if(!pool||!isAdmin())return;
    if(!$('#warning').hidden)return toast('正在重连，恢复后请重新打开'+settings.title+'。');
    panel.open();
  }};
}

function initializeApprovalNotices(){
  const apps=$('#anApps'),operations=$('#anOperations');
  return adminNoticeDialog(['apps','commands'],{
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

function initializeExpiryNotices(){
  const enabled=$('#enEnabled'),review=$('#enReview');
  const panel=adminNoticeDialog(['apps'],{
    dialog:$('#expiryNoticesDialog'),prefix:'en',title:'到期提醒',path:'expiry-notifications',
    kind:{test:'测试提醒',expiry:'应用到期'},
    defaults:{enabled:false},
    validChoice:d=>typeof d.enabled==='boolean',
    choice:()=>({enabled:enabled.checked}),
    select:d=>{enabled.checked=d?.enabled??false;},
    question:'向本账号的企业 ntfy 私有主题发送一条到期测试提醒？每 60 秒最多一次，不更改提醒设置或应用令牌。'
  });
  review.addEventListener('click',event=>{
    if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();
    if(!pool||!isAdmin()||page!=='apps'||!$('#warning').hidden)return;
    if(!$('#enSave').disabled&&!confirm('到期提醒尚未保存，放弃本次选择并打开到期巡检？'))return;
    panel.close();
    // Notices cover all applications. A previous keyword must not hide a
    // matching grant, even when navigating back to the very same fragment.
    if(location.hash===review.hash)history.replaceState(null,'',review.hash);
    else{
      history.replaceState(appMarker(location.hash),'',location.hash);
      history.pushState(null,'',review.hash);
    }
    route();
  });
  return panel;
}
