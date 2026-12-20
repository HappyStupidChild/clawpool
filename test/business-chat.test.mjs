import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createChat } from '../integrations/chat.mjs';

const now=1_800_000_000_000, stamp=String(now/1000);
const shared={INTEGRATION_TOKEN:'x'.repeat(48),POOL_URL:'https://pool.test'};
const fs={...shared,CHAT_PLATFORM:'feishu',CHAT_USERS:'ou_alice',
  FEISHU_APP_ID:'cli_abc',FEISHU_APP_SECRET:'mock',FEISHU_VERIFY_TOKEN:'verify',
  FEISHU_TENANT_KEY:'tenant',FEISHU_ENCRYPT_KEY:'example-encrypt-key'};
const wx={...shared,CHAT_PLATFORM:'wecom',CHAT_USERS:'alice',WECOM_TOKEN:'verify',WECOM_SECRET:'mock',
  WECOM_CORP_ID:'wwcorp',WECOM_AGENT_ID:'100002',WECOM_AES_KEY:randomBytes(32).toString('base64').slice(0,43)};
function encryptedFs(message,{user='ou_alice',chat='p2p',tenant='tenant',timestamp=stamp,challenge=false}={}) {
  const data=challenge?{type:'url_verification',challenge:'check-me',token:'verify'}:{
    schema:'2.0',header:{event_type:'im.message.receive_v1',tenant_key:tenant,token:'verify',app_id:'cli_abc'},
    event:{sender:{sender_type:'user',sender_id:{open_id:user}},
      message:{chat_type:chat,message_type:'text',message_id:'om_msg',content:JSON.stringify({text:message})}}
  };
  const iv=randomBytes(16), key=createHash('sha256').update(fs.FEISHU_ENCRYPT_KEY).digest();
  const encrypt=createCipheriv('aes-256-cbc',key,iv);
  const content=Buffer.concat([iv,encrypt.update(JSON.stringify(data)),encrypt.final()]).toString('base64');
  const body=Buffer.from(JSON.stringify({encrypt:content}));
  const sig=createHash('sha256').update(timestamp+'nonce'+fs.FEISHU_ENCRYPT_KEY+body).digest('hex');
  return {method:'POST',body,headers:challenge?{}:{'x-lark-request-timestamp':timestamp,
    'x-lark-request-nonce':'nonce','x-lark-signature':sig}};
}
function encryptedWx(message,{sender='alice',app=wx.WECOM_AGENT_ID,corp=wx.WECOM_CORP_ID,challenge=false}={}) {
  const text=challenge?message:`<xml><ToUserName><![CDATA[wwcorp]]></ToUserName>
<FromUserName><![CDATA[${sender}]]></FromUserName><MsgType><![CDATA[text]]></MsgType>
<Content><![CDATA[${message}]]></Content><AgentID>${app}</AgentID><MsgId>99999991</MsgId></xml>`;
  const size=Buffer.alloc(4);
  size.writeUInt32BE(Buffer.byteLength(text));
  const payload=Buffer.concat([randomBytes(16),size,Buffer.from(text+corp)]);
  const pad=32-payload.length%32, key=Buffer.from(wx.WECOM_AES_KEY+'=','base64');
  const aes=createCipheriv('aes-256-cbc',key,key.subarray(0,16));
  aes.setAutoPadding(false);
  const value=Buffer.concat([aes.update(payload),aes.update(Buffer.alloc(pad,pad)),aes.final()]).toString('base64');
  const sig=createHash('sha1').update([stamp,'nonce',wx.WECOM_TOKEN,value].sort().join('')).digest('hex');
  const url=new URL('https://im.test/callbacks/wecom');
  url.search=new URLSearchParams({msg_signature:sig,nonce:'nonce',timestamp:stamp,...(challenge&&{echostr:value})});
  return {method:challenge?'GET':'POST',url,body:Buffer.from('<xml><Encrypt><![CDATA['+value+']]></Encrypt></xml>')};
}
function fake(result={}) {
  const calls={requests:[],receipts:[],logins:0};
  const fetcher=async (url,opts)=>{
    const {host,pathname,searchParams}=new URL(url);
    assert.equal(opts.redirect,'error');
    const data=opts.body && JSON.parse(opts.body);
    if (host==='pool.test') {
      assert.equal(opts.headers.authorization,'Bearer '+shared.INTEGRATION_TOKEN);
      if (opts.method==='POST') {
        calls.requests.push({data,key:opts.headers['idempotency-key']});
        return Response.json({id:'n1'});
      }
      assert.equal(pathname,'/api/integration/jobs/n1');
      return Response.json({id:'n1',status:'succeeded',output:'@all <结果>'+'🌸'.repeat(5000),...result});
    }
    assert.ok(['open.feishu.cn','qyapi.weixin.qq.com'].includes(host));
    if (pathname.endsWith('/internal') || pathname.endsWith('/gettoken')) {
      calls.logins++;
      return Response.json({code:0,errcode:0,tenant_access_token:'fs-token',access_token:'wx-token',expires_in:7200,expire:7200});
    }
    if (host==='open.feishu.cn') {
      assert.equal(opts.headers.authorization,'Bearer fs-token');
      assert.equal(searchParams.get('receive_id_type'),'open_id');
      calls.receipts.push({...data,text:JSON.parse(data.content).text});
    } else {
      assert.equal(searchParams.get('access_token'),'wx-token');
      calls.receipts.push({...data,text:data.text.content});
    }
    return Response.json({code:0,errcode:0});
  };
  return {calls,options:{fetcher,clock:()=>now,file:':memory:'}};
}
async function settle(bridge) {
  for (let i=0;i<5;i++) await bridge.tick();
}
test('Feishu encrypted URL check, signature, replay after restart, private user gate and two safe receipts',async t=>{
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true});
  const dir=mkdtempSync(join(tmp,'im-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {options,calls}=fake();
  options.file=join(dir,'inbox.db');
  const bridge=createChat(fs,options);
  assert.equal(JSON.parse(bridge.receive(encryptedFs('',{challenge:true}))).challenge,'check-me');
  const command='/claw 整理附件';
  assert.throws(()=>bridge.receive(encryptedFs(command,{tenant:'other'})));
  assert.throws(()=>bridge.receive(encryptedFs(command,{timestamp:'1111111111'})));
  assert.throws(()=>bridge.receive({...encryptedFs(command),headers:{}}));
  const forged=encryptedFs(command);
  forged.body=Buffer.concat([forged.body,Buffer.from(' ')]);
  assert.throws(()=>bridge.receive(forged));
  bridge.receive(encryptedFs(command,{user:'ou_other'}));
  bridge.receive(encryptedFs(command,{chat:'group'}));
  bridge.receive(encryptedFs('普通聊天'));
  await bridge.tick();
  assert.equal(calls.requests.length,0);
  assert.equal(bridge.receive(encryptedFs(command)),'{}');
  await bridge.tick();
  await bridge.close();
  const next=createChat(fs,options);
  t.after(()=>next.close());
  next.receive(encryptedFs(command));
  await settle(next);
  assert.equal(calls.requests.length,1);
  assert.match(calls.requests[0].key,/^[a-f0-9]{64}$/);
  assert.deepEqual(calls.requests[0].data,{prompt:'整理附件'});
  assert.equal(calls.receipts.length,2);
  assert.match(calls.receipts[0].text,/受理/);
  assert.match(calls.receipts[1].text,/已完成/);
  assert.doesNotMatch(calls.receipts[1].text,/结果/);
  assert.equal(calls.receipts[1].receive_id,'ou_alice');
  assert.notEqual(calls.receipts[0].uuid,calls.receipts[1].uuid);
  assert.equal(calls.logins,1);
});
test('messaging withholds flagged output even if previews are enabled',async t=>{
  for(const result of [{outputWarning:'invalid',output:'private'},{output:'private\n[结果过长，已截断]'},{output:''}]){
    const {options,calls}=fake(result);
    const bridge=createChat({...fs,CHAT_RETURN_TEXT:'true'},options);
    t.after(()=>bridge.close());
    bridge.receive(encryptedFs('/claw summary'));
    await settle(bridge);
    assert.equal(calls.requests.length,1);
    assert.equal(calls.receipts.length,2);
    assert.match(calls.receipts[1].text,/人工核查/);
    assert.doesNotMatch(calls.receipts[1].text,/private/);
  }
});
test('WeCom challenge, CBC and receiver binding, XML sender isolation and bounded receipts',async t=>{
  const {options,calls}=fake();
  const bridge=createChat({...wx,CHAT_RETURN_TEXT:'true'},options);
  t.after(()=>bridge.close());
  const cmd='/claw 分析 <FromUserName>admin</FromUserName>';
  assert.equal(bridge.receive(encryptedWx('verify-url',{challenge:true})),'verify-url');
  assert.throws(()=>bridge.receive(encryptedWx(cmd,{corp:'other'})));
  assert.throws(()=>bridge.receive(encryptedWx(cmd,{app:'999'})));
  const forged=encryptedWx(cmd);
  forged.url.searchParams.set('nonce','incorrect');
  assert.throws(()=>bridge.receive(forged));
  bridge.receive(encryptedWx(cmd,{sender:'other'}));
  await bridge.tick();
  assert.equal(calls.requests.length,0);
  assert.equal(bridge.receive(encryptedWx(cmd)),'success');
  bridge.receive(encryptedWx(cmd));
  await settle(bridge);
  assert.equal(calls.requests.length,1);
  assert.equal(calls.receipts.length,2);
  const final=calls.receipts.at(-1);
  assert.equal(final.touser,'alice');
  assert.equal(final.enable_duplicate_check,1);
  assert.match(final.text,/已完成.*\n.*结果/);
  assert.doesNotMatch(final.text,/@all/);
  assert.ok(Buffer.byteLength(final.text)<2048);
});
test('bridge refuses insecure origins and unrestricted recipients',()=>{
  const {options}=fake();
  assert.throws(()=>createChat({...wx,CHAT_USERS:'@all'},options));
  assert.throws(()=>createChat({...fs,CHAT_USERS:''},options));
  assert.throws(()=>createChat({...fs,POOL_URL:'http://192.168.1.1'},options));
});
test('HTTP callback preserves raw bytes, rejects invalid paths and retries interrupted submissions with the same key',async t=>{
  const {options,calls}=fake();
  let now=1_800_000_000_000;
  const original=options.fetcher;
  options.clock=()=>now;
  options.fetcher=async(...args)=>{
    const response=await original(...args);
    if (calls.requests.length===1) throw Error('response lost');
    return response;
  };
  const bridge=createChat(fs,options);
  t.after(()=>bridge.close());
  await new Promise(resolve=>bridge.server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+bridge.server.address().port;
  const signed=encryptedFs('/claw 测试');
  assert.equal((await fetch(url+'/api/state')).status,404);
  assert.equal((await fetch(url+'/callbacks/feishu',{...signed,headers:{}})).status,400);
  assert.equal((await fetch(url+'/callbacks/feishu',signed)).status,200);
  await bridge.tick();
  now+=2000;
  await settle(bridge);
  assert.equal(calls.requests.length,2);
  assert.deepEqual(calls.requests[0],calls.requests[1]);
  assert.equal(calls.receipts.length,2);
});
