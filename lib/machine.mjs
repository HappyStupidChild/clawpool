// OpenClaw inventory and the local management boundary. Never expose raw CLI
// output, file paths or command-line arguments to the control plane.
import { execFile } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import {managementIssue,newAgentId} from './managed-operations.mjs';
import { inspectStartup, startupSummary, inspectSoftware, packageVersion } from './startup.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, renameSync, readdirSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { openClawRelease as versionId, newerOpenClaw, upgradeList, agentDisplay, agentInventoryLimit, maxInventoryAgents, maxWorkerLabels, validSkillName as skillName } from './protocol.mjs';

const exec = promisify(execFile);
const hash = x => createHash('sha256').update(x).digest('hex');
const root = fileURLToPath(new URL('../', import.meta.url));
const safeId = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(s) &&
  !['prototype', 'constructor', '__proto__'].includes(s.toLowerCase());
const modelId = s => typeof s === 'string' && !s.includes('..') && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}\/[a-zA-Z0-9][a-zA-Z0-9_.:/@+-]{0,126}$/.test(s);
const backupId = s => typeof s === 'string' && /^cfg-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const text = x => typeof x === 'string' ? x.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120) : '';
export const modelName = x => modelId(x) ? x : modelId(x?.primary) ? x.primary : '';
const csv = s => new Set((s ?? '').split(',').map(x => x.trim()).filter(Boolean));
const kib = 1024;
const gib = 1024 ** 3;
const explicitFailure = result => result?.ok === false || !!result?.error ||
  (typeof result?.status === 'string' && /^(?:error|failed|unhealthy)$/i.test(result.status));
const scopeValid = (time, now) => time <= now && now - time <= 180_000;

// The CLI loads the OpenClaw runtime on every invocation. Limit competing
// launches, including optional status and JSON5 config reads. The queue belongs
// to one discovery only; it never changes the timeout of a management write.
const discovery = new AsyncLocalStorage();
function discoveryQueue() {
  const deadline = performance.now() + 60_000;
  const waiting = [];
  let active = 0;
  return async (run, timeout = 25_000, expires = deadline) => {
    if (active < 2) active++;
    else await new Promise(resolve => waiting.push(resolve));
    try {
      const ms = Math.min(timeout, Math.floor(Math.min(deadline, expires) - performance.now()));
      if (ms < 250) throw Object.assign(Error('discovery deadline'), {code:'ETIMEDOUT'});
      return await run(ms);
    } finally {
      if (waiting.length) waiting.shift()();
      else active--;
    }
  };
}

// Never include stderr, argument values, paths or arbitrary CLI strings.
function probeFailure(err) {
  if (err?.code === 'ETIMEDOUT' || (err?.killed && err.signal === 'SIGKILL')) return '探测超时';
  if (err?.code === 'ENOENT') return '找不到 OpenClaw，请检查启动服务的 PATH';
  if (['EPERM','EACCES'].includes(err?.code)) return '执行权限不足';
  if (['EMFILE','ENFILE','EAGAIN','ENOMEM'].includes(err?.code)) return '系统资源不足';
  if (err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return '输出超过读取上限';
  if (err instanceof SyntaxError) return '返回格式异常';
}

export function cliEnvironment(env = process.env) {
  const allow = ['PATH','HOME','USER','LOGNAME','SHELL','TMPDIR','LANG','LC_ALL','TZ',
    'OPENCLAW_STATE_DIR','OPENCLAW_CONFIG_PATH','OPENCLAW_PROFILE','OPENCLAW_CONFIG_READONLY','OPENCLAW_NIX_MODE'];
  return Object.fromEntries(allow.filter(k => env[k]).map(k => [k, env[k]]));
}

class Refused extends Error {}
class UnconfirmedUpgrade extends Refused {}

// update status also includes paths, source configuration, logs and recovery
// details. Only publish the releases actually observed and an optional summary
// of a completed transition. An update's target is never evidence of success.
function checkRelease(state, inventory, checkedAt) {
  const release = state?.releaseStatus;
  const cliVersion = release?.cli?.version, gatewayVersion = release?.gateway?.version;
  if (!versionId(cliVersion) || !versionId(gatewayVersion) || typeof release.split !== 'boolean' ||
      release.gatewayScope === 'remote' || (release.gateway.kind && release.gateway.kind !== 'responding')) return;
  const selected = release.selectedRelease;
  const split = release.split || cliVersion !== gatewayVersion || cliVersion !== inventory.version ||
    (selected?.version != null && selected.version !== cliVersion) ||
    !!(selected?.build && release.gateway.buildId && selected.build !== release.gateway.buildId);
  const pending = !!(state.activeRun || state.runStatusPending || state.runStatusError || state.staleRun ||
    state.abandonedRun || state.packageActivation || state.packageActivationError || explicitFailure(state) ||
    (release.trial && !['committed','rolled-back'].includes(release.trial.phase)));
  const result = {cliVersion, gatewayVersion, split, pending, healthy:inventory.gateway === true, checkedAt};
  const latest = state.update?.registry?.latestVersion;
  if (versionId(latest)) result.latestVersion = latest;
  const run = state.lastRun;
  if (!split && !pending && result.healthy && run?.status === 'succeeded' && run.phase === 'finished') {
    const {createdAtMs, finishedAtMs} = run;
    const before = run.before?.version, after = run.after?.version;
    if (newerOpenClaw(before, after) && after === cliVersion && run.target?.version === after &&
        Number.isSafeInteger(createdAtMs) && createdAtMs > 0 && Number.isSafeInteger(finishedAtMs) &&
        createdAtMs <= finishedAtMs && finishedAtMs <= checkedAt)
      result.lastRun = {before, after, createdAtMs, finishedAtMs};
  }
  return result;
}

function check(ok, reason) {
  if (!ok) throw new Refused(reason);
}

async function hardware() {
  let uuid;
  if (process.platform === 'darwin') {
    const { stdout } = await exec('/usr/sbin/ioreg', ['-rd1','-c','IOPlatformExpertDevice'], {
      timeout: 4000, env: { LC_ALL: 'C' },
    });
    uuid = stdout.match(/"IOPlatformUUID"\s*=\s*"([a-f\d-]+)"/i)?.[1];
  } else if (process.platform === 'linux') {
    uuid = readFileSync('/etc/machine-id', 'utf8').trim();
  }
  check(uuid && /^[0-9a-f]{32}$/i.test(uuid.replaceAll('-', '')), '无法获取稳定的设备标识');
  const cpus = os.cpus();
  return {
    fingerprint: hash('clawpool:device:v1:' + uuid.toLowerCase()),
    hostname: text(os.hostname()), chip: text(cpus[0]?.model || os.arch()),
    cores: cpus.length, ramGB: Math.round(os.totalmem() / gib),
    os: text(os.version() + ' ' + os.arch()),
  };
}

function privateDir(parent, name) {
  const path = join(parent, name);
  if (!existsSync(path)) mkdirSync(path, { mode: 0o700 });
  const stat = lstatSync(path);
  check(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077), '本地备份目录需归当前用户所有，权限 700');
  return path;
}
function readLocal(path, isBackup = false) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    check(stat.isFile() && stat.uid === process.getuid() && stat.nlink === 1 &&
      stat.size > 0 && stat.size <= (isBackup ? 6 : 4) * kib ** 2 && !(stat.mode & (isBackup ? 0o077 : 0o022)),
    '仅支持本机本人持有的常规配置文件，请检查路径、权限与大小');
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

function writePrivate(path, data) {
  const fd = openSync(path, 'wx', 0o600);
  try { writeFileSync(fd, data); fsyncSync(fd); }
  finally { closeSync(fd); }
}

// Local-only dependencies are injectable for isolated tests. No remote field
// can supply an executable, a filesystem path, an environment or a shell.
export function createMachine({
  id, agents, mock = false, env = process.env, directory = root, inspectConfiguration = false, delegateDispatch = false, executable = 'openclaw',
  identify = hardware, runFile = exec, clock = Date.now, storage = statfsSync,
  startup = identify === hardware ? inspectStartup : null,
  waitForUpgrade = ms => new Promise(resolve => setTimeout(resolve, ms)),
}) {
  const local = cliEnvironment(env);
  let probeMs=45_000;
  const managed = mock || env.WORKER_MANAGED === '1';
  const models = csv(env.WORKER_MODELS);
  const removable = csv(env.WORKER_REMOVABLE);
  // An enrolled Worker must never fall back to a withdrawn startup grant.
  const liveGrants=delegateDispatch&&!mock&&managed;
  const pinned=state=>upgradeList([...csv((liveGrants?state?.current.env:env)?.WORKER_UPGRADES)]);
  const skills = csv(env.WORKER_SKILLS);
  // Following discovery never grants model, skill or lifecycle management.
  // Only IDs explicitly authorized on this Mac participate in those operations.
  const localAgents = new Set(agents);
  let currentRemote, management, describeManagement, policy, stable, stableCheckDue=0;
  async function readManagement(){
    if(!delegateDispatch||mock||!managed)return;
    try{
      if(!management){
        const api=await import('./worker-management.mjs');
        management=api.workerManagement(directory,id,env);
        describeManagement=api.describeManagement;
      }
      if(!currentRemote){
        try{currentRemote=(await import('./remote-local.mjs')).currentRemote;}
        catch{/* Older packages can still manage existing delegated features. */}
      }
      const next=management.read();
      if(next.grants.skills!==policy?.grants.skills)scopes.clear();
      policy=next;
    }catch{
      if(policy)scopes.clear();
      policy=undefined;
    }
  }
  function verifyManagement(initial){
    try{management.verify(initial);}
    catch{throw new Refused('登记、配置或托管范围已变化，请刷新清单并重新核对');}
  }
  function extendLocal(initial,args,created){
    let next;
    try{next=management.extend(initial,args,created);}
    catch{throw new Refused(created?'智能体已创建，追加授权未确认。请重新探测并核对接单范围，勿重复创建':
      '接单授权写入未确认，请重新核对登记、托管范围及本机配置');}
    setDispatch(next.agents,next.followAgents);
    scopes.clear();
  }
  let followAgents=false, dispatchChanged=false;
  const follows=items=>followAgents&&verifiedList&&items.length<=maxWorkerLabels;
  let base, snapshot, roster = [], protectedAgents = new Set(), refreshing;
  const scopes = new Map();
  const lastLaunch = new Map();
  let probeSerial = 0;
  let workspaceInventory=[];
  let verifiedList = false, gatewayResponded = false, gatewayProbeIssue;
  // Keep timestamps local, keyed to the exact arrays in the published inventory.
  // A background sweep can update the cache before replacing that inventory.
  const observed = new WeakMap();
  const simulatedSkills = () => [{ name: 'demo', enabled: true, eligible: true, editable: true }];
  const simulated = {
    version: '2026.12.14', model: 'mock/demo', gateway: true,
    agents: agents.map((id, i) => ({ id, model: 'mock/demo', isDefault: i === 0, skills: simulatedSkills() })), skills: [{ name: 'demo', enabled: true, eligible: true }],
    backups: [],
  };
  const simulatedBackups = new Map();

  let editor, profileStatus;
  const invoke = async (args, timeout = 15000, config, input) => {
    const child = runFile(executable, args, {
      timeout, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 ** 2, shell: false,
      env: config ? { ...local, OPENCLAW_CONFIG_PATH: config } : local,
    });
    child.child?.stdin?.on('error',()=>{});
    child.child?.stdin?.end(input);
    return (await child).stdout.trim();
  };
  const cli = (args, timeout, config, input) => {
    const queue = discovery.getStore();
    if (!queue) return invoke(args, timeout, config, input);
    // The rotating agent probes have a shared deadline including queue time.
    const expires = args[0] === 'skills' && args[2] === '--agent' ? performance.now() + timeout : undefined;
    return queue(ms => invoke(args, ms, config, input), timeout, expires);
  };
  const json = async (...args) => JSON.parse(await cli([...args, '--json']));
  const optional = promise => promise.catch(() => undefined);
  // OpenClaw's status command may use its full 30 second inspection budget.
  const updateStatus = async () => JSON.parse(await cli(['update','status','--json'],35_000));

  function vault(create = false) {
    if (!create) return join(directory, '.local', 'config-backups', id);
    return privateDir(privateDir(privateDir(directory, '.local'), 'config-backups'), id);
  }

  function backups() {
    if (!existsSync(vault())) return [];
    const dir = vault(true);
    return readdirSync(dir).filter(backupId).map(name => ({ name, stat: lstatSync(join(dir, name)) }))
      .filter(x => x.stat.isFile()).sort((a,b) => b.stat.mtimeMs - a.stat.mtimeMs)
      .slice(0, 50).map(x => x.name);
  }

  async function configFile() {
    const { path } = await json('config', 'file');
    check(typeof path === 'string' && isAbsolute(path) && /\.json5?$/i.test(path), '无法确认本地 OpenClaw 配置路径');
    return { path, bytes: readLocal(path) };
  }

  function save({ path, bytes }) {
    const name = 'cfg-' + randomUUID();
    writePrivate(join(vault(true), name), JSON.stringify({
      pathHash: hash(resolve(path)), digest: hash(bytes), body: bytes.toString('base64'),
    }));
    return name;
  }

  async function restore(current, name, checkCurrent) {
    const item = JSON.parse(readLocal(join(vault(true), name), true));
    const bytes = Buffer.from(item.body, 'base64');
    check(item.pathHash === hash(resolve(current.path)) && item.digest === hash(bytes) &&
      bytes.length && bytes.length <= 4 * kib ** 2, '备份不属于当前配置或校验失败');
    const tmp = join(dirname(current.path), '.clawpool-' + randomUUID() + '.json');
    writePrivate(tmp, bytes);
    try {
      await cli(['config', 'validate', '--json'], 30000, tmp);
      check(readLocal(current.path).equals(current.bytes), '配置已被其他进程修改，已取消恢复');
      checkCurrent();
      renameSync(tmp, current.path);
    } finally {
      if (existsSync(tmp)) unlinkSync(tmp);
    }
  }

  async function inspectScope(entry, timeout) {
    const raw = JSON.parse(await cli(['skills','list','--agent',entry.id,'--json'], timeout));
    // Never treat an unscoped/default result as evidence about another agent.
    const hasId = raw?.agentId !== undefined;
    const hasWorkspace = typeof raw?.workspaceDir === 'string' && typeof entry.workspace === 'string';
    if (explicitFailure(raw) || (!hasId && (!hasWorkspace || !raw.workspaceDir.trim() || !entry.workspace.trim())) ||
        (hasId && raw.agentId !== entry.id) ||
        (hasWorkspace && resolve(raw.workspaceDir) !== resolve(entry.workspace)) ||
        !Array.isArray(raw?.skills) || raw.skills.length > 1024) return null;
    const seen = new Set();
    const rows = [];
    for (const item of raw.skills) {
      if (!skillName(item?.name) || seen.has(item.name) || typeof item.blockedByAgentFilter !== 'boolean') return null;
      seen.add(item.name);
      const enabled = !item.blockedByAgentFilter;
      // OpenClaw's "eligible" can be true even when the agent filter blocks
      // prompt injection. Keep scope and effective model visibility distinct.
      const blocked = !enabled || item.disabled || item.enabled === false || item.blockedByAllowlist ||
        item.eligible === false || item.modelVisible === false;
      rows.push({
        name: item.name, enabled,
        eligible: blocked ? false : item.eligible === true && item.modelVisible === true ? true : null,
        editable: managed && localAgents.has(entry.id) && (skills.has(item.name)||policy?.grants.skills===true),
      });
    }
    return rows;
  }

  async function agentInventory(entries, model, priority) {
    // A full rotation can outlast the 180 s validity window. Prefer recent
    // work and locally authorized agents once half the window has elapsed.
    // Explicit commands always need a fresh probe, even for a cached target.
    const now = clock();
    const rank = ({id}) => id === priority ? 0 : lastLaunch.has(id) ? 1 : localAgents.has(id) ? 2 : 3;
    const due = entry => {
      const record = scopes.get(entry.id);
      return entry.id === priority || !record || now - record.time >= 90_000 ? rank(entry) : 3;
    };
    // Use start order for fairness even when probes finish in the same millisecond.
    const oldest = [...entries].sort((a,b) => (scopes.get(a.id)?.serial ?? 0) - (scopes.get(b.id)?.serial ?? 0));
    const queue = [...oldest].sort((a,b) => due(a) - due(b));
    if (queue.length > 2 && scopes.size) {
      // Reserve one of the two initial starts for the oldest discovery. Even
      // a pair of slow probes can consume the entire shared ten-second budget.
      const i = queue.indexOf(oldest[0]);
      if (i > 1) {
        queue.splice(i, 1);
        queue.splice(1, 0, oldest[0]);
      }
    }
    queue.splice(8);
    const deadline = performance.now() + 10000;
    async function next() {
      while (queue.length) {
        const ms = Math.floor(deadline - performance.now());
        if (ms < 250) break;
        const entry = queue.shift();
        const serial = ++probeSerial;
        const rows = await optional(inspectScope(entry, ms)) ?? null;
        const previous = scopes.get(entry.id)?.rows;
        if (previous) {
          const available = new Set(rows?.filter(s => s.eligible).map(s => s.name));
          if (!rows || previous.some(s => s.eligible && !available.has(s.name))) observed.delete(previous);
        }
        const time = clock();
        if (rows) observed.set(rows, time);
        scopes.set(entry.id, { workspace: entry.workspace, rows, time, serial });
      }
    }
    await Promise.all([next(),next()]);
    let remaining = 1100 * kib;
    const chosen = new Map();
    // A cached active agent still takes precedence over a newly probed
    // unassigned one when complete inventories exceed the heartbeat budget.
    for (const entry of oldest.sort((a,b) => rank(a) - rank(b))) {
      const record = scopes.get(entry.id);
      if (!record?.rows || !scopeValid(record.time, clock())) continue;
      const size = Buffer.byteLength(JSON.stringify(record.rows));
      if (size > remaining) continue; // Omit complete inventories, never truncate a permission list.
      remaining -= size;
      chosen.set(entry.id, record.rows);
    }
    return entries.map(a => ({
      id: a.id, ...agentDisplay(a), model: a.model == null ? model : modelName(a.model), isDefault: a.isDefault === true,
      skills: chosen.get(a.id) ?? null,
    }));
  }

  // Failed probes immediately remove authority. Do not publish newly enabled
  // agents or skills until the entire discovery sweep has completed.
  async function inspectGateway(read) {
    gatewayProbeIssue = undefined;
    const health = await read('Gateway 健康检查', json('health', '--timeout', '5000'),
      issue => { gatewayProbeIssue = issue; });
    gatewayResponded = health?.ok === true;
    const gateway = gatewayResponded && !explicitFailure(health);
    if (!gateway && snapshot?.gateway) {
      snapshot = { ...snapshot, gateway: false, ready: false, error: 'Gateway 健康检查' + (gatewayProbeIssue || '未通过') };
    }
    return gateway;
  }

  async function inspectAgents(read) {
    const list = await read('智能体清单', json('agents', 'list'));
    const found = explicitFailure(list) ? undefined : Array.isArray(list) ? list : list?.agents;
    const candidates = new Map(), duplicates = new Set();
    // A prefix could omit an authorized member or hide a duplicate ID.
    // Withdraw dispatch evidence for this sweep, including any cached scopes.
    const overflow = Array.isArray(found) && found.length > maxInventoryAgents;
    const rows = Array.isArray(found) && !overflow ? found : null;
    verifiedList = rows !== null;
    for (const entry of rows ?? []) {
      if (!safeId(entry?.id)) { verifiedList = false; continue; }
      if (candidates.has(entry.id)) duplicates.add(entry.id);
      else candidates.set(entry.id, entry);
    }
    // Conflicting workspaces must not share an agent ID or a cached skill list.
    for (const id of duplicates) candidates.delete(id);
    if (duplicates.size) verifiedList = false;
    const entries = [...candidates.values()];
    // Keep the last verified exclusions during a temporary Gateway outage.
    if(verifiedList)workspaceInventory=entries.map(({id,workspace})=>({id,workspace}));
    protectedAgents = new Set(entries.filter(a => a.isDefault !== false || Number(a.bindings) > 0).map(a => a.id));
    roster = roster.filter(id => candidates.has(id) && (mock || follows(entries) || localAgents.has(id)));
    if (!roster.length && snapshot?.ready) snapshot = { ...snapshot, ready: false,
      error: verifiedList ? '未发现已授权智能体' : '智能体清单未核实，暂停接单' };
    for (const [key, record] of scopes) {
      if (!candidates.has(key) || record.workspace !== candidates.get(key).workspace || record.time > clock()) {
        if (record.rows) observed.delete(record.rows);
        scopes.delete(key);
        lastLaunch.delete(key);
      }
    }
    for (const [key, time] of lastLaunch) {
      if (!candidates.has(key) || !scopeValid(time, clock())) lastLaunch.delete(key);
    }
    return { entries, duplicates, overflow, unavailable: !Array.isArray(found) };
  }

  async function readInventory(priority) {
    if (mock) {
      protectedAgents = new Set([simulated.agents[0]?.id]);
      return { ...structuredClone(simulated), error: '模拟节点，未连接真实 OpenClaw' };
    }
    // Each envelope is reduced to allowlisted fields. No auth profiles,
    // channels, session names, paths, environment or raw stderr leave this Mac.
    const failures = new Map();
    const read = (name, request, onFault) => request.catch(err => {
      const issue = probeFailure(err);
      if (issue) onFault?.(issue);
      failures.set(name, issue || '命令执行失败');
    });
    const [gateway, {entries, duplicates, overflow, unavailable}, versionText, status, skillsResult] = await Promise.all([
      inspectGateway(read), inspectAgents(read), read('OpenClaw 版本', cli(['--version'])),
      read('模型状态', json('models', 'status')), read('技能列表', json('skills', 'list')),
    ]);
    let configuration;
    if(inspectConfiguration){
      profileStatus=Array.isArray(status?.auth?.providers)?{auth:{providers:status.auth.providers.map(p=>({
        provider:p?.provider,profiles:{count:p?.profiles?.count},effective:{kind:p?.effective?.kind}
      }))}}:undefined;
      try{
        editor??=(await import('./device-apply.mjs')).deviceEditor({
          id,directory,env,configFile,save,readLocal,writePrivate,privateDir,cli,json,clock
        });
        configuration=await editor.describe(profileStatus);
      }catch{/* Missing configuration permission must never block normal jobs. */}
    }
    // Prefer the CLI banner over dates or release suggestions in warnings.
    const banner = versionText?.match(/\bOpenClaw\s+v?(20\d\d\S*)/i)?.[1] ?? versionText;
    const version = banner?.match(/\b(20\d\d\.\d{1,2}\.\d{1,2}(?:-\d{1,4})?)\b(?![.+-])/)?.[1] ?? '';
    if (!version && snapshot?.ready) snapshot = { ...snapshot, ready: false, error: '未识别 OpenClaw 版本' };
    const cliModel=modelName(status?.resolvedDefault)||modelName(status?.defaultModel);
    const model = modelName(status?.defaultModel) || modelName(status?.resolvedDefault) ||
      modelName(entries.find(a => a.isDefault)?.model);
    const agents = await agentInventory(entries, model, priority);
    const known = explicitFailure(skillsResult) ? undefined : Array.isArray(skillsResult) ? skillsResult : skillsResult?.skills;
    const withinLimit = Array.isArray(known) && known.length <= 2048;
    const foundSkills = withinLimit ? known.map(s => ({
      ...(packageVersion(s?.version)?{version:packageVersion(s.version)}:{}),
      name: s?.skillKey || s?.name, enabled: !s?.disabled && s?.enabled !== false,
      eligible: typeof s?.eligible === 'boolean' ? s.eligible : null,
    })).filter(s => skillName(s.name)) : [];
    const issues = [];
    for (const reason of new Set(failures.values())) {
      const names = [...failures.keys()].filter(name => failures.get(name) === reason);
      issues.push(names.join('、') + ' ' + reason);
    }
    if (!version && !failures.has('OpenClaw 版本')) issues.push('未识别 OpenClaw 版本');
    if (!gateway && !failures.has('Gateway 健康检查')) issues.push('Gateway 健康检查未通过');
    if (duplicates.size) issues.push('智能体 ID 重复，已排除冲突项');
    if (overflow) issues.push(`本机智能体超过 ${maxInventoryAgents} 个，已停止接新单，请调整 OpenClaw 清单后刷新`);
    else if (unavailable) {
      if (!failures.has('智能体清单')) issues.push('智能体清单未通过核验');
    }
    else if (!agents.length) issues.push('未发现智能体');
    else if (!follows(agents)&&!agents.some(a => localAgents.has(a.id))) issues.push('发现的智能体均未在本机授权');
    if (followAgents && agents.length && !follows(agents)) issues.push(
      (agents.length > maxWorkerLabels ? `智能体超过 ${maxWorkerLabels} 个` : '智能体清单不完整') + '，仅使用本机手动名单');
    if (!model && !failures.has('模型状态')) issues.push('未识别默认模型');
    if (!withinLimit && !failures.has('技能列表')) issues.push('技能列表不可用');
    const unknown = agents.filter(a => a.skills === null).length;
    if (unknown) issues.push(unknown + ' 个智能体的技能范围待确认');
    let copies = [];
    try { copies = backups(); } catch { issues.push('备份目录不可用'); }
    return { ...(configuration?{configuration}:{}), ...(cliModel?{cliModel}:{}), version, gateway, agents, model, skills: foundSkills, backups: copies, error: issues.join('，'),
      ...(overflow ? { inventoryOverflow: true } : {}) };
  }

  async function discover(priority, checkUpgrade) {
    base ??= mock ? { fingerprint: hash('clawpool:demo:' + id), hostname: '模拟-' + id,
      chip: '模拟', cores: 8, ramGB: 16, os: '模拟 macOS' } : await Promise.resolve().then(()=>identify()).catch(()=>{
        throw Object.assign(Error('无法读取设备硬件标识'),{code:'DEVICE_ID_UNAVAILABLE'});
      });
    let diskFreeGB = 0;
    if (mock) diskFreeGB = 128;
    else {
      const fs = storage(directory);
      diskFreeGB = Math.floor(fs.bavail * fs.bsize / gib);
    }
    // Startup diagnostics never grant work or change Gateway health. Unavailable
    // host checks must not prevent a real Worker from reporting its inventory.
    const checkStartup = !mock && typeof startup === 'function';
    await readManagement();
    if(!policy?.grants.upgrades)stableCheckDue=0;
    else if(!stableCheckDue||clock()>=stableCheckDue)checkUpgrade=true;
    const [inventory, services, status, software] = await discovery.run(discoveryQueue(), () => Promise.all([
      readInventory(priority),
      checkStartup ? optional(Promise.resolve().then(() => startup({ id, directory, pid: process.pid }))) : null,
      checkUpgrade && !mock ? optional(updateStatus()) : null,
      !mock&&identify===hardware?optional(inspectSoftware()):null,
    ]));
    // Keep the original observation time on lightweight inventory sweeps.
    // A missing forced result, changed CLI or health transition invalidates it.
    const evidence = checkUpgrade ? checkRelease(status, inventory, clock()) :
      (snapshot?.version === inventory.version && snapshot?.upgradeCheck?.healthy === inventory.gateway ? snapshot.upgradeCheck : undefined);
    if(checkUpgrade){
      if(policy?.grants.upgrades)stableCheckDue=clock()+(evidence?6*3600_000:5*60_000);
      const channel=(typeof status?.channel==='string'?status.channel:status?.channel?.channel)??status?.update?.channel;
      stable=(!channel||channel==='stable')&&evidence?.healthy&&!evidence.pending&&!evidence.split&&
        newerOpenClaw(inventory.version,evidence.latestVersion)?evidence.latestVersion:undefined;
    }
    if(!policy?.grants.upgrades||stable!==evidence?.latestVersion)stable=undefined;

    if(policy)inventory.delegation=describeManagement(policy,inventory,{models,skills,removable});
    else if(delegateDispatch&&managed&&!mock)inventory.error=[inventory.error,'未核对到本机托管范围，请检查登记和授权'].filter(Boolean).join('，');
    roster = inventory.agents.map(a => a.id).filter(id => mock || follows(inventory.agents) || localAgents.has(id));
    snapshot = { ...base, diskFreeGB, ...inventory, managed,
      ...upgradeFields(policy),
      ...(evidence ? {upgradeCheck:evidence} : {}),
      ...(software?{software}:{}),
      ...(checkStartup ? { startup: startupSummary(services) } : {}),
      ready: Boolean(inventory.version && inventory.gateway && roster.length), checkedAt: clock() };
    return snapshot;
  }

  function upgradeFields(state) {
    if(mock)return {};
    const fixedUpgradeVersions=managed?pinned(state):[];
    const candidate=state?.grants.upgrades?stable:undefined;
    const upgradeVersions=candidate?[candidate,...fixedUpgradeVersions.filter(v=>v!==candidate)]:fixedUpgradeVersions;
    return {fixedUpgradeVersions,upgradeVersions,...(candidate?{managedStable:candidate}:{})};
  }

  function heartbeatSnapshot() {
    const current=currentSnapshot();
    if(!current||!liveGrants)return current;
    // Do not replace the policy captured by an in-flight command or renew its inventory timestamp.
    let state;
    try{state=management?.read();}catch{/* A missing or mismatched registration closes access. */}
    const {managedStable,delegation,...rest}=current;
    const grants=state&&delegation?{...delegation,upgrades:state.grants.upgrades}:undefined;
    return {...rest,...(grants?{delegation:grants}:{}),...upgradeFields(state)};
  }

  function currentSnapshot() {
    if (!snapshot) return;
    const now = clock();
    const age = now - snapshot.checkedAt;
    if (snapshot.ready && (age < 0 || age >= 90_000)) {
      snapshot = { ...snapshot, ready: false, error: 'OpenClaw 探测结果已过期，请重新探测' };
    }
    // A reused skill inventory may expire between two 45-second discovery sweeps.
    const expired = a => a.skills && !scopeValid(observed.get(a.skills), now);
    if (!mock && snapshot.agents.some(expired)) {
      const agents = snapshot.agents.map(a => expired(a) ? { ...a, skills: null } : a);
      const issue = '部分智能体技能范围已变化或过期';
      const error = snapshot.error.includes(issue) ? snapshot.error : [snapshot.error, issue].filter(Boolean).join('，');
      snapshot = { ...snapshot, agents, error };
    }
    return snapshot;
  }

  async function refresh(priority, {checkUpgrade = false} = {}) {
    if (refreshing && (priority || checkUpgrade)) await refreshing;
    if(!refreshing)dispatchChanged=false;
    refreshing ??= discover(priority, checkUpgrade).finally(() => { refreshing = undefined; });
    return refreshing;
  }

  function authorize(kind, args) {
    const { agent, model, skill, backup, version } = args;
    const target = snapshot.agents.find(a => a.id === agent);
    const keys = {
      'dispatch.extend':['agents','slots'], 'config.apply':['revision','change','seal'], probe: [], 'gateway.start': [], 'gateway.stop': [], 'gateway.restart': [],
      'model.set': ['model','agent'], 'agent.add': ['agent','model'], 'agent.remove': ['agent'],
      'agent.skills': ['agent','skills'],
      'skill.enable': ['skill'], 'skill.disable': ['skill'], backup: [], restore: ['backup'], upgrade: ['version'],
    };
    check(Object.hasOwn(keys, kind) && args && typeof args === 'object' && !Array.isArray(args) &&
      Object.keys(args).every(k => keys[kind].includes(k)), '不支持该管理操作或参数');
    if (kind === 'probe') return;
    check(managed, '本机未启用管理权限');
    if(kind==='dispatch.extend'){
      check(!mock&&policy&&verifiedList&&!snapshot.inventoryOverflow,'未核实本机托管授权或智能体清单');
      const issue=managementIssue({...snapshot,slotCeiling:policy.dispatch.slotCeiling},kind,args);
      check(!issue,issue);
      return;
    }
    if(kind==='agent.add'&&!mock)check(newAgentId(agent),'新 ID 须为小写字母开头且不能使用保留名称');
    if (kind === 'model.set' || (kind === 'agent.add' && model !== undefined)) {
      check(modelId(model) && (mock || models.has(model) || (policy?.grants.models&&snapshot.delegation?.availableModels.includes(model))), '模型未在本机 WORKER_MODELS 或托管范围中授权');
    }
    if (kind === 'agent.add' || kind === 'agent.remove' || kind === 'agent.skills' ||
        (kind === 'model.set' && agent !== undefined)) {
      check(safeId(agent) && /^[a-z][a-z0-9_-]{0,63}$/.test(agent) && (mock || localAgents.has(agent)||
        kind==='agent.add'&&policy?.grants.create&&policy.dispatch.agents.length<maxWorkerLabels),
        '智能体 ID 必须在本机 AGENTS 授权范围内或已获创建托管授权，并使用小写字母开头');
      if (!mock && (kind === 'agent.add' || kind === 'agent.remove')) {
        check(!snapshot.inventoryOverflow, `本机智能体超过 ${maxInventoryAgents} 个，请先调整 OpenClaw 清单`);
        check(verifiedList, '智能体清单未核实，请先刷新');
      }
      if (kind === 'agent.add') {
        check(!target && agent !== 'main' && !snapshot.agents.some(a=>a.id.toLowerCase()===agent), '智能体已经存在或名称保留');
        check(snapshot.agents.length < agentInventoryLimit(mock), `本机智能体已达 ${agentInventoryLimit(mock)} 个，请先核对设备容量`);
      } else check(target, '未在本机发现该智能体');
    }
    if (kind === 'agent.skills') {
      check(target.skills !== null, '目标智能体的技能清单未核实，请排查后重试');
      check(Array.isArray(args.skills) && args.skills.length <= 256 && args.skills.every(skillName),
        '技能范围须为合法的技能名称列表');
      const selected = new Set(args.skills);
      const known = new Set(target.skills.map(s => s.name));
      check(selected.size === args.skills.length && args.skills.every(s => known.has(s)), '技能重复或未在目标智能体中发现');
      check(target.skills.every(s => s.editable || selected.has(s.name) === s.enabled),
        '只可调整本机 WORKER_SKILLS 授权的技能，其他项目须保留原值');
      check(target.skills.some(s => s.editable && selected.has(s.name) !== s.enabled), '未选择可调整的技能变更');
    }
    if (kind === 'agent.remove') {
      check(!['main','default'].includes(agent) && !protectedAgents.has(agent) && snapshot.agents.length > 1 &&
        (mock || removable.has(agent)), '系统默认、有路由绑定、状态未知或未在 WORKER_REMOVABLE 授权的智能体不可移除');
    }
    if (kind === 'skill.enable' || kind === 'skill.disable') {
      // A device-wide toggle interpolates a single config key. Agent filters use JSON arrays.
      check(skillName(skill) && !skill.includes('.') && snapshot.skills.some(s => s.name === skill) && (mock || skills.has(skill) || policy?.grants.skills),
        '技能未发现或未在 WORKER_SKILLS 中授权');
    }
    if (kind === 'restore') {
      check(backupId(backup) && snapshot.backups.includes(backup), '仅可恢复本机已列出的备份');
      check(mock || !gatewayResponded, '恢复前请先停止 Gateway');
    }
    if (kind === 'upgrade') {
      check(versionId(version), '请指定 OpenClaw 固定版本号');
      check(versionId(snapshot.version), '无法确认本机 OpenClaw 版本，请先重新探测');
      const upgrades=pinned(policy);
      check(mock || upgrades.length || stable, '本机未配置有效的 WORKER_UPGRADES，请核对升级策略和最新心跳');
      check(mock || upgrades.includes(version) || stable===version, '该版本未获本机授权，请核对 WORKER_UPGRADES 和最新心跳');
      check(newerOpenClaw(snapshot.version,version), '仅允许更新到更高固定版本');
    }
  }

  function simulate(kind, args) {
    const { agent, model, skill, backup, version } = args;
    const sim = simulated;
    if (kind.startsWith('gateway.')) sim.gateway = kind !== 'gateway.stop';
    if (kind === 'model.set') {
      if (agent) sim.agents.find(x => x.id === agent).model = model;
      else sim.model = model;
    }
    if (kind === 'agent.add') {
      sim.agents.push({ id: agent, model: model || sim.model, isDefault: false, skills: simulatedSkills() });
    }
    if (kind === 'agent.skills') {
      for (const item of sim.agents.find(a => a.id === agent).skills) {
        item.enabled = args.skills.includes(item.name);
        item.eligible = item.enabled && sim.skills.some(s => s.name === item.name && s.enabled);
      }
    }
    if (kind === 'agent.remove') sim.agents = sim.agents.filter(x => x.id !== agent);
    if (kind.startsWith('skill.')) {
      const item = sim.skills.find(x => x.name === skill);
      item.eligible = item.enabled = kind === 'skill.enable';
      for (const a of sim.agents) for (const row of a.skills) {
        if (row.name === skill) row.eligible = row.enabled && item.enabled;
      }
    }
    if (kind === 'backup') {
      const key = 'cfg-' + randomUUID();
      simulatedBackups.set(key, structuredClone({ model: sim.model, agents: sim.agents, skills: sim.skills }));
      sim.backups.unshift(key);
      if (sim.backups.length > 50) simulatedBackups.delete(sim.backups.pop());
    }
    if (kind === 'restore') Object.assign(sim, structuredClone(simulatedBackups.get(backup)));
    if (kind === 'upgrade') sim.version = version;
    return '模拟操作完成，未修改真实配置';
  }

  async function stoppedGateway(){
    if(mock)return !snapshot.gateway;
    if(gatewayResponded)return false;
    // A timeout or a negative health reply alone does not prove a successful stop.
    const state=await optional(json('gateway','status','--no-probe'));
    return !explicitFailure(state) && state?.port?.status==='free' && state?.service?.runtime?.status!=='running';
  }

  // A successful "update" may have only prepared the next release. Send the
  // mutation once. Poll the read-only status separately from the normal sweep
  // while the old Gateway drains, the trial starts and the new one comes up.
  async function upgrade(version, checkCurrent) {
    const before = snapshot.version, serving = snapshot.gateway;
    const unsure = message => { throw new UnconfirmedUpgrade(message); };
    const refusal = '待激活的更新与本次操作不一致或超出本机授权。未重启网关，请核对 openclaw update status';
    let output, exitError = false;
    if (snapshot.upgradeCheck) {
      const {upgradeCheck, ...inventory} = snapshot;
      snapshot = inventory;
    }
    try {
      output = await cli(['update','--tag',version,'--no-restart','--yes','--json'], 15 * 60_000);
    } catch (err) {
      // A CLI can exit on its own time limit while activation continues.
      // Its final JSON can still identify the run. Never retry the write.
      output = err?.stdout;
      exitError = true;
    }
    scopes.clear();
    let result;
    try { result = JSON.parse(output); } catch { /* Older CLIs may return plain text. */ }
    const record = result?.run ?? result;
    const runId = result?.runId ?? record?.runId;
    const identified = typeof runId === 'string' && runId.length > 0;
    const failed = run => {
      check(run?.status !== 'rolled-back', 'OpenClaw 已回滚，请在执行机核对 openclaw update status');
      check(!explicitFailure(run) && run?.status !== 'skipped', 'OpenClaw 未完成此次更新，请在执行机核对 openclaw update status');
    };
    failed(record);
    let restarted = false;
    const until = clock() + 5 * 60_000;
    for (let attempt = 0; attempt < 36 && clock() < until; attempt++) {
      const state = await optional(updateStatus());
      const trial = state?.releaseStatus?.trial;
      const run = state?.activeRun, last = state?.lastRun;
      const matched = identified && last?.runId === runId;
      if (matched) failed(last);
      if (run && identified && run.runId !== runId)
        unsure('检测到其他更新操作，已停止本次自动处理。请核对 openclaw update status，勿重复升级');
      if (trial?.phase === 'pending' && !restarted) {
        // Never start a stopped Gateway or grant new capabilities. Only the
        // pending trial produced by this exact command can trigger a restart.
        if (!identified || exitError || !serving || state.releaseStatus.gatewayScope === 'remote' ||
            trial.runId !== runId || trial.version !== version ||
            trial.acceptCapabilities || state.staleRun || state.abandonedRun || state.runStatusError ||
            state.runStatusPending || state.packageActivation || state.packageActivationError || explicitFailure(state))
          unsure(refusal);
        if (run?.phase === 'activating') {
          if (run.status !== 'running' || run.target?.kind !== 'package' ||
              run.target.version !== version || run.before?.version !== before)
            unsure(refusal);
          try { checkCurrent(); }
          catch { unsure('心跳或节点状态已变化，未重启网关。请核对 openclaw update status，勿重复升级'); }
          restarted = true;
          // A restart can lose its connection before the new Gateway answers.
          // Confirm the serving release even if the restart CLI timed out.
          await optional(cli(['gateway','restart','--json'],90_000));
          continue;
        }
      } else if (!restarted && run?.phase === 'activating' && trial &&
                 (trial.runId !== runId || trial.phase === 'failed')) {
        unsure(refusal);
      }
      // Never accept the CLI banner alone. A completed run can be visible
      // several heartbeats before both version probes and health converge.
      const release = state?.releaseStatus;
      if ((!identified || (matched && last.status === 'succeeded')) && !run &&
          release?.cli?.version === version && release.gateway?.version === version && !release.split) {
        const inventory = await optional(refresh());
        if (inventory) {
          const evidence = checkRelease(state, inventory, clock());
          if (evidence?.healthy && !evidence.split && !evidence.pending) {
            snapshot = {...inventory, upgradeCheck:evidence};
            return '已激活 OpenClaw ' + version + '，CLI、Gateway 版本与健康检查均已核对';
          }
        }
      }
      const delay = Math.min(1000 * 2 ** attempt, 10_000, until - clock());
      if (delay > 0) await waitForUpgrade(delay);
    }
    unsure('升级已提交，暂未核对到目标版本及 Gateway 健康状态。请稍后重新探测并核对，勿重复升级');
  }

  async function perform(kind, args, checkCurrent) {
    const { agent, model, skill, backup, version } = args;
    if (kind === 'probe') return '已刷新设备和 OpenClaw 状态';
    if(kind==='config.apply'){
      check(!mock&&editor&&snapshot.configuration,'此执行端没有上报详细配置能力');
      const {ConfigRefusal}=await import('./device-apply.mjs');
      try{return await editor.apply(args,profileStatus,checkCurrent);}
      catch(err){
        if(err instanceof ConfigRefusal)throw new Refused(err.message);
        throw err;
      }
    }
    if (mock) return simulate(kind, args);
    if (kind.startsWith('gateway.')) {
      await cli(['gateway', kind.slice(8), '--json'], 90000);
      return 'Gateway 命令已执行';
    }
    check(local.OPENCLAW_CONFIG_READONLY !== '1' && local.OPENCLAW_NIX_MODE !== '1', '本机配置处于只读模式');
    const current = await configFile();
    checkCurrent();
    const saved = save(current);
    if (kind === 'backup') return '主配置已备份 ' + saved;
    checkCurrent();
    if (kind === 'restore') {
      check(await stoppedGateway(), '未确认 Gateway 已停止且端口空闲，未执行恢复');
      checkCurrent();
      await restore(current, backup, checkCurrent);
      return '主配置已恢复，已保留恢复前副本 ' + saved;
    }
    if (kind === 'upgrade') return upgrade(version, checkCurrent);
    if (kind === 'agent.add') {
      const workspace = join(dirname(current.path), 'workspace-clawpool-' + agent);
      check(!existsSync(workspace), '工作目录已存在，请在本机检查');
      await cli(['agents','add',agent,'--workspace',workspace,'--non-interactive','--json',
        ...(model ? ['--model',model] : [])], 90000);
    } else if (kind === 'agent.remove') {
      await json('config','get','agents.entries.' + agent);
      checkCurrent();
      await cli(['config','unset','agents.entries.' + agent], 30000);
      return '已移除配置项，工作目录和会话仍在本机';
    } else if (kind === 'agent.skills') {
      const key = 'agents.entries.' + agent + '.skills';
      const entry = await json('config','get','agents.entries.' + agent);
      check(entry && typeof entry === 'object' && !Array.isArray(entry), '需要明确配置的智能体条目');
      const previous = entry.skills;
      if (previous !== undefined) {
        const enabled = snapshot.agents.find(a => a.id === agent).skills.filter(s => s.enabled);
        check(Array.isArray(previous) && previous.length === enabled.length &&
          enabled.every(s => previous.includes(s.name)), '技能清单已变化或旧配置含未发现技能，请先核对本机配置');
      }
      const guard = previous === undefined ? ['--expect-current-absent'] : ['--expect-current-json',JSON.stringify(previous)];
      checkCurrent();
      await cli(['config','set',key,JSON.stringify(args.skills),'--strict-json',...guard], 30000);
      const verified = await json('config','get',key);
      check(Array.isArray(verified) && JSON.stringify(verified) === JSON.stringify(args.skills),
        '已提交技能范围但回读不一致，请在本机核对');
      return '已核对该智能体的独立技能范围，全局开关及依赖仍会影响实际可用性';
    } else if (kind === 'model.set') {
      if (agent) {
        const entry = await json('config','get','agents.entries.' + agent);
        const key = 'agents.entries.' + agent + '.model' + (typeof entry?.model === 'object' && entry.model ? '.primary' : '');
        checkCurrent();
        await cli(['config','set',key,JSON.stringify(model),'--strict-json'], 30000);
      } else await cli(['models','set',model], 30000);
      const confirmed = await json('config','get',agent ? 'agents.entries.' + agent + '.model' : 'agents.defaults.model');
      check(modelName(confirmed) === model, '模型已提交但回读不一致，请在本机核查');
    } else {
      await cli(['config','set','skills.entries.' + skill + '.enabled',String(kind === 'skill.enable'),'--strict-json'], 30000);
    }
    return '配置已提交，部分变更需重启 Gateway';
  }

  const remoteGrant=()=>managed&&!mock&&delegateDispatch?currentRemote?.(directory,id,env):undefined;
  const remoteContext=()=>({
    id,directory,env,clock,grant:remoteGrant,cli,json,configFile,save,vault,backups,privateDir,writePrivate,readLocal,
    fingerprint:snapshot?.fingerprint,allowed:new Set([...localAgents].filter(a=>verifiedList&&workspaceInventory.some(x=>x.id===a))),
    workspaces:()=>verifiedList?workspaceInventory.map(a=>({...a})):[],
    async system(binary,args,timeout){
      const opts={timeout,killSignal:'SIGKILL',shell:false,maxBuffer:2*1024**2,env:{...local,LC_ALL:'C'}};
      const child=runFile(binary,args,opts);
      child.child?.stdin?.end();
      const result=await child;
      return String(result.stdout||'').trim()+(binary==='/usr/sbin/softwareupdate'?'\n'+String(result.stderr||''):'');
    }
  });
  async function command({ id, kind, args = {}, healing=false }, canApply = () => true) {
    // Discovery and config reads may outlast the Worker connection. Check
    // before each mutation, but still read back any write already issued.
    let initial,created=false;
    const checkCurrent = () => {
      check(canApply(), '心跳或节点状态已变化，未执行后续管理步骤，请核对本机状态');
      if(initial)verifyManagement(initial);
    };
    try {
      const target = safeId(args?.agent) ? args.agent : undefined;
      await refresh(target, {checkUpgrade:kind === 'probe'||kind==='upgrade'&&liveGrants});
      if(kind==='remote.scan'||kind==='remote.apply'){
        check(!mock&&liveGrants&&policy&&!healing,'远程管理需要有效的本机登记和授权');
        initial=policy;
        const {remoteCommand}=await import('./remote-worker.mjs');
        const result=await remoteCommand({id,kind,args},{...remoteContext(),checkCurrent});
        if(kind==='remote.apply')await optional(refresh());
        return result;
      }
      authorize(kind, args);
      if(healing){
        check(kind==='gateway.restart'&&liveGrants&&policy,'自动重启授权已变化，请重新核对');
        initial=policy;
        checkCurrent();
        if(snapshot.gateway)return {id,ok:true,message:'网关已自行恢复，未发出重启命令'};
        // A broken local probe does not establish that the service is down.
        if(gatewayProbeIssue)return {id,ok:false,message:'Gateway 健康检查' + gatewayProbeIssue + '，未确认网关故障，已阻止自动重启'};
        check(snapshot.version&&['ready','stopped'].includes(snapshot.startup?.gateway),'网关启动服务不可用，已阻止自动重启');
      }
      const append=kind==='agent.add'&&!mock&&!localAgents.has(args.agent);
      if(append||kind==='dispatch.extend'||policy&&['agent.add','agent.skills','skill.enable','skill.disable','model.set','upgrade'].includes(kind))initial=policy;
      checkCurrent();
      if(kind==='dispatch.extend'){
        extendLocal(initial,args,false);
        await refresh();
        check(args.agents.every(a=>roster.includes(a))&&policy&&
          (args.slots===null||policy.dispatch.slotCeiling===args.slots),'授权已提交，未确认最新清单，请刷新核对');
        return {id,ok:true,message:'本机接单授权已更新并回读，单机、分组及集群策略仍生效'};
      }
      const message = await perform(kind, args, checkCurrent);
      created=append;
      if (kind !== 'probe' && (kind !== 'upgrade' || mock)) {
        if (kind.startsWith('skill.') || kind === 'restore') scopes.clear();
        await refresh(target);
      }
      if (kind === 'gateway.start' || kind === 'gateway.restart') check(snapshot.gateway, '命令已执行，Gateway 健康检查仍未通过');
      if (kind === 'gateway.stop') check(await stoppedGateway(), '已发送停止请求，尚未确认 Gateway 已停止且端口空闲');
      if (kind === 'agent.add' || kind === 'agent.remove') {
        check((mock || verifiedList) && snapshot.agents.length && snapshot.agents.some(a => a.id === args.agent) === (kind === 'agent.add'),
          '未确认智能体配置已生效，请在本机核查');
      }
      if(append){
        checkCurrent();
        extendLocal(initial,{agents:[args.agent],slots:null},true);
        await refresh(target);
        check(roster.includes(args.agent)&&policy?.dispatch.agents.includes(args.agent),'智能体已创建，接单名单待核实');
        return {id,ok:true,message:'已创建智能体并核对本机授权，接单仍受调度策略限制'};
      }
      return { id, ok: true, message };
    } catch (err) {
      const uncertain = err instanceof UnconfirmedUpgrade || created || (healing&&!(err instanceof Refused));
      await optional(refresh(undefined, {checkUpgrade:uncertain}));
      return { id, ok: false, ...(uncertain ? {uncertain:true} : {}),
        message: created?'已调用创建命令，配置或接单授权未确认。请重新探测，勿重复创建':
          err instanceof Refused ? err.message : '操作未确认，请在本机核对 CLI、权限、配置与运行日志' };
    }
  }

  function setDispatch(ids,follow){
      if(mock)return;
      const next=new Set(ids);
      if(follow===followAgents&&next.size===localAgents.size&&ids.every(id=>localAgents.has(id)))return;
      followAgents=follow;
      localAgents.clear();
      for(const id of next)localAgents.add(id);
      // Withdraw immediately. Enabling a new member waits for a full discovery.
      roster=roster.filter(id=>next.has(id));
      if(snapshot&&!roster.length)snapshot={...snapshot,ready:false};
      dispatchChanged=true;
  }
  return {
    refresh, command, setDispatch, remoteGrant,
    noteLaunch(agent) {
      if (!mock && roster.includes(agent)) lastLaunch.set(agent, clock());
    },
    heartbeatSnapshot,
    get snapshot() { return currentSnapshot(); },
    setProbeInterval(seconds){probeMs=Number.isInteger(seconds)&&seconds>=15&&seconds<=60?seconds*1000:45_000;},
    get refreshDue() {
      if (!snapshot||dispatchChanged) return true;
      const age = clock() - snapshot.checkedAt;
      return age < 0 || age >= probeMs;
    },
    get protectedWorkspaces(){return workspaceInventory.map(a=>({...a}));},
    get sharedWorkspaces(){
      if(mock||!verifiedList||!currentSnapshot()?.ready)return [];
      return workspaceInventory.map(a=>({...a}));
    },
    get roster() { return [...roster]; },
  };
}
