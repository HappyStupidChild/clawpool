import {lstatSync,readdirSync,statfsSync,realpathSync} from 'node:fs';
import {networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {plain,protectedText} from './remote-contract.mjs';

// macOS controls the Automation consent dialog. Fixed scripts only handle a
// visible Login Item for an existing GUI app chosen from this Mac's list.
const loginList=`tell application "System Events"
  set resultRows to ""
  repeat with li in every login item
    try
      set resultRows to resultRows & (path of li as text) & linefeed
    on error
      error "unavailable login item"
    end try
  end repeat
  return resultRows
end tell`;
const loginAdd=`on run argv
  set appPath to item 1 of argv
  tell application "System Events" to make login item at end with properties {path:appPath, hidden:false}
end run`;
const loginRemove=`on run argv
  set appPath to item 1 of argv
  tell application "System Events"
    set matches to every login item whose path is appPath
    if (count of matches) is not 1 then error "login item changed"
    delete item 1 of matches
  end tell
end run`;
const entry=path=>lstatSync(path,{throwIfNoEntry:false});
function installed(){
  const result=[];
  for(const dir of ['/Applications','/System/Applications','/System/Applications/Utilities']){
    if(!entry(dir)?.isDirectory())continue;
    for(const name of readdirSync(dir).sort()){
      if(!plain(name,128)||protectedText(name)||name.startsWith('.')||!name.endsWith('.app'))continue;
      const path=join(dir,name),s=entry(path);
      if(!s?.isDirectory()||realpathSync(path)!==path||!entry(join(path,'Contents/Info.plist'))?.isFile())continue;
      result.push({name:name.slice(0,-4),path,system:dir.startsWith('/System'),stamp:[s.dev,s.ino,s.mtimeMs],
        // No user-supplied app paths, unsigned network bundles or writable launchers.
        trusted:s.uid===0&&!(s.mode&0o022)});
    }
  }
  return result;
}
function volumes(){
  const list=[{name:'系统数据卷',path:'/'}];
  if(entry('/Volumes')?.isDirectory())for(const name of readdirSync('/Volumes')){
    const path=join('/Volumes',name);
    if(plain(name,110)&&!protectedText(name)&&entry(path)?.isDirectory())list.push({name,path});
  }
  return list.map(({name,path})=>{
    try{
      const s=statfsSync(path);
      const show=n=>(n*s.bsize/1073741824).toFixed(1)+' GiB';
      return {name,total:show(s.blocks),free:show(s.bavail),used:show(s.blocks-s.bfree)};
    }catch{return {name};}
  });
}
export function availableUpdates(raw){
  const items=[];
  for(const m of raw.matchAll(/^\s*\*\s*Label:\s*([^\r\n]+)\r?\n(?:[ \t]+([^\r\n]+))?/gm)){
    const name=m[1].trim(),info=m[2]?.trim()||'';
    if(!plain(name,140)||!/^[A-Za-z0-9]/.test(name)||!plain(info,240)||protectedText(name+info))throw Error();
    items.push({name,info});
  }
  if(!items.length&&!/No new software available/i.test(raw))throw Error();
  return items;
}
export async function macInventory(c){
  const {topic,add,system,mutate,platform=process.platform,applications=installed,drives=volumes,network=networkInterfaces}=c;
  if(platform!=='darwin')throw Error();
  const script=(code,path)=>system('/usr/bin/osascript',['-e',code,...(path?[path]:[])],30000);
  if(topic==='apps'||topic==='startup'){
    const startup=topic==='startup',apps=applications();
    const enabled=startup?(await script(loginList)).split(/\r?\n/).filter(Boolean):[];
    for(const app of apps){
      const {path,system:builtIn,name,trusted,stamp}=app;
      const active=enabled.includes(path);
      const op=startup?active?'remove':'add':'open';
      const action=trusted?async()=>{
        await system('/usr/bin/codesign',['--verify','--strict',path],60000);
        const now=applications().find(x=>x.path===path&&x.trusted);
        if(!now||String(stamp)!==String(now.stamp))throw Error();
        if(startup){
          const old=(await script(loginList)).split(/\r?\n/).includes(path);
          if(old!==active)throw Error();
          mutate();
          await script(active?loginRemove:loginAdd,path);
          const actual=(await script(loginList)).split(/\r?\n/).includes(path);
          if(actual===active)throw Error();
          return actual?'已在本机登录项清单核实新增应用':'已核实从本机登录项移除';
        }
        mutate();
        await system('/usr/bin/open',[path],15000);
        return 'macOS 已接受打开请求，请通过桌面核对应用窗口';
      }:null;
      add([path,stamp,active],name,(builtIn?'系统应用':'应用程序')+(trusted?'':' · 仅可查看'),
        startup?(active?'登录时打开':'未添加'):'已安装',action?{[op]:action}:{});
    }
    return startup?'仅管理列表中应用的可见登录项。系统可能要求在 Mac 上允许自动化。':'列出应用程序、系统应用及实用工具。只有系统所有并通过本机签名核验的应用可以打开。';
  }
  if(topic==='storage'){
    for(const d of drives())add(d.name,d.name,d.total?'已用 '+d.used+' · 共 '+d.total:'当前卷无法读取',d.free?'可用 '+d.free:'未知');
    return '卷可能共享同一 APFS 容器，不能把可用容量相加。';
  }
  if(topic==='network'){
    for(const [name,addresses] of Object.entries(network())){
      if(!/^(en|bridge|utun|ppp|bond|vlan)[0-9]+$/.test(name))continue;
      for(const {internal,address,netmask,family} of addresses||[]){
        if(internal||!address||/^(?:169\.254\.|fe80:)/i.test(address))continue;
        add([name,address],name+' · '+family,address+' · 子网掩码 '+netmask,/^(utun|ppp)/.test(name)?'隧道接口':'网络接口');
      }
    }
    return '不含回环地址和链路本地地址。设备详情显示当前上报的主要设备 IP。';
  }
  if(topic==='updates'){
    const list=()=>system('/usr/sbin/softwareupdate',['--list'],120000);
    const items=availableUpdates(await list());
    for(const {name,info} of items)add([name,info],name,info,'可下载',{download:async()=>{
      mutate();
      const output=await system('/usr/sbin/softwareupdate',['--download',name],480000);
      if(!/Downloaded|Download complete|Successfully downloaded/i.test(output))throw Error();
      return '系统报告下载完成，安装与重启需在本机软件更新中确认';
    }});
    add('settings','软件更新设置','在当前登录的 Mac 桌面上打开','系统设置',{settings:async()=>{
      mutate();await system('/usr/bin/open',['x-apple.systempreferences:com.apple.Software-Update-Settings.extension'],10000);
      return '已请求打开软件更新设置，请通过桌面确认安装授权';
    }});
    return items.length?'下载可能需要本机管理员权限。不会自动安装或重启设备。':'软件更新未报告可用更新。';
  }
  throw Error();
}
