import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const cli=path.join(root,'bin','codex-dsh-bridge.mjs');
const invoke=(...args)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:15000,windowsHide:true});

test('public CLI help works without an installed configuration',()=>{
  const result=invoke('--help');assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/preview by default/);assert.match(result.stdout,/with-global-rule/);
});

test('public CLI reports an incomplete --config argument without a stack trace',()=>{
  const result=invoke('doctor','--config');assert.equal(result.status,1);
  assert.match(result.stderr,/--config requires a file/);assert.doesNotMatch(result.stderr,/at file:/);
});

test('public CLI doctor traverses MCP with explicit config and no model requests',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'codex-dsh-cli-'));
  t.after(()=>{
    assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('codex-dsh-cli-'));
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const credentials=path.join(dir,'credentials.yaml');fs.writeFileSync(credentials,'not valid credentials: not used');
  const desktop=path.join(dir,'desktop.yaml');
  fs.writeFileSync(desktop,'- id: llm-pi-ai\n  config:\n    providers:\n      example:\n        apiKeyEnv: EXAMPLE_CREDENTIAL\n        models:\n          - id: example-model\n');
  const config=path.join(dir,'config.json');
  const value={executable:process.execPath,entrypoint:cli,desktopConfig:desktop,credentialsPath:credentials,defaultProvider:'example',defaultModel:'example-model',stateDir:path.join(dir,'state'),home:path.join(dir,'runtime')};
  fs.writeFileSync(config,JSON.stringify(value));
  const result=invoke('doctor','--config',config);assert.equal(result.status,0,result.stderr);
  const report=JSON.parse(result.stdout);assert.equal(report.ok,true);assert.equal(report.defaultRoute.provider,'example');
  assert.equal(fs.existsSync(value.home),false);assert.equal(fs.readdirSync(value.stateDir).length,0);
  value.defaultModel='missing-model';fs.writeFileSync(config,JSON.stringify(value));
  const failure=invoke('doctor','--config',config);assert.equal(failure.status,1,failure.stderr);
  assert.equal(JSON.parse(failure.stdout).ok,false);
});
