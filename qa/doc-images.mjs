// Static documentation checks only. No credentials, browsers or network access.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'..');
const read=file=>readFileSync(join(root,file),'utf8');
const version=JSON.parse(read('package.json')).version;
for(const file of ['ops/worker-panel.mjs','lib/protocol.mjs']){
  assert.equal(read(file).match(/const releaseVersion\s*=\s*'([^']+)'/)?.[1],version,file+' 版本与 package.json 不符');
}
assert(read('web/management.js').includes('/releases/download/v'+version+'/ClawPool-Worker-Bootstrap.zip'),'请同步引导包地址');
for(const [file,header] of [['README.md','### v'],['README_EN.md','[v'],['CHANGELOG.md','## v']]){
  assert(read(file).includes('\n'+header+version+(file==='README_EN.md'?']':'\n')),file+' 缺少本版发布记录');
}
const index=read('docs/screenshots.md');
assert.equal(index.split('\n')[0],`# ClawPool v${version} 界面图册`,'请用当前版本核对截图并更新图册版本');
const current=readdirSync(join(root,'docs/images')).filter(f=>f.endsWith('.png')).sort();
const listed=[...index.matchAll(/\]\(images\/([\w.-]+\.png)\)/g)].map(m=>m[1]).sort();
assert(current.length>0);
assert.deepEqual(listed,current,'每张当前截图应恰好收录一次');

// Development previews are separate from the immutable release gallery.
const previews=new Set();
for(const file of ['README.md','README_EN.md','docs/operations-agent.md','docs/conversations.md','docs/drive.md','docs/models.md','docs/teams.md','docs/staff.md']){
  for(const [,name] of read(file).matchAll(/\]\((?:docs\/)?images\/main\/([\w.-]+\.png)\)/g)){
    const image=readFileSync(join(root,'docs/images/main',name));
    assert.equal(image.subarray(1,4).toString(),'PNG',name);
    previews.add(name);
  }
}
assert.deepEqual([...previews].sort(),readdirSync(join(root,'docs/images/main')).filter(f=>f.endsWith('.png')).sort());
const tagged=new Map();
for(const file of ['README.md','README_EN.md','CHANGELOG.md']){
  const text=read(file);
  const section=file==='README.md'?'## 版本动态':file==='README_EN.md'?'## Release notes':'# 版本记录';
  const start=text.indexOf(section+'\n');
  assert(start>=0,file+' 缺少版本记录');
  const refs=/(src="|href="|\]\()([^"\s)]*docs\/images\/([\w.-]+\.png))/g;
  for(const [,,url,name] of text.slice(0,start).matchAll(refs)){
    assert(current.includes(name)&&url.replace(/^\.\//,'')==='docs/images/'+name,file+' 当前界面应引用本版图片 '+name);
  }
  let tag;
  for(const line of text.slice(start).split('\n')){
    const title=/^(?:##+ |\s*<summary>|\[|The \[)(v\d+\.\d+\.\d+(?:-rc\.\d+)?)\b/.exec(line);
    if(title)tag=title[1];
    for(const [,kind,url,name] of line.matchAll(refs)){
      assert(tag,file+' 图片缺少版本标题 '+name);
      const base=kind==='src="'?'https://raw.githubusercontent.com/HappyStupidChild/clawpool/':
        'https://github.com/HappyStupidChild/clawpool/blob/';
      assert.equal(url,base+tag+'/docs/images/'+name,file+' 历史截图应来自 '+tag+' '+name);
      if(!tagged.has(tag))tagged.set(tag,new Set());
      tagged.get(tag).add(name);
    }
  }
}

// Source ZIPs have no Git history. In a full clone check the exact paths at each tag.
if(process.argv.includes('--tags')){
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',env:{...process.env,GIT_NO_LAZY_FETCH:'1'}});
  for(const [tag,names] of tagged){
    const entries=git('ls-tree','--full-tree','--name-only','refs/tags/'+tag+':docs/images').split('\n');
    for(const name of names)assert(entries.includes(name),tag+' 缺少原始图片 '+name);
  }
  // Compare bytes to the published tag, even if the local images have been edited.
  const blobs=new Map(git('ls-tree','--full-tree','refs/tags/v'+version+':docs/images').trimEnd().split('\n').map(row=>{
    const [entry,path]=row.split('\t');
    return [path,entry.split(' ')[2]];
  }));
  const algorithm=git('rev-parse','--show-object-format').trim();
  for(const name of current){
    const png=readFileSync(join(root,'docs/images',name));
    const hash=createHash(algorithm).update('blob '+png.length+'\0').update(png).digest('hex');
    assert.equal(hash,blobs.get(name),'与发布标签 v'+version+' 不一致的截图 '+name);
  }
}
console.log('图册已核对，当前截图',current.length,'张，历史引用覆盖',tagged.size,'个版本');
