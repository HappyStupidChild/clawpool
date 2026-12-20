// Controller-side setup only. Never contact a recipient from a configuration check.
import {openSync,writeFileSync,closeSync,fsyncSync,unlinkSync,renameSync,lstatSync,linkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {defaultNoticeFile,noticeOrigin,validateNoticeConfig,readNoticeConfig,NoticeConfigError} from '../lib/ntfy.mjs';

function save(path,config,prior){
  const staging=path+'.'+randomUUID();
  const fd=openSync(staging,'wx',0o600);
  try{
    try{writeFileSync(fd,JSON.stringify(config,null,2)+'\n');fsyncSync(fd);}
    finally{closeSync(fd);}
    if(!prior){
      // Creating the first config must not replace a concurrent setup.
      linkSync(staging,path);
    }else{
      if(JSON.stringify(readNoticeConfig(path))!==JSON.stringify(prior))
        throw new NoticeConfigError('配置已经改变，请重新打开工具。');
      renameSync(staging,path);
    }
  }finally{
    if(lstatSync(staging,{throwIfNoEntry:false}))unlinkSync(staging);
  }
}

export async function configureNotices({path=defaultNoticeFile,ask,print=console.log}){
  const prior=readNoticeConfig(path,true);
  const rows=prior?.bindings.slice()??[];
  print('仅在调度器操作。请先为每位用户分配私有 ntfy 主题和独立的只读订阅权限。');
  print('这里只保存配置，不会发送消息。请核对账号大小写和主题归属。');
  if(prior)print('当前已配置 '+rows.length+' 个账号。1 添加或更换主题    2 移除账号    3 更换发布令牌');
  const choice=prior?await ask('输入选项，其余输入取消'):'1';
  if(!['1','2','3'].includes(choice))return false;
  const url=prior?.url??noticeOrigin(await ask('自建 ntfy HTTPS 根地址'));
  // Do not send a previously saved token to a different server.
  const token=!prior||choice==='3'?await ask('专用发布令牌（输入不回显）',true):prior.token;
  let summary='仅更换原站点发布令牌。';
  if(choice!=='3'){
    const user=await ask('ClawPool 账号 ID');
    const index=rows.findIndex(x=>x.user===user);
    if(choice==='2'){
      if(index<0)throw new NoticeConfigError('未找到此账号，请核对大小写。');
      rows.splice(index,1);
      summary='移除 '+user+' 的绑定。';
    }else{
      const topic=await ask('该账号的私有主题（输入不回显）',true);
      if(index<0)rows.push({user,topic});
      else rows[index]={user,topic};
      summary=(index<0?'添加 ':'更换 ')+user+' 的绑定。';
    }
  }
  const config=validateNoticeConfig({url,token,bindings:rows});
  print(summary+'共 '+rows.length+' 个账号。更换主题后需重新开启提醒。');
  if(await ask('核对无误后输入「保存」，其他输入取消')!=='保存')return false;
  save(path,config,prior);
  print('已保存。请在维护窗口重启调度器，在「我的关注 → 手机提醒」发送测试并核对收件人。');
  return true;
}

async function main(){
  const options=process.argv.slice(2),explicit=process.env.CLAWPOOL_NTFY_FILE;
  if(options.length===1&&options[0]==='--check'){
    const config=readNoticeConfig(explicit??defaultNoticeFile,explicit===undefined);
    console.log(config?'本地格式和文件权限通过，已配置 '+config.bindings.length+' 个账号。未连接 ntfy，请另行核对授权和实际送达。':
      '未配置手机提醒。请在调度器运行 node ops/ntfy.mjs --setup。');
    return;
  }
  if(options.length!==1||options[0]!=='--setup'||!process.stdin.isTTY||!process.stdout.isTTY)
    throw new NoticeConfigError('用法 node ops/ntfy.mjs --check 或在交互终端中使用 --setup。');
  if(explicit!==undefined)throw new NoticeConfigError('当前使用外部配置文件。请通过原配置管理工具更新。');
  let hidden=false;
  const output=new Writable({write(chunk,encoding,done){
    if(!hidden)process.stdout.write(chunk);
    done();
  }});
  // Suppress readline redraws while a private value is being entered.
  const rl=createInterface({input:process.stdin,output,terminal:true,historySize:0});
  rl.on('SIGINT',()=>rl.close());
  const ask=async (label,secret=false)=>{
    hidden=secret;
    try{
      if(secret)process.stdout.write(label+'  ');
      return (await rl.question(secret?'':label+'  ')).trim();
    }finally{
      if(hidden)process.stdout.write('\n');
      hidden=false;
    }
  };
  try{if(!await configureNotices({ask}))console.log('已取消。');}
  finally{rl.close();}
}

if(import.meta.main){
  process.umask(0o077);
  try{await main();}
  catch(e){
    console.error(e instanceof NoticeConfigError?e.message:'未能保存。请核对文件权限和其他管理员的更改。');
    process.exitCode=1;
  }
}
