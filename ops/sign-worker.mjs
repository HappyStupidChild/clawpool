// Publisher-only offline step. This script and the signing key are never needed on a Worker.
import {execFileSync} from 'node:child_process';
import {createHash,sign} from 'node:crypto';
import {join} from 'node:path';
import {lstatSync,readFileSync,writeFileSync} from 'node:fs';
import {releaseVersion} from '../lib/protocol.mjs';
import {signingInput,verifyWorkerBundle,workerBundleName} from '../lib/worker-release.mjs';
import {packWorker} from './pack-worker.mjs';

const root=join(import.meta.dirname,'..');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
function publish(){
  const key=join(root,'.local/release-signing/worker-ed25519.pem');
  const st=lstatSync(key);
  if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o077))
    throw Error('签名密钥文件权限无效');
  const head=git('rev-parse','HEAD');
  if(git('status','--porcelain')||git('remote','get-url','origin')!=='https://github.com/HappyStupidChild/clawpool.git'||
      JSON.parse(git('show',head+':package.json')).version!==releaseVersion)
    throw Error('请先核对发布仓库、版本和工作区');
  packWorker(head);
  const bytes=readFileSync(join(root,'dist/ClawPool-Worker.zip'));
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const signature=sign(null,signingInput(releaseVersion,sha256),readFileSync(key)).toString('base64');
  const bundle={version:releaseVersion,sha256,signature,zip:bytes.toString('base64')};
  verifyWorkerBundle(bundle);
  const sums=join(root,'dist/SHA256SUMS');
  const lines=readFileSync(sums,'utf8').trim().split('\n').filter(s=>!s.endsWith('  '+workerBundleName)&&!s.endsWith('  ClawPool-Worker-Bootstrap.zip'));
  if(!lines.includes(sha256+'  ClawPool-Worker.zip'))throw Error('请先使用当前版本执行 node ops/distribute.mjs');
  const packed=JSON.stringify(bundle)+'\n';
  writeFileSync(join(root,'dist',workerBundleName),packed);
  lines.push(createHash('sha256').update(packed).digest('hex')+'  '+workerBundleName);
  const bootstrap='ClawPool-Worker-Bootstrap.zip';
  packWorker(head,'dist/'+bootstrap,true);
  lines.push(createHash('sha256').update(readFileSync(join(root,'dist',bootstrap))).digest('hex')+'  '+bootstrap);
  writeFileSync(sums,lines.join('\n')+'\n');
  console.log('Worker 发布签名已验证',releaseVersion,sha256);
}
if(import.meta.main)publish();
