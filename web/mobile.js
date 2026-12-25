// Keep the bottom bar in sync with the existing role-filtered navigation.
(() => {
  const menu=$('#moreMenu'), more=$('#more'), bar=$('nav');
  const links=[...bar.querySelectorAll('a')];
  const narrow=matchMedia('(max-width:740px)');
  function arrange() {
    const visible=links.filter(a=>!a.hidden);
    const primary=visible.length<=5 ? visible : visible.filter(a=>(visible.some(x=>x.hash==='#overview')?['#overview','#nodes','#jobs','#apps']:visible.some(x=>x.hash==='#workbench')?['#workbench','#jobs','#chat','#results']:['#jobs','#chat','#drive','#results']).includes(a.hash));
    for(const a of links) a.classList.toggle('pocket',primary.includes(a));
    const others=visible.filter(a=>!primary.includes(a));
    more.hidden=!others.length;
    const current=others.find(a=>a.getAttribute('aria-current')==='page');
    more.classList.toggle('current',!!current);
    const notices=moduleNavigation.alerts(others);
    const label=current?'更多，当前为'+moduleNavigation.title(current.hash.slice(1)):'更多';
    more.setAttribute('aria-label',[label,...notices.map(n=>n.label)].join('，'));
    // An unread message may describe the same approval. Don't add unrelated counts.
    const badge=$('#moreCount');
    badge.hidden=!notices.length;
    badge.textContent=!notices.length?'':notices.length===1&&/^\d+\+?$/.test(notices[0].count)?notices[0].count:'!';
    if(menu.open && !others.length)menu.close();
    if(menu.open)for(const copy of menu.querySelectorAll('[data-counter]')){
      const source=document.getElementById(copy.dataset.counter);
      copy.hidden=source.hidden;
      copy.textContent=source.textContent;
      if(source.hasAttribute('aria-label'))copy.setAttribute('aria-label',source.getAttribute('aria-label'));
      else copy.removeAttribute('aria-label');
    }
    return others;
  }
  more.addEventListener('click',()=>{
    const items=moduleNavigation.menu(arrange());
    $('#moreLinks').replaceChildren(...items);
    if(items.length){
      menu.showModal();
      more.setAttribute('aria-expanded','true');
    }
  });
  menu.addEventListener('close',()=>{
    if(menu.open) return;
    more.setAttribute('aria-expanded','false');
    $('#moreLinks').replaceChildren();
  });
  $('#moreLinks').addEventListener('click',e=>{if(e.target.closest('a'))menu.close();});
  $('#closeMore').onclick=()=>menu.close();
  menu.addEventListener('click',e=>{
    const r=menu.getBoundingClientRect();
    if(e.target===menu&&(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom))menu.close();
  });
  narrow.addEventListener('change',()=>menu.close());
  const observer=new MutationObserver(arrange);
  for(const link of links) observer.observe(link,{attributes:true,attributeFilter:['hidden','aria-current']});
  for(const counter of bar.querySelectorAll(moduleNavigation.badgeSelector))
    observer.observe(counter,{childList:true,attributes:true,attributeFilter:['hidden','aria-label']});
  arrange();
  // A suspended mobile browser must refresh on return, independent of its throttled timers.
  function resume(){
    if(document.hidden) return;
    if(!pool){
      if(!syncing && !$('#reconnect').hidden && sessionStorage.getItem(tokenKey))refresh();
      return;
    }
    if(!pool.demo && !sessionStorage.getItem(tokenKey)) return signOut();
    if(!syncing && !submitting) refresh();
  }
  document.addEventListener('visibilitychange',resume);
  window.addEventListener('pageshow',event=>{if(event.persisted)resume();});
  window.addEventListener('offline',()=>{
    // Only a poll started after this outage can confirm reconnection.
    // A delayed response must not reopen data that markStale just cleared.
    if(pool)version++;
    markStale();
  });
  window.addEventListener('online',resume);
})();
