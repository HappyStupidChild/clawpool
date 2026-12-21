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
    'web/private/index.html','web/.env.js','lib/../lib/http.mjs','observability/grafana/private.json'
  ])assert.equal(runtimeFile(file),false,file);
  for(const file of [
    'server.mjs','worker.mjs','web/manifest.webmanifest','web/touch.png','lib/http.mjs',
    'ops/init.mjs','ops/enroll.mjs','integrations/openapi.json','connectors/package-lock.json',
    'upstream/npm/openclaw/package-lock.json','upstream/npm/paperclipai/package-lock.json'
  ])assert.equal(runtimeFile(file),true,file);
});
