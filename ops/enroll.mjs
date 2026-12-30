// The CLI reads stdin and the loopback panel passes an in-memory value. No codes in argv or URLs.
import { openSync, closeSync, writeFileSync, readFileSync, unlinkSync, fsyncSync } from 'node:fs';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { parseArgs } from 'node:util';
import { locationStore } from '../lib/worker-network.mjs';

export class EnrollmentError extends Error {}
function requireValue(ok, message) {
  if (!ok) throw new EnrollmentError(message);
}

function settings() {
  const string = { type: 'string' };
  let values;
  try {
    ({ values } = parseArgs({ options: {
      url: string, id: string, agents: string, tags: string, slots: string, ca: string, 'address-hours': string,
    } }));
  } catch {
    throw new EnrollmentError('用法 node ops/enroll.mjs --url https://pool.example.com --id mini-01 [--agents main] [--tags web] [--slots 2] [--ca ops/root.crt] [--address-hours 0|1|6|12]');
  }
  const { id, slots = '2' } = values;
  const url = URL.parse(values.url);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url?.hostname);
  requireValue(url && (url.protocol === 'https:' || (local && url.protocol === 'http:')) &&
    url.pathname === '/' && !url.username && !url.password && !url.hash && !url.search,
  '请指定 HTTPS 站点根地址，仅回环地址可用 HTTP');
  const valid = s => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(s);
  requireValue(valid(id) && !['server', 'constructor', 'prototype'].includes(id.toLowerCase()), '无效或保留的节点 ID');
  requireValue(/^[1-9][0-9]?$/.test(slots) && Number(slots) <= 64, '并发数应为 1 到 64 的整数');
  const list = s => {
    const names = [...new Set(s.split(',').map(x => x.trim()))];
    requireValue(names.length <= 256 && names.every(valid), '请检查 Agent 和标签列表');
    return names.join(',');
  };
  const agents = list(values.agents ?? 'main');
  const tags = values.tags ? list(values.tags) : '';
  let ca;
  if (values.ca !== undefined) {
    requireValue(url.protocol === 'https:', '仅 HTTPS 支持 --ca');
    try { ca = readFileSync(values.ca); }
    catch { throw new EnrollmentError('无法读取内部 CA 证书'); }
    requireValue(ca.includes('-----BEGIN CERTIFICATE-----'), '请提供 PEM 格式的内部 CA 证书');
  }
  const hours=values['address-hours']??'1';
  requireValue(['0','1','6','12'].includes(hours),'地址更新间隔应为 0、1、6 或 12 小时。');
  if(hours!=='0')process.stderr.write('首次登记后，macOS 授权定位时每 '+hours+' 小时自动更新参考地址。坐标保留三位小数并发送给 Apple 地图，地址对调度端管理员可见。仅手动查址请用 --address-hours 0。\n');
  return { id, agents, tags, slots, origin: url.origin, ca, addressHours:Number(hours) };
}

async function readCode() {
  const input = process.stdin;
  const tty = input.isTTY;
  const originalRaw = input.isRaw;
  let code = '';
  if (tty) {
    input.setRawMode(true);
    process.stderr.write('请单独粘贴 32 位一次性接入码后回车（隐藏输入）。请勿附带配置、yes 或其他内容  ');
  }
  try {
    read: for await (const chunk of input.iterator({ destroyOnReturn: false })) {
      const text = chunk.toString();
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '\n' || c === '\r') {
          // Inspect only the current terminal paste. Do not consume the next prompt's input.
          if (tty) requireValue(i === text.length - 1 || text.slice(i) === '\r\n',
            '检测到残留输入，未提交接入码。请重新开始，到接入码提示时只粘贴 32 位接入码并回车。');
          break read;
        }
        if (c === '\x03' || c === '\x04') throw new EnrollmentError('已取消接入');
        if (c === '\b' || c === '\x7f') code = code.slice(0, -1);
        else code += c;
        requireValue(code.length <= 128, '接入码过长，未提交。请只粘贴 32 位接入码并回车。');
      }
    }
  } finally {
    if (tty) {
      input.setRawMode(originalRaw);
      process.stderr.write('\n');
    }
    input.pause();
    input.destroy();
  }
  code = code.trim();
  requireValue(/^[A-Za-z0-9_-]{32}$/.test(code), '请核对 32 位一次性接入码，单独粘贴后回车，勿附带配置或 yes。');
  return code;
}

function redeem({ id, origin, ca }, code) {
  const request = origin.startsWith('https:') ? https : http;
  const body = JSON.stringify({ id, code });
  const failure = new EnrollmentError('无法确认接入结果，请检查网络、证书和管理端的登记状态');
  return new Promise((resolve, reject) => {
    // Native http(s) does not follow redirects. Never replay a one-time code.
    const req = request(origin + '/api/enroll', {
      method: 'POST', agent: false, ca, rejectUnauthorized: true,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      signal: AbortSignal.timeout(25_000),
    }, res => {
      res.on('error', () => reject(failure));
      if (res.statusCode < 200 || res.statusCode >= 300) {
        reject(new EnrollmentError(`接入失败（HTTP ${res.statusCode}），请核对节点 ID、接入码和入口地址`));
        res.destroy();
        return;
      }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        raw += chunk;
        if (raw.length > 8192) {
          reject(failure);
          res.destroy();
        }
      });
      res.on('end', () => {
        let token;
        try { token = JSON.parse(raw).token; } catch { /* Reject malformed responses below. */ }
        if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) reject(failure);
        else resolve(token);
      });
    });
    req.on('error', () => reject(failure));
    req.end(body);
  });
}

// Local dispatch consent is deliberately separate from the imported registration JSON.
export function dispatchOptions({followAgents=false,slotCeiling=null},slots) {
  requireValue(typeof followAgents==='boolean','请核对自动跟随智能体的授权。');
  requireValue(slotCeiling===null||(Number.isInteger(slotCeiling)&&slotCeiling>=slots&&slotCeiling<=64),
    '控制端可调上限应为默认并发至 64 的整数，留空则跟随默认并发。');
  return {followAgents,slotCeiling};
}

export async function enroll(options = settings(), suppliedCode) {
  const markCa = typeof options.internal === 'boolean';
  const { id, origin, agents, tags, slots, addressHours=1 } = options;
  requireValue([0,1,6,12].includes(addressHours),'地址更新间隔应为 0、1、6 或 12 小时。');
  const {followAgents,slotCeiling}=dispatchOptions(options,slots);
  const code = suppliedCode === undefined ? await readCode() : suppliedCode;
  requireValue(typeof code==='string' && /^[A-Za-z0-9_-]{32}$/.test(code), '请核对 32 位一次性接入码');
  const target = new URL(`./${id}.env`, import.meta.url);
  // Reserve the output before spending a single-use invitation. No overwrite or symlink traversal.
  let fd, token;
  try { fd = openSync(target, 'wx', 0o600); }
  catch { throw new EnrollmentError(`无法独占创建 ops/${id}.env，请检查已有文件和目录权限。未提交接入码。`); }
  try {
    token = await redeem(options, code);
    const extra=[];
    if(markCa)extra.push('WORKER_INTERNAL_CA='+(options.internal?'1':'0'));
    if(followAgents)extra.push('WORKER_FOLLOW_AGENTS=1');
    if(slotCeiling!==null)extra.push('WORKER_SLOT_CEILING='+slotCeiling);
    writeFileSync(fd, `POOL_URL=${origin}
WORKER_ID=${id}
WORKER_TOKEN=${token}
AGENTS=${agents}
TAGS=${tags}
SLOTS=${slots}
${extra.length ? extra.join('\n')+'\n' : ''}`);
    fsyncSync(fd);
  } catch (e) {
    unlinkSync(target);
    throw e;
  } finally {
    closeSync(fd);
  }
  // The code has already been redeemed. Never discard credentials or suggest
  // redeeming again if the optional local preference cannot be created.
  let warning='';
  try { locationStore(import.meta.dirname,id,origin,token).initializeAddress(addressHours); }
  catch { warning='参考地址设置未写入。请在执行机控制台「文件与网络」核对原设置与目录权限，无需重新登记。'; }
  if (!markCa) console.log(`已登记 ${id}，凭据仅存于 ops/${id}.env。启动 Worker 后节点才会上线。`+warning);
  return warning;
}

if (import.meta.main) enroll().catch(error => {
  console.error(error instanceof EnrollmentError ? error.message : '接入异常，请检查文件权限并核对管理端的登记状态');
  process.exitCode = 1;
});
