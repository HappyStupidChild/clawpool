// Local interactive setup only. No requests to the management API and no
// worker token is sent during a change of endpoint.
import { constants, closeSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync,
  renameSync, unlinkSync, writeFileSync } from 'node:fs';
import {validSkillName} from '../lib/protocol.mjs';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { checkServerIdentity, connect, rootCertificates } from 'node:tls';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';

const label = s => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(s) &&
  !['constructor','prototype','__proto__'].includes(s.toLowerCase());
const model = s => !s.includes('..') && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}\/[a-zA-Z0-9][a-zA-Z0-9_.:/@+-]{0,126}$/.test(s);
const release = s => /^20\d\d\.\d{1,2}\.\d{1,2}(?:-\d{1,4})?$/.test(s);
export class LocalError extends Error {}
function ensure(ok, message) {
  if (!ok) throw new LocalError(message);
}

export function readConfig(directory, id) {
  ensure(typeof id === 'string' && label(id) && id.toLowerCase() !== 'server', '请输入正确的节点 ID');
  const dir = lstatSync(directory);
  ensure(dir.isDirectory() && dir.uid === process.getuid() && !(dir.mode & 0o022), '请确认 ops 目录归本人所有且不允许他人写入');
  const path = join(directory, id + '.env');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    ensure(stat.isFile() && stat.uid === process.getuid() && stat.nlink === 1 &&
      !(stat.mode & 0o077) && stat.size <= 65536, '请检查文件类型、所有者和 600 权限');
    const original = readFileSync(fd, 'utf8');
    const env = parseEnv(original);
    ensure(env.WORKER_ID === id && /^[a-zA-Z0-9_-]{32,256}$/.test(env.WORKER_TOKEN ?? '') &&
      !env.ADMIN_TOKEN && !env.WORKER_TOKENS, '文件与当前节点不匹配');
    const names = new Set();
    for (const line of original.split(/\r?\n/)) {
      if (!line.trim() || line.trimStart().startsWith('#')) continue;
      const key = line.match(/^\s*(?:export\s+)?(\w+)\s*=/)?.[1];
      ensure(key && !names.has(key) && parseEnv(line)[key] === env[key],
        '仅支持没有重复键的单行环境配置，请先在本机核对文件');
      names.add(key);
    }
    return { path, original, env, inode: stat.ino };
  } finally { closeSync(fd); }
}

export function saveConfig(directory, id, current, changes) {
  const remaining = new Map(Object.entries(changes));
  const lines = current.original.trimEnd().split(/\r?\n/).map(line => {
    const key = line.match(/^\s*(?:export\s+)?(\w+)\s*=/)?.[1];
    if (!remaining.has(key)) return line;
    remaining.delete(key);
    return key + '=' + changes[key];
  });
  for (const [key, value] of remaining) lines.push(key + '=' + value);
  const next = lines.join('\n') + '\n';
  const parsed = parseEnv(next);
  ensure(Buffer.byteLength(next) <= 65536 && Object.entries({ ...current.env, ...changes })
    .every(([k,v]) => parsed[k] === v), '配置校验失败，已保留原文件');
  const temporary = join(directory, 'pending-' + randomUUID() + '.env');
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try { writeFileSync(fd, next); fsyncSync(fd); }
    finally { closeSync(fd); }
    const now = readConfig(directory, id);
    ensure(now.inode === current.inode && now.original === current.original, '配置已被其他进程改动，请重新打开');
    renameSync(temporary, current.path);
  } catch (e) {
    unlinkSync(temporary);
    throw e;
  }
}

function origin(raw, requireHttps = true) {
  const url = URL.parse(raw);
  ensure(url && !url.username && !url.password && url.pathname === '/' && !url.hash && !url.search &&
    (url.protocol === 'https:' || (!requireHttps && url.protocol === 'http:' &&
      ['localhost','127.0.0.1','[::1]'].includes(url.hostname))), '请填写完整的 HTTPS 根地址');
  return url;
}

// Verify certificate chain AND hostname, with no HTTP payload. Public sites
// deliberately use the bundled CA set, excluding any previous private CA.
function verifyTls(url, ca) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return new Promise((resolve, reject) => {
    const socket = connect({
      host, port: Number(url.port || 443), servername: isIP(host) ? undefined : host,
      ca: ca ?? rootCertificates, rejectUnauthorized: true, minVersion: 'TLSv1.2',
    });
    const timeout = setTimeout(() => socket.destroy(Error('timeout')), 10000);
    socket.once('secureConnect', () => {
      if (!socket.authorized || checkServerIdentity(host, socket.getPeerCertificate())) reject(Error('untrusted'));
      else resolve();
      socket.destroy();
    });
    socket.once('error', reject);
    socket.once('close', () => { clearTimeout(timeout); reject(Error('closed')); });
  });
}

export async function configureWorker({ directory, ask, print, verify = verifyTls }) {
  const id = (await ask('节点 ID：')).trim();
  const current = readConfig(directory, id);
  const { env } = current;
  const existing = origin(env.POOL_URL, false);
  print(`节点 ${id} · ${existing.origin} · ${env.WORKER_MANAGED === '1' ? '允许受限管理' : '只读探测'}`);
  const choice = await ask('1 启用或调整管理授权   2 关闭管理   3 更改控制端   4 调整接单范围   5 电源权限   6 结果补传   其他退出\n请选择：');
  const changes = {};
  const edit = async (key, title, valid, fallback = '') => {
    const previous = env[key] ?? fallback;
    ensure(previous.split(',').every(x => !x || valid(x)), '现有授权项格式不正确，请在本机核对');
    const answer = (await ask(`${title} [${previous || '无'}]：`)).trim();
    const raw = answer === '-' ? '' : answer || previous;
    const values = raw ? [...new Set(raw.split(',').map(x => x.trim()))] : [];
    ensure(values.length <= 256 && values.every(valid), '请检查列表格式，使用英文逗号分隔合法值');
    changes[key] = values.join(',');
  };
  let confirmation;
  if (choice === '1') {
    print('开启后允许管理员操作 Gateway、备份和恢复主配置、创建已预留的智能体。以下清单用英文逗号分隔，回车保留，输入 - 清空。');
    await edit('WORKER_MODELS', '允许的完整模型 ID（provider/model）', model);
    await edit('WORKER_SKILLS', '允许开关的已安装技能', validSkillName);
    await edit('WORKER_REMOVABLE', '允许解绑的非默认智能体', label);
    await edit('WORKER_UPGRADES', '允许升级到的固定版本', release);
    changes.WORKER_MANAGED = '1';
    confirmation = '启用 ' + id;
  } else if (choice === '2') {
    changes.WORKER_MANAGED = '0';
    for (const key of ['WORKER_MODELS','WORKER_SKILLS','WORKER_REMOVABLE','WORKER_UPGRADES','WORKER_POWER']) changes[key] = '';
    print('将停用管理写操作并清空运维授权列表，保留只读探测与业务派单。');
    confirmation = '关闭 ' + id;
  } else if (choice === '3') {
    print('更改地址前请先确认没有待补传结果。原队列不会发送到新地址。仅限同一调度器换入口。请向管理员独立核对新地址，迁移到其他调度器应重新登记。');
    const target = origin((await ask('新的 HTTPS 根地址（含非默认端口）：')).trim());
    const trust = await ask('1 公有证书   2 已核对指纹的 ops/root.crt 内部证书：');
    ensure(['1','2'].includes(trust), '请选择证书模式');
    const caFile = join(directory, 'root.crt');
    const internal = trust === '2';
    if (internal) ensure(lstatSync(caFile).isFile(), '请先核对本机 CA 文件');
    print(`原地址 ${existing.origin}\n新地址 ${target.origin}\n证书模式 ${internal ? '内部 CA' : '公有 CA'}`);
    ensure((await ask('请对照管理员提供的地址，再次输入主机名及非默认端口（不含协议）：')).trim() === target.host,
      '两次输入不一致，已取消');
    try { await verify(target, internal ? readFileSync(caFile) : undefined); }
    catch { throw new LocalError('证书或网络验证失败，已保留原入口，未发送令牌'); }
    changes.POOL_URL = target.origin;
    changes.WORKER_INTERNAL_CA = internal ? '1' : '0';
    print('TLS 验证通过。下次启动 Worker 将向新入口发送原节点凭据，请再核对地址。');
    confirmation = '切换 ' + id;
  } else if (choice === '4') {
    print('回车保留，输入 - 清空标签。新智能体的 ID 可在这里提前授权。');
    await edit('AGENTS', '授权智能体', label, 'main');
    await edit('TAGS', '能力标签', label);
    ensure(changes.AGENTS, '至少保留一个授权智能体');
    changes.SLOTS = (await ask(`并发上限 1 到 64 [${env.SLOTS ?? 2}]：`)).trim() || env.SLOTS || '2';
    ensure(/^[1-9]\d?$/.test(changes.SLOTS) && Number(changes.SLOTS) <= 64, '并发必须为 1 到 64 的整数');
    confirmation = '保存 ' + id;
  } else if (choice === '5') {
    ensure(env.WORKER_MANAGED==='1', '请先启用本机管理授权');
    print('status 只读，restart 重启，shutdown 关机，schedule 计划开机，autorestart 断电恢复。以英文逗号分隔，输入 - 清空所有电源权限。');
    print('写操作还需要本机管理员独立授权，请先阅读 docs/power.md。这里不会安装 sudo 规则或保存登录密码。');
    await edit('WORKER_POWER','本机电源权限',x=>['status','restart','shutdown','schedule','autorestart'].includes(x));
    confirmation='电源 '+id;
  } else if (choice === '6') {
    print('默认加密保存待确认结果，重启后自动补传，满 24 小时在下次访问时清理。请先升级调度器。');
    print('切换前请确认队列已排空。仅内存模式下重启会丢失新结果，也不会读取或清理原队列。');
    const mode = (await ask('1 本地加密补传   0 仅内存回传（当前 ' + (env.WORKER_OUTBOX ?? '1') + '）：')).trim();
    ensure(['0','1'].includes(mode), '请选择 1 或 0');
    changes.WORKER_OUTBOX = mode;
    confirmation='补传 '+id;
  } else return false;
  if ((await ask(`输入「${confirmation}」确认，其他内容取消：`)).trim() !== confirmation) return false;
  saveConfig(directory, id, current, changes);
  return true;
}

if (import.meta.main) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, historySize: 0 });
  try {
    console.log('请先暂停派单，排空并退出本机 Worker。工具只修改本机配置，不启动服务。');
    const changed = await configureWorker({
      directory: fileURLToPath(new URL('./', import.meta.url)),
      ask: prompt => rl.question(prompt), print: value => console.log(value),
    });
    console.log(changed ? '设置已保存。请启动本机 Worker，再到控制台核对状态。' : '已取消，无改动。');
  } catch (e) {
    console.error(e instanceof LocalError ? e.message : '未能更新配置，请检查节点 ID、文件类型、所有者和权限。');
    process.exitCode = 1;
  } finally { rl.close(); }
}
