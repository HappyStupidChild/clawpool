'use strict';
// One registry for the desktop switcher and the phone's expanded menu.
// Existing anchors retain their badges, accessible names and deep links.
const moduleNavigation=(()=>{
  const catalog=[
    ['work','工作台','home',['overview','workbench','messages','sent','following','results','progress']],
    ['assist','AI 助手','ocIcon',['chat','chat/groups','management/oncall']],
    ['staff','AI 员工','people',['staff','agents','teams','users/positions','skillMarket']],
    ['tasks','任务协作','flow',['jobs','queue','teams/projects','workflows','studio','automation']],
    ['resources','资源中心','server',['nodes','openclaw','remote','commands','connections','models','drive']],
    ['knowledge','知识中心','file',['knowledge','files']],
    ['business','应用中心','plug',['marketplace','apps','apiCenter','appOrders']],
    ['metrics','数据中心','usage',['analytics','analytics/cost','analytics/staff','usage','load','executions']],
    ['system','系统管理','settingsGear',['management','users','users/departments','management/backups','certificates','events']]
  ];
  const extra={
    'chat/groups':['智能体群聊','people'],'teams/projects':['项目管理','flow'],
    marketplace:['应用市场','plug'],analytics:['使用分析','usage'],'analytics/cost':['成本分析','file'],'analytics/staff':['员工绩效','people'],
    skillMarket:['技能市场','plug'],apiCenter:['API 管理','controls'],remote:['远程管理','workerIcon'],automation:['自动化中心','clock'],studio:['工作流画布','flow'],knowledge:['企业知识库','roleIcon'],staff:['员工档案','people'],sent:['我的派单','jobs'],results:['结果中心','check'],progress:['任务进度','clock'],
    'openclaw/templates':['运行模板','controls'],'openclaw/moves':['智能体迁移','agentsIcon'],
    'management/oncall':['值班助手','events'],teams:['团队协作','people'],'users/positions':['岗位管理','roleIcon'],
    connections:['接入诊断','controls'],appOrders:['应用工单','jobs'],load:['负载分析','usage'],executions:['执行记录','clock'],
    'users/departments':['部门管理','orgIcon'],'management/backups':['备份管理','backupIcon']
  };
  const root=document.getElementById('moduleBar'),nav=document.getElementById('destinations'),more=document.getElementById('more');
  const anchors=new Map(),buttons=new Map(),labels=new Map();
  const desktop=matchMedia('(min-width:741px)');
  let selected='',active='';
  const symbol=name=>`<svg class="icon" aria-hidden="true"><use href="#${name}"/></svg>`;
  for(const [group,label,glyph,routes] of catalog){
    const b=document.createElement('button');
    b.type='button';b.dataset.module=group;b.hidden=true;
    b.innerHTML=symbol(glyph)+'<span>'+label+'</span>';
    b.setAttribute('aria-controls','destinations');
    b.onclick=()=>choose(group);
    buttons.set(group,b);labels.set(group,label);root.append(b);
    for(const route of routes){
      let a=nav.querySelector(`a[href="#${route}"]`);
      if(!a){
        const [name,icon]=extra[route];
        a=document.createElement('a');a.href='#'+route;a.hidden=true;
        a.innerHTML=symbol(icon)+name;a.dataset.title=name;
      }
      a.dataset.section=group;
      nav.insertBefore(a,more);
      anchors.set(route,a);
    }
  }
  const list=group=>[...anchors.values()].filter(a=>!a.hidden&&a.dataset.section===group);
  // Earlier project bookmarks use #teams/<project UUID>. Keep the link intact
  // while selecting the same workspace and heading as #teams/projects/<UUID>.
  const section=route=>/^teams\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(route)?'teams/projects':route;
  function title(route){
    route=section(route);
    if(route==='jobs'&&role()==='employee')return '我的任务';
    return extra[route]?.[0]||titles[route];
  }
  const badgeSelector='#cmBadge,#pendingCount,#appCount,#followBadge,#msgBadge';
  function alerts(links){
    return links.map(a=>a.querySelector(badgeSelector)).filter(b=>b&&!b.hidden).map(b=>{
      const count=b.textContent;
      const label=b.getAttribute('aria-label')||({cmBadge:'证书异常',pendingCount:count+' 条运维待审批',appCount:count+' 条应用待审批'})[b.id];
      return {count,label};
    });
  }
  function choose(group){
    if(!group||!buttons.has(group)||buttons.get(group).hidden)return;
    selected=group;
    for(const [g,b] of buttons){
      b.setAttribute('aria-pressed',String(g===group));
      b.classList.toggle('hasPage',g===active);
    }
    for(const a of anchors.values())a.classList.toggle('inSection',a.dataset.section===group);
    nav.setAttribute('aria-label',desktop.matches?labels.get(group)+'子菜单':'主导航');
  }
  function configure(){
    for(const [route,a] of anchors){
      const allowed=canOpen(route.split('/')[0])&&!(pool.demo&&route.startsWith('users/'));
      if(a.hidden===allowed)a.hidden=!allowed;
    }
    for(const [group,b] of buttons){
      const links=list(group);
      b.hidden=links.length===0;
      const notices=alerts(links);
      b.classList.toggle('hasAlert',notices.length>0);
      b.setAttribute('aria-label',[labels.get(group),...notices.map(n=>n.label)].join('，'));
    }
  }
  function sync(){
    const exact=section(location.hash.slice(1).split('/').slice(0,2).join('/'));
    const alias=page==='operationBatches'?'commands':page==='coverage'?coverageOrigin:page;
    const route=anchors.has(exact)&&!anchors.get(exact).hidden&&exact.startsWith(page+'/')?exact:alias;
    const link=anchors.get(route)||anchors.get(page);
    for(const a of anchors.values()){
      if(a===link)a.setAttribute('aria-current','page');
      else a.removeAttribute('aria-current');
    }
    active=link?.dataset.section||[...buttons].find(([,b])=>!b.hidden)?.[0];
    choose(active);
  }
  root.addEventListener('keydown',e=>{
    const keys=['ArrowLeft','ArrowRight','Home','End','ArrowDown'];
    if(!keys.includes(e.key)||!e.target.dataset.module)return;
    e.preventDefault();
    if(e.key==='ArrowDown'){
      // Tab can move focus without selecting a different module.
      choose(e.target.dataset.module);
      return list(selected)[0]?.focus();
    }
    const items=[...buttons.values()].filter(b=>!b.hidden);
    const i=items.indexOf(e.target);
    const next=items[e.key==='Home'?0:e.key==='End'?items.length-1:(i+items.length+(e.key==='ArrowLeft'?-1:1))%items.length];
    next.focus();choose(next.dataset.module);
  });
  root.parentElement.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&desktop.matches){choose(active);buttons.get(active)?.focus();}
  });
  document.addEventListener('pointerdown',e=>{
    if(selected!==active&&!e.target.closest('.topbar'))choose(active);
  });
  desktop.addEventListener('change',()=>choose(active));
  function menu(links){
    const groupItems=[];
    let prev='';
    for(const link of links){
      const section=link.dataset.section;
      if(prev!==section){
        const title=document.createElement('h3');title.textContent=labels.get(section);
        groupItems.push(title);prev=section;
      }
      const copy=link.cloneNode(true);
      const badge=copy.querySelector(badgeSelector);
      if(badge)badge.dataset.counter=badge.id;
      for(const e of copy.querySelectorAll('[id]'))e.removeAttribute('id');
      groupItems.push(copy);
    }
    return groupItems;
  }
  const glyph=route=>extra[route]?.[1];
  return {configure,sync,menu,title,glyph,alerts,badgeSelector};
})();
