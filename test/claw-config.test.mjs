import test from 'node:test';
import assert from 'node:assert/strict';
import {clawApis,validProvider,validModel,validRoute,safeBaseUrl,inspectClaw,cleanClaw} from '../lib/claw-config.mjs';

const baseUrl='https://example.invalid/compatible-mode/v1';
const provider=(fields={})=>({baseUrl,api:'openai-completions',models:[{id:'qwen3:32b'}],...fields});
function inspect(row){
  const view=inspectClaw({models:{providers:{regional:provider(row)}}});
  assert.deepEqual(cleanClaw(view),view);
  return view.providers[0];
}

test('custom provider metadata, agent routing, gateway and extensions expose only typed configuration',()=>{
  const raw={
    models:{mode:'merge',providers:{regional:provider({
      apiKey:{source:'file',provider:'clawpool-a8ed',id:'/private/field'},auth:'api-key',authHeader:true,
      timeoutSeconds:45,maxTokens:1024,models:[{
        id:'qwen3:32b',name:'private-title',input:['image','text','unknown-private-input'],
        reasoning:true,maxTokens:4096,contextWindow:131072,contextTokens:64000,params:{private:'hidden'},
      }],
    })}},
    agents:{defaults:{model:{primary:'regional/qwen3:32b',fallbacks:['regional/fallback']},
      imageModel:{primary:'vision/profile',fallbacks:['vision/agent']},timeoutSeconds:0,maxConcurrent:8,
      contextTokens:12000,subagents:{maxConcurrent:3},sandbox:{mode:'non-main'},workspace:'/private/path'}},
    gateway:{mode:'local',bind:'loopback',port:18789,auth:{mode:'token',token:'secret-value'},tls:{enabled:true,keyPath:'/private/key'}},
    channels:{defaults:{},modelByChannel:{tg:{chat:'hidden'}},feishu:{enabled:true,accounts:{private:{appId:'private-id',appSecret:'hidden'}}}},
    plugins:{entries:{memory:{enabled:false,config:{account:'hidden'}},telegram:{apiKey:'hidden'}}},
    tools:{profile:'coding',allow:['private-tool']},
  };
  const view=inspectClaw(raw);
  assert.deepEqual(cleanClaw(view),view);
  assert.deepEqual(view,{
    mode:'merge',providers:[{id:'regional',baseUrl,redacted:false,api:'openai-completions',auth:'api-key',
      keySource:'managed',headers:false,profile:false,authHeader:true,requestOverride:false,editable:true,timeoutSeconds:45,
      maxTokens:1024,models:[{id:'qwen3:32b',api:'',baseUrl:'',redacted:false,headers:false,contextWindow:131072,
        contextTokens:64000,maxTokens:4096,reasoning:true,input:['text','image']}]}],
    defaults:{model:'regional/qwen3:32b',fallbacks:['regional/fallback'],imageModel:'vision/profile',imageFallbacks:['vision/agent'],
      maxConcurrent:8,subagentConcurrency:3,timeoutSeconds:0,contextTokens:12000,sandbox:'non-main'},
    gateway:{mode:'local',bind:'loopback',port:18789,auth:'token',tls:true},tools:{profile:'coding'},
    channels:[{id:'feishu',enabled:true}],plugins:[{id:'memory',enabled:false},{id:'telegram',enabled:null}],truncated:false,
  });
  assert.doesNotMatch(JSON.stringify(view),/private|secret-|hidden|clawpool-a8ed/);
});

test('only key source crosses the Worker boundary, even for managed refs, legacy values and redacted CLI input',()=>{
  for(const [apiKey,source] of [
    [undefined,'none'],['','none'],['plain-private-marker','inline'],['$PRIVATE_MARKER','env'],['$'+'{PRIVATE_MARKER}','env'],
    ['__env__:PRIVATE_MARKER','env'],['secretref-env:PRIVATE_MARKER','env'],['__OPENCLAW_REDACTED__','unknown'],
    [{source:'exec',id:'private-marker',provider:'runner'},'exec'],[{source:'store',id:'private-marker'},'store'],
    [{source:'env',id:'PRIVATE_MARKER'},'env'],[{source:'file',id:'/private-marker'},'file'],
    [{source:'file',id:'/private-marker',provider:'clawpool-1f'},'managed'],[{source:'other',id:'private-marker'},'unknown'],
  ]){
    const p=inspect({apiKey});
    assert.equal(p.keySource,source);
    assert.doesNotMatch(JSON.stringify(p),/private|marker|clawpool-1f|redacted__/i);
  }
  assert.equal(inspect({apiKey:'value-in-route',baseUrl:'https://example.invalid/value-in-route/v1'}).redacted,true);
});

test('endpoints with secrets or noncanonical components are withheld in full',()=>{
  for(const url of [baseUrl,'https://regional.example.invalid/openai/deployments/gpt-4o',
    'http://127.0.0.1:11434','https://company.test:8443/proxy/v1/','http://[::1]:11434/v1']){
    assert.equal(safeBaseUrl(url),url);
    assert.equal(inspect({baseUrl:url}).baseUrl,url);
  }
  assert.equal(safeBaseUrl('https://EXAMPLE.invalid:443/v1'),'https://example.invalid/v1');
  for(const url of ['https://user:private@example.invalid/v1','https://api.invalid/v1?api-key=private','https://api.invalid/#private',
    'https://example.invalid/@private','https://example.invalid/v1/secret-id','https://api.invalid/sk-test',
    'https://sk-abc.invalid/v1','https://example.invalid/api_key/credential','https://example.invalid/0123456789abcdef0123456789abcdef',
    'https://example.invalid/9d7fd5cd-b2b9-4038-9844-c6ab4bf3da9f/v1','https://test.invalid/%40secret',
    'https://example.invalid/../v1','https://example.invalid//v1','https://example.invalid/./v1',
    'https://example.invalid/v1?','https://example.invalid/v1#','https://example.invalid:0','https://127.1/v1',
    'https://example.invalid:70000','https://example.invalid\n/v1','http:\\\\example.invalid','file:///private/foo',
    'https://example.invalid/'+'v/'.repeat(170),{toString:'https://private.invalid/'}]){
    assert.equal(safeBaseUrl(url),'');
    const p=inspect({baseUrl:url});
    assert.equal(p.baseUrl,'');
    assert.equal(p.redacted,true);
    assert.equal(p.editable,false);
  }
});

test('the profile marker contains no auth names and keeps simple provider settings editable',()=>{
  const profile=inspectClaw({auth:{profiles:{'private@example.invalid':{provider:'REGIONAL',email:'hidden'}}},
    models:{providers:{regional:provider({auth:'api-key',apiKey:'hidden'})}}});
  assert.equal(profile.providers[0].profile,true);
  assert.equal(profile.providers[0].editable,true);
  assert.deepEqual(cleanClaw(profile),profile);
  assert.doesNotMatch(JSON.stringify(profile),/private|hidden/);
});

test('headers, endpoint overrides and incompatible auth remain read only',()=>{
  for(const fields of [
    {headers:{Authorization:'Bearer private'}},{request:{auth:{token:'private'}}},{request:{tls:{key:'private'}}},
    {request:{proxy:{url:'https://private.invalid'}}},{authHeader:false},{auth:'oauth'},{api:'private'},{baseUrl:''},
    {localService:{command:'private'}},{models:[{id:'one',baseUrl:'https://api.invalid/v1'}]},
    {models:[{id:'one',headers:{Authorization:'private'}}]},{models:[{id:'one',api:'openai-responses'}]},
    {models:[{id:'one',request:{headers:{token:'private'}}}]},
  ]){
    const p=inspect(fields);
    assert.equal(p.editable,false);
    assert.doesNotMatch(JSON.stringify(p),/private/);
  }
  assert.equal(inspect({models:[{id:'one',baseUrl:'https://api.invalid/v1?token=hidden'}]}).models[0].redacted,true);
});

test('controller projects the wire format a second time and never accepts raw config keys',()=>{
  const wire=inspectClaw({models:{providers:{regional:provider()}}});
  const p=wire.providers[0];
  p.env='private';p.apiKey='private';p.headers={Authorization:'private'};p.keySource='private';
  p.baseUrl='https://example.invalid/v1?private';p.editable=true;
  p.models[0].apiKey='private';p.models[0].contextWindow='private';p.models[0].reasoning=1;
  wire.gateway.port='private';wire.gateway.tls='private';wire.defaults.model='sk-private';
  wire.channels=[{id:'tele',enabled:'private',accounts:{private:'private'}}];
  wire.defaults.fallbacks=['provider/gpt','hunter@example.invalid','sk-private'];wire.auth='private';
  const report=cleanClaw(wire);
  assert.deepEqual(cleanClaw(report),report);
  assert.doesNotMatch(JSON.stringify(report),/private|hunter/);
  assert.equal(report.providers[0].editable,false);
  assert.equal(report.providers[0].redacted,true);
  assert.equal(report.providers[0].keySource,'unknown');
  assert.deepEqual(report.defaults.fallbacks,['provider/gpt']);
  assert.equal(report.providers[0].models[0].reasoning,null);
  assert.equal(report.gateway.port,null);
  assert.equal(cleanClaw({models:{}}),undefined);
  assert.equal(cleanClaw(null),undefined);
});

test('provider and model IDs protect path syntax, aliases, and prototype names',()=>{
  assert.equal(clawApis.includes('anthropic-messages'),true);
  assert.equal(validRoute('openrouter/~typesafe/jev-latest'),true);
  for(const id of ['xiaomi-token-plan','qwen-token-plan','bailian-token-plan'])assert(validProvider(id));
  for(const url of ['https://token-plan-sgp.xiaomimimo.com/v1','https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1'])
    assert.equal(safeBaseUrl(url),url);
  assert.equal(validRoute('openrouter/qwen/qwen:free'),true);
  assert.equal(validRoute('openrouter'),false);
  assert.equal(validRoute('p'.repeat(64)+'/'+'m'.repeat(127)),true);
  assert.equal(validModel('qwen/Qwen3-Coder-30B-A3B-Instruct'),true);
  for(const invalid of ['constructor','prototype','__proto__','a..b','@private.invalid','evil/m','x.y.constructor','t'.repeat(65),{},null]){
    assert.equal(validProvider(invalid),false);
  }
  for(const invalid of ['../cmd','foo//bar','foo/./bar','foo/bar/','sk-private','user@example.invalid','fake?query=1','constructor','__proto__','t'.repeat(128),{},null]){
    assert.equal(validModel(invalid),false);
  }
});

test('overlarge, mixed and duplicate provider inventories cannot become editable during projection',()=>{
  const data={
    models:{providers:Object.fromEntries(Array.from({length:80},(_,i)=>['regional'+i,
      provider({models:Array.from({length:150},(_,index)=>({id:'model-'+index,baseUrl:'https://example.invalid/'+'path/'.repeat(52)}))})]))},
    plugins:{entries:Object.fromEntries(Array.from({length:512},(_,i)=>['plugin-'+i,{enabled:true}]))},
  };
  const view=inspectClaw(data);
  assert(view.truncated);
  assert(view.providers.length<=64&&view.plugins.length<=96);
  assert(view.providers.every(p=>!p.editable));
  assert(view.providers.flatMap(p=>p.models).length<=256);
  assert(Buffer.byteLength(JSON.stringify(view))<=128*1024);
  assert.deepEqual(cleanClaw(view),view);
  const duplicate=inspect({models:[{id:'model'},{id:'model'}]});
  assert.equal(duplicate.editable,false);
  assert.deepEqual(cleanClaw(inspectClaw({})),inspectClaw({}));
});
