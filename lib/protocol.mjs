// Shared by the self-contained Worker archive and the controller.
export const releaseVersion = '1.0.0-rc.102';
export const onlineMs = 20_000;
export const trialPrompt = '只回复 CLAWPOOL_OK，不要调用工具或修改任何数据。';

// This is a display label, never a local path. The receiving Worker creates
// the actual location. No executable or macro-enabled extension is assigned.
export const artifactMaxBytes = 1024 * 1024;
export function validPublishName(name) {
  return typeof name === 'string' && name.length <= 100 && name.trim() === name && name.isWellFormed() &&
    !/[\\/:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) &&
    /^.+\.(?:pdf|docx|xlsx|pptx|png|jpg|jpeg|txt|md|csv|json)$/i.test(name);
}

export function validArtifact(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== 2 ||
      !Object.hasOwn(item,'name') || !Object.hasOwn(item,'data') || !validPublishName(item.name)) return false;
  const {data} = item;
  if (typeof data !== 'string' || !data || data.length % 4 ||
      data.length > Math.ceil(artifactMaxBytes / 3) * 4) return false;
  const bytes = Buffer.from(data,'base64');
  return bytes.length > 0 && bytes.length <= artifactMaxBytes && bytes.toString('base64') === data;
}

// A package tag such as "latest" can change between approval and execution.
export const openClawRelease = s => typeof s === 'string' && /^20\d\d\.\d{1,2}\.\d{1,2}(?:-\d{1,4})?$/.test(s);
export function newerOpenClaw(current,target) {
  if(!openClawRelease(current)||!openClawRelease(target))return false;
  const parts=s=>s.split(/[.-]/).map(Number);
  const a=parts(current),b=parts(target);
  for(let i=0;i<4;i++) {
    const difference=(b[i]??0)-(a[i]??0);
    if(difference)return difference>0;
  }
  return false;
}
export function upgradeList(values) {
  return Array.isArray(values)&&values.length<=128&&values.every(openClawRelease)
    ? [...new Set(values)] : [];
}

// OpenClaw exposes both a configured label and a workspace identity.
// Only an allowlisted display name crosses the Worker boundary, never a path or an ID replacement.
export function agentDisplay(entry) {
  const labels = [entry.name,entry.identityName].filter(v=>typeof v==='string'&&v.length<=128&&v.isWellFormed())
    .map(v=>v.trim().normalize('NFC')).filter(v=>v&&v!==entry.id&&[...v].length<=64&&
      !/[\p{Cc}\p{Cf}<>/\\=@]|[A-Za-z0-9_-]{30}/u.test(v));
  const name=labels.find(v=>/\p{Script=Han}/u.test(v))||labels[0];
  return name ? {name} : {};
}

// Skill names are distinct from Worker and Agent IDs. Keep the same grammar in web/portal.js.
export function validSkillName(value) {
  return typeof value==='string' && value.length<=100 &&
    /^[A-Za-z0-9\p{Unified_Ideograph}][A-Za-z0-9\p{Unified_Ideograph}_.-]*$/u.test(value) &&
    !value.includes('..') && !['constructor','prototype','__proto__'].includes(value.toLowerCase());
}

// Inventory and dispatch are separate lists in a heartbeat. A mock Worker
// grants every simulated member, so both limits apply to its inventory.
export const maxInventoryAgents = 512;
export const maxWorkerLabels = 256; // Per configured list (AGENTS and TAGS).
export const agentInventoryLimit = mock => mock ? maxWorkerLabels : maxInventoryAgents;
export const isReleaseVersion = value => typeof value === 'string' &&
  /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-rc\.\d{1,5})?$/.test(value);

// Keep the existing Worker wire format. Older controllers also display the
// marker, and new controllers can recognise text clipped by older Workers.
const outputLimit=64_000;
const suffix={
  truncated:'\n[结果过长，已截断]',
  omitted:'\n[仅返回文本，附件未传输]',
  invalid:'\n[文本含无效字符，已替换]'
};

export function outputWarning(text){
  if(typeof text!=='string'||!text.trim())return 'empty';
  for(const key of Object.keys(suffix))if(text.endsWith(suffix[key]))return key;
  return text.includes('\0')||!text.isWellFormed()?'invalid':'';
}

export function deliveredText(text,hasMedia=false){
  if(text.includes('\0')||!text.isWellFormed())
    text=text.replaceAll('\0','�').toWellFormed()+suffix.invalid;
  if(hasMedia)text+=suffix.omitted;
  if(text.length<=outputLimit)return text;
  const cut=outputLimit-suffix.truncated.length;
  return text.slice(0,cut-(/[\uD800-\uDBFF]/.test(text[cut-1])?1:0))+suffix.truncated;
}

// SQLite TEXT containing a NUL may be read as just a prefix in earlier
// runtimes. Read the full byte sequence for these old rows without rewriting it.
export function storedText(bytes){
  return deliveredText(Buffer.from(bytes??[]).toString('utf8'));
}
