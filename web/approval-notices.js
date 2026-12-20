'use strict';

function approvalNoticesEntry(){
  return isAdmin()?`<button type="button" class="simple" data-action="approvalNotices"
    aria-haspopup="dialog" aria-controls="approvalNoticesDialog">${icon('bell')}审批提醒</button>`:'';
}

function initializeApprovalNotices(){
  const apps=$('#anApps'),operations=$('#anOperations');
  const panel=notificationDialog({
    dialog:$('#approvalNoticesDialog'),prefix:'an',title:'审批提醒',path:'approval-notifications',
    live:()=>pool&&isAdmin()&&(page==='apps'||page==='commands')&&!document.hidden&&
      $('#warning').hidden&&activeToken===sessionStorage.getItem(tokenKey),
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
  document.addEventListener('visibilitychange',()=>{if(document.hidden)panel.close();});
  window.addEventListener('pagehide',panel.close);
  window.addEventListener('storage',e=>{if(e.key===tokenKey||e.key===null)panel.close();});
  return {close:panel.close,open(){
    if(!pool||!isAdmin())return;
    if(!$('#warning').hidden)return toast('正在重连，恢复后请重新打开审批提醒。');
    panel.open();
  }};
}
