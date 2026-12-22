// One bounded projection on both sides of a Worker connection. Never return a raw
// config subtree, profile name, file path, account, request header or secret value.
export const clawApis=Object.freeze([
  'openai-completions','openai-responses','openai-chatgpt-responses','anthropic-messages',
  'google-generative-ai','google-interactions','google-vertex','github-copilot',
  'bedrock-converse-stream','ollama','pi-messages','azure-openai-responses',
]);
const authModes=['api-key','aws-sdk','oauth','token','none','native-command'];
const sources=['inline','env','file','exec','store','managed','unknown','none'];
const inputs=['text','image','video','audio'];
const record=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const pick=(v,list)=>list.includes(v)?v:'';
const bool=v=>typeof v==='boolean'?v:null;
const integer=(v,min=1,max=2_147_483_647)=>Number.isSafeInteger(v)&&v>=min&&v<=max?v:null;
const reserved=new Set(['__proto__','prototype','constructor',...Object.getOwnPropertyNames(Object.prototype)]);
// A credential pasted into an identifier, host label, or path must not turn
// into public inventory simply because it also matches an identifier grammar.
const sensitive=v=>/(?:^|[./_-])(?:sk[-_]|tp-|xox[baprs]-|gh[pousr]_|github_pat_|AIza[A-Za-z0-9_-]{8}|AKIA[A-Z0-9]{12}|eyJ[A-Za-z0-9_-]{8}|(?:api[-_]?key|access[-_]?key|authorization|credentials?|password|bearer|secret|(?:access[-_]?)?token(?!-plan(?:[./_-]|$))|signature|auth)(?:[./_-]|$))/i.test(v)||
  /[a-fA-F0-9]{24,}|[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(v);
const opaque=v=>/[A-Za-z0-9]{32,}/.test(v);
const named=v=>!v.includes('..')&&!sensitive(v)&&
  !(opaque(v)&&/[0-9]/.test(v)&&/[a-z]/.test(v)&&/[A-Z]/.test(v))&&!v.split(/[./:]/).some(s=>reserved.has(s));
export const validProvider=v=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/.test(v)&&named(v);
export const validModel=v=>typeof v==='string'&&v.length<=127&&/^~?[a-zA-Z0-9][a-zA-Z0-9_.:/@+-]{0,126}$/.test(v)&&named(v)&&
  !v.endsWith('/')&&!v.includes('//')&&!v.includes('/./');
export function validRoute(v){
  if(typeof v!=='string'||v.length>192)return false;
  const slash=v.indexOf('/');
  return slash>0&&validProvider(v.slice(0,slash))&&validModel(v.slice(slash+1));
}

// Keep the entire URL private when any component is ambiguous. Do not drop a
// query or path and show the remainder as if it were the actual endpoint.
export function safeBaseUrl(v){
  if(typeof v!=='string'||v.length>320||
    !/^https?:\/\/(?:[A-Za-z0-9._-]+|\[[a-fA-F0-9:]+\])(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$/i.test(v))return '';
  const u=URL.parse(v);
  if(!u||!u.hostname||u.port==='0'||u.username||u.password||u.search||u.hash)return '';
  const rawHost=v.slice(v.indexOf('://')+3).split('/')[0].replace(/:\d+$/,'');
  if(rawHost.toLowerCase()!==u.hostname||rawHost.includes('..')||sensitive(rawHost)||opaque(rawHost))return '';
  const path=v.slice(v.indexOf('://')+3+rawHost.length).replace(/^:\d+/,'');
  if(/secret|password|api[-_]?key|bearer|token/i.test(path)||path.includes('//')||path.split('/').some(part=>part==='.'||part==='..'||part.length>48)||
    sensitive(path)||opaque(path)||/(?:^|\/)[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}(?:\/|$)/i.test(path))return '';
  const result=u.origin+path;
  return result.length<=320?result:'';
}

function keySource(value){
  if(value==null||value==='')return 'none';
  if(typeof value==='string'){
    const s=value.trim();
    if(!s)return 'none';
    if(/^\$(?:\{[A-Z][A-Z0-9_]{0,127}\}|[A-Z][A-Z0-9_]{0,127})$/.test(s)||
      /^(?:secretref-env|__env__):[A-Z][A-Z0-9_]{0,127}$/.test(s))return 'env';
    return /REDACTED|\*{3}|\$\{/i.test(s)?'unknown':'inline';
  }
  if(!record(value)||typeof value.id!=='string'||!value.id)return 'unknown';
  if(value.source==='file'&&typeof value.provider==='string'&&/^clawpool-[0-9a-f]+$/.test(value.provider))return 'managed';
  return pick(value.source,['env','file','exec','store'])||'unknown';
}

const marker=(obj,key,wire)=>wire?obj[key]!==false:obj[key]!=null;
// Some gateways put an opaque credential directly in their route. Avoid sending
// even short, otherwise ordinary-looking values when repeated in this config.
function privateRoute(url,provider,model){
  const matches=v=>typeof v==='string'&&v.length>=4&&v.length<=url.length&&url.includes(v);
  const auth=provider.request?.auth;
  if([provider.apiKey,auth?.token,auth?.value,model?.apiKey].some(matches))return true;
  return [provider.headers,provider.request?.headers,model?.headers].some(h=>
    record(h)&&Object.values(h).some(v=>matches(v)||typeof v==='string'&&/^Bearer /i.test(v)&&matches(v.slice(7))));
}
function endpoint(entry,wire,provider){
  const baseUrl=safeBaseUrl(entry.baseUrl);
  const redacted=(wire&&entry.redacted!==false)||(!wire&&!!baseUrl&&privateRoute(baseUrl,provider,entry))||(!baseUrl&&entry.baseUrl!=null&&entry.baseUrl!=='');
  return {baseUrl:redacted?'':baseUrl,redacted};
}
function modelView(m,wire,p){
  return {
    id:m.id,api:pick(m.api,clawApis),...endpoint(m,wire,p),headers:marker(m,'headers',wire),
    contextWindow:integer(m.contextWindow),contextTokens:integer(m.contextTokens),
    maxTokens:integer(m.maxTokens),reasoning:bool(m.reasoning),
    input:inputs.filter(k=>Array.isArray(m.input)&&m.input.includes(k)),
  };
}
function providerView(p,id,profile,wire,limits){
  const models=[],seen=new Set();
  let overridden=false;
  if(p.models!=null&&!Array.isArray(p.models))limits.truncated=true;
  for(const m of Array.isArray(p.models)?p.models:[]){
    if(limits.models++>=256){limits.truncated=true;break;}
    if(!record(m)||!validModel(m.id)||seen.has(m.id)){limits.truncated=true;continue;}
    const model=modelView(m,wire,p);
    if(model.redacted||model.baseUrl||model.headers||(m.api&&m.api!==p.api)||m.request!=null||m.apiKey!=null||
       m.auth!=null||m.authHeader!=null)overridden=true;
    models.push(model);
    seen.add(m.id);
  }
  const url=endpoint(p,wire,p);
  const api=pick(p.api,clawApis),auth=pick(p.auth,authModes);
  const key=wire?pick(p.keySource,sources)||'unknown':keySource(p.apiKey);
  const headers=marker(p,'headers',wire)||p.request?.headers!=null;
  const requestOverride=(wire&&p.requestOverride!==false)||p.request!=null||p.localService!=null;
  const authHeader=bool(p.authHeader);
  // A separate auth profile can override the provider key. Its existence is
  // surfaced to the admin; the write path must block redirecting that profile.
  const editable=(!wire||p.editable===true)&&!!url.baseUrl&&!overridden&&!headers&&!requestOverride&&
    (!p.api||!!api)&&(!p.auth||!!auth)&&['','api-key','none'].includes(auth)&&!(profile&&auth==='none')&&key!=='unknown'&&
    (p.authHeader==null||p.authHeader===true);
  return {id,...url,api,auth,keySource:key,headers,profile,authHeader,requestOverride,editable,
    timeoutSeconds:integer(p.timeoutSeconds),maxTokens:integer(p.maxTokens),models};
}

function* entries(value,wire,limits,max){
  if(wire?Array.isArray(value):record(value)){
    let count=0;
    for(const key in value){
      if(!Object.hasOwn(value,key))continue;
      if(++count>max){limits.truncated=true;break;}
      const row=value[key];
      yield [wire?row?.id:key,row];
    }
  }else if(value!=null)limits.truncated=true;
}
function summary(value,wire,channels,limits){
  const items=[],seen=new Set();
  for(const [id,row] of entries(value,wire,limits,100)){
    if(channels&&['defaults','modelByChannel','accounts','bindings'].includes(id))continue;
    if(!record(row)||!validProvider(id)||seen.has(id)){limits.truncated=true;continue;}
    if(items.length>=96){limits.truncated=true;break;}
    seen.add(id);
    items.push({id,enabled:bool(row.enabled)});
  }
  return items;
}
function routing(v,wire,limits){
  const primary=ref=>typeof ref==='string'?ref:ref?.primary;
  const model=ref=>validRoute(ref)||validModel(ref)?ref:'';
  function list(arr){
    if(!Array.isArray(arr))return [];
    const result=arr.slice(0,24).map(model).filter(Boolean);
    if(result.length!==arr.length)limits.truncated=true;
    return result;
  }
  return {
    model:model(primary(v?.model)),fallbacks:list(wire?v?.fallbacks:v?.model?.fallbacks),
    imageModel:model(primary(v?.imageModel)),imageFallbacks:list(wire?v?.imageFallbacks:v?.imageModel?.fallbacks),
    maxConcurrent:integer(v?.maxConcurrent),subagentConcurrency:integer(wire?v?.subagentConcurrency:v?.subagents?.maxConcurrent),
    timeoutSeconds:integer(v?.timeoutSeconds,0),contextTokens:integer(v?.contextTokens),
    sandbox:pick(wire?v?.sandbox:v?.sandbox?.mode,['off','non-main','all']),
  };
}
function project(source,wire){
  if(!record(source)||(wire&&!Array.isArray(source.providers)))return;
  const limits={models:0,truncated:wire&&source.truncated!==false};
  const providers=[],seen=new Set(),profiles=new Set();
  if(!wire&&record(source.auth?.profiles)){
    for(const [,item] of entries(source.auth.profiles,false,limits,1024)){
      if(validProvider(item?.provider))profiles.add(item.provider.toLowerCase());
    }
  }
  const raw=source.models?.providers;
  for(const [id,p] of entries(wire?source.providers:raw,wire,limits,64)){
    if(!record(p)||!validProvider(id)||seen.has(id)){limits.truncated=true;continue;}
    if(providers.length>=64){limits.truncated=true;break;}
    seen.add(id);
    providers.push(providerView(p,id,wire?p.profile!==false:profiles.has(id.toLowerCase()),wire,limits));
  }
  const g=source.gateway;
  const report={
    mode:pick(wire?source.mode:source.models?.mode,['merge','replace']),providers,
    defaults:routing(wire?source.defaults:source.agents?.defaults,wire,limits),
    gateway:{mode:pick(g?.mode,['local','remote']),bind:pick(g?.bind,['auto','lan','loopback','custom','tailnet']),
      port:integer(g?.port,1,65535),auth:pick(wire?g?.auth:g?.auth?.mode,['none','token','password','trusted-proxy']),
      tls:bool(wire?g?.tls:g?.tls?.enabled)},
    tools:{profile:pick(source.tools?.profile,['minimal','coding','messaging','full'])},
    channels:summary(source.channels,wire,true,limits),plugins:summary(wire?source.plugins:source.plugins?.entries,wire,false,limits),
    truncated:limits.truncated,
  };
  // Preserve all provider summaries when possible, but never let a configured
  // catalogue push the heartbeat past its transport budget.
  if(report.truncated||Buffer.byteLength(JSON.stringify(report))>128*1024){
    report.truncated=true;
    for(const p of providers)p.editable=false;
    let size=Buffer.byteLength(JSON.stringify(report));
    for(const p of providers.slice().reverse()){
      while(size>128*1024&&p.models.length)size-=Buffer.byteLength(JSON.stringify(p.models.pop()));
    }
  }
  return report;
}

export const inspectClaw=raw=>project(raw,false);
export const cleanClaw=report=>project(report,true);
