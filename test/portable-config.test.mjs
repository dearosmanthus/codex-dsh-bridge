import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import {
  DEFAULT_CONFIG_FILE,
  DEFAULT_DSH_HOME,
  DEFAULT_STATE_DIR,
  defaultConfigPath,
  loadConfig,
  normalizeConfig,
  providerCatalog,
} from '../src/config.mjs';
import {Broker} from '../src/broker.mjs';
import {DEFAULT_TASK_TYPES, TaskRouting} from '../src/task-routing.mjs';

function tempDir(t, prefix = 'dsh-portable-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function rawConfig(dir) {
  return {
    executable: './bin/node',
    entrypoint: './sdk/entry.mjs',
    desktopConfig: './desktop.yml',
    credentialsPath: './credentials.yaml',
    defaultProvider: 'provider-a',
    defaultModel: 'model-a',
    home: path.join(dir, 'dsh-home'),
    stateDir: path.join(dir, 'state'),
  };
}

function writeConfig(dir, raw = rawConfig(dir)) {
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(raw));
  return file;
}

function desktopFixture(dir, providers = {
  'provider-a': {
    apiKeyEnv: 'PROVIDER_A_KEY',
    api: 'openai-completions',
    baseURL: 'https://provider.invalid/v1',
    models: [{id: 'model-a'}],
  },
}) {
  const desktopConfig = path.join(dir, 'desktop.yml');
  fs.writeFileSync(desktopConfig, YAML.stringify([{id: 'llm-pi-ai', config: {providers}}]));
  return desktopConfig;
}

/** A config whose entrypoint lives inside an Electron app.asar archive. */
function archiveConfig(dir) {
  const desktopConfig = desktopFixture(dir);
  const credentialsPath = path.join(dir, 'credentials.yaml');
  const executable = path.join(dir, 'dsh-desktop.exe');
  fs.writeFileSync(credentialsPath, 'unused fixture content');
  fs.writeFileSync(executable, '');
  const entrypoint = path.join(dir, 'resources', 'app.asar', 'main', 'entry.mjs');
  const config = normalizeConfig({...rawConfig(dir), desktopConfig, credentialsPath, executable, entrypoint},
    path.join(dir, 'config.json'));
  return config;
}

test('normalizeConfig resolves relative paths against the config directory and expands home', (t) => {
  const dir = tempDir(t);
  const configDir = path.join(dir, 'nested');
  fs.mkdirSync(configDir);
  const file = path.join(configDir, 'config.json');
  const config = normalizeConfig({
    ...rawConfig(dir),
    home: '~/bridge-home',
    stateDir: '${HOME}/bridge-state',
  }, file);

  assert.equal(config.configFile, file);
  assert.equal(config.executable, path.join(configDir, 'bin', 'node'));
  assert.equal(config.entrypoint, path.join(configDir, 'sdk', 'entry.mjs'));
  assert.equal(config.desktopConfig, path.join(configDir, 'desktop.yml'));
  assert.equal(config.credentialsPath, path.join(configDir, 'credentials.yaml'));
  assert.equal(config.home, path.join(os.homedir(), 'bridge-home'));
  assert.equal(config.stateDir, path.join(os.homedir(), 'bridge-state'));
  assert.ok(path.isAbsolute(config.executable));
  assert.ok(path.isAbsolute(config.stateDir));
});

test('normalizeConfig applies user-directory defaults and a neutral empty allowlist', (t) => {
  const dir = tempDir(t);
  const raw = rawConfig(dir);
  delete raw.home;
  delete raw.stateDir;
  const config = normalizeConfig(raw, path.join(dir, 'config.json'));

  assert.equal(config.home, DEFAULT_DSH_HOME);
  assert.equal(config.stateDir, DEFAULT_STATE_DIR);
  assert.ok(config.home.startsWith(os.homedir()));
  assert.ok(config.stateDir.startsWith(os.homedir()));
  assert.equal(config.maxConcurrentTasks, 2);
  assert.equal(config.desktopProfileId, 'llm-pi-ai');
  assert.deepEqual(config.workerRoutes, []);
  assert.equal(Object.hasOwn(config, 'maxTokens'), false);
  assert.equal(Object.hasOwn(config, 'modelRoutingFile'), false);
});

test('required fields, unknown keys and unsafe numeric values are rejected with actionable text', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'config.json');
  for (const field of ['executable', 'entrypoint', 'desktopConfig', 'credentialsPath', 'defaultProvider', 'defaultModel']) {
    const raw = rawConfig(dir);
    delete raw[field];
    assert.throws(() => normalizeConfig(raw, file), new RegExp(`config\\.${field} is required`));
  }
  assert.throws(() => normalizeConfig({...rawConfig(dir), typo: true}, file), /Unknown config field/);
  assert.throws(() => normalizeConfig({...rawConfig(dir), maxConcurrentTasks: 0}, file), /1 to 64/);
  assert.throws(() => normalizeConfig({...rawConfig(dir), maxConcurrentTasks: 2.5}, file), /integer from 1 to 64/);
  assert.throws(() => normalizeConfig({...rawConfig(dir), maxTokens: 0}, file), /1 to 10000000/);
  assert.throws(() => normalizeConfig({...rawConfig(dir), workerRoutes: [{provider: 'p', model: 'm', effort: 'low'}]}, file), /unsupported fields/);
  assert.throws(() => normalizeConfig({...rawConfig(dir), workerRoutes: [{provider: 'p', model: 'm'}, {provider: 'p', model: 'm'}]}, file), /repeats route/);
  assert.throws(() => normalizeConfig([], file), /JSON object/);
});

test('loadConfig follows DSH_BRIDGE_CONFIG, reports missing/invalid files, and defaults to the user path', (t) => {
  const dir = tempDir(t);
  const file = writeConfig(dir);
  const previous = process.env.DSH_BRIDGE_CONFIG;
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_BRIDGE_CONFIG;
    else process.env.DSH_BRIDGE_CONFIG = previous;
  });

  process.env.DSH_BRIDGE_CONFIG = file;
  assert.equal(defaultConfigPath(), file);
  const loaded = loadConfig();
  assert.equal(loaded.configFile, file);
  assert.equal(loaded.defaultProvider, 'provider-a');
  assert.equal(loaded.executable, path.join(dir, 'bin', 'node'));

  process.env.DSH_BRIDGE_CONFIG = path.join(dir, 'missing.json');
  assert.throws(() => loadConfig(), /Bridge config not found:.*DSH_BRIDGE_CONFIG/s);

  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{');
  process.env.DSH_BRIDGE_CONFIG = broken;
  assert.throws(() => loadConfig(), /not valid JSON/);

  delete process.env.DSH_BRIDGE_CONFIG;
  assert.equal(defaultConfigPath({}), DEFAULT_CONFIG_FILE);
});

test('loadConfig accepts a UTF-8 BOM like the installer and still rejects broken JSON after it', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'bom-config.json');
  fs.writeFileSync(file, `\uFEFF${JSON.stringify(rawConfig(dir))}`);

  const loaded = loadConfig(file);
  assert.equal(loaded.configFile, file);
  assert.equal(loaded.defaultProvider, 'provider-a');
  assert.equal(loaded.executable, path.join(dir, 'bin', 'node'));

  const broken = path.join(dir, 'bom-broken.json');
  fs.writeFileSync(broken, '\uFEFF{');
  assert.throws(() => loadConfig(broken), /not valid JSON/);
});

test('missing modelRoutingFile generates one neutral route for all six task categories', (t) => {
  const dir = tempDir(t);
  const config = normalizeConfig(rawConfig(dir), path.join(dir, 'config.json'));
  const routing = new TaskRouting(config);
  const policy = routing.policy();

  assert.equal(routing.policySource, 'generated-default');
  assert.equal(routing.policyFile, null);
  assert.deepEqual(Object.keys(policy.tasks), DEFAULT_TASK_TYPES.map(([taskType]) => taskType));
  assert.deepEqual(Object.keys(policy.tasks), ['research', 'ui', 'implementation', 'qa', 'bugfix', 'coordination']);
  assert.deepEqual(policy.profiles, [{
    id: 'default',
    provider: 'provider-a',
    model: 'model-a',
    note: 'User-configured default DSH route',
    evidence: 'defaultProvider/defaultModel',
  }]);
  for (const task of Object.values(policy.tasks)) assert.deepEqual(task.candidates, ['default']);
});

test('an explicit modelRoutingFile is preserved and missing explicit files fail clearly', (t) => {
  const dir = tempDir(t);
  const policyFile = path.join(dir, 'routing.json');
  fs.writeFileSync(policyFile, JSON.stringify({
    version: 1,
    profiles: [{id: 'only', provider: 'provider-a', model: 'model-a', note: 'Fixture', evidence: 'fixture'}],
    tasks: {qa: {label: 'QA', candidates: ['only']}},
  }));
  const config = normalizeConfig({...rawConfig(dir), modelRoutingFile: './routing.json'}, path.join(dir, 'config.json'));
  const routing = new TaskRouting(config);
  assert.equal(routing.policySource, 'file');
  assert.equal(routing.policyFile, policyFile);
  assert.equal(routing.policy().tasks.qa.label, 'QA');

  config.modelRoutingFile = path.join(dir, 'missing-routing.json');
  assert.throws(() => routing.policy(), /Model routing file not found/);
});

test('doctor checks paths and configured models without constructing a runtime or reading credentials', (t) => {
  const dir = tempDir(t);
  const desktopConfig = desktopFixture(dir);
  const executable = path.join(dir, 'node.exe');
  const entrypoint = path.join(dir, 'entry.mjs');
  const credentialsPath = path.join(dir, 'credentials.yaml');
  fs.writeFileSync(executable, '');
  fs.writeFileSync(entrypoint, '');
  fs.writeFileSync(credentialsPath, 'this content must not be parsed');
  const config = normalizeConfig({...rawConfig(dir), desktopConfig, executable, entrypoint, credentialsPath},
    path.join(dir, 'config.json'));

  class ForbiddenRuntime {
    constructor() { throw new Error('doctor must not construct a runtime'); }
  }
  const broker = new Broker(config, {Runtime: ForbiddenRuntime});
  t.after(() => broker.close());
  const report = broker.doctor();

  assert.equal(report.ok, true, JSON.stringify(report.errors));
  assert.equal(report.checks.find(row => row.name === 'defaultModel').ok, true);
  assert.equal(report.checks.find(row => row.name === 'credentialsPath').ok, true);
  assert.equal(report.checks.find(row => row.name === 'modelRouting').ok, true);
  assert.equal(report.checks.find(row => row.name === 'entrypoint').method, 'filesystem');
  assert.deepEqual(report.workerRoutes, []);
  assert.deepEqual(report.providers, [{id: 'provider-a', models: ['model-a']}]);
  assert.deepEqual(report.taskRouting.taskTypes, ['research', 'ui', 'implementation', 'qa', 'bugfix', 'coordination']);
  assert.equal(report.executableExists, true);
});

test('doctor reports missing paths and unknown default models without throwing', (t) => {
  const dir = tempDir(t);
  const desktopConfig = desktopFixture(dir);
  const credentialsPath = path.join(dir, 'credentials.yaml');
  fs.writeFileSync(credentialsPath, 'unused');
  const config = normalizeConfig({
    ...rawConfig(dir),
    desktopConfig,
    credentialsPath,
    executable: path.join(dir, 'missing-node'),
    entrypoint: path.join(dir, 'missing-entry.mjs'),
    defaultModel: 'not-configured',
  }, path.join(dir, 'config.json'));
  const broker = new Broker(config, {Runtime: class { constructor() { throw new Error('unexpected runtime'); } }});
  t.after(() => broker.close());
  const report = broker.doctor();

  assert.equal(report.ok, false);
  assert.equal(report.checks.find(row => row.name === 'executable').ok, false);
  assert.equal(report.checks.find(row => row.name === 'entrypoint').ok, false);
  assert.equal(report.checks.find(row => row.name === 'defaultModel').ok, false);
  assert.ok(report.errors.some(row => row.check === 'executable' && /Missing/.test(row.detail)));
  assert.ok(report.errors.some(row => row.check === 'defaultModel' && /not-configured/.test(row.detail)));
});

test('an app.asar entrypoint is verified only by the archive-aware probe, never by the container', (t) => {
  const dir = tempDir(t);
  const config = archiveConfig(dir);
  const calls = [];
  const broker = new Broker(config, {
    Runtime: class { constructor() { throw new Error('doctor must not construct a runtime'); } },
    entrypointProbe: (executable, entrypoint) => {
      calls.push([executable, entrypoint]);
      return {isFile: true, electron: true};
    },
  });
  t.after(() => broker.close());
  const report = broker.doctor();

  const row = report.checks.find(check => check.name === 'entrypoint');
  assert.equal(row.ok, true, row.detail);
  assert.equal(row.method, 'electron-asar');
  assert.match(row.detail, /Verified inside the configured archive/);
  // The probe is asked about the exact member with the configured executable.
  assert.deepEqual(calls, [[config.executable, config.entrypoint]]);
  // No real archive exists here: the verdict came from the probe, not from stat.
  assert.equal(fs.existsSync(path.join(dir, 'resources', 'app.asar')), false);
});

test('doctor does not treat an existing app.asar container as proof that the member exists', (t) => {
  const dir = tempDir(t);
  const config = archiveConfig(dir);
  const container = path.join(dir, 'resources', 'app.asar');
  fs.mkdirSync(container, {recursive: true});
  fs.writeFileSync(path.join(container, 'other.mjs'), '');
  const broker = new Broker(config, {
    entrypointProbe: () => ({isFile: false, code: 'ENOENT', electron: true}),
  });
  t.after(() => broker.close());
  const report = broker.doctor();

  const row = report.checks.find(check => check.name === 'entrypoint');
  assert.equal(row.ok, false);
  assert.equal(row.method, 'electron-asar');
  assert.match(row.detail, /Not found inside the configured archive/);
  assert.ok(report.errors.some(error => error.check === 'entrypoint'));
});

test('an app.asar entrypoint the probe cannot resolve stays unverified instead of missing or present', (t) => {
  const dir = tempDir(t);
  const cases = [
    ['timeout', () => { throw new Error('archive-aware probe exceeded 10000 ms'); }],
    ['no JSON verdict', () => null],
    ['non-Electron runtime', () => ({isFile: false, code: 'ENOENT', electron: false})],
  ];
  for (const [label, probe] of cases) {
    const config = archiveConfig(dir);
    const broker = new Broker(config, {entrypointProbe: probe});
    const report = broker.doctor();
    t.after(() => broker.close());

    const row = report.checks.find(check => check.name === 'entrypoint');
    assert.equal(row.ok, false, label);
    assert.equal(row.method, 'electron-asar-unverified', label);
    assert.match(row.detail, /unverified/i, label);
    assert.doesNotMatch(row.detail, /Verified inside/, label);
    assert.equal(report.ok, false, label);
  }
});

test('shipped text and source contain no copied personal paths, usernames or private route names', () => {
  const root = path.resolve('.');
  const files = [
    'package.json', 'package-lock.json', 'README.md', 'README.en.md', 'THIRD_PARTY_NOTICES.md',
    ...['src', 'examples'].flatMap(dir => fs.readdirSync(path.join(root, dir), {recursive: true})
      .filter(name => fs.statSync(path.join(root, dir, name)).isFile())
      .map(name => path.join(dir, name))),
  ];
  const decode = encoded => Buffer.from(encoded, 'base64').toString('utf8');
  // Generic absolute per-user paths, with no account name from this machine.
  const homePath = /(?:[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'`]+|(?:^|[^A-Za-z0-9._-])\/(?:home|Users)\/[^/\s"'`]+)[\\/]/;
  // This test is shipped, so the private-looking strings it rejects are kept
  // only as encoded placeholders; no real account or provider name appears here.
  const sentinels = [
    'cHJpdmF0ZS1ob21lLXVzZXI=',
    'cHJpdmF0ZS13b3Jrc3BhY2Utcm9vdA==',
    'cHJpdmF0ZS1wcm92aWRlci1pZA==',
    'cHJpdmF0ZS13b3JrZXItcm91dGU=',
  ].map(decode);
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const markers = [homePath, ...sentinels.map(value => new RegExp(escape(value), 'i'))];
  const flagged = text => markers.some(marker => marker.test(text));

  // Guard against a vacuous scan: the same detector must catch these shapes.
  assert.equal(flagged('C:\\Users\\placeholder-user\\project'), true);
  assert.equal(flagged('/home/placeholder-user/project'), true);
  for (const sentinel of sentinels) assert.equal(flagged(`prefix ${sentinel} suffix`), true);

  for (const relative of files) {
    const file = path.join(root, relative);
    assert.ok(fs.existsSync(file), `missing expected file: ${relative}`);
    const text = fs.readFileSync(file, 'utf8');
    for (const marker of markers) assert.doesNotMatch(text, marker, `${relative} contains a personal or private marker`);
  }
});
