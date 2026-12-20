import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,chmodSync,linkSync,readFileSync,symlinkSync,statSync,rmSync,writeFileSync} from 'node:fs';
import {loadNoticeTransport,ntfyTransport,readNoticeConfig,validateNoticeConfig,noticeOrigin} from '../lib/ntfy.mjs';
import {configureNotices} from '../ops/ntfy.mjs';

const token=()=> 'tk_'+randomBytes(24).toString('base64url').slice(0,29);
const url='https://notify.example.org';
const binding={user:'Alice',topic:'private_A'};
const config={url,token:token(),bindings:[binding]};
const makeFile=t=>{
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(root,'rc42-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return join(dir,'ntfy.json');
};
test('operator config requires a root URL, ntfy token and unambiguous private destinations',()=>{
  for(const input of ['','http://notify.invalid','http://localhost','http://127.1','http://2130706433/',
    'http://127.0.0.1:0','https://x/test','https://x/?','https://x#','https://x/../','https://x\\z',
    'https://user@host','https://host@evil/',true,[url],null,42])assert.throws(()=>noticeOrigin(input));
  assert.equal(noticeOrigin('http://[::1]:8080/'),'http://[::1]:8080');
  assert.equal(noticeOrigin('http://127.0.0.1:8900/'),'http://127.0.0.1:8900');
  assert.equal(noticeOrigin(url+'/'),url);
  assert.equal(validateNoticeConfig({...config,token:'tk_'+('_-'.repeat(14))+'0'}).token.length,32);
  for(const bad of [{token:'x'.repeat(43)},{token:'tk_123'},{topic:'bad'},{bindings:{}},{bindings:[null]},
    ...[{user:'alice',topic:'another'},{user:'Bob',topic:'private_a'},{user:'Bob',topic:'*'},
      {user:'Bob',topic:'a,b'},{user:'Bob',topic:'docs'},{user:'Bob',topic:'metrics'},
      {user:'Bob',topic:'b',extra:1},{user:'Bob',topic:'x'.repeat(65)}]
      .map(row=>({bindings:[binding,row]}))])
    assert.throws(()=>ntfyTransport({...config,...bad}),e=>!e.message.includes(config.token));
  const one=ntfyTransport(config);
  assert.equal(one.binding('alice'),null);
  assert.equal(one.binding('Alice'),ntfyTransport({...config,url:url+'/',token:token()}).binding('Alice'));
  assert.notEqual(one.binding('Alice'),ntfyTransport({...config,url:'https://changed.example.org'}).binding('Alice'));
  assert.notEqual(one.binding('Alice'),ntfyTransport({...config,bindings:[{...binding,topic:'new'}]}).binding('Alice'));
  assert.equal(JSON.stringify(one),'{}');
});
test('private config and offline checks reject permission, link and parse errors without disclosing values',t=>{
  const path=makeFile(t),dir=join(path,'..');
  assert.equal(readNoticeConfig(path,true),null);
  assert.throws(()=>loadNoticeTransport({CLAWPOOL_NTFY_FILE:path}));
  writeFileSync(path,JSON.stringify(config),{mode:0o600});
  assert.equal(loadNoticeTransport({CLAWPOOL_NTFY_FILE:path}).binding('Alice'),ntfyTransport(config).binding('Alice'));
  const check=()=>execFileSync(process.execPath,['ops/ntfy.mjs','--check'],{encoding:'utf8',env:{
    HOME:dir,TMPDIR:dir,CLAWPOOL_NTFY_FILE:path},stdio:'pipe',cwd:join(import.meta.dirname,'..')});
  const ok=check();
  assert.match(ok,/1 个账号/);
  for(const s of [config.token,binding.user,binding.topic,config.url])assert.ok(!ok.includes(s));
  chmodSync(path,0o644);assert.throws(()=>readNoticeConfig(path));
  chmodSync(path,0o400);assert.deepEqual(readNoticeConfig(path),config);
  symlinkSync(path,path+'.symlink');assert.throws(()=>readNoticeConfig(path+'.symlink',true));
  linkSync(path,path+'.hard');assert.throws(()=>readNoticeConfig(path));
  rmSync(path+'.hard');chmodSync(path,0o600);
  writeFileSync(path,'wrong '+config.token);
  assert.throws(check,e=>!e.stderr.includes(config.token)&&!e.stdout.includes(config.token));
  writeFileSync(path,' '.repeat(1024*1024+1));
  assert.throws(()=>readNoticeConfig(path));
});
test('operator wizard confirms before creating or changing a private file, redacts tokens and checks concurrent edits',async t=>{
  const path=makeFile(t),out=[];
  const run=(answers,before=()=>{})=>configureNotices({path,ask:async(_,hidden)=>{
    if(answers.length===1)before();
    const answer=answers.shift();
    if(answer===config.token||answer===binding.topic)assert.equal(hidden,true);
    return answer;
  },print:x=>out.push(x)});
  const init=[url,config.token,binding.user,binding.topic];
  assert.equal(await run([...init,'取消']),false);
  assert.equal(readNoticeConfig(path,true),null);
  assert.equal(await run([...init,'保存']),true);
  assert.equal(statSync(path).mode&0o777,0o600);
  assert.deepEqual(readNoticeConfig(path),config);
  const before=readFileSync(path,'utf8');
  await assert.rejects(run(['1','Bob',binding.topic,'保存']));
  assert.equal(readFileSync(path,'utf8'),before);
  await run(['1','Bob','private_B','保存']);
  assert.equal(readNoticeConfig(path).bindings.length,2);
  await run(['1','Bob','new_B','保存']);
  assert.equal(readNoticeConfig(path).bindings[1].topic,'new_B');
  await run(['2','Bob','保存']);
  const rotated=token();
  await run(['3',rotated,'保存']);
  assert.deepEqual(readNoticeConfig(path),{...config,token:rotated});
  await assert.rejects(run(['2','Alice','保存'],()=>writeFileSync(path,before)),/已经改变/);
  assert.deepEqual(readNoticeConfig(path),config);
  for(const privateValue of [rotated,config.token,binding.topic])assert.ok(!out.join('').includes(privateValue));
});

async function fixture(t){
  const calls=[];
  let handler;
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await (const bytes of req)chunks.push(bytes);
    const body=JSON.parse(Buffer.concat(chunks).toString());
    calls.push({url:req.url,method:req.method,auth:req.headers.authorization,body});
    res.setHeader('Content-Type','application/json; charset=utf-8');
    handler(res,{id:'demo_123',time:1769999999,event:'message',...body});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const url='http://127.0.0.1:'+server.address().port;
  return {calls,url,transport:ntfyTransport({...config,url}),reply:fn=>{handler=fn;}};
}
test('ntfy publish is single shot, sends only static copy and verifies matching receipts',async t=>{
  const {transport,reply,calls}=await fixture(t);
  reply((res,body)=>res.end(JSON.stringify(body)));
  assert.equal(await transport.publish('Bob','test'),'rejected');
  assert.equal(await transport.publish('Alice','prompt'),'rejected');
  assert.equal(await transport.publish('Alice','test',AbortSignal.abort()),'rejected');
  for(const kind of ['test','attention','finished','approvalTest','approvalApps','approvalOperations','approvalBoth','expiryTest','expiry','outageTest','outage'])assert.equal(await transport.publish('Alice',kind),'accepted');
  assert.equal(calls.length,11);
  for(const x of calls){
    assert.equal(x.url,'/');
    assert.equal(x.method,'POST');
    assert.equal(x.auth,'Bearer '+config.token);
    assert.deepEqual(Object.keys(x.body).sort(),['message','title','topic']);
    assert.equal(x.body.topic,binding.topic);
    assert.equal(x.body.title,'ClawPool');
    assert.doesNotMatch(x.body.message,/Alice|https?:|private_A|tk_/);
  }
  assert.equal(new Set(calls.map(x=>x.body.message)).size,11);
});
test('ntfy redirects, malformed receipts, oversized bodies, interruption and rejected requests never trigger a second send',async t=>{
  const {transport,reply,url,calls}=await fixture(t);
  const cases=[
    [(res)=>res.writeHead(307,{Location:url+'/elsewhere'}).end(),'unknown'],
    [(res)=>res.writeHead(403).end('denied'),'rejected'],
    [(res)=>res.writeHead(429).end('busy'),'rejected'],
    [(res)=>res.writeHead(503).end(),'unknown'],
    [(res)=>res.writeHead(200,{'Content-Type':'text/html'}).end('login'),'unknown'],
    [(res)=>res.end('not json'),'unknown'],
    [(res,body)=>res.end(JSON.stringify({...body,topic:'other'})),'unknown'],
    [(res,body)=>res.end(JSON.stringify({...body,event:'open'})),'unknown'],
    [(res,body)=>res.end(JSON.stringify({...body,message:'other'})),'unknown'],
    [(res,body)=>res.end(JSON.stringify({...body,padding:'x'.repeat(20000)})),'unknown'],
    [(res)=>res.destroy(),'unknown']
  ];
  for(const [fn,status] of cases){
    reply(fn);
    assert.equal(await transport.publish('Alice','test'),status);
  }
  const stop=new AbortController();
  reply(res=>{res.write('{');stop.abort();});
  assert.equal(await transport.publish('Alice','test',stop.signal),'unknown');
  assert.equal(calls.length,cases.length+1);
});
