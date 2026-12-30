// First-run assistant. The launcher consumes only the validated ID on stdout.
// CLI probes cannot read stdin. Enrollment owns the separate hidden code prompt.
import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, readSync, statfsSync } from 'node:fs';
import {checkLocation,helloDetails,macLogin,preflight,startupRisk} from './worker-preflight.mjs';
import { join } from 'node:path';
import os from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { rootCertificates } from 'node:tls';
import { isatty } from 'node:tty';
import { parseEnv, stripVTControlCharacters } from 'node:util';
import { cliEnvironment, modelName } from '../lib/machine.mjs';
import { inspectStartup } from '../lib/startup.mjs';
import { agentDisplay, maxInventoryAgents, maxWorkerLabels } from '../lib/protocol.mjs';
import { enroll, EnrollmentError } from './enroll.mjs';

const directory = import.meta.dirname;
const certificate = join(directory, 'root.crt');
export const registrationFormat = 'clawpool-worker-v2';
const registrationFields = ['format', 'id', 'url', 'internal'];
const legacyFields = [...registrationFields, 'agents', 'tags', 'slots'];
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
      else verify(++n <= limit, '本步输入过长，未提交接入码。请按当前提示逐项输入，勿将配置、yes 和接入码一起粘贴。');
    }
    if (tty) {
      // A pasted second line cannot serve as the local confirmation.
      try {
        verify(!readSync(0, Buffer.alloc(1), 0, 1),
          '检测到残留输入，未提交接入码。请重新开始，每次只输入当前提示的一行，等待下一步提示后再继续。请勿把配置、yes 和接入码一起粘贴。');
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

export function parse(text) {
  const invalid = '请粘贴完整单行接入配置，不能包含接入码、额外字段或重复字段。';
  let item;
  try { item = JSON.parse(text); } catch { throw new EnrollmentError(invalid); }
  // None of the accepted field values is an object. Count raw JSON member
  // names as well because JSON.parse silently drops earlier duplicate keys.
  const count = text.match(/"(?:[^"\\]|\\.)*"[ \t]*:/g)?.length;
  const fields = item?.format === registrationFormat ? registrationFields :
    item?.format === 'clawpool-worker-v1' ? legacyFields : null;
  verify(fields && !/[\r\n]/.test(text) && count === fields.length && Object.keys(item).length === fields.length &&
    fields.every(key => Object.hasOwn(item, key)), invalid);
  checkEndpoint(item);
  return item;
}

function checkEndpoint({id,url,internal}) {
  verify(validId(id), '无效或保留的节点 ID。');
  const endpoint = origin(url);
  verify(typeof internal === 'boolean' && (!internal || endpoint.startsWith('https:')), '内部 CA 仅可用于 HTTPS，internal 应为布尔值。');
  return endpoint;
}

export function validate({ id, url, agents, tags, slots, internal }) {
  const endpoint = checkEndpoint({id,url,internal});
  const list = items => Array.isArray(items) && items.length <= maxWorkerLabels &&
    items.every(label) && new Set(items).size === items.length;
  verify(list(agents) && agents.length && list(tags), `请检查智能体和标签 ID，不能重复，最多各 ${maxWorkerLabels} 项，至少需要一个智能体。`);
  verify(Number.isInteger(slots) && slots >= 1 && slots <= 64, '并发数应为 1 到 64 的整数。');
  return { id, origin: endpoint, agents, tags, slots, internal };
}

const exists = path => !!lstatSync(path, { throwIfNoEntry: false });
export function localFile(path, secret) {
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

export function internalCa(ca = localFile(certificate, false)) {
  const message = '请在 ops/root.crt 放置一份有效的 PEM 公有根证书，并与管理员核对有效期和指纹。';
  verify(/^-----BEGIN CERTIFICATE-----[\sA-Za-z0-9+/=]+-----END CERTIFICATE-----$/.test(ca.toString().trim()), message);
  let cert;
  try { cert = new X509Certificate(ca); } catch { throw new EnrollmentError(message); }
  verify(cert.ca && cert.validFromDate <= Date.now() && cert.validToDate > Date.now(), message);
  return { ca, fingerprint: cert.fingerprint256 };
}

async function manual(id) {
  const url = origin((await line('调度服务器根地址（包括 https:// 和端口）  ', 2048)).trim());
  // Preserve the established non-interactive prompt sequence. Never probe a
  // CLI on a user's behalf until the user has opted into local discovery.
  let defaults = ['main'], slots = 2;
  if (isatty(0)) {
    const system = hardware();
    note(summary(system));
    const answer = await line('输入 yes 只读检测本机的 OpenClaw、智能体和网关，直接回车手填  ', 16);
    verify(['yes',''].includes(answer), '已取消本机检测。');
    if (answer === 'yes') {
      const result = inspectOpenClaw();
      note(describeCli(result));
      defaults = result.suggestedAgent ? [result.suggestedAgent] : [];
      slots = system.suggestedSlots;
    }
  }
  const scope = await editScope(defaults,slots);
  let internal = false;
  if (url.startsWith('https:') && exists(certificate)) {
    const answer = (await line('使用 ops/root.crt 内部 CA 吗？公网证书填 n [y/N]  ', 8)).trim();
    verify(/^[yn]?$/i.test(answer), '证书选择无效，请根据管理员说明填 y 或 n。');
    internal = answer.toLowerCase() === 'y';
  }
  return { id, url, ...scope, internal };
}

async function editScope(defaults, slots, oldTags=[]) {
  const csv = (s, fallback) => s.trim() ? [...new Set(s.split(',').map(x => x.trim()))] : fallback;
  const hint = defaults.length ? '回车使用 ' + preview(defaults) : '请指定批准接单的成员';
  const agents = csv(await line('授权接单的智能体 ID，逗号分隔（' + hint + '）  '), defaults);
  verify(agents.length > 0, '请明确指定至少一个智能体。');
  const labels = await line(oldTags.length?'本机标签，逗号分隔（回车保留，- 清空）  ':'本机标签，逗号分隔（可留空）  ');
  const tags = labels.trim()==='-' ? [] : csv(labels,oldTags);
  const value = (await line('本机默认并发（回车使用 ' + slots + '，共享桌面建议 1）  ', 8)).trim() || String(slots);
  verify(/^[1-9]\d?$/.test(value), '并发数应为 1 到 64 的整数。');
  return {agents,tags,slots:Number(value)};
}

function launchInfo(id, internal) {
  if (['--launch','--bundle'].includes(process.argv[2])) guardLaunch();
  // The double-click launcher must use the same CA decision as the assistant.
  // Plain CLI enrollment keeps stdout limited to the validated node ID.
  console.log(['--launch','--bundle'].includes(process.argv[2]) ? id + ':' + Number(internal) : id);
}

export function savedSettings(path, id) {
  verify(validId(id), '请核对登记的节点 ID。');
  const env = parseEnv(localFile(path, true).toString('utf8'));
  verify(env.WORKER_ID === id && /^[a-zA-Z0-9_-]{32,256}$/.test(env.WORKER_TOKEN ?? '') &&
    !env.ADMIN_TOKEN && !env.WORKER_TOKENS && !env.NODE_OPTIONS && !env.NODE_EXTRA_CA_CERTS &&
    env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' &&
    [undefined,'1','0'].includes(env.WORKER_INTERNAL_CA), '本机原配置与节点不匹配，请检查 ID 大小写，勿重复登记或覆盖。');
  verify([undefined,'0','1'].includes(env.WORKER_OUTBOX), '本机结果回传配置无效，请先核对 WORKER_OUTBOX。');
  const internal = env.WORKER_INTERNAL_CA === '1' || (env.WORKER_INTERNAL_CA === undefined && exists(certificate));
  const csv = raw => [...new Set(raw.split(',').map(x=>x.trim()).filter(Boolean))];
  validate({id,url:env.POOL_URL,agents:csv(env.AGENTS ?? 'main'),tags:csv(env.TAGS ?? ''),slots:Number(env.SLOTS ?? 2),internal});
  if (internal) internalCa();
  return { internal, endpoint:origin(env.POOL_URL) };
}

function existing(path, id) {
  const { internal } = savedSettings(path, id);
  note('使用已有配置 ops/' + id + '.env，不重复登记。');
  launchInfo(id, internal);
}


// Closed allow-list of read-only commands. Never invoke an agent with a
// message, pass terminal input through to OpenClaw or print raw CLI output.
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

function versionCheck() {
  const version = probe(['--version'], '无法运行 openclaw --version，请检查 OpenClaw 安装和 PATH。')
    .match(/\b(20\d\d\.\d{1,2}\.\d{1,2}(?:-\d{1,4})?)\b/)?.[1];
  verify(version, '未识别 OpenClaw 版本，请检查 openclaw --version。');
  return version;
}

function flagsCheck() {
  const help = probe(['agent','--help'], '无法读取 openclaw agent --help，请检查 OpenClaw 版本。');
  const missing = ['--message-file','--session-key','--timeout','--json']
    .filter(flag => !new RegExp('(?:^|[\\s,])' + flag + '(?=$|[\\s,=])').test(help));
  verify(!missing.length, '请升级 OpenClaw，agent --help 缺少 ' + missing.join('、'));
  return true;
}

function inventoryCheck() {
  const listMessage = '无法核对本机智能体，请检查 openclaw agents list --json，确保 ID 唯一且格式有效。';
  const result = probe(['agents','list','--json'], listMessage, true);
  const rows = Array.isArray(result) ? result : result.agents;
  verify(Array.isArray(rows), listMessage);
  verify(rows.length <= maxInventoryAgents,
    `本机发现 ${rows.length} 个智能体，超过清单上限 ${maxInventoryAgents}。请先调整 OpenClaw 清单，未提交接入码。`);
  verify(rows.every(x => label(x?.id)), listMessage);
  const found = new Set(rows.map(row => row.id));
  verify(found.size === rows.length, listMessage);
  return rows.map(a => ({ id:a.id, ...agentDisplay(a), ...(modelName(a.model)?{model:modelName(a.model)}:{}), isDefault: a.isDefault === true }));
}

function gatewayCheck() {
  const healthMessage = 'Gateway 健康检查未通过，请在本机检查 openclaw health --json，确认 Gateway 已启动。';
  verify(probe(['health','--timeout','5000','--json'], healthMessage, true).ok === true, healthMessage);
  return true;
}

function localCheck(agents) {
  const version = versionCheck();
  flagsCheck();
  const rows = inventoryCheck();
  const found = new Set(rows.map(row => row.id));
  const absent = agents.filter(id => !found.has(id));
  verify(!absent.length, '本机未发现 ' + absent.join('、') + '。请核对 openclaw agents list 的 ID 及大小写。');
  gatewayCheck();
  note(`本机检查通过，OpenClaw ${version}，已发现 ${rows.length} 个智能体，已核对 ${agents.length} 个智能体，Gateway 正常。`);
}

// Keep discovery local. Ignore links, shared files and non-worker settings.
// Revalidate the chosen file at launch even if a matching profile was just found.
export function savedIds() {
  const ids = [];
  for (const file of readdirSync(directory, { withFileTypes:true })) {
    if (!file.isFile() || !file.name.endsWith('.env')) continue;
    const id = file.name.slice(0,-4);
    if (!validId(id)) continue;
    try {
      savedSettings(join(directory, file.name),id);
      ids.push(id);
    } catch { /* Never disclose names of unrelated or unreadable configurations. */ }
  }
  return ids.sort();
}

const preview = ids => ids.slice(0,16).join('、') + (ids.length > 16 ? ' 等 ' + ids.length + ' 项' : '');
// A service can remain loaded even after the plist was moved. The launch
// guard checks the actual job; its environment and arguments never leave launchctl.
export function guardLaunch({platform=process.platform,home=os.homedir(),run=spawnSync} = {}) {
  if (platform !== 'darwin' || home !== os.userInfo().homedir) return;
  const job = 'gui/' + process.getuid() + '/local.clawpool.worker';
  const result = run('/bin/launchctl',['print',job],{
    env:{HOME:home,LC_ALL:'C'}, stdio:'ignore', timeout:2500,
  });
  verify(result.status !== 0,
    '本账号已加载 ClawPool Worker 登录服务，请运行「管理自启.command」或查看控制台心跳。未重复启动。');
  verify(!result.error && [113,3].includes(result.status),
    '暂时无法核对本机 Worker 登录服务，请先检查 launchctl 状态再启动。');
}

const gib = 1024 ** 3;
// Initial guidance only. Workflow policy and measured load still take precedence.
export function suggestedSlots(cores,ramGB,diskFreeGB) {
  if (cores < 4 || ramGB < 16 || (diskFreeGB !== null && diskFreeGB < 8)) return 1;
  return cores >= 8 && ramGB >= 32 ? 4 : 2;
}

function hardware() {
  const cpus = os.cpus(), cores = cpus.length, ramGB = Math.round(os.totalmem() / gib);
  const clean = value => value.replace(/[\p{Cc}\p{Cf}]/gu,'').slice(0,120);
  let diskFreeGB = null;
  try {
    const disk = statfsSync(directory);
    diskFreeGB = Math.floor(disk.bavail * disk.bsize / gib);
  } catch { /* A read-only volume may not report its capacity. */ }
  return { hostname:clean(os.hostname()), platform:os.platform(), arch:os.arch(), chip:clean(cpus[0]?.model || os.arch()),
    cores, ramGB, freeRamGB:Math.round(os.freemem()/gib*10)/10, diskFreeGB, suggestedSlots:suggestedSlots(cores,ramGB,diskFreeGB) };
}

function summary(h) {
  return h.hostname + ' · ' + h.chip + ' · ' + h.cores + ' 核 · 内存 ' + h.ramGB + ' GiB · 磁盘可用 ' +
    (h.diskFreeGB === null ? '未知' : h.diskFreeGB + ' GiB') + '\n轻量任务建议从 ' + h.suggestedSlots +
    ' 并发起测。仅供参考，不会改动已有授权。';
}

function localDefault(rows) {
  const defaults = rows.filter(row=>row.isDefault);
  if (defaults.length) return defaults.length === 1 ? defaults[0].id : null;
  if (rows.some(row=>row.id==='main')) return 'main';
  return rows.length === 1 ? rows[0].id : null;
}

function inspectOpenClaw() {
  const issues = [];
  function checkLocal(fn) {
    try { return fn(); }
    catch (err) {
      issues.push(err instanceof EnrollmentError ? err.message : '本机检测异常。');
      return null;
    }
  }
  const version = checkLocal(versionCheck);
  const compatible = checkLocal(flagsCheck) === true;
  const rows = checkLocal(inventoryCheck);
  const agents = rows?.map(row => row.id) ?? [];
  if (rows && !rows.length) issues.push('未发现可用智能体，请先配置 OpenClaw。');
  const suggestedAgent = localDefault(rows ?? []);
  const gateway = checkLocal(gatewayCheck) === true;
  return { version, compatible, agents, inventory:rows||[], suggestedAgent, gateway, issues };
}

function describeCli(cli) {
  return ['OpenClaw ' + (cli.version || '版本未知') + ' · Gateway ' + (cli.gateway ? '正常' : '未通过检测'),
    '发现 ' + cli.agents.length + ' 个智能体' + (cli.agents.length ? ' · ' + preview(cli.inventory.map(a=>a.name?a.name+'（'+a.id+'）':a.id)) : ''),
    ...cli.issues].join('\n');
}

async function detectLocal(json) {
  const system = hardware(), openclaw = inspectOpenClaw(), profiles = savedIds();
  const startup = await inspectStartup({id:profiles.length === 1 ? profiles[0] : undefined});
  const result = {format:'clawpool-worker-detection-v1',system,openclaw,profiles,startup,
    startupRisk:startupRisk(),localReady:!openclaw.issues.length};
  const status = {ready:'已启用且运行中',missing:'未发现',disabled:'未启用自动恢复',stopped:'未运行',
    mismatch:'请核对配置',unknown:'无法核对',running:'运行中',installed:'已安装，当前未运行'};
  if (json) console.log(JSON.stringify(result));
  else console.log([summary(system),describeCli(openclaw),'已有执行机配置 · ' + (profiles.length ? preview(profiles) : '未发现'),
    'Worker 登录服务 · ' + status[startup.worker] + '，Gateway 登录服务 · ' + status[startup.gateway],
    'RustDesk · ' + status[startup.remote] + '，远控权限需另行核对',
    ...(result.startupRisk?[result.startupRisk]:[]),'仅检查本机。未联系调度器、登记或授权。'].join('\n'));
  if (!result.localReady) process.exitCode = 1;
}

export {connectionIssue} from '../lib/worker-network.mjs';
export async function hello(endpoint,ca){return (await helloDetails(endpoint,ca)).version}

// A v2 invitation describes the endpoint only. Recheck the selected members
// with the full local preflight after the operator has reviewed this preview.
async function reviewRegistration(input) {
  const simple = input.format === registrationFormat;
  const endpoint = checkEndpoint(input);
  const { ca, fingerprint } = input.internal ? internalCa() : { ca:rootCertificates };
  note('请与管理员核对以下内容，确认本机已获授权');
  note('  节点 ' + input.id + '\n  调度器 ' + endpoint);
  note(input.internal ? '  内部 CA ops/root.crt，SHA-256 指纹\n  ' + fingerprint :
    endpoint.startsWith('https:') ? '  使用公网可信证书，不使用 ops/root.crt' : '  本机回环 HTTP，不使用证书');
  let scope, inventory;
  if (simple) {
    note('本配置仅用于登记。正在只读检测本机智能体，尚未联系调度端。');
    const system = hardware();
    inventory = inventoryCheck();
    verify(inventory.length, '未发现可用智能体，请先配置 OpenClaw。');
    note(summary(system));
    note('本机智能体 · ' + preview(inventory.map(a=>a.name?a.name+'（'+a.id+'）':a.id)));
    note('登记后还需在调度端勾选智能体并开启接单。超出本机名单或并发上限的申请，需在本机确认。');
    const suggested = localDefault(inventory);
    if (!suggested) note('未识别出唯一默认智能体，请从本机清单中明确选择。');
    scope = suggested ? {agents:[suggested],tags:[],slots:system.suggestedSlots} : await editScope([],system.suggestedSlots);
  }
  for (;;) {
    const options = validate({...input,...scope});
    const {agents,tags,slots} = options;
    if (simple) verify(agents.every(id=>inventory.some(a=>a.id===id)), '所选智能体未在本机发现，请核对 ID 及大小写。');
    note('  智能体 ' + agents.join('、') + '\n  标签 ' + (tags.join('、') || '无') + '\n  并发上限 ' + slots);
    note('首次登记后，macOS 授权定位时默认每 1 小时更新参考地址。坐标保留三位小数并发送给 Apple 地图，地址对调度端管理员可见。仅手动查址可输入 yes-manual。');
    const consent = await line((simple ? '输入 edit 修改本机名单、标签或并发。' : '') +
      '核对地址、证书及授权后，单独输入 yes 或 yes-manual 并回车开始只读预检。请勿在此输入接入码，其他输入取消  ', 16);
    if (simple && consent === 'edit') {
      scope = await editScope(agents,slots,tags);
      continue;
    }
    verify(consent === 'yes'||consent==='yes-manual', '已取消，未检查网络或提交接入码。');
    return {...options,ca,addressHours:consent==='yes-manual'?0:1};
  }
}

async function onboard() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  verify(major > 24 || (major === 24 && minor >= 2), '请先安装 Node.js 24.2 或更高版本。');
  const bundle = process.argv[2] === '--bundle';
  const check = process.argv[2] === '--check';
  const detect = process.argv[2] === '--detect' && (process.argv.length === 3 || (process.argv.length === 4 && process.argv[3] === '--json'));
  verify(detect || process.argv.length === 2 || (process.argv.length === 3 && (bundle || check || process.argv[2] === '--launch')),
    '请在提示时输入配置，勿把配置或接入码放在参数中。');
  const dir = lstatSync(directory);
  verify(dir.isDirectory() && dir.uid === process.getuid() && !(dir.mode & 0o022),
    '请确认 ops 目录归本人所有且不允许其他用户写入。');
  if (detect) return detectLocal(process.argv[3] === '--json');
  if (bundle || process.argv[2] === '--launch') guardLaunch();
  const profiles = bundle || check ? [] : savedIds();
  let input;
  if (bundle) {
    input = localFile(join(directory,'../接入配置.txt'),false).toString('utf8').trim();
    note('已从安装包读取「接入配置.txt」，无需手动粘贴配置。');
  } else if (profiles.length === 1) {
    input = (await line('检测到已有执行机 ' + profiles[0] + '。按回车核对并确认复用，或输入节点 ID。输入不回显  ')).trim();
  } else if (profiles.length > 1) {
    input = (await line('检测到多个执行机配置，请输入要启动的节点 ID。可用 ID 为 ' + preview(profiles) + '  ')).trim();
  } else {
    input = (await line(check ? '请只粘贴单行接入配置（不含接入码）并回车  ' :
      '请只粘贴单行接入配置，或手填节点 ID。输入不回显，按回车核对  ')).trim();
  }
  if (!input && profiles.length === 1) {
    verify(await line('输入 yes 使用 ' + profiles[0] + ' 的已有配置，其他输入取消  ', 16) === 'yes', '已取消启动。');
    input = profiles[0];
  }
  verify(input || profiles.length <= 1, '存在多个配置，必须输入具体的节点 ID。');
  const json = bundle || check || input.startsWith('{');
  const item = json ? parse(input) : null;
  const id = json ? item.id : input;
  verify(validId(id), '节点 ID 或接入配置无效，请检查管理员分配的内容。');
  const path = join(directory, id + '.env');
  const unused = () => verify(!exists(path), '已存在本机配置，未覆盖。请核对后单独输入节点 ID 启动。');
  if (!json && exists(path)) return existing(path, id);
  unused();
  if(macLogin())checkLocation();
  const { origin, agents, tags, slots, internal, ca, addressHours } = await reviewRegistration(item ?? await manual(id));
  localCheck(agents);
  if(macLogin())note('将用 Node 在前台和临时登录服务分别握手。若 macOS 请求本地网络权限，请核对并允许本机 Node。');
  const {version,certificateExpiresAt,background}=await preflight(origin,ca);
  note(background?'Node 前台、临时登录服务均已握手。':'已检查前台 Node，未验证 macOS 登录服务。');
  if(certificateExpiresAt)note('调度端服务证书到期时间（UTC） '+certificateExpiresAt);
  unused();
  if (internal) verify(ca.equals(localFile(certificate, false)), '内部 CA 已变化，请重新核对指纹。');
  const ready = '预检通过，已确认 ClawPool 执行机入口 ' + version + '。';
  if (check) return console.log(ready + '未登记，未读取接入码。');
  note(ready);
  if (bundle || process.argv[2] === '--launch') guardLaunch();
  const warning=await enroll({ id, origin, internal, ca, agents: agents.join(','), tags: tags.join(','), slots, addressHours });
  note('已登记 ' + id + '，凭据仅存于 ops/' + id + '.env。'+warning);
  if(item?.format === registrationFormat)note('请在 Worker 上线后，到调度端的设备详情勾选智能体并开启接单。');
  if (internal) verify(ca.equals(localFile(certificate, false)), '内部 CA 已变化，请先核对指纹再输入节点 ID 启动。');
  launchInfo(id, internal);
}

if (import.meta.main) onboard().catch(error => {
  note(error instanceof EnrollmentError ? error.message : '接入发生异常，请检查本机权限及管理端登记状态，勿重复兑换。');
  process.exitCode = 1;
});
