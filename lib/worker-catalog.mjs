// No user-supplied network locations, no GitHub tokens and no device inventory sent upstream.
import {dirname,join} from 'node:path';
import {lstatSync,readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {releaseVersion} from './protocol.mjs';
import {workerBundleName,workerBundleLimit,newerWorker,validWorkerVersion,verifyWorkerBundle} from './worker-release.mjs';

const repo='HappyStupidChild/clawpool';
const releases='https://api.github.com/repos/'+repo+'/releases';
const endpoint=releases+'?per_page=10';
const allowed=new Set(['api.github.com','github.com','release-assets.githubusercontent.com','objects.githubusercontent.com']);
async function json(url,limit,request,signal){
  for(let hops=0;hops<4;hops++){
    const u=new URL(url);
    if(u.protocol!=='https:'||!allowed.has(u.hostname)||u.port||u.username||u.password)break;
    const response=await request(u,{redirect:'manual',signal,credentials:'omit',headers:{'User-Agent':'ClawPool-Release-Check'}});
    if([301,302,303,307,308].includes(response.status)){
      await response.body?.cancel();
      const location=response.headers.get('location');
      if(!location)break;
      url=new URL(location,u);
      continue;
    }
    if(!response.ok||!response.body||Number(response.headers.get('content-length'))>limit){
      await response.body?.cancel();
      break;
    }
    const parts=[];
    let size=0;
    for await(const chunk of response.body){
      size+=chunk.length;
      if(size>limit)throw Error('更新包超过限制');
      parts.push(chunk);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  }
  throw Error('GitHub 发布请求失败');
}
export async function downloadWorkerRelease(version,{request=fetch,signal=AbortSignal.timeout(25000)}={}){
  if(!validWorkerVersion(version))throw Error('Worker 版本无效');
  const url='https://github.com/'+repo+'/releases/download/v'+version+'/'+workerBundleName;
  const bundle=await json(url,workerBundleLimit,request,signal);
  if(bundle?.version!==version)throw Error('包与发布标签不一致');
  return bundle;
}
function selectRelease(list){
  if(!Array.isArray(list))throw Error('发布列表无效');
  let best;
  for(const r of list){
    const v=typeof r?.tag_name==='string'&&r.tag_name.startsWith('v')?r.tag_name.slice(1):null;
    if(!validWorkerVersion(v)||r.draft||!r.published_at||!Array.isArray(r.assets)||
      !r.assets.some(a=>a.name===workerBundleName&&a.state==='uploaded'))continue;
    // A stable controller stays on the stable channel.
    if(!releaseVersion.includes('-rc.')&&(r.prerelease||v.includes('-rc.')))continue;
    if(!best||newerWorker(best,v))best=v;
  }
  return best;
}
export class WorkerCatalog{
  constructor({file,request=fetch,verify=verifyWorkerBundle,clock=Date.now}={}){
    this.request=request;
    this.verify=verify;
    this.clock=clock;
    this.cached=new Map();
    this.file=file&&file!==':memory:'?join(dirname(file),workerBundleName):null;
    this.source=this.error=this.checkedAt=null;
    try{
      const st=this.file&&lstatSync(this.file,{throwIfNoEntry:false});
      if(st){
        if(!st.isFile()||st.size>workerBundleLimit)throw Error();
        this.accept(JSON.parse(readFileSync(this.file,'utf8')),'local');
      }
    }catch{this.error='本地 Worker 包无效，已拒绝使用。请重新检查发布。';}
  }
  accept(bundle,source){
    this.verify(bundle);
    const {version,sha256}=bundle;
    if(this.active&&(newerWorker(version,this.active.version)||
        version===this.active.version&&sha256!==this.active.sha256))throw Error('拒绝回退或替换已验证版本');
    this.active=Object.freeze({...bundle});
    this.cached.set(version,this.active);
    this.source=source;
    if(this.cached.size>3)this.cached.delete(this.cached.keys().next().value);
  }
  current(){
    return this.active?{version:this.active.version,sha256:this.active.sha256}:null;
  }
  get(version,sha256){
    const bundle=this.cached.get(version);
    return bundle?.sha256===sha256?bundle:undefined;
  }
  status(){
    return {version:null,sha256:null,...this.current(),source:this.source,error:this.error,
      checkedAt:this.checkedAt,checking:!!this.pending};
  }
  async scan(){
    const signal=AbortSignal.any([AbortSignal.timeout(25000),this.stop.signal]);
    const request=this.request;
    let version,notice=null;
    try{
      version=selectRelease(await json(endpoint,1_000_000,request,signal));
    }catch{
      notice='无法读取 GitHub 发布列表，暂时只能核对调度端同版标签。';
    }
    // The public list can lag behind the release-by-tag endpoint. Query only
    // our compiled version, still requiring a published asset and signature.
    if(!version||newerWorker(version,releaseVersion)){
      try{
        const tag=await json(releases+'/tags/v'+releaseVersion,1_000_000,request,signal);
        if(selectRelease([tag])!==releaseVersion)throw Error();
        version=releaseVersion;
      }catch{
        notice='尚未核实与调度端同版的 Worker 发布，请稍后重新检查。';
      }
    }
    if(!version){
      this.error=notice||'GitHub 暂无可用的已签名 Worker 发布。';
      return;
    }
    if(this.active?.version===version){this.error=notice;return;}
    if(this.active&&newerWorker(version,this.active.version)){
      this.error='发布列表落后于已验签的 Worker，保留较新的已验签版本。';
      return;
    }
    const bundle=await downloadWorkerRelease(version,{request,signal});
    this.accept(bundle,'github');
    this.error=notice;
    if(this.file){
      const tmp=this.file+'.'+randomUUID();
      try{
        writeFileSync(tmp,JSON.stringify(bundle),{flag:'wx',mode:0o600});
        renameSync(tmp,this.file);
      }catch{
        this.error='更新包已验证，写入缓存失败。请检查数据卷权限和容量。';
      }finally{rmSync(tmp,{force:true});}
    }
  }
  check(){
    if(this.pending)return this.pending;
    if(this.checkedAt!==null&&this.clock()-this.checkedAt<15_000)return Promise.resolve();
    this.stop=new AbortController();
    this.pending=this.scan().catch(()=>{
      this.error='无法获取或验证 GitHub 更新包，请检查网络、发布标签和签名。';
    }).finally(()=>{this.checkedAt=this.clock();this.pending=null;});
    return this.pending;
  }
  start(){
    if(this.timer)return;
    void this.check();
    this.timer=setInterval(()=>{
      const behind=!this.active||newerWorker(this.active.version,releaseVersion);
      if(behind||this.checkedAt===null||this.clock()-this.checkedAt>=6*3600_000)void this.check();
    },5*60000).unref();
  }
  close(){clearInterval(this.timer);this.stop?.abort();}
}
