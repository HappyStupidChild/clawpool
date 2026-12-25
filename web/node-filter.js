'use strict';

// Keep the chooser and the query on the same fields of the visible /state snapshot.
const nodeFilter = (() => {
  function transport(n){
    const m=n.machine;
    const label=({'worker-lan':'私网 HTTPS · 9443',loopback:'本机回环 HTTP',
      'loopback-tls':'本机回环 HTTPS','private-tls':'私网 HTTPS',https:'HTTPS'})[m?.transport];
    return label?label+(m.transportInferred?'（推断）':''):'待确认';
  }
  // Remote updates and the six delegated operations are independent. An
  // older Worker not reporting either capability has not denied it.
  function grants(n){
    const m=n.machine,d=m?.delegation;
    if(!d)return [m?.managed===false?'unmanaged':'unknown'];
    const granted=['create','agents','slots','models','skills','upgrades'].filter(k=>d[k]===true);
    return granted.length?['delegated',...granted]:['fixed'];
  }
  function updateMode(n){
    const report=n.machine?.workerUpdate;
    return report?.enabled===true?'enabled':report?.enabled===false?'disabled':'unknown';
  }
  const fields = {
    department:n=>n.department, group:n=>n.group, tag:n=>n.tags, agent:n=>n.agents,
    claw:n=>n.machine?.version, worker:n=>n.workerVersion, transport,grants,updateMode
  };
  const keys = Object.keys(fields);
  function entries(n,key) {
    const value = fields[key](n);
    if (Array.isArray(value)) return value.length ? value : [''];
    return [value || ''];
  }
  function values(nodes,key) {
    if (!Object.hasOwn(fields,key)) return [];
    return [...new Set(nodes.flatMap(n=>entries(n,key)))].sort();
  }

  const status = n => !n.online ? 'offline' : n.maintenance ? 'maintenance' :
    n.paused ? 'paused' : n.ready===false ? 'unhealthy' : 'online';
  // The controller accounts for per-agent caps. slots-active can overstate capacity.
  const available = n => !!n.lastSeen && status(n)==='online' && n.ready===true &&
    Number.isSafeInteger(n.slots)&&n.slots>0&&Number.isSafeInteger(n.active)&&n.active>=0&&
    Number.isSafeInteger(n.freeSlots)&&n.freeSlots>=0&&n.freeSlots<=Math.max(0,n.slots-n.active);
  const free = n => available(n) ? n.freeSlots : 0;
  // One shared budget per Mac. Missing registration heartbeats have no
  // current machine data, even when a recovery placeholder still exists.
  function capacity(n) {
    let state;
    if(!n?.lastSeen)state='missing';
    else if(!n.online)state='offline';
    else if(n.maintenance||n.paused)state='held';
    else if(n.ready===false)state='unhealthy';
    else if(!available(n))state='unverified';
    else state=n.freeSlots?'ready':'busy';
    const room=['ready','busy'].includes(state)?Math.max(0,n.slots-n.active):null;
    const slots=room===null?0:n.freeSlots;
    return {state,room,free:slots,limited:room!==null&&room>slots};
  }
  const signals = {
    free:n=>free(n)>0,
    busy:n=>available(n) && n.freeSlots===0,
    pressure:n=>n.online && (n.pressure??(n.cpu>=92 || n.memory>=88)),
    disk:n=>n.online && (n.lowDisk??(Number.isFinite(n.machine?.diskFreeGB) && n.machine.diskFreeGB>=0 && n.machine.diskFreeGB<10)),
    different:(n,version)=>version && n.workerVersion && n.workerVersion!==version,
    unreported:n=>!n.workerVersion,
    commissioning:n=>n.setupPending===true,
    ceiling:n=>Number.isInteger(n.cap)&&n.cap>(n.slotCeiling??n.localSlots??n.slots),
    startup:n=>['worker','gateway'].some(key=>
      ['missing','disabled','stopped','mismatch'].includes(n.machine?.startup?.[key])),
    delivery:n=>n.delivery?.blocked || n.delivery?.fault || n.delivery?.pending>0
  };
  const telemetry = (n,value) => !n.online ? -2 : Number.isFinite(value) ? value : -1;
  const rankings = {cpu:n=>telemetry(n,n.cpu), memory:n=>telemetry(n,n.memory), free, active:n=>n.active ?? 0,
    disk:n=>n.online&&Number.isFinite(n.machine?.diskFreeGB)&&n.machine.diskFreeGB>=0?
      -n.machine.diskFreeGB:Number.NEGATIVE_INFINITY,
    seen:n=>Number.isSafeInteger(n.lastSeen)&&n.lastSeen>0?-n.lastSeen:Number.NEGATIVE_INFINITY};
  function query(nodes,criteria={},controllerVersion) {
    const {status:state,signal,sort} = criteria;
    const q = (criteria.q || '').trim().toLowerCase();
    // An empty string selects missing values. Only undefined clears an exact filter.
    const exact = keys.filter(key=>criteria[key]!==undefined);
    const rows = nodes.filter(n=>{
      if (state && state!==status(n)) return false;
      if (signal && (!Object.hasOwn(signals,signal) || !signals[signal](n,controllerVersion))) return false;
      if (!exact.every(key=>entries(n,key).includes(criteria[key]))) return false;
      if(!q)return true;
      const visible=new Set(n.agents || []);
      const names=(n.machine?.agents||[]).filter(a=>visible.has(a.id)).map(a=>a.name);
      return [n.id,n.name,n.group,n.department,n.machine?.chip,n.machine?.hostname,
        ...visible,...names,...(n.tags || []),n.machine?.version,n.workerVersion].join(' ').toLowerCase().includes(q);
    });
    if (Object.hasOwn(rankings,sort)) {
      const score = rankings[sort];
      rows.sort((a,b)=>score(b)-score(a) || (a.id<b.id ? -1 : a.id>b.id ? 1 : 0));
    }
    return rows;
  }
  function select(selected,ids,checked) {
    // Count hidden selections and duplicates before changing the operator's batch.
    const targets = new Set(ids);
    if (checked && new Set([...selected,...targets]).size>50) return false;
    for (const id of targets) {
      if (checked) selected.add(id);
      else selected.delete(id);
    }
    return true;
  }
  const workerParts=value=>{
    const match=typeof value==='string'&&/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})(?:-rc\.(0|[1-9]\d{0,4}))?$/.exec(value);
    return match?[+match[1],+match[2],+match[3],+(match[4]??Infinity)]:null;
  };
  function compareWorker(version,reference){
    const from=workerParts(version),to=workerParts(reference);
    if(!from||!to)return null;
    const i=from.findIndex((v,i)=>v!==to[i]);
    return i<0?0:from[i]>to[i]?1:-1;
  }
  function workerStatus(version,controller,target){
    const relative=compareWorker(version,controller),available=compareWorker(version,target);
    if(relative===null)return '版本待核实';
    const note=relative<0?'低于调度端':relative>0?'高于调度端':'与调度端一致';
    if(available===-1)return note+' · 已验签包 '+target;
    if(relative<0&&available===0)return '与已验签包一致 · 低于调度端';
    if(relative<0&&available===null)return note+' · 升级包待核实';
    return note;
  }
  return {values,query,free,select,status,capacity,transport,workerParts,compareWorker,workerStatus};
})();
