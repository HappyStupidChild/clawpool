// Only encrypted, signed enterprise application events. Group/webhook bots are not accepted.
import { createHash, createDecipheriv, timingSafeEqual } from 'node:crypto';

function verify(value) {
  if (!value) throw Error('消息或配置无效');
}
function same(a,b) {
  if (typeof a!=='string' || typeof b!=='string') return false;
  const x=Buffer.from(a), y=Buffer.from(b);
  return x.length===y.length && timingSafeEqual(x,y);
}
const digest=(algorithm,value)=>createHash(algorithm).update(value).digest();
function fresh(stamp,nonce,now) {
  verify(/^\d{10}(?:\d{3})?$/.test(stamp) && typeof nonce==='string' && nonce.length && nonce.length<256);
  verify(Math.abs(now-Number(stamp)*(stamp.length===10?1000:1))<=300_000);
}
function bytes(encoded) {
  verify(typeof encoded==='string' && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded));
  return Buffer.from(encoded,'base64');
}
function decode(data,key,iv,padding=true) {
  const decipher=createDecipheriv('aes-256-cbc',key,iv);
  decipher.setAutoPadding(padding);
  return Buffer.concat([decipher.update(data),decipher.final()]);
}
const utf8=raw=>new TextDecoder('utf-8',{fatal:true}).decode(raw);
function feishu(env,{method,headers,body},now) {
  verify(method==='POST');
  const stamp=headers['x-lark-request-timestamp'], nonce=headers['x-lark-request-nonce'];
  const sig=headers['x-lark-signature'], secret=env.FEISHU_ENCRYPT_KEY;
  if (sig!==undefined) {
    fresh(stamp,nonce,now);
    const hash=createHash('sha256').update(stamp+nonce+secret).update(body).digest('hex');
    verify(same(sig,hash));
  }
  const data=bytes(JSON.parse(utf8(body)).encrypt);
  const event=JSON.parse(utf8(decode(data.subarray(16),digest('sha256',secret),data.subarray(0,16))));
  // URL verification may omit the signature. It cannot enqueue anything.
  if (event.type==='url_verification') {
    verify(same(event.token,env.FEISHU_VERIFY_TOKEN) && typeof event.challenge==='string');
    return {reply:JSON.stringify({challenge:event.challenge})};
  }
  const h=event.header;
  verify(sig && event.schema==='2.0' && same(h.token,env.FEISHU_VERIFY_TOKEN) &&
    h.app_id===env.FEISHU_APP_ID && h.tenant_key===env.FEISHU_TENANT_KEY);
  const {sender,message}=event.event??{};
  if (h.event_type!=='im.message.receive_v1' || sender?.sender_type!=='user' ||
      message?.chat_type!=='p2p' || message.message_type!=='text') return {reply:'{}'};
  return {reply:'{}',sender:sender.sender_id?.open_id,id:message.message_id,text:JSON.parse(message.content).text};
}

// Flat application text messages only. No XML entities, DTDs, attributes or nested markup.
// Parse in a single pass so that tag-like text in a CDATA field cannot impersonate a sender.
function fields(xml) {
  const root=/^\s*(?:<\?xml[^?>]*\?>\s*)?<xml>([\s\S]*)<\/xml>\s*$/.exec(xml);
  verify(root);
  const result=Object.create(null);
  const source=root[1].trim();
  const field=/<([A-Za-z][A-Za-z0-9_]*)>\s*(?:<!\[CDATA\[([\s\S]*?)\]\]>|([^<>]*))\s*<\/\1>\s*/y;
  while (field.lastIndex<source.length) {
    const m=field.exec(source);
    verify(m && !Object.hasOwn(result,m[1]));
    result[m[1]]=m[2]??m[3].trim();
  }
  return result;
}
function wecom(env,{method,url,body},now) {
  verify(method==='GET'||method==='POST');
  const query=url.searchParams;
  const stamp=query.get('timestamp'), nonce=query.get('nonce');
  fresh(stamp,nonce,now);
  const encrypted=method==='GET' ? query.get('echostr')?.replaceAll(' ','+') : fields(utf8(body)).Encrypt;
  const signature=digest('sha1',[env.WECOM_TOKEN,stamp,nonce,encrypted].sort().join('')).toString('hex');
  verify(same(signature,query.get('msg_signature')));
  const key=bytes(env.WECOM_AES_KEY+'=');
  const plain=decode(bytes(encrypted),key,key.subarray(0,16),false);
  const pad=plain.at(-1);
  verify(pad>=1 && pad<=32 && plain.length%32===0 && plain.subarray(-pad).equals(Buffer.alloc(pad,pad)));
  const end=20+plain.readUInt32BE(16);
  verify(end<plain.length-pad && utf8(plain.subarray(end,plain.length-pad))===env.WECOM_CORP_ID);
  const content=utf8(plain.subarray(20,end));
  if (method==='GET') return {reply:content};
  const msg=fields(content);
  verify(msg.ToUserName===env.WECOM_CORP_ID && msg.AgentID===env.WECOM_AGENT_ID);
  if (msg.MsgType!=='text') return {reply:'success'};
  return {reply:'success',id:msg.MsgId,sender:msg.FromUserName,text:msg.Content};
}

async function request(fetcher,url,body,token) {
  const res=await fetcher(url,{
    method:body?'POST':'GET',headers:{'content-type':'application/json',...(token&&{authorization:'Bearer '+token})},
    body:body&&JSON.stringify(body),signal:AbortSignal.timeout(10_000),redirect:'error'
  });
  verify(res.ok);
  return res.json();
}
export function channel(env,fetcher=fetch,clock=Date.now) {
  const fs=env.CHAT_PLATFORM==='feishu';
  verify(fs || env.CHAT_PLATFORM==='wecom');
  const required=fs ? ['FEISHU_APP_ID','FEISHU_APP_SECRET','FEISHU_VERIFY_TOKEN','FEISHU_ENCRYPT_KEY','FEISHU_TENANT_KEY'] :
    ['WECOM_CORP_ID','WECOM_AGENT_ID','WECOM_SECRET','WECOM_TOKEN','WECOM_AES_KEY'];
  verify(required.every(k=>env[k]?.trim()));
  if (!fs) verify(/^[A-Za-z0-9+/]{43}$/.test(env.WECOM_AES_KEY) && /^[1-9]\d{0,9}$/.test(env.WECOM_AGENT_ID));
  const allowed=new Set((env.CHAT_USERS??'').split(',').map(s=>s.trim()));
  // Never allow WeCom broadcast, delimiter syntax or arbitrary recipient IDs.
  verify([...allowed].every(id=>/^[A-Za-z0-9_.-]{1,128}$/.test(id)));
  const identity=JSON.stringify(fs?['feishu',env.FEISHU_TENANT_KEY,env.FEISHU_APP_ID]:
    ['wecom',env.WECOM_CORP_ID,env.WECOM_AGENT_ID]);
  const lark='https://open.feishu.cn/open-apis/', wx='https://qyapi.weixin.qq.com/cgi-bin/';
  let cached,until=0;
  async function access() {
    if (cached && clock()<until) return cached;
    const data=fs?await request(fetcher,lark+'auth/v3/tenant_access_token/internal',{
      app_id:env.FEISHU_APP_ID,app_secret:env.FEISHU_APP_SECRET
    }):await request(fetcher,wx+'gettoken?'+new URLSearchParams({corpid:env.WECOM_CORP_ID,corpsecret:env.WECOM_SECRET}));
    const token=fs?data.tenant_access_token:data.access_token;
    verify((fs?data.code:data.errcode)===0 && typeof token==='string' && token);
    until=clock()+Math.max(0,Number(fs?data.expire:data.expires_in)-120)*1000;
    return cached=token;
  }
  let refreshing;
  return {
    identity,allowed,
    receive(input) {
      const parsed=(fs?feishu:wecom)(env,input,clock());
      if (!allowed.has(parsed.sender) || typeof parsed.text!=='string' ||
          !/^\/claw\s+/.test(parsed.text)) return {reply:parsed.reply};
      const prompt=parsed.text.slice(5).trim();
      verify(typeof parsed.id==='string' && /^[a-zA-Z0-9_-]{1,160}$/.test(parsed.id));
      if (!prompt || prompt.length>16000 || prompt.includes('\0')) return {reply:parsed.reply};
      const id=digest('sha256',JSON.stringify([identity,parsed.sender,parsed.id])).toString('hex');
      return {reply:parsed.reply,command:{id,sender:parsed.sender,prompt}};
    },
    async send(user,text,reference) {
      verify(allowed.has(user));
      refreshing??=access().finally(()=>{refreshing=null});
      const token=await refreshing;
      const data=fs ? await request(fetcher,lark+'im/v1/messages?receive_id_type=open_id',{
        receive_id:user,msg_type:'text',content:JSON.stringify({text}),
        uuid:digest('sha256',reference).toString('hex').slice(0,32)
      },token) : await request(fetcher,wx+'message/send?access_token='+encodeURIComponent(token),{
        touser:user,msgtype:'text',agentid:Number(env.WECOM_AGENT_ID),text:{content:text},
        enable_duplicate_check:1,duplicate_check_interval:1800
      });
      if ((fs?data.code:data.errcode)!==0 || data.invaliduser || data.unlicenseduser) {
        cached=null;
        throw Error('回执接口未确认');
      }
    }
  };
}
