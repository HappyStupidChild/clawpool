import {readFileSync} from 'node:fs';
import {createServer} from 'node:https';
import {dispatchMcp,validBoundAppId} from './mcp.mjs';
import {check} from './pool.mjs';

const schema=JSON.parse(readFileSync(new URL('../integrations/openapi.json',import.meta.url),'utf8'));
const receiptPath='/api/v1/receipts';
const jobPath=/^\/api\/v1\/jobs\/([a-zA-Z0-9_-]{1,64})(\/cancel)?$/;
export const isExternalPath=path=>path==='/mcp' || path.startsWith('/api/v1/');
export function applicationUrl(value) {
  if(!value)return '';
  const u=URL.parse(value);
  check(u && [u.origin,u.origin+'/'].includes(value) && u.port!=='0' &&
    (u.protocol==='https:'||u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)),
    'APP_URL 需要 HTTPS 根地址，HTTP 仅限回环地址');
  return u.origin;
}

const appPrefix='/api/v1/apps/';
const routes=new Set(['/mcp','/api/v1/openapi.json','/api/v1/capabilities','/api/v1/jobs',receiptPath]);
// Only match literal paths. Keep the expected ID separate from the private
// credential that actually selects the application.
function endpoint(path){
  let appId;
  if(path.startsWith(appPrefix)){
    const split=path.indexOf('/',appPrefix.length);
    if(split<0)return null;
    appId=path.slice(appPrefix.length,split);
    if(!validBoundAppId(appId))return null;
    const suffix=path.slice(split);
    path=suffix==='/mcp'?suffix:'/api/v1'+suffix;
  }
  const job=path.match(jobPath);
  return job||routes.has(path)?{appId,path,job}:null;
}

// This public template depends only on the supplied ID, never on whether
// an application exists. Keep the server URL at the root for OpenAPI tools.
function openApi(baseUrl,appId){
  const servers=[{url:baseUrl||'/'}];
  if(!appId)return {...schema,servers};
  const spec=structuredClone(schema);
  spec.servers=servers;
  spec.paths=Object.fromEntries(Object.entries(spec.paths).map(([path,operation])=>
    [path.replace('/api/v1/',appPrefix+appId+'/'),operation]));
  const catalog=spec.components.schemas.Catalog;
  catalog.required.push('appId');
  catalog.properties.appId={type:'string',enum:[appId],description:'当前授权的应用 ID，区分大小写'};
  const post=spec.paths[appPrefix+appId+'/jobs'].post;
  const content=post.requestBody.content['application/json'];
  const text=content.schema;
  const {capability,requestId}=text.properties;
  const form={type:'object',additionalProperties:false,required:['capability','requestId','formVersion','input'],
    properties:{capability,requestId,formVersion:{type:'integer',minimum:1},
      input:{type:'object',minProperties:1,maxProperties:12,additionalProperties:{oneOf:[{type:'string'},{type:'integer'},{type:'boolean'}]}}}};
  content.schema={oneOf:[text,form]};
  post.description+=' 按能力清单选择文本或表单。仅表单能力不能传 prompt。已过期的表单须重新查询。';
  return spec;
}

// Authenticated admin export. A public descriptor never reveals the
// existence, actual field labels or private instructions of any deployment.
export function boundDocument(baseUrl,view){
  const {appId,capability,revision,versions}=view;
  const current=versions[0],def=current?.definition;
  const form=def&&def.mode!=='text';
  if(form&&current.revision!==revision)return null;
  const spec=openApi(baseUrl,appId);
  const post=spec.paths[appPrefix+appId+'/jobs'].post;
  const content=post.requestBody.content['application/json'];
  content.schema=content.schema.oneOf[form?1:0];
  const props=content.schema.properties;
  props.capability.enum=[capability];
  props.capability.example=capability;
  post.description='仅用于选定能力。提交前检查绑定的 appId、能力、审批、设备及应用额度。提交结果不明请核对原请求号。';
  if(form){
    props.formVersion.enum=[current.version];
    const fields=def.fields.map(f=>[f.id,{description:f.label,...(f.type==='text'?{type:'string',minLength:1,maxLength:f.maxLength}:
      f.type==='integer'?{type:'integer',minimum:f.min,maximum:f.max}:
      f.type==='choice'?{type:'string',enum:f.options}:{type:'boolean'})}]);
    props.input={type:'object',properties:Object.fromEntries(fields),required:def.fields.filter(f=>f.required).map(f=>f.id),additionalProperties:false};
  }
  return spec;
}

// This listener never exposes login, state, invitations, power control, arbitrary static assets or Worker routes.
export function createAppListener(server,{cert,key}) {
  return createServer({cert,key,minVersion:'TLSv1.2',requestTimeout:15000,headersTimeout:10000},(req,res)=>{
    if(endpoint(req.url))return server.emit('request',req,res);
    req.resume();
    res.writeHead(404,{'Content-Type':'application/json'}).end('{"error":"Not found"}');
  });
}

export async function handleApps({req,res,path:rawPath,apps,baseUrl,send,payload}){
  const {origin,authorization}=req.headers;
  if(origin!==undefined){
    const local='http://'+req.headers.host;
    check(!!origin && (baseUrl?origin===baseUrl:origin===local&&/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin)),
      '请求来源不受信任',403);
  }
  check(req.url===rawPath,'应用接口不接受查询参数');
  const target=endpoint(rawPath);
  check(target,'接口不存在',404);
  const {appId,path,job}=target;
  const get=req.method==='GET',post=req.method==='POST';
  if(get&&path==='/api/v1/openapi.json'){
    return send(openApi(baseUrl,appId));
  }
  if(path==='/mcp'&&!post){
    req.resume();
    return res.writeHead(405,{Allow:'POST'}).end();
  }
  check(get||post,'请求方法无效',405);
  apps.authenticate(authorization,true,appId);
  if(path==='/mcp'){
    const accept=(req.headers.accept||'').toLowerCase().split(',').map(v=>v.split(';')[0].trim());
    check(accept.includes('application/json')&&accept.includes('text/event-stream'),'需要同时接受 application/json 和 text/event-stream',406);
  } else check((get&&path==='/api/v1/capabilities')||(post&&(path==='/api/v1/jobs'||path===receiptPath))||
    (job && (get&&!job[2]||post&&job[2])),'接口不存在',404);
  const emptyCancel=post && job?.[2] && !req.headers['transfer-encoding'] && !Number(req.headers['content-length']||0);
  const body=post&&!emptyCancel?await payload(req,path===receiptPath?32*1024:128*1024):{};
  // Read authorization again after streaming the body. Rotation and revocation are immediate.
  apps.expire();
  const app=apps.authenticate(authorization,false,appId);
  const client={
    capabilities:()=>{
      const catalog=apps.catalog(app,!!appId);
      if(!appId)return catalog;
      apps.confirmCatalog(app.id);
      return {...catalog,appId:app.id};
    },
    submit:input=>{
      check(!JSON.stringify(input).includes(authorization.slice(7)),'请移除任务中的应用令牌');
      return apps.submit(app,input,!!appId);
    },
    receipts:input=>apps.receipts(app.id,input),
    get:id=>apps.get(app,id),cancel:id=>apps.cancel(app,id),
  };
  if(path==='/mcp'){
    if(appId)client.submitForm=client.submit;
    const reply=await dispatchMcp(body,client,req.headers);
    if(reply===null)return send(undefined,202);
    return send(reply,reply.error?(reply.error.code===-32601?404:400):200);
  }
  if(path===receiptPath)return send(client.receipts(body));
  if(job){
    check(!Object.keys(body).length,'取消接口不接受参数');
    return send(get?client.get(job[1]):client.cancel(job[1]));
  }
  if(get)return send(client.capabilities());
  const created=client.submit(body);
  return send(created,created.duplicate?200:201);
}
