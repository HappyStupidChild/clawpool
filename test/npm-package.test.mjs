import assert from 'node:assert/strict';
import test from 'node:test';
import {runtimeFile} from '../ops/npm-pack.mjs';

test('npm distribution rejects credentials, installed dependency trees and third-party checkouts',()=>{
  for(const file of [
    '.env','ops/server.env','ops/ntfy.json','ops/lan/server.key','ops/lan/root.crt',
    '.local/gh-config/hosts.yml','data/clawpool.db','data/snapshots/copy.cps',
    'connectors/connector.env','connectors/queue.env','connectors/node_modules/bullmq/package.json',
    'upstream/src/openclaw/package.json','upstream/npm/openclaw/node_modules/openclaw/package.json',
    'upstream/npm/openclaw/.npmrc','upstream/npm/private/package.json','ops/local.mjs',
    'web/private/index.html','web/.env.js','lib/../lib/http.mjs','observability/grafana/private.json',
    'docs/images/private.png','docs/internal.md','fleet/.local/weekly/AGENTS.md',
    'fleet/templates/custom/AGENTS.md','integrations/examples/custom.py','integrations/examples/openclaw/mcp.json'
  ])assert.equal(runtimeFile(file),false,file);
  for(const file of [
    'server.mjs','worker.mjs','web/manifest.webmanifest','web/touch.png','lib/http.mjs',
    'ops/init.mjs','ops/enroll.mjs','integrations/openapi.json','connectors/package-lock.json',
    'upstream/npm/openclaw/package-lock.json','upstream/npm/paperclipai/package-lock.json'
  ])assert.equal(runtimeFile(file),true,file);
});

test('npm runtime includes the operations documented for operators and platform integrators',()=>{
  for(const file of [
    '.gitignore','ops/.gitignore','observability/.gitignore','ops/worker-settings.mjs',
    '接入或启动执行机.command','配置执行机.command','执行机控制台.command','ops/worker-panel.mjs','ops/worker-preflight.mjs','lib/worker-network.mjs','lib/worker-share.mjs','lib/dispatch-settings.mjs','ops/worker-ui/index.html','ops/worker-ui/app.js','ops/worker-ui/style.css','ops/onboard.mjs',
    'fleet/manage.mjs','fleet/templates/analyst/AGENTS.md','fleet/templates/analyst/skills/brief-review/SKILL.md',
    'docs/acceptance.md','docs/recovery.md','docs/platforms.md','docs/operations.md','docs/usability-review.md',
    'docs/images/oncall.png','docs/images/oncall-observer-mobile.png','docs/images/oncall-model.png',
    'docs/images/oncall-modes-mobile.png','observability/observer.example.json',
    'docs/images/flows-mobile.png','docs/images/flow-canvas.png','docs/images/flow-canvas-mobile.png',
    'web/flow-canvas.js','web/flow-canvas.css','observability/clawpool.rules.test.yml',
    'integrations/examples/n8n.json','integrations/examples/openclaw/mcp.example.json',
    'integrations/examples/openclaw/clawpool/SKILL.md','integrations/examples/dify_submit.py',
    'integrations/examples/dify_result.py','integrations/examples/langchain_tools.py'
  ])assert.equal(runtimeFile(file),true,file);
});
