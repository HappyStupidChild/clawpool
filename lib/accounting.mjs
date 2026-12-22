// Prices are operator-supplied USD per million tokens. The worker never
// determines the charge and sends no provider response beyond these fields.
const buckets = ['input', 'output', 'cacheRead', 'cacheWrite'];
const isMap = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const modelKey = /^[a-zA-Z0-9_.:-]{1,100}\/[a-zA-Z0-9_.:/@+-]{1,200}$/;
const count = x => Number.isSafeInteger(x) && x >= 0;

export function usageDetails(usage, provider = usage?.provider, model = usage?.model) {
  if (!isMap(usage)) return;
  const result = {};
  for (const key of [...buckets, 'total']) {
    if (usage[key] === undefined) continue;
    if (!count(usage[key])) return;
    result[key] = usage[key];
  }
  if (!Object.keys(result).length) return;
  if (typeof provider === 'string' && typeof model === 'string' &&
      !provider.includes('/') && modelKey.test(provider + '/' + model)) {
    result.provider = provider;
    result.model = model;
  }
  return result;
}

function config(env, key, valid) {
  if (!env[key]) return new Map();
  let value;
  try { value = JSON.parse(env[key]); } catch { /* Report the field, never the raw environment. */ }
  if (!isMap(value) || !Object.entries(value).every(([k, v]) => valid(k, v))) {
    throw Error(`请检查 ${key} 的 JSON 配置，参见 docs/accounting.md`);
  }
  return new Map(Object.entries(value));
}

export function validRates(key, rate) {
  return modelKey.test(key) && isMap(rate) && Object.hasOwn(rate, 'input') && Object.hasOwn(rate, 'output') &&
    Object.entries(rate).every(([k, v]) => buckets.includes(k) && Number.isFinite(v) && v >= 0);
}

export class Accounting {
  constructor(pool, env = process.env) {
    this.pool = pool;
    this.departments = config(env, 'AGENT_DEPARTMENTS', (key, label) =>
      /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(key) && typeof label === 'string' &&
      label.trim()===label && label.length>0 && label.length<=100 &&
      label.isWellFormed() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label));
    this.nodeDepartments=config(env,'NODE_AGENT_DEPARTMENTS',(key,label)=>
      /^[a-zA-Z0-9][\w-]{0,63}\/[a-zA-Z0-9][\w-]{0,63}$/.test(key) &&
      typeof label==='string' && label.trim()===label && label.length>0 && label.length<=100 &&
      label.isWellFormed() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label));
    this.rates = config(env, 'MODEL_RATES', validRates);
    pool.db.exec(`
      CREATE TABLE IF NOT EXISTS usage_runs (
        jobId TEXT, attempt INTEGER, agent TEXT, ok INTEGER, recordedAt INTEGER,
        provider TEXT, model TEXT, input INTEGER, output INTEGER,
        cacheRead INTEGER, cacheWrite INTEGER, tokens INTEGER,
        PRIMARY KEY (jobId,attempt)
      );
      CREATE TABLE IF NOT EXISTS usage_nodes(jobId TEXT,attempt INTEGER,node TEXT NOT NULL,PRIMARY KEY(jobId,attempt));
      CREATE INDEX IF NOT EXISTS usage_groups ON usage_runs(agent,provider,model);
    `);
  }

  // Call after finish in the same transaction. Resolve job identity and
  // attempt number from the accepted lease, not worker-supplied metadata.
  record({ id, jobId, ok, uncertain, usage }) {
    const target=this.pool.sql(`SELECT id jobId,attempts attempt,node,coalesce(assignedAgent,agent) agent
      FROM jobs LEFT JOIN routing ON routing.job=jobs.id WHERE id=? AND node=?`).get(jobId,id);
    if(target) this.#record(target,uncertain ? null : +ok,usage,this.pool.clock());
  }

  // A later attempt may already have completed on another Mac or Agent.
  // Never use the current assignment or improve historical outcome totals.
  recordLate({id,jobId,usage},attempt,receivedAt) {
    const target=this.pool.sql(`SELECT jobId,attempt,node,agent FROM job_attempts
      WHERE jobId=? AND attempt=? AND node=? AND outcome='uncertain'`).get(jobId,attempt,id);
    if(target) return this.#record(target,null,usage,receivedAt);
  }

  #record({jobId,attempt,node,agent},ok,usage,recordedAt) {
    const fields = usageDetails(usage) ?? {};
    const { provider = null, model = null, input, output, cacheRead = 0, cacheWrite = 0 } = fields;
    const sum = input + output + cacheRead + cacheWrite;
    const tokens = fields.total ?? (count(sum) ? sum : null);
    const detailed = count(sum) && tokens === sum;
    const added=this.pool.sql(`INSERT INTO usage_runs
      (jobId,attempt,agent,ok,recordedAt,provider,model,input,output,cacheRead,cacheWrite,tokens)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(jobId,attempt) DO NOTHING RETURNING tokens`).get(
      jobId,attempt,agent,ok,recordedAt,provider,model,
      detailed ? input : null, detailed ? output : null,
      detailed ? cacheRead : null, detailed ? cacheWrite : null, tokens);
    if(added){
      this.pool.sql('INSERT INTO usage_nodes(jobId,attempt,node) VALUES(?,?,?)').run(jobId,attempt,node);
      this.pool.ledger?.record(jobId,attempt,recordedAt);
    }
    return added;
  }

  report(byNode=false) {
    const rows = new Map();
    const groups = this.pool.sql(`SELECT ${byNode==='app'?'appId':byNode==='pair'?"node || '/' || agent":byNode?'node':'agent'} AS agent,provider,model,count(*) n,coalesce(sum(ok),0) succeeded,count(*)-count(ok) uncertain,
      count(tokens) known,total(tokens) tokens,count(input) detailed,
      total(input) input,total(output) output,total(cacheRead) cacheRead,total(cacheWrite) cacheWrite
      FROM usage_runs ${byNode==='app'?'JOIN app_jobs ON app_jobs.job=usage_runs.jobId':byNode?'JOIN usage_nodes USING(jobId,attempt)':''}
      GROUP BY 1,provider,model ORDER BY 1`);
    for (const r of groups.iterate()) {
      const row = rows.get(r.agent) ?? {
        agent: r.agent, department: this.departments.get(r.agent) ?? '未分组',
        succeeded: 0, failed: 0, tokens: 0, costUsd: 0,
      };
      row.succeeded += r.succeeded;
      row.failed += r.n - r.succeeded - r.uncertain;
      if(r.uncertain) row.uncertain=(row.uncertain??0)+r.uncertain;
      row.tokens = row.tokens !== null && r.known === r.n && count(row.tokens + r.tokens)
        ? row.tokens + r.tokens : null;
      const rate = r.provider && this.rates.get(r.provider + '/' + r.model);
      if (!rate || r.detailed !== r.n || row.tokens === null ||
          buckets.some(key => r[key] > 0 && rate[key] === undefined)) {
        row.costUsd = null;
      } else if (row.costUsd !== null) {
        const total = buckets.reduce((sum, key) => sum + r[key] * (rate[key] ?? 0), 0);
        const price = row.costUsd + total / 1_000_000;
        row.costUsd = Number.isFinite(price) ? price : null;
      }
      rows.set(r.agent, row);
    }
    return [...rows.values()];
  }
}
