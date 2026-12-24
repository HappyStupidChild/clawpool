// Only parse source files and descriptors. No app imports, client calls,
// database, request fixtures or actions on real applications.
import {readFileSync,readdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const root=join(import.meta.dirname,'..');
const read=path=>readFileSync(join(root,path),'utf8');
const files=['lib/http.mjs','lib/apps.mjs','lib/app-http.mjs','lib/app-forms.mjs','lib/app-grants.mjs','lib/mcp.mjs',
  'web/api-center.js','web/portal.js','web/app-grants.js','web/admin.js','web/navigation.js','web/app.js','web/quick-items.js',
  'integrations/agent-client.mjs','integrations/agent-cli.mjs','integrations/mcp.mjs','qa/api-center-gallery.mjs'];
for(const f of files)execFileSync(process.execPath,['--check',join(root,f)]);
const examples='integrations/examples/';
const py=readdirSync(join(root,examples)).filter(v=>v.endsWith('.py'));
for(const f of py)execFileSync('python3',['-I','-B','-c','import ast,sys; ast.parse(sys.stdin.read())'],{input:read(examples+f)});
const n8n=JSON.parse(read(examples+'n8n.json'));
const code=n8n.nodes.filter(n=>n.parameters.jsCode);
assert(code.length);
for(const n of code)execFileSync(process.execPath,['--check','--input-type=module'],{input:'async function parseOnly(){\n'+n.parameters.jsCode+'\n}'});
const spec=JSON.parse(read('integrations/openapi.json'));
const props=spec.components.schemas.Capability.properties.form.properties;
assert.deepEqual(props.fields.items.properties.type.enum,['text','integer','choice','boolean']);
assert.deepEqual(props.mode.enum,['optional','required']);
assert.deepEqual(spec.paths['/api/v1/jobs'].post.requestBody.content['application/json'].schema.required,['capability','prompt','requestId']);
for(const [,ref] of JSON.stringify(spec).matchAll(/"\$ref":"#\/([^"]+)"/g)){
  let pointer=spec;
  for(const key of ref.split('/')){assert(Object.hasOwn(pointer,key),ref);pointer=pointer[key];}
}
const browser=read('web/api-center.js');
for(const path of ['view','publish'])assert(browser.includes("request('app-forms/"+path+"'"));
assert.deepEqual([...browser.matchAll(/\brequest\('([^']+)/g)].map(m=>m[1]).sort(),['app-forms/publish','app-forms/view']);
assert(!/\b(?:fetch|XMLHttpRequest|WebSocket|localStorage)\b/.test(browser));
for(const s of ['api-center.css','api-center.js']){
  assert(read('lib/http.mjs').includes("['/"+s+"',"));
  assert(read('web/index.html').includes('"/'+s+'"'));
}
assert(read('lib/mcp.mjs').includes("case 'clawpool_submit_form':"));
assert(read('integrations/agent-client.mjs').includes('async submitForm(args)'));
assert(read('integrations/examples/clawpool.py').includes('def submit_form('));
console.log('Static only · JS',files.length,'· Python',py.length,'· n8n sources',code.length,'· OpenAPI references, assets and declarations');
