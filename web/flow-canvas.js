'use strict';

// The ordered form is the executable graph. Coordinates are presentation only.
function installFlowCanvas(draft){
  const rows=draft.querySelector('#steps'),dialog=draft.closest('dialog');
  const all=()=>[...rows.children],field=(row,key)=>row.querySelector('[name="'+key+'"]');
  const name=draft.querySelector('label'),add=draft.querySelector('[data-action=addStep]');
  const note=name.nextElementSibling,sample=draft.querySelector('.wfDemoHint');
  const btn=(id,text,title=text)=>`<button type="button" id="fc${id}" title="${title}" aria-label="${title}">${text}</button>`;
  name.className='fcName';
  field(draft,'name').placeholder='输入流程名称';
  const tools=document.createElement('div');
  tools.className='fcTop';
  tools.innerHTML=`<span id="fcCount"></span>${btn('Mode','表单','切换画布和表单')}`;
  tools.prepend(name);
  const body=document.createElement('div');
  body.className='fcBody';
  body.innerHTML=`<section id="fcBoard" aria-label="工作流画布">
    <svg id="fcScene" xmlns="http://www.w3.org/2000/svg" role="group" aria-label="拖动节点调整位置，从输出圆点拖至另一节点可调整执行顺序">
      <defs>
        <pattern id="fcGrid" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1.05" fill="#ced8e6"/></pattern>
        <marker id="fcArrow" viewBox="0 0 8 8" markerWidth="6" markerHeight="6" refX="7" refY="4" orient="auto"><path fill="#7391d3" d="M0 0 8 4 0 8Z"/></marker>
      </defs>
      <rect width="100%" height="100%" fill="url(#fcGrid)"/>
      <g id="fcWorld"><g id="fcWires"></g><g id="fcCards"></g><path id="fcDraw" fill="none" stroke="#295dec" stroke-width="2.5" stroke-dasharray="5 4"/></g>
    </svg>
    <div class="fcAdd">${btn('Agent','＋ 智能体','在所选步骤后新增智能体')}${btn('Role','＋ 岗位','在所选步骤后新增岗位')}</div>
    <div class="fcZoom">${btn('Minus','−','缩小')}<output id="fcPercent"></output>${btn('Plus','＋','放大')}${btn('Fit','适配','适配画布')}${btn('Layout','自动布局')}</div>
    <span id="fcMessage" role="status"></span>
  </section><section id="fcInspector" aria-label="步骤设置"></section>`;
  const at=id=>body.querySelector('#fc'+id);
  const inspector=at('Inspector'),board=at('Board'),svg=at('Scene'),world=at('World');
  const cards=at('Cards'),wires=at('Wires'),message=at('Message');
  inspector.append(rows,add,note);
  if(sample){sample.textContent='演示草稿 · 启动后模拟执行';tools.insertBefore(sample,tools.children[1]);}
  draft.append(tools,body);
  const mode=tools.querySelector('#fcMode');
  const handoffs=flowHandoffs(draft,inspector,draw);
  const xy=new WeakMap(),width=192;
  let height=108;
  let selected=all()[0],scale=1,dx=0,dy=0,drag=null,timer,auto=true,compact=false,known=all();
  const hint=()=>groups().length<all().length?'同组并行，全部成功后继续 · 用工具栏添加步骤':compact?'拖动节点排版 · 点连线加步骤':'拖动节点排版，拖出右侧圆点连接下一步';
  function say(text){
    clearTimeout(timer);
    message.textContent=text||hint();
    message.toggleAttribute('data-feedback',!!text);
    if(text)timer=setTimeout(()=>say(),3600);
  }
  function project(){
    world.setAttribute('transform',`translate(${dx} ${dy}) scale(${scale})`);
    at('Grid').setAttribute('patternTransform',`translate(${dx} ${dy}) scale(${Math.max(scale,.65)})`);
    at('Percent').textContent=Math.round(scale*100)+'%';
    at('Minus').disabled=scale<=.15;
    at('Plus').disabled=scale>=1.8;
  }
  function zoom(factor,x=board.clientWidth/2,y=board.clientHeight/2){
    const next=Math.min(1.8,Math.max(.15,scale*factor));
    dx=x-(x-dx)*next/scale;dy=y-(y-dy)*next/scale;
    scale=next;project();
  }
  function ends(){
    const nodes=all().map(row=>({...xy.get(row),w:width,h:height}));
    const first=nodes[0],last=nodes.at(-1);
    if(compact){
      nodes[0].first=true;nodes.at(-1).last=true;
      return [{x:first.x-88,y:first.y+11,w:52,h:32,last:true},...nodes,
        {x:last.x+width+36,y:last.y+11,w:52,h:32,first:true}];
    }
    const start={x:first.x-155,y:first.y+31};
    const end={x:last.x+width+59,y:last.y+31};
    return [{...start,w:96,h:46},...nodes,{...end,w:96,h:46}];
  }
  function fit(){
    const points=ends(),left=Math.min(...points.map(p=>p.x)),top=Math.min(...points.map(p=>p.y));
    const right=Math.max(...points.map(p=>p.x+p.w)),bottom=Math.max(...points.map(p=>p.y+p.h));
    scale=Math.max(.15,Math.min(1.15,(board.clientWidth-(compact?20:42))/(right-left),(board.clientHeight-(compact?98:115))/(bottom-top)));
    dx=(board.clientWidth-(left+right)*scale)/2;
    dy=(board.clientHeight-(top+bottom)*scale)/2;
    project();
  }
  function groups(){
    const sets=[];
    all().forEach((row,i)=>{
      if(!i||!field(row,'parallel').checked)sets.push([]);
      sets.at(-1).push(i+1);
    });
    return sets;
  }
  function layout(){
    auto=true;
    const list=all();
    const sets=groups();
    if(sets.length<list.length){
      sets.forEach((set,g)=>set.forEach((id,i)=>{
        const lane=i-(set.length-1)/2;
        xy.set(list[id-1],compact?{x:lane*220,y:g*132}:{x:g*324,y:lane*156});
      }));
      draw();fit();return;
    }
    list.forEach((row,i)=>{
      const line=Math.floor(i/3);
      xy.set(row,compact?{x:0,y:i*94}:{x:i%3*278,y:line*320+(i%3===1?114:0)});
    });
    draw();fit();
  }
  function focus(row,sidebar=false){
    if(!row||!xy.has(row))return;
    selected=row;
    all().forEach((r,i)=>{
      r.classList.toggle('fcActive',r===row);
      cards.children[i+1]?.classList.toggle('isActive',r===row);
      cards.children[i+1]?.setAttribute('aria-pressed',String(r===row));
    });
    if(sidebar){
      inspector.scrollTop+=row.getBoundingClientRect().top-inspector.getBoundingClientRect().top-12;
    }else if(!board.hidden){
      const p=xy.get(row),x=dx+(p.x+width/2)*scale,y=dy+(p.y+height/2)*scale;
      if(x<width*scale/2||x>board.clientWidth-width*scale/2||y<42||y>board.clientHeight-42){
        dx+=board.clientWidth/2-x;dy+=board.clientHeight/2-y;project();
      }
    }
  }
  const out=p=>compact&&!p.last?[p.x+p.w/2,p.y+p.h]:[p.x+p.w,p.y+p.h/2];
  const input=p=>compact&&!p.first?[p.x+p.w/2,p.y]:[p.x,p.y+p.h/2];
  function curve([x,y],[a,b]){
    const vertical=compact&&Math.abs(y-b)>1;
    const dist=vertical?Math.abs(b-y):Math.abs(a-x),length=Math.max(12,dist*.42);
    return vertical?`M${x} ${y} C${x} ${y+length},${a} ${b-length},${a} ${b}`:
      `M${x} ${y} C${x+length} ${y},${a-length} ${b},${a} ${b}`;
  }
  function position(){
    const list=ends(),edges=[],sets=groups();
    const branched=sets.length<list.length-2;
    const graph=[[0],...sets,[list.length-1]];
    list.forEach((p,i)=>{
      cards.children[i].setAttribute('transform',`translate(${p.x} ${p.y})`);
      if(!i)return;
      if(branched){
        const g=graph.findIndex(set=>set.includes(i));
        for(const prev of graph[g-1]){
          const a=out(list[prev]),b=input(p);
          edges.push(`<path data-from="${prev}" data-to="${i}" fill="none" stroke="#467bb9" stroke-width="2" d="${curve(a,b)}" marker-end="url(#fcArrow)"/>`);
        }
        return;
      }
      const a=out(list[i-1]),b=input(p);
      edges.push(`<path fill="none" stroke="#7695d5" stroke-width="2.2" d="${curve(a,b)}" marker-end="url(#fcArrow)"/>`);
      if(list.length<14){
        edges.push(`<g data-insert="${i-1}" role="button" tabindex="0" aria-label="${i===1?'在第一步前插入':'在第 '+(i-1)+' 步后插入'}" transform="translate(${(a[0]+b[0])/2} ${(a[1]+b[1])/2})">
          <circle r="18" fill="transparent"/><circle r="10" fill="#fff" stroke="#90a9dc"/><path d="M-4 0H4 M0 -4V4" stroke="#325cbd" stroke-width="1.7"/></g>`);
      }
    });
    wires.innerHTML=edges.join('');
  }
  function limited(value,n){
    let count=0,result='';
    for(const c of value){
      count+=c.codePointAt(0)>255?2:1;
      if(count>n)return esc(result+'…');
      result+=c;
    }
    return esc(result);
  }
  const terminal=(title,color,mark)=>compact?`<g class="fcTerminal"><rect width="52" height="32" rx="12" fill="#fff" stroke="#bfcee1"/>
    <text x="26" y="21" text-anchor="middle" font-size="14" font-weight="600" fill="${color}">${title}</text></g>`:`<g class="fcTerminal">
    <rect width="96" height="46" rx="13" fill="#fff" stroke="#cdd9e9"/>
    <circle cx="24" cy="23" r="12" fill="${color}"/><path d="${mark}" fill="white"/>
    <text x="45" y="28" font-size="15" font-weight="600" fill="#233454">${title}</text></g>`;
  function draw(){
    handoffs.sync();
    const list=all();
    if(list.some(row=>!xy.has(row)))return;
    tools.querySelector('#fcCount').textContent=list.length+' / 12 步';
    at('Agent').disabled=at('Role').disabled=list.length>=12;
    cards.innerHTML=terminal('开始','#158773','M21 17L29 23 21 29Z')+list.map((row,i)=>{
      const s=flowStepRoute(row),role=s.byRole,{label,problem,ruleProblem}=handoffs.get(row);
      const {member,device}=flowTargetLabel(s);
      const title=limited(member||'待选择',18),valid=s.agent&&field(row,'prompt').value.trim();
      const assignment=s.pin?s.pin+(device!==s.pin?' · '+findNode(s.pin)?.name:''):s.agent?'自动调度':'待填写';
      const rule=readRules(row);
      const kind=[rule.parallel?'并行':'',rule.approval?'审批':'',rule.delaySeconds?'等待':'',rule.ifContains?'条件':''].filter(Boolean).join('·');
      const color=kind?'#087c71':role?'#704bc5':'#235acf';
      const glyph=role?'M4 9H20V20H4Z M9 9V5H15V9 M4 14H20 M12 13V16':'M4 8H20V20H4Z M12 8V4 M9 13V15 M15 13V15';
      const description=esc('步骤 '+(i+1)+'，'+(role?'岗位':'智能体')+' '+(member||'待选择')+'，'+
        (s.pin?'指定设备 '+device:'自动调度')+'，交接与产出 '+label+(ruleProblem?'，并行、等待与条件待核对':''));
      return `<g class="fcNode${problem?' fcIssue':''}${row===selected?' isActive':''}" data-fc-node="${i}" tabindex="0" role="button" aria-pressed="${row===selected}" aria-label="${description}">
        <title>${description}</title>
        <rect class="fcCard" width="192" height="${height}" rx="14"/>
        <rect x="13" y="13" width="29" height="29" rx="9" fill="${color}"/>
        <path d="${glyph}" transform="translate(15.5 15)" stroke-linejoin="round" stroke-linecap="round" fill="none" stroke="white" stroke-width="1.7"/>
        ${compact?`<text x="50" y="23" font-size="15" font-weight="600" fill="#203655">${limited(member||(role?'待选岗位':'待选智能体'),12)}</text>
        <text x="177" y="22" text-anchor="end" font-size="12" fill="#647796">${String(i+1).padStart(2,'0')}</text>
        <text x="50" y="41" fill="#536888" font-size="12">${kind|| (role?'岗位':'智能体')} · ${limited(assignment,12)}</text>`:`
        <text x="51" y="33" font-size="14" font-weight="600" fill="#203655">${kind||(role?'岗位分配':'智能体')}</text>
        <text x="172" y="32" text-anchor="end" font-size="13" fill="#667894">${String(i+1).padStart(2,'0')}</text>
        <text x="15" y="64" font-size="15" font-weight="600" fill="${color}">${title}</text>
        <circle cx="18" cy="87" r="3.4" fill="${valid?'#159476':'#cf811d'}"/>
        <text x="28" y="91" fill="#566b88" font-size="12">${limited(assignment,18)}</text>`}
        <circle cx="${compact&&i?96:0}" cy="${compact&&i?0:height/2}" r="5.2" fill="white" stroke="#90a7ce" stroke-width="2"/>
        <circle data-out="" cx="${compact&&i!==list.length-1?96:192}" cy="${compact&&i!==list.length-1?height:height/2}" r="7" fill="#3463dd" stroke="#fff" stroke-width="2"/>
        </g>`;
    }).join('')+terminal('结束','#566985','M20 19H28V27H20Z');
    list.forEach((row,i)=>{
      if(!row.querySelector('.fcMove')){
        row.querySelector('.entry').insertAdjacentHTML('beforeend','<span class="fcMove"><button type="button" data-fc-move="-1" aria-label="上移一步">↑</button><button type="button" data-fc-move="1" aria-label="下移一步">↓</button></span>');
      }
      row.querySelector('[data-fc-move="-1"]').disabled=i===0;
      row.querySelector('[data-fc-move="1"]').disabled=i===list.length-1;
      row.classList.toggle('fcActive',row===selected);
    });
    position();
  }

  // A connection moves a whole form row, including its instructions and routing constraints.
  // Keep positional layout independent of executable order.
  function order(row,after){
    if(row===after||!rows.contains(row))return;
    const old=all(),points=old.map(r=>xy.get(r));
    if(after)after.after(row);else rows.prepend(row);
    all().forEach((r,i)=>xy.set(r,points[i]));
    known=all();stepLabels();if(groups().length<known.length)layout();else draw();focus(row,true);
    say('已调整执行顺序 · 第 '+(known.indexOf(row)+1)+' 步');
  }
  function insert(index,role=false){
    if(all().length>=12)return;
    const next=all()[index];addStep();
    const row=rows.lastElementChild;
    if(next)rows.insertBefore(row,next);
    if(role){
      field(row,'route').value='role';
      field(row,'route').dispatchEvent(new Event('change'));
    }
    selected=row;known=all();stepLabels();layout();focus(row,true);
    say('已插入第 '+(index+1)+' 步');
  }
  at('Agent').onclick=()=>insert(all().indexOf(selected)+1);
  at('Role').onclick=()=>insert(all().indexOf(selected)+1,true);
  at('Layout').onclick=layout;
  at('Fit').onclick=fit;
  at('Plus').onclick=()=>zoom(1.2);
  at('Minus').onclick=()=>zoom(1/1.2);
  mode.onclick=()=>{
    board.hidden=!board.hidden;
    body.classList.toggle('listOnly',board.hidden);
    mode.textContent=board.hidden?'画布':'表单';
    if(!board.hidden)requestAnimationFrame(()=>{fit();focus(selected,true)});
  };
  const change=e=>{
    const row=e.target.closest('.flowStep');
    if(!row||!xy.has(row)||e.target.closest('.wfStepInputs'))return;
    selected=row;if(e.target.name==='parallel')layout();else draw();
  };
  rows.addEventListener('input',change);
  rows.addEventListener('change',change);
  rows.addEventListener('focusin',e=>focus(e.target.closest('.flowStep')));
  rows.addEventListener('click',e=>{
    const target=e.target.closest('[data-fc-move]');
    if(!target)return;
    const row=target.closest('.flowStep'),i=all().indexOf(row);
    if(target.dataset.fcMove==='1')order(row,all()[i+1]);
    else order(row,all()[i-2]);
  });
  const changes=new MutationObserver(()=>{
    const list=all();
    if(known.length===list.length&&known.every((r,i)=>list[i]===r))return;
    const oldIndex=known.indexOf(selected);
    selected=list.find(r=>!known.includes(r))||(list.includes(selected)?selected:list[Math.min(list.length-1,Math.max(oldIndex,0))]);
    known=list;layout();focus(selected,true);
  });
  changes.observe(rows,{childList:true});
  const local=e=>{const b=svg.getBoundingClientRect();return [e.clientX-b.left,e.clientY-b.top]};
  const point=e=>{const [x,y]=local(e);return [(x-dx)/scale,(y-dy)/scale]};
  const pick=e=>e?.closest?.('[data-fc-node]');
  svg.addEventListener('wheel',e=>{
    if(drag)return;
    e.preventDefault();
    if(e.ctrlKey||e.metaKey)zoom(Math.exp(-e.deltaY/180),...local(e));
    else {dx-=e.deltaX;dy-=e.deltaY;project();}
  },{passive:false});
  svg.onpointerdown=e=>{
    if(drag||e.button!==0||draft.inert)return;
    const plus=e.target.closest('[data-insert]');
    const node=pick(e.target),row=node&&all()[Number(node.dataset.fcNode)];
    const link=e.target.hasAttribute('data-out');
    if(row)focus(row,true);
    const p=row?xy.get(row):{x:dx,y:dy};
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,base:{...p},row,link,plus,auto};
    svg.setPointerCapture(e.pointerId);
    if(link)say('拖到目标节点，将目标移到本步之后');
  };
  svg.onpointermove=e=>{
    if(!drag||drag.id!==e.pointerId||draft.inert)return;
    const {base,row,link,plus}=drag;
    const x=e.clientX-drag.x,y=e.clientY-drag.y;
    if(!drag.moved&&Math.hypot(x,y)<4)return;
    drag.moved=true;
    if(link){
      const origin=out({...xy.get(row),w:width,h:height,last:row===rows.lastElementChild});
      at('Draw').setAttribute('d',curve(origin,point(e)));
      const to=pick(document.elementFromPoint(e.clientX,e.clientY));
      for(const g of cards.children)g.classList.toggle('fcTo',g===to);
    }else if(row){
      auto=false;
      xy.set(row,{x:base.x+x/scale,y:base.y+y/scale});position();
    }else if(!plus){dx=base.x+x;dy=base.y+y;project();}
  };
  function finish(e){
    if(!drag||drag.id!==e.pointerId)return;
    const {row,link,plus,moved,base,auto:wasAuto}=drag;drag=null;
    at('Draw').removeAttribute('d');
    for(const g of cards.children)g.classList.remove('fcTo');
    if(row&&!rows.contains(row))return;
    if(e.type!=='pointerup'||draft.inert){
      // A phone gesture or a lost pointer must not leave an overlapping
      // node or a partially panned canvas after an interrupted drag.
      if(moved&&!link&&!plus){
        if(row){xy.set(row,base);auto=wasAuto;position();}
        else{dx=base.x;dy=base.y;project();}
      }
      return;
    }
    if(plus&&!moved)insert(Number(plus.dataset.insert));
    else if(link&&moved){
      const target=pick(document.elementFromPoint(e.clientX,e.clientY));
      const next=target&&all()[Number(target.dataset.fcNode)];
      if(next&&next!==row)order(next,row);else say('连线未改变，请拖到另一个步骤');
    }else if(row&&moved){
      const p=xy.get(row);
      if(all().some(r=>r!==row&&Math.abs(xy.get(r).x-p.x)<width+8&&Math.abs(xy.get(r).y-p.y)<height+8)){
        xy.set(row,base);auto=wasAuto;position();say('节点不能重叠，请移到空白处');
      }
    }
  }
  svg.onpointerup=svg.onpointercancel=svg.onlostpointercapture=finish;
  svg.onkeydown=e=>{
    if(!['Enter',' '].includes(e.key))return;
    e.preventDefault();
    const target=e.target.closest('[data-insert]');
    if(target)return insert(Number(target.dataset.insert));
    const node=pick(e.target);
    if(node)focus(all()[Number(node.dataset.fcNode)],true);
  };
  function resize(){
    if(!board.clientWidth||!board.clientHeight)return;
    const small=board.clientWidth<520;
    if(small!==compact||auto){compact=small;height=compact?54:108;layout();say();}
    else fit();
  }
  const observer=new ResizeObserver(resize);observer.observe(board);
  const replaced=new MutationObserver(()=>{if(!draft.isConnected)dispose()});
  replaced.observe(draft.parentElement,{childList:true});
  function dispose(){
    handoffs.destroy();
    clearTimeout(timer);observer.disconnect();changes.disconnect();replaced.disconnect();
    dialog.removeEventListener('close',dispose);
  }
  dialog.addEventListener('close',dispose);
  resize();
  return handoffs;
}
