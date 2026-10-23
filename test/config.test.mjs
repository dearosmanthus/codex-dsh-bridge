import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import {preparePatch,resolveWorkerRoutes} from '../src/config.mjs';

const catalog={providers:{
  'rootprovider':{apiKeyEnv:'ROOT_EXAMPLE_KEY',api:'openai-completions',baseURL:'https://secondary.example/v1',
    models:[{id:'model-root',name:'model-root'}]},
  worker:{apiKeyEnv:'WORKER_EXAMPLE_KEY',api:'openai-completions',baseURL:'https://worker.example/v1',displayName:'Worker provider',
    models:[{id:'model-worker',name:'Worker test model'},{id:'model-fast',name:'Fast test model'},{id:'model-video',name:'Video test model'}]},
  secondary:{apiKeyEnv:'SECONDARY_EXAMPLE_KEY',api:'openai-completions',baseURL:'https://secondary.example/v1',
    models:[{id:'model-secondary',name:'model-secondary'}]}
}};

function fixture(config={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-bridge-config-'));
  const desktopConfig=path.join(dir,'cordis.patch.yml');
  fs.writeFileSync(desktopConfig,YAML.stringify([{id:'llm-pi-ai',config:{providers:catalog.providers}}]));
  const runDir=path.join(dir,'run');fs.mkdirSync(runDir);
  return {dir,runDir,config:{desktopConfig,credentialsPath:path.join(dir,'.credentials.yaml'),...config}};
}

function readPatch(file){return YAML.parse(fs.readFileSync(file,'utf8'));}

test('root and exact worker routes are injected as official per-route subagent tools',()=>{
  const {runDir,config}=fixture({workerRoutes:[{provider:'worker',model:'model-worker'},{provider:'secondary',model:'model-secondary'}]});
  const patch=readPatch(preparePatch(config,runDir,'rootprovider','model-root'));
  const providers=patch.find(row=>row.id==='llm-pi-ai').config.providers;
  assert.deepEqual(Object.keys(providers).sort(),['rootprovider','secondary','worker']);
  assert.equal(providers.worker.models.length,3); // definition is copied whole, but only allowlisted routes get tools
  assert.equal(providers.worker.apiKey,undefined);
  assert.equal(providers.worker.headers,undefined);
  const tools=patch.find(row=>Array.isArray(row.insert)).insert;
  assert.equal(tools.length,2);
  assert.deepEqual(tools.map(t=>({name:t.name,toolName:t.config.toolName,provider:t.config.provider,
    route:t.config.agentOptions})),[
    {name:'@deepseek-ai/dsh-tool-subagent',toolName:'subagent_worker_model_worker',provider:'spawn',route:{provider:'worker',model:'model-worker'}},
    {name:'@deepseek-ai/dsh-tool-subagent',toolName:'subagent_secondary_model_secondary',provider:'spawn',route:{provider:'secondary',model:'model-secondary'}}
  ]);
  // modelSelectionSettings is NOT used: the sdk profile mounts tool-subagent unscoped.
  assert.equal(tools.some(t=>t.config.modelSelectionSettings),false);
  assert.equal(patch.some(row=>row.id==='subagent-model-selection-settings'),false);
});

test('unknown, duplicate, malformed and non-exact worker routes are rejected',()=>{
  const cases=[
    [[{provider:'worker',model:'nope'}],/Unknown configured DSH worker route: worker\/nope/],
    [[{provider:'missing',model:'model-worker'}],/Unknown configured DSH worker route provider: missing/],
    [[{provider:'worker',model:'model-worker'},{provider:'worker',model:'model-worker'}],/repeats route worker\/model-worker/],
    [[{provider:'worker',model:'model-worker',reasoningEffort:'low'}],/unsupported fields/],
    [[{provider:'worker'}],/requires non-empty string provider and model/],
    ['worker/model-worker',/must be an array/],
    [[null],/must be an exact/]
  ];
  for (const [workerRoutes,expected] of cases) {
    const {runDir,config}=fixture({workerRoutes});
    assert.throws(()=>preparePatch(config,runDir,'rootprovider','model-root'),expected);
  }
});

test('no workerRoutes keeps subagent route tools off',()=>{
  const {runDir,config}=fixture();
  const patch=readPatch(preparePatch(config,runDir,'rootprovider','model-root'));
  assert.equal(patch.some(row=>Array.isArray(row.insert)),false);
  assert.deepEqual(Object.keys(patch.find(row=>row.id==='llm-pi-ai').config.providers),['rootprovider']);
});

test('provider with inline credentials or unnamed credential reference is refused',()=>{
  catalog.providers.worker.apiKey='sk-inline';
  try {
    const {runDir,config}=fixture({workerRoutes:[{provider:'worker',model:'model-worker'}]});
    assert.throws(()=>preparePatch(config,runDir,'rootprovider','model-root'),/inline credentials/);
  } finally {delete catalog.providers.worker.apiKey;}
  catalog.providers.worker.apiKeyEnv='';
  try {
    const {runDir,config}=fixture({workerRoutes:[{provider:'worker',model:'model-worker'}]});
    assert.throws(()=>preparePatch(config,runDir,'rootprovider','model-root'),/named DSH credential reference/);
  } finally {catalog.providers.worker.apiKeyEnv='WORKER_EXAMPLE_KEY';}
});

test('resolveWorkerRoutes defaults to an empty explicit allowlist',()=>{
  const {config}=fixture();
  assert.deepEqual(resolveWorkerRoutes(config),[]);
});

test('two allowlisted test routes yield exactly two exact route tools and no media route',()=>{
  const {runDir,config}=fixture({workerRoutes:[
    {provider:'rootprovider',model:'model-root'},
    {provider:'worker',model:'model-fast'}
  ]});
  const patch=readPatch(preparePatch(config,runDir,'rootprovider','model-root'));
  const tools=patch.find(row=>Array.isArray(row.insert)).insert;
  assert.deepEqual(tools.map(t=>t.config.agentOptions),[
    {provider:'rootprovider',model:'model-root'},
    {provider:'worker',model:'model-fast'}
  ]);
  assert.deepEqual(tools.map(t=>t.config.provider),['spawn','spawn']);
  assert.equal(tools.some(t=>/imagine|video|image|gpt/i.test(t.config.toolName)),false);
});
