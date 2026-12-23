// Rebuild the signed universal helper on macOS with Apple's Command Line Tools.
// Include the app as data in the signed Worker module set so older updaters can carry it.
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';

const root=join(import.meta.dirname,'..'),tmp=join(root,'.local/tmp');
mkdirSync(tmp,{recursive:true,mode:0o700});
const work=mkdtempSync(join(tmp,'locator-'));
const app=join(work,'ClawPool Location.app'),base=join(app,'Contents'),bin=join(base,'MacOS/ClawPoolLocation');
const call=(cmd,...args)=>execFileSync('/usr/bin/'+cmd,args,{cwd:work,env:{PATH:'/usr/bin:/bin',TMPDIR:work,HOME:work,CLANG_MODULE_CACHE_PATH:join(work,'modules'),LC_ALL:'C'}});
try{
  mkdirSync(join(base,'MacOS'),{recursive:true});
  writeFileSync(join(base,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>ClawPoolLocation</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIdentifier</key><string>local.clawpool.location</string>
<key>CFBundleName</key><string>ClawPool Location</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSUIElement</key><true/>
<key>NSLocationUsageDescription</key><string>允许 ClawPool 在 Worker 运行期间每小时及管理员刷新时获取设备位置，向调度端管理员共享约百米精度的位置，24 小时失效。可在执行机控制台关闭。</string>
<key>NSLocationWhenInUseUsageDescription</key><string>向已接入的 ClawPool 调度端管理员报告设备位置，可在执行机控制台关闭。</string>
</dict></plist>`);
  call('clang','-arch','arm64','-arch','x86_64','-mmacosx-version-min=12.0','-O2','-fobjc-arc','-framework','AppKit','-framework','CoreLocation',join(root,'ops/ClawPoolLocation.m'),'-o',bin);
  call('codesign','--force','--sign','-','--timestamp=none',app);
  call('codesign','--verify','--strict','--all-architectures',app);
  if(JSON.parse(execFileSync(bin,['--check-binary'])).status!=='idle')throw Error('unexpected response');
  const data={};
  for(const f of ['Info.plist','MacOS/ClawPoolLocation','_CodeSignature/CodeResources']){
    const b=readFileSync(join(base,f));
    data[f]=gzipSync(b,{level:9}).toString('base64');
  }
  const digest=createHash('sha256').update(JSON.stringify(data)).digest('hex');
  const lookup=join(work,'ClawPoolAddress');
  call('clang','-arch','arm64','-arch','x86_64','-mmacosx-version-min=12.0','-O2','-fobjc-arc',
    '-framework','MapKit','-framework','Foundation','-framework','CoreLocation',join(root,'ops/ClawPoolAddress.m'),'-o',lookup);
  call('codesign','--force','--sign','-','--timestamp=none',lookup);
  call('codesign','--verify','--strict','--all-architectures',lookup);
  const addressTool=gzipSync(readFileSync(lookup),{level:9}).toString('base64');
  const source='// Generated with node ops/build-locator.mjs from ops/ClawPoolLocation.m and ops/ClawPoolAddress.m. Universal macOS app, gzip/base64.\nexport const digest='+JSON.stringify(digest)+';\nexport const files='+JSON.stringify(data,null,2)+';\nexport const addressTool='+JSON.stringify(addressTool)+';\n';
  const output=join(root,'lib/locator-macos.mjs');
  if(process.argv.includes('--check')){
    if(readFileSync(output,'utf8')!==source)throw Error('本机编译结果与仓库不一致，请确认编译器和源码版本');
  }else writeFileSync(output,source);
  console.log(call('lipo','-archs',bin).toString().trim(),digest);
}finally{rmSync(work,{recursive:true,force:true})}
