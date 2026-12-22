import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createMachine } from '../lib/machine.mjs';
import { startWorker } from '../lib/worker.mjs';

function fixture(t, managed = true) {
  mkdirSync('.local/tmp', { recursive: true });
  const directory = resolve(mkdtempSync('.local/tmp/machine-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = directory + '/openclaw.json';
  writeFileSync(path, '{"token":"private-value"}', { mode: 0o600 });
  const calls = [];
  const state = {
    active: true, port: 'free', invalid: false, version: '2026.12.14', model: 'demo/mini',
    agents: [
      { id: 'main', workspace: directory + '/main', isDefault: true },
      { id: 'private', workspace: directory + '/private', model: 'demo/another', isDefault: false },
    ],
    scopes: {
      main: [{ name: 'notes', eligible: true, blockedByAgentFilter: true, modelVisible: false },
        { name: 'weather', eligible: true, blockedByAgentFilter: false, modelVisible: true }],
      private: [{ name: 'journal', eligible: true, blockedByAgentFilter: false, modelVisible: true }],
    },
    filters: { main: ['weather'] },
    skills: [{ name: 'notes', disabled: true, apiToken: 'private-value' }],
  };
  // No external process or system Gateway is involved.
  async function runFile(command, args, { env, shell }) {
    assert.equal(command, 'openclaw');
    assert.equal(shell, false);
    assert.ok(!env.WORKER_TOKEN && !env.ADMIN_TOKEN);
    calls.push(args);
    const [cmd, verb, key, value] = args;
    const json = x => ({ stdout: JSON.stringify(x) });
    if (cmd === '--version') return { stdout: 'OpenClaw ' + state.version + ' (example)' };
    if (cmd === 'health') return json({ ok: state.active, private: 'private-value' });
    if (cmd === 'gateway') {
      if (verb === 'status') return json(state.statusReply ?? { port: { status: state.port } });
      state.active = verb !== 'stop';
      if(verb==='restart'&&state.staged){
        state.version=state.staged;
        state.activated=true;
      }
    } else if (cmd === 'models') {
      if (verb === 'status') return json({ defaultModel: state.model, auth: 'private-value' });
      state.model = key;
    } else if (cmd === 'agents') {
      if (verb === 'list') return json(state.agents);
      if (verb === 'add') state.agents.push({ id: key, model: args.at(-1), isDefault: false });
    } else if (cmd === 'skills') {
      if (key !== '--agent') return json({ skills: state.skills });
      if (state.fail === value) throw Error('private-value');
      const workspaceDir = state.wrong === value ? directory + '/main'
        : state.agents.find(a => a.id === value)?.workspace;
      return json({ workspaceDir, skills: state.scopes[value] ?? [] });
    }
    else if (cmd === 'config') {
      if (verb === 'file') return json({ path });
      const aid = key?.split('.')[2];
      const entry = state.agents.find(a => a.id === aid);
      if (verb === 'get') {
        if (key === 'agents.defaults.model') return json({ primary: state.model });
        if (key.endsWith('.model')) return json(state.wrongModel ? 'demo/other' : entry.model);
        if (key.endsWith('.skills')) return json(state.wrongReadback ? [] : state.filters[aid]);
        return json({ model: entry?.model, skills: state.filters[aid] });
      }
      if (verb === 'set' && key.endsWith('.model')) entry.model = JSON.parse(value);
      if (verb === 'set' && key.endsWith('.skills')) {
        state.filters[aid] = JSON.parse(value);
        for (const skill of state.scopes[aid]) {
          skill.blockedByAgentFilter = !state.filters[aid].includes(skill.name);
          skill.modelVisible = !skill.blockedByAgentFilter && skill.eligible;
        }
      }
      if (verb === 'unset') state.agents = state.agents.filter(a => !key.endsWith('.' + a.id));
      if (verb === 'set' && key.startsWith('skills.')) state.skills[0].disabled = value === 'false';
      if (verb === 'validate' && (state.invalid || !env.OPENCLAW_CONFIG_PATH)) throw Error('private-value');
    } else if (cmd === 'update') {
      if(verb==='status'){
        const version=state.staged,runId='current';
        if(!state.staged)return json({releaseStatus:{cli:{version:state.version},gateway:{version:state.version},split:false}});
        if(state.activated)return json({lastRun:{runId,status:'succeeded'},releaseStatus:{
          cli:{version},gateway:{version:state.wrongGateway?'2026.12.13':version},split:!!state.wrongGateway}});
        return json({activeRun:{runId,status:'running',phase:'activating',target:{kind:'package',version},
          before:{version:state.version}},releaseStatus:{trial:{runId,version,phase:'pending',...state.trial}}});
      }
      if(state.trial){
        state.staged=key;
        return json({runId:'current'});
      }
      state.version = key;
    }
    else throw Error('Unexpected command');
    return json({ ok: true });
  }
  const machine = createMachine({
    id: 'mini', agents: ['main','editor'], directory, runFile, waitForUpgrade:async()=>{},
    env: {
      HOME: directory, WORKER_TOKEN: 'private-value', ADMIN_TOKEN: 'private-value',
      WORKER_MANAGED: managed ? '1' : '0', WORKER_MODELS: 'demo/large', WORKER_SKILLS: 'notes',
      WORKER_UPGRADES: '2026.12.12,2026.12.16', WORKER_REMOVABLE: 'editor',
    },
    identify: async () => ({ fingerprint: 'f'.repeat(64), hostname: 'fixture', chip: 'cpu', cores: 8, os: 'test', ramGB: 16 }),
  });
  const send = (kind, args = {}) => machine.command({ id: randomUUID(), kind, args });
  return { machine, send, state, calls, path, directory };
}

test('automatic discovery authorizes dispatch only and retreats to the manual list on incomplete inventory',async t=>{
  const {machine,state,send}=fixture(t);
  machine.setDispatch(['main'],true);
  await machine.refresh();
  assert.deepEqual(machine.roster,['main','private']);
  assert.equal((await send('model.set',{agent:'private',model:'demo/large'})).ok,false);
  assert.equal((await send('agent.skills',{agent:'private',skills:[]})).ok,false);
  state.agents.push({id:'qc',isDefault:false});
  await machine.refresh();
  assert.ok(machine.roster.includes('qc'));
  state.agents.push({id:'qc',isDefault:false});
  await machine.refresh();
  assert.deepEqual(machine.roster,['main']);
  state.agents.pop();
  state.agents.push(...Array.from({length:254},(_,i)=>({id:'extra'+i,isDefault:false})));
  await machine.refresh();
  assert.deepEqual(machine.roster,['main']);
  state.agents.splice(3);
  await machine.refresh();
  assert.ok(machine.roster.includes('qc'));
  machine.setDispatch(['main'],false);
  assert.deepEqual(machine.roster,['main']);
  assert.equal(machine.refreshDue,true);
});

test('inventory reports detected agents but only admits local grants and healthy sessions', async t => {
  const { machine, send, state, calls } = fixture(t, false);
  state.agents[0].identityName='主助理';
  state.agents[1].name='质检专员';
  const current = await machine.refresh();
  assert.deepEqual(current.agents.map(a=>a.name),['主助理','质检专员']);
  assert.equal(current.ready, true);
  assert.equal(current.managed, false);
  assert.equal(current.version, '2026.12.14');
  assert.equal(current.model, 'demo/mini');
  assert.deepEqual(current.agents.map(a => a.id), ['main','private']);
  assert.deepEqual(machine.roster, ['main']);
  assert.deepEqual(current.skills, [{ name: 'notes', enabled: false, eligible: null }]);
  state.skills = [
    { name: 'notes', disabled: false, eligible: false },
    { name: 'docs', disabled: false, eligible: true },
  ];
  assert.deepEqual((await machine.refresh()).skills, [
    { name: 'notes', enabled: true, eligible: false },
    { name: 'docs', enabled: true, eligible: true },
  ]);
  assert.ok(!JSON.stringify(current).includes('private-value'));
  assert.equal((await send('gateway.stop')).ok, false);
  assert.equal((await send('backup')).ok, false);
  assert.equal((await send('probe')).ok, true);
  assert.ok(calls.every(([cmd,verb]) => !['gateway','config','update'].includes(cmd) || (cmd==='update' && verb==='status')));
  assert.deepEqual(calls.filter(([cmd])=>cmd==='update'),[['update','status','--json']]);
  state.active = false;
  assert.equal((await machine.refresh()).ready, false);
  state.active = true;
  state.agents = [{ id: 'private' }];
  assert.equal((await machine.refresh()).ready, false);
  assert.deepEqual(machine.roster, []);
});

test('local management allowlists reject arbitrary commands, data deletion and downgrades', async t => {
  const { send, calls } = fixture(t);
  for (const [kind, args] of [
    ['shell', { cmd: 'whoami' }], ['gateway.start', { options: '--force' }],
    ['model.set', { model: 'unknown/model' }], ['model.set', { model: 'demo/large', agent: 'private' }],
    ['agent.remove', { agent: 'main' }], ['agent.remove', { agent: 'private' }],
    ['agent.add', { agent: '../editor' }], ['skill.enable', { skill: 'notes.env' }],
    ['upgrade', { version: 'latest' }], ['upgrade', { version: '2026.12.12' }],
    ['restore', { backup: '../../config' }],
  ]) assert.equal((await send(kind, args)).ok, false, kind);
  assert.ok(calls.every(([, verb]) => !['set','add','unset','restart','start'].includes(verb)));
  assert.ok(calls.every(([cmd]) => !['update','config'].includes(cmd)));
});

test('approved actions use fixed CLI arguments and refresh the discovered agent intersection', async t => {
  const { machine, send, calls } = fixture(t);
  for (const [kind, args] of [
    ['gateway.restart'], ['model.set', { model: 'demo/large' }],
    ['agent.add', { agent: 'editor', model: 'demo/large' }],
    ['model.set', { model: 'demo/large', agent: 'editor' }],
    ['skill.enable', { skill: 'notes' }], ['upgrade', { version: '2026.12.16' }],
  ]) assert.equal((await send(kind, args)).ok, true, kind);
  assert.deepEqual(machine.roster, ['main','editor']);
  assert.equal(machine.snapshot.skills[0].enabled, true);
  assert.equal(machine.snapshot.version, '2026.12.16');
  assert.deepEqual(calls.find(a => a[0] === 'update'), ['update','--tag','2026.12.16','--no-restart','--yes','--json']);
  assert.ok(calls.some(a => a[2] === 'agents.entries.editor.model' && a[4] === '--strict-json'));
  assert.equal((await send('agent.remove', { agent: 'editor' })).ok, true);
  assert.ok(calls.some(a => a.join(' ') === 'config unset agents.entries.editor'));
  assert.ok(!calls.some(a => a.includes('delete')));
  assert.deepEqual(machine.roster, ['main']);
});

test('a negative health response cannot confirm Gateway stop while the port is busy or a service still runs', async t=>{
  const {state,send}=fixture(t);
  state.port='busy';
  assert.equal((await send('gateway.stop')).ok,false);
  state.statusReply={port:{status:'free'},service:{runtime:{status:'running'}}};
  assert.equal((await send('gateway.stop')).ok,false);
  state.statusReply={port:{status:'free'},ok:false,error:'unconfirmed'};
  assert.equal((await send('gateway.stop')).ok,false);
  state.statusReply={port:{status:'free'},service:{runtime:{status:'stopped'}}};
  assert.equal((await send('gateway.stop')).ok,true);
});

test('config restoration requires free port, stopped gateway, local verified backup and CLI validation', async t => {
  const { machine, send, state, path, directory } = fixture(t);
  const original = readFileSync(path, 'utf8');
  assert.equal((await send('backup')).ok, true);
  const backup = machine.snapshot.backups[0];
  const local = directory + '/.local/config-backups/mini/' + backup;
  assert.equal(statSync(local).mode & 0o777, 0o600);
  writeFileSync(path, '{}');
  assert.equal((await send('restore', { backup })).ok, false);
  assert.equal((await send('gateway.stop')).ok, true);
  state.port = 'busy';
  assert.equal((await send('restore', { backup })).ok, false);
  state.port = 'free';
  state.invalid = true;
  const failed = await send('restore', { backup });
  assert.equal(failed.ok, false);
  assert.ok(!failed.message.includes('private-value'));
  assert.equal(readFileSync(path, 'utf8'), '{}');
  state.invalid = false;
  assert.equal((await send('restore', { backup })).ok, true);
  assert.equal(readFileSync(path, 'utf8'), original);
  writeFileSync(local, '{"body":"corrupt"}');
  assert.equal((await send('restore', { backup })).ok, false);
  assert.equal(readFileSync(path, 'utf8'), original);
});

test('heartbeat repeats a receipt until acknowledged, with one simulated action per instance', async t => {
  const receipts = [];
  const instances = new Set();
  const op = { id: randomUUID(), kind: 'backup', args: {} };
  let snapshots = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    instances.add(body.instance);
    const data = { ok: true };
    if (req.url.endsWith('claim')) data.job = null;
    else {
      assert.equal(body.machine.managed, true);
      assert.equal(body.machine.skills[0].eligible, true);
      assert.match(body.machine.error, /模拟/);
      snapshots = body.machine.backups.length;
      if (body.receipt) {
        receipts.push(body.receipt);
        if (receipts.length >= 2) data.ack = body.receipt.id;
      } else if (!receipts.length) data.command = op;
    }
    res.end(JSON.stringify(data));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const worker = startWorker({ id: 'demo', token: 'x'.repeat(32), url: 'http://127.0.0.1:' + server.address().port,
    mock: true, agents: ['main'], slots: 1, heartbeatMs: 20, intervalMs: 10 });
  t.after(async () => {
    await worker.stop();
    await new Promise(resolve => server.close(resolve));
  });
  for (let i = 0; i < 150 && receipts.length < 2; i++) await sleep(20);
  assert.equal(snapshots, 1);
  assert.equal(receipts.length, 2);
  assert.equal(receipts[0].ok, true);
  assert.equal(receipts[0].id, op.id);
  assert.deepEqual(receipts[0], receipts[1]);
  assert.equal(instances.size, 1);
  assert.match([...instances][0], /^[0-9a-f-]{36}$/);
});

test('agent skill inventory uses each workspace independently and distinguishes scope from visibility', async t => {
  const { machine, state, calls } = fixture(t);
  const [main, other] = (await machine.refresh()).agents;
  assert.equal(main.isDefault, true);
  assert.equal(other.isDefault, false);
  assert.deepEqual(main.skills, [
    { name: 'notes', enabled: false, eligible: false, editable: true },
    { name: 'weather', enabled: true, eligible: true, editable: false },
  ]);
  assert.deepEqual(other.skills, [{ name: 'journal', enabled: true, eligible: true, editable: false }]);
  for (const agent of ['main','private']) {
    assert.ok(calls.some(cmd => cmd.join(' ') === 'skills list --agent ' + agent + ' --json'));
  }
  state.scopes.main[1].modelVisible = false;
  state.fail = 'private';
  const partial = await machine.refresh();
  assert.equal(partial.ready, true);
  assert.equal(partial.agents[0].skills[1].enabled, true);
  assert.equal(partial.agents[0].skills[1].eligible, false);
  assert.equal(partial.agents[1].skills, null);
  assert.ok(!JSON.stringify(partial).includes('private-value'));
  state.fail = undefined;
  state.wrong = 'private';
  assert.equal((await machine.refresh()).agents[1].skills, null);
  state.wrong = undefined;
  delete state.scopes.private[0].blockedByAgentFilter;
  assert.equal((await machine.refresh()).agents[1].skills, null);
});

test('skill replacement preserves locked items, uses a conditional write and verifies the selected agent', async t => {
  const { machine, state, calls, send } = fixture(t);
  const set = skills => send('agent.skills', { agent: 'main', skills });
  for (const list of [[], ['notes'], ['weather','journal'], ['weather','notes','notes'], ['../notes']]) {
    assert.equal((await set(list)).ok, false);
  }
  assert.equal((await send('agent.skills', { agent: 'private', skills: [] })).ok, false);
  state.fail = 'main';
  assert.equal((await set(['weather','notes'])).ok, false);
  state.fail = undefined;
  assert.equal(calls.some(([cmd,verb]) => cmd === 'config' && verb === 'set'), false);
  assert.equal((await set(['weather','notes'])).ok, true);
  assert.deepEqual(calls.find(a => a[1] === 'set'), [
    'config','set','agents.entries.main.skills','["weather","notes"]','--strict-json','--expect-current-json','["weather"]',
  ]);
  assert.equal(machine.snapshot.agents[0].skills[0].eligible, true);
  assert.deepEqual(machine.snapshot.agents[1].skills.map(s => s.name), ['journal']);
  assert.deepEqual(state.filters.main, ['weather','notes']);
  state.wrongReadback = true;
  assert.equal((await set(['weather'])).ok, false);
});

test('empty scope is explicit, preserves other agents and never guesses unavailable data', async t => {
  const { machine, state, send, calls } = fixture(t);
  state.scopes.main = [{ name: 'notes', eligible: true, blockedByAgentFilter: false, modelVisible: true }];
  delete state.filters.main;
  assert.equal((await send('agent.skills', { agent: 'main', skills: [] })).ok, true);
  assert.ok(calls.some(a => a.join(' ') === 'config set agents.entries.main.skills [] --strict-json --expect-current-absent'));
  assert.equal(machine.snapshot.agents[0].skills[0].enabled, false);
  assert.equal(machine.snapshot.agents[1].skills[0].enabled, true);
  state.filters.main = ['missing-skill'];
  assert.equal((await send('agent.skills', { agent: 'main', skills: ['notes'] })).ok, false);
});

test('large rosters rotate a bounded sample and require matching model readback', async t => {
  const { machine, state, calls, send, directory } = fixture(t);
  for (let i=0; i<12; i++) state.agents.push({ id: 'node' + i, workspace: directory + '/node' + i });
  const sample = await machine.refresh();
  assert.equal(calls.filter(c => c[2] === '--agent').length, 8);
  assert.equal(sample.agents.filter(a => a.skills === null).length, 6);
  assert.equal((await machine.refresh()).agents.filter(a => a.skills === null).length, 0);
  state.wrongModel = true;
  assert.equal((await send('model.set',{agent:'main',model:'demo/large'})).ok, false);
});

test('adding the 512th member is verifiable, adding the 513th is refused before a backup or any configuration change', async t => {
  const { machine, state, calls, send } = fixture(t);
  const add = () => send('agent.add', {agent:'editor',model:'demo/large'});
  state.agents = Array.from({length:512}, (_,i) => ({id:i ? 'id'+i : 'main',isDefault:!i}));
  const full = await add();
  assert.equal(full.ok,false);
  assert.match(full.message,/512/);
  assert.ok(calls.every(([cmd,verb]) => cmd !== 'config' && verb !== 'add'));
  assert.equal(machine.snapshot.agents.length,512);
  state.agents.pop();
  assert.equal((await add()).ok,true);
  assert.equal(machine.snapshot.agents.length,512);
  assert.equal(machine.snapshot.agents.at(-1).id,'editor');
  assert.deepEqual(machine.roster,['main','editor']);
  assert.equal((await send('agent.remove',{agent:'editor'})).ok,true);
  assert.equal(machine.snapshot.agents.length,511);
  assert.deepEqual(machine.roster,['main']);
  const demo = createMachine({id:'demo',agents:state.agents.slice(0,256).map(a=>a.id),mock:true});
  const refused = await demo.command({id:randomUUID(),kind:'agent.add',args:{agent:'editor'}});
  assert.equal(refused.ok,false);
  assert.match(refused.message,/256/);
  assert.equal(demo.roster.length,256);
});

test('mock scopes and global switches vary independently across agents', async () => {
  const machine = createMachine({ id: 'demo', agents: ['writer','reviewer'], mock: true });
  const set = (kind, args) => machine.command({ id: randomUUID(), kind, args });
  assert.equal((await set('agent.skills', { agent: 'writer', skills: [] })).ok, true);
  assert.deepEqual(machine.snapshot.agents.map(a => a.skills[0].eligible), [false,true]);
  await set('skill.disable', { skill: 'demo' });
  assert.deepEqual(machine.snapshot.agents.map(a => a.skills[0].eligible), [false,false]);
  await set('skill.enable', { skill: 'demo' });
  assert.deepEqual(machine.snapshot.agents.map(a => a.skills[0].eligible), [false,true]);
});

test('loss of controller contact during local inspection stops before the configuration write', async t => {
  const { machine, calls, state } = fixture(t);
  const before = state.agents.find(a => a.id === 'main').model;
  const outcome = await machine.command({id:'change',kind:'model.set',
    args:{agent:'main',model:'demo/large'}}, () => !calls.some(([cmd,verb]) => cmd === 'config' && verb === 'get'));
  assert.ok(calls.some(([cmd,verb]) => cmd === 'config' && verb === 'get'));
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /心跳.*未执行/);
  assert.equal(calls.some(([cmd,verb]) => cmd === 'config' && verb === 'set'), false);
  assert.equal(state.agents.find(a => a.id === 'main').model, before);
});

test('authorized package activation restarts the serving gateway once and checks both versions',async t=>{
  const {state,machine,send,calls}=fixture(t);
  state.trial={};
  const r=await send('upgrade',{version:'2026.12.16'});
  assert.equal(r.ok,true);
  assert.match(r.message,/已激活/);
  assert.deepEqual(machine.snapshot.upgradeVersions,['2026.12.12','2026.12.16']);
  assert.equal(machine.snapshot.version,'2026.12.16');
  assert.deepEqual(calls.filter(a=>a[0]==='gateway'),[['gateway','restart','--json']]);
  assert.equal(calls.filter(a=>a[0]==='update'&&a[1]==='status').length,2);
});
test('upgrade cannot activate an unrelated or expanded trial, or start a stopped gateway',async t=>{
  for(const trial of [{runId:'other'},{version:'2026.12.17'},{acceptCapabilities:true},{phase:'failed'},{}]){
    const {state,send,calls}=fixture(t);
    state.trial=trial;
    if(!Object.keys(trial).length)state.active=false;
    const r=await send('upgrade',{version:'2026.12.16'});
    assert.equal(r.ok,false);
    assert.match(r.message,/未重启/);
    assert.ok(!calls.some(a=>a[0]==='gateway'));
  }
});
test('upgrade fails closed when control is lost during staging or the serving version differs',async t=>{
  const {state,machine,calls}=fixture(t);
  state.trial={};
  const args={version:'2026.12.16'};
  const r=await machine.command({kind:'upgrade',id:randomUUID(),args},()=>!state.staged);
  assert.equal(r.ok,false);
  assert.ok(!calls.some(a=>a[0]==='gateway'));
  const other=fixture(t);
  other.state.trial={};
  other.state.wrongGateway=true;
  assert.equal((await other.send('upgrade',args)).ok,false);
});
test('prerelease CLI output is not a verified stable version',async t=>{
  const {state,machine,send,calls}=fixture(t);
  state.version='2026.12.15-rc.1';
  await machine.refresh();
  assert.equal(machine.snapshot.version,'');
  assert.equal((await send('upgrade',{version:'2026.12.16'})).ok,false);
  assert.ok(!calls.some(a=>a[0]==='update'));
});
