// First-run assistant. The launcher consumes only the validated ID on stdout.
// CLI probes cannot read stdin. Enrollment owns the separate hidden code prompt.
import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { rootCertificates } from 'node:tls';
import { isatty } from 'node:tty';
import { parseEnv, stripVTControlCharacters } from 'node:util';
import { cliEnvironment } from '../lib/machine.mjs';
import { isReleaseVersion, maxInventoryAgents, maxWorkerLabels } from '../lib/protocol.mjs';
import { enroll, EnrollmentError } from './enroll.mjs';

const directory = import.meta.dirname;
const certificate = join(directory, 'root.crt');
const fields = ['format', 'id', 'url', 'agents', 'tags', 'slots', 'internal'];
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const label = x => typeof x === 'string' && idPattern.test(x) &&
  !['constructor','prototype'].includes(x.toLowerCase());
const validId = x => label(x) && x.toLowerCase() !== 'server';
const verify = (ok, message) => { if (!ok) throw new EnrollmentError(message); };
const note = text => process.stderr.write(text + '\n');

// Read exactly one line. In particular, a pipe may contain a later code, which
// must remain unread until all checks pass. Raw mode avoids macOS MAX_CANON
// truncating a long one-line configuration. Never echo an unvalidated paste.
async function line(prompt, limit = 49_152) {
  const tty = isatty(0) ? process.stdin : null;
  const original = tty?.isRaw;
  const buf = Buffer.alloc(limit + 1);
  let n = 0;
  try {
    tty?.setRawMode(true);
    process.stderr.write(prompt);
    for (;;) {
      let size;
      try { size = readSync(0, buf, n, 1); }
      catch (e) {
        if (e.code !== 'EAGAIN') throw e;
        await sleep(20);
        continue;
      }
      verify(size || n, '输入已结束，未提交接入码。');
      if (!size || buf[n] === 10 || (tty && buf[n] === 13)) break;
      verify(buf[n] !== 3 && buf[n] !== 4, '已取消接入。');
      if (tty && (buf[n] === 8 || buf[n] === 127)) n = Math.max(0, n - 1);
      else verify(++n <= limit, '输入过长，请让管理员缩短配置。');
    }
    if (tty) {
      // A pasted second line cannot serve as the local confirmation.
      try {
        verify(!readSync(0, Buffer.alloc(1), 0, 1), '请逐步输入，勿将配置、确认和接入码一起粘贴。');
      } catch (e) { if (e.code !== 'EAGAIN') throw e; }
    }
    return buf.subarray(0, n).toString('utf8').replace(/\r$/, '');
  } finally {
    if (tty) tty.setRawMode(original);
    process.stderr.write('\n');
  }
}

function origin(raw) {
  const error = '请提供 HTTPS 站点根地址，无账号、路径、查询和片段。仅本机回环可使用 HTTP。';
  verify(typeof raw === 'string' && raw.length <= 2048, error);
  const parts = raw.match(/^https?:\/\/(\[[a-f0-9:.]+\]|[a-z0-9][a-z0-9._-]*)(?::([0-9]{1,5}))?\/?$/i);
  const u = URL.parse(raw);
  verify(parts && u && (!parts[2] || Number(parts[2]) > 0) &&
    (parts[1].startsWith('[') || parts[1].toLowerCase() === u.hostname) &&
    (u.protocol === 'https:' || ['localhost','127.0.0.1','[::1]'].includes(u.hostname)), error);
  return u.origin;
}

function parse(text) {
  const invalid = '请粘贴完整单行接入配置，不能包含接入码、额外字段或重复字段。';
  let item;
  try { item = JSON.parse(text); } catch { throw new EnrollmentError(invalid); }
  // None of the accepted field values is an object. Count raw JSON member
  // names as well because JSON.parse silently drops earlier duplicate keys.
  const count = text.match(/"(?:[^"\\]|\\.)*"[ \t]*:/g)?.length;
  verify(item && count === fields.length && Object.keys(item).length === fields.length &&
    fields.every(key => Object.hasOwn(item, key)) && item.format === 'clawpool-worker-v1', invalid);
  return item;
}

function validate({ id, url, agents, tags, slots, internal }) {
  verify(validId(id), '无效或保留的节点 ID。');
  const endpoint = origin(url);
  const list = items => Array.isArray(items) && items.length <= maxWorkerLabels &&
    items.every(label) && new Set(items).size === items.length;
  verify(list(agents) && agents.length && list(tags), `请检查智能体和标签 ID，不能重复，最多各 ${maxWorkerLabels} 项，至少需要一个智能体。`);
  verify(Number.isInteger(slots) && slots >= 1 && slots <= 64, '并发数应为 1 到 64 的整数。');
  verify(typeof internal === 'boolean' && (!internal || endpoint.startsWith('https:')), '内部 CA 仅可用于 HTTPS，internal 应为布尔值。');
  return { id, origin: endpoint, agents, tags, slots, internal };
}

const exists = path => !!lstatSync(path, { throwIfNoEntry: false });
function localFile(path, secret) {
  const message = secret ? '请检查原节点配置的所有者和 600 权限，禁止使用链接或覆盖已有配置。' :
    '请核对内部公有根证书并放到 ops/root.crt，使用普通文件，禁止使用链接。';
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    verify(stat.isFile() && stat.size > 0 && stat.size <= 65_536 &&
      (secret ? stat.uid === process.getuid() && stat.nlink === 1 && !(stat.mode & 0o077) : !(stat.mode & 0o022)), message);
    return readFileSync(fd);
  } catch { throw new EnrollmentError(message); }
  finally { if (fd !== undefined) closeSync(fd); }
}

function internalCa() {
  const ca = localFile(certificate, false);
  const message = '请在 ops/root.crt 放置一份有效的 PEM 公有根证书，并与管理员核对有效期和指纹。';
  verify(/^-----BEGIN CERTIFICATE-----[\sA-Za-z0-9+/=]+-----END CERTIFICATE-----$/.test(ca.toString().trim()), message);
  let cert;
  try { cert = new X509Certificate(ca); } catch { throw new EnrollmentError(message); }
  verify(cert.ca && cert.validFromDate <= Date.now() && cert.validToDate > Date.now(), message);
  return { ca, fingerprint: cert.fingerprint256 };
}

async function manual(id) {
  const url = origin((await line('调度服务器根地址（包括 https:// 和端口）  ', 2048)).trim());
  const csv = (s, fallback) => s.trim() ? [...new Set(s.split(',').map(x => x.trim()))] : fallback;
  const agents = csv(await line('本机已配置的智能体 ID，逗号分隔（默认 main）  '), ['main']);
  const tags = csv(await line('本机标签，逗号分隔（可留空）  '), []);
  const value = (await line('并发上限（默认 2，桌面操作建议 1）  ', 8)).trim() || '2';
  verify(/^[1-9]\d?$/.test(value), '并发数应为 1 到 64 的整数。');
  let internal = false;
  if (url.startsWith('https:') && exists(certificate)) {
    const answer = (await line('使用 ops/root.crt 内部 CA 吗？公网证书填 n [y/N]  ', 8)).trim();
    verify(/^[yn]?$/i.test(answer), '证书选择无效，请根据管理员说明填 y 或 n。');
    internal = answer.toLowerCase() === 'y';
  }
  return { id, url, agents, tags, slots: Number(value), internal };
}

function launchInfo(id, internal) {
  // The double-click launcher must use the same CA decision as the assistant.
  // Plain CLI enrollment keeps stdout limited to the validated node ID.
  console.log(['--launch','--bundle'].includes(process.argv[2]) ? id + ':' + Number(internal) : id);
}

function existing(path, id) {
  const env = parseEnv(localFile(path, true).toString('utf8'));
  verify(env.WORKER_ID === id && /^[a-zA-Z0-9_-]{32,256}$/.test(env.WORKER_TOKEN ?? '') &&
    !env.ADMIN_TOKEN && !env.WORKER_TOKENS && !env.NODE_OPTIONS && !env.NODE_EXTRA_CA_CERTS &&
    env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' &&
    [undefined,'1','0'].includes(env.WORKER_INTERNAL_CA), '本机原配置与节点不匹配，请检查 ID 大小写，勿重复登记或覆盖。');
  origin(env.POOL_URL);
  const internal = env.WORKER_INTERNAL_CA === '1' || (env.WORKER_INTERNAL_CA === undefined && exists(certificate));
  if (internal) internalCa();
  note('使用已有配置 ops/' + id + '.env，不重复登记。');
  launchInfo(id, internal);
}


// Closed allow-list of read-only commands. Never invoke an agent with a
// message, pass terminal input through to OpenClaw or print raw CLI output.
function localCheck(agents) {
  function probe(args, message, json = false) {
    const result = spawnSync('openclaw', args, {
      env: { ...cliEnvironment(), OPENCLAW_CONFIG_READONLY: '1', NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 12_000, killSignal: 'SIGKILL',
      maxBuffer: 1024 * 1024, encoding: 'utf8',
    });
    verify(!result.error && result.status === 0, message);
    if (!json) return stripVTControlCharacters(result.stdout);
    let data;
    try { data = JSON.parse(result.stdout); } catch { throw new EnrollmentError(message); }
    verify(data && data.ok !== false && !data.error && !/^(?:error|failed|unhealthy)$/i.test(data.status), message);
    return data;
  }
  const version = probe(['--version'], '无法运行 openclaw --version，请检查 OpenClaw 安装和 PATH。')
    .match(/\b(20\d\d\.\d{1,2}\.\d{1,2}(?:-\d{1,4})?)\b/)?.[1];
  verify(version, '未识别 OpenClaw 版本，请检查 openclaw --version。');
  const help = probe(['agent','--help'], '无法读取 openclaw agent --help，请检查 OpenClaw 版本。');
  const missing = ['--message-file','--session-key','--timeout','--json']
    .filter(flag => !new RegExp('(?:^|[\\s,])' + flag + '(?=$|[\\s,=])').test(help));
  verify(!missing.length, '请升级 OpenClaw，agent --help 缺少 ' + missing.join('、'));
  const listMessage = '无法核对本机智能体，请检查 openclaw agents list --json，确保 ID 唯一且格式有效。';
  const result = probe(['agents','list','--json'], listMessage, true);
  const rows = Array.isArray(result) ? result : result.agents;
  verify(Array.isArray(rows), listMessage);
  verify(rows.length <= maxInventoryAgents,
    `本机发现 ${rows.length} 个智能体，超过清单上限 ${maxInventoryAgents}。请先调整 OpenClaw 清单，未提交接入码。`);
  verify(rows.every(x => label(x?.id)), listMessage);
  const found = new Set(rows.map(row => row.id));
  verify(found.size === rows.length, listMessage);
  const absent = agents.filter(id => !found.has(id));
  verify(!absent.length, '本机未发现 ' + absent.join('、') + '。请核对 openclaw agents list 的 ID 及大小写。');
  const healthMessage = 'Gateway 健康检查未通过，请在本机检查 openclaw health --json，确认 Gateway 已启动。';
  verify(probe(['health','--timeout','5000','--json'], healthMessage, true).ok === true, healthMessage);
  note(`本机检查通过，OpenClaw ${version}，已发现 ${rows.length} 个智能体，已核对 ${agents.length} 个智能体，Gateway 正常。`);
}

function hello(endpoint, ca) {
  const connect = endpoint.startsWith('https:') ? https : http;
  const failed = new EnrollmentError('无法连接调度器，请核对地址、网络、HTTPS 证书与本机时间。未提交接入码。');
  const mismatch = new EnrollmentError('未识别执行机入口，请检查反向代理和端口。旧控制端请先升级或按管理员指引使用 ops/enroll.mjs。');
  return new Promise((resolve, reject) => {
    // A hello carries no identity or credentials. Never follow redirects.
    const req = connect(endpoint + '/api/worker/hello', {
      method: 'POST', agent: false, ca, rejectUnauthorized: true,
      headers: { 'content-type':'application/json', 'content-length': 2 },
      signal: AbortSignal.timeout(10_000),
    }, res => {
      res.on('error', () => reject(failed));
      if (res.statusCode !== 200) {
        reject(mismatch);
        res.destroy();
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 4096) {
          reject(mismatch);
          res.destroy();
        } else chunks.push(chunk);
      });
      res.on('end', () => {
        let data;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* mismatch */ }
        if (data?.service !== 'ClawPool' || data.purpose !== 'worker' || !isReleaseVersion(data.version)) reject(mismatch);
        else resolve(data.version);
      });
    });
    req.on('error', () => reject(failed));
    req.end('{}');
  });
}

async function onboard() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  verify(major > 24 || (major === 24 && minor >= 2), '请先安装 Node.js 24.2 或更高版本。');
  const bundle = process.argv[2] === '--bundle';
  const check = process.argv[2] === '--check';
  verify(process.argv.length === 2 || (process.argv.length === 3 && (bundle || check || process.argv[2] === '--launch')),
    '请在提示时输入配置，勿把配置或接入码放在参数中。');
  const dir = lstatSync(directory);
  verify(dir.isDirectory() && dir.uid === process.getuid() && !(dir.mode & 0o022),
    '请确认 ops 目录归本人所有且不允许其他用户写入。');
  const input = bundle ? localFile(join(directory,'../接入配置.txt'),false).toString('utf8').trim() : (await line(check ? '粘贴单行接入配置（不含接入码）并回车  ' :
    '粘贴单行接入配置，或手填节点 ID（已登记可直接启动）。输入不回显，按回车核对  ')).trim();
  const json = bundle || check || input.startsWith('{');
  const item = json ? parse(input) : null;
  const id = json ? item.id : input;
  verify(validId(id), '节点 ID 或接入配置无效，请检查管理员分配的内容。');
  const path = join(directory, id + '.env');
  const unused = () => verify(!exists(path), '已存在本机配置，未覆盖。请核对后单独输入节点 ID 启动。');
  if (!json && exists(path)) return existing(path, id);
  unused();
  const options = validate(item ?? await manual(id));
  const { origin, agents, tags, slots, internal } = options;
  const { ca, fingerprint } = internal ? internalCa() : { ca: rootCertificates };
  note('请与管理员核对以下内容，确认本机已获授权');
  note('  节点 ' + id + '\n  调度器 ' + origin + '\n  智能体 ' + agents.join('、') +
    '\n  标签 ' + (tags.join('、') || '无') + '\n  并发上限 ' + slots);
  note(internal ? '  内部 CA ops/root.crt，SHA-256 指纹\n  ' + fingerprint :
    origin.startsWith('https:') ? '  使用公网可信证书，不使用 ops/root.crt' : '  本机回环 HTTP，不使用证书');
  const consent = await line('已核对地址、证书及授权，输入 yes 开始只读预检，其他输入取消  ', 16);
  verify(consent === 'yes', '已取消，未检查网络或提交接入码。');
  localCheck(agents);
  const version = await hello(origin, ca);
  unused();
  if (internal) verify(ca.equals(localFile(certificate, false)), '内部 CA 已变化，请重新核对指纹。');
  const ready = '预检通过，已确认 ClawPool 执行机入口 ' + version + '。';
  if (check) return console.log(ready + '未登记，未读取接入码。');
  note(ready);
  await enroll({ id, origin, internal, ca, agents: agents.join(','), tags: tags.join(','), slots });
  note('已登记 ' + id + '，凭据仅存于 ops/' + id + '.env。');
  if (internal) verify(ca.equals(localFile(certificate, false)), '内部 CA 已变化，请先核对指纹再输入节点 ID 启动。');
  launchInfo(id, internal);
}

onboard().catch(error => {
  note(error instanceof EnrollmentError ? error.message : '接入发生异常，请检查本机权限及管理端登记状态，勿重复兑换。');
  process.exitCode = 1;
});
