// Both ends independently authenticate the exact bytes, version and product.
// The pinned publisher key is distinct from all device and controller credentials.
import {createHash,createPublicKey,verify} from 'node:crypto';

const publisher=createPublicKey('-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAlXROmgvd5qiwSlLG3cJLtOxXIvgs/XPiTUWqDEn0ytM=\n-----END PUBLIC KEY-----');
export const workerBundleName='ClawPool-Worker.update.json';
export const workerBundleLimit=2*1024*1024;
export const validWorkerVersion=v=>typeof v==='string'&&
  /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})(?:-rc\.(0|[1-9]\d{0,4}))?$/.test(v);
export function newerWorker(from,to){
  if(!validWorkerVersion(from)||!validWorkerVersion(to))return false;
  const parts=v=>v.split(/\.|-rc\./).map(Number);
  const a=parts(from),b=parts(to);
  for(let i=0;i<4;i++){
    const delta=(b[i]??1e6)-(a[i]??1e6);
    if(delta)return delta>0;
  }
  return false;
}
export const signingInput=(version,sha256)=>Buffer.from('ClawPool-Worker/v1\n'+version+'\n'+sha256+'\n');
const invalid=()=>{throw Error('Worker 更新包格式、摘要或发布签名不正确');};
export function workerVerifier(key){
  return bundle=>{
    if(!bundle||typeof bundle!=='object'||Object.keys(bundle).sort().join()!=='sha256,signature,version,zip')invalid();
    const {version,sha256,signature,zip}=bundle;
    if(!validWorkerVersion(version)||typeof sha256!=='string'||!(/^[a-f0-9]{64}$/.test(sha256))||
      typeof signature!=='string'||signature.length!==88||typeof zip!=='string'||!zip||zip.length>1_398_104)invalid();
    const sig=Buffer.from(signature,'base64');
    if(sig.length!==64||sig.toString('base64')!==signature||!verify(null,signingInput(version,sha256),key,sig))invalid();
    const bytes=Buffer.from(zip,'base64');
    if(bytes.toString('base64')!==zip||bytes.length<4||bytes.length>1024*1024||bytes.readUInt32LE(0)!==0x04034b50||
      createHash('sha256').update(bytes).digest('hex')!==sha256)invalid();
    return bytes;
  };
}
export const verifyWorkerBundle=workerVerifier(publisher);
