import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';

/** All bridge-owned defaults live under the user's home directory, never in the package. */
export const BRIDGE_HOME = path.join(os.homedir(), '.codex-dsh-bridge');
export const DEFAULT_CONFIG_FILE = path.join(BRIDGE_HOME, 'config.json');
export const DEFAULT_STATE_DIR = path.join(BRIDGE_HOME, 'state');
export const DEFAULT_DSH_HOME = path.join(BRIDGE_HOME, 'dsh-home');
export const DEFAULT_DESKTOP_PROFILE = 'llm-pi-ai';

const REQUIRED_HINTS = {
  executable: 'Set it to the absolute path of the Node/Electron executable that launches the official DSH SDK.',
  entrypoint: 'Set it to the absolute path of the official DSH SDK entrypoint (.mjs).',
  desktopConfig: 'Set it to the existing official DSH desktop YAML config that defines providers and models.',
  credentialsPath: 'Set it to the existing official DSH credentials file. Only the path is referenced; its contents are never copied.',
  defaultProvider: 'Use a provider id defined in desktopConfig.',
  defaultModel: 'Use a model id defined for defaultProvider in desktopConfig.',
};

const CONFIG_FIELDS = new Set([
  'executable', 'entrypoint', 'desktopConfig', 'credentialsPath',
  'defaultProvider', 'defaultModel', 'desktopProfileId',
  'home', 'stateDir', 'modelRoutingFile', 'workerRoutes',
  'maxConcurrentTasks', 'maxTokens',
]);

const ROUTE_FIELDS = ['apiKeyEnv', 'api', 'baseURL', 'models', 'displayName'];

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function expandHome(value) {
  if (value === '~') return os.homedir();
  if (/^~[\\/]/.test(value)) return path.join(os.homedir(), value.slice(2));
  if (value.startsWith('~')) {
    throw new Error(`Unsupported home expansion in "${value}"; use "~/..." or an absolute path`);
  }
  return value.replace(/\$\{HOME\}/g, os.homedir());
}

function requiredText(value, name) {
  if (typeof value !== 'string' || !value.trim()) {
    const hint = REQUIRED_HINTS[name] ? ` ${REQUIRED_HINTS[name]}` : '';
    throw new Error(`config.${name} is required and must be a non-empty string.${hint}`);
  }
  return value.trim();
}

function resolveConfigPath(value, baseDir, name) {
  const expanded = expandHome(requiredText(value, name));
  const resolved = path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(baseDir, expanded);
  if (!path.isAbsolute(resolved)) throw new Error(`config.${name} must resolve to an absolute path`);
  return resolved;
}

function positiveInteger(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`config.${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}

/** Validate the exact {provider, model} allowlist shape. Catalog membership is checked later. */
export function normalizeWorkerRoutes(routes) {
  if (!Array.isArray(routes)) throw new Error('workerRoutes must be an array of exact {provider, model} routes');
  const seen = new Set();
  return routes.map((route, index) => {
    const where = `workerRoutes[${index}]`;
    if (!isObject(route)) throw new Error(`${where} must be an exact {provider, model} route`);
    const extra = Object.keys(route).filter(key => key !== 'provider' && key !== 'model');
    if (extra.length) throw new Error(`${where} has unsupported fields (${extra.join(', ')}); only exact provider/model routes are allowed`);
    const { provider, model } = route;
    if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model) {
      throw new Error(`${where} requires non-empty string provider and model`);
    }
    const routeId = `${provider}/${model}`;
    if (seen.has(routeId)) throw new Error(`workerRoutes repeats route ${routeId}`);
    seen.add(routeId);
    return { provider, model };
  });
}

/**
 * Validate and normalize an already-parsed bridge config.
 *
 * This helper is intended for installers: it performs no I/O, never reads a
 * credentials file, and never requires target paths to exist. Relative paths
 * are resolved against the directory containing `filename`, `~/` and
 * `${HOME}` are expanded, and all returned paths are absolute.
 */
export function normalizeConfig(raw, filename = DEFAULT_CONFIG_FILE) {
  if (!isObject(raw)) throw new Error('Bridge config must be a JSON object');
  if (typeof filename !== 'string' || !filename.trim()) throw new Error('normalizeConfig requires the config file path');
  const configFile = path.resolve(expandHome(filename.trim()));
  const baseDir = path.dirname(configFile);

  const unknown = Object.keys(raw).filter(key => !CONFIG_FIELDS.has(key));
  if (unknown.length) {
    throw new Error(`Unknown config field(s): ${unknown.join(', ')}. Supported fields: ${[...CONFIG_FIELDS].join(', ')}`);
  }

  const config = {
    configFile,
    executable: resolveConfigPath(raw.executable, baseDir, 'executable'),
    entrypoint: resolveConfigPath(raw.entrypoint, baseDir, 'entrypoint'),
    desktopConfig: resolveConfigPath(raw.desktopConfig, baseDir, 'desktopConfig'),
    credentialsPath: resolveConfigPath(raw.credentialsPath, baseDir, 'credentialsPath'),
    defaultProvider: requiredText(raw.defaultProvider, 'defaultProvider'),
    defaultModel: requiredText(raw.defaultModel, 'defaultModel'),
    desktopProfileId: raw.desktopProfileId === undefined
      ? DEFAULT_DESKTOP_PROFILE
      : requiredText(raw.desktopProfileId, 'desktopProfileId'),
    home: raw.home === undefined ? DEFAULT_DSH_HOME : resolveConfigPath(raw.home, baseDir, 'home'),
    stateDir: raw.stateDir === undefined ? DEFAULT_STATE_DIR : resolveConfigPath(raw.stateDir, baseDir, 'stateDir'),
    workerRoutes: normalizeWorkerRoutes(raw.workerRoutes ?? []),
    maxConcurrentTasks: raw.maxConcurrentTasks === undefined
      ? 2
      : positiveInteger(raw.maxConcurrentTasks, 'maxConcurrentTasks', 1, 64),
  };
  if (raw.modelRoutingFile !== undefined) {
    config.modelRoutingFile = resolveConfigPath(raw.modelRoutingFile, baseDir, 'modelRoutingFile');
  }
  if (raw.maxTokens !== undefined) {
    config.maxTokens = positiveInteger(raw.maxTokens, 'maxTokens', 1, 10_000_000);
  }
  return config;
}

/** Resolve the config file chosen by DSH_BRIDGE_CONFIG, or the per-user default. */
export function defaultConfigPath(env = process.env) {
  const configured = env.DSH_BRIDGE_CONFIG;
  if (typeof configured === 'string' && configured.trim()) {
    return path.resolve(expandHome(configured.trim()));
  }
  return DEFAULT_CONFIG_FILE;
}

export function loadConfig(filename = defaultConfigPath()) {
  const configFile = path.resolve(expandHome(String(filename)));
  let source;
  try {
    source = fs.readFileSync(configFile, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`Bridge config not found: ${configFile}. Create it (see examples/config.example.json) or set DSH_BRIDGE_CONFIG to an existing JSON file.`, { cause: error });
    }
    throw new Error(`Could not read bridge config ${configFile}: ${error.message}`, { cause: error });
  }
  let raw;
  try {
    // A UTF-8 BOM is legal in files written by Windows editors; the installer
    // strips it too, so both entry paths accept the same config files.
    raw = JSON.parse(source.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`Bridge config is not valid JSON: ${configFile}: ${error.message}`, { cause: error });
  }
  return normalizeConfig(raw, configFile);
}

function readDesktopConfig(config) {
  let source;
  try {
    source = fs.readFileSync(config.desktopConfig, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`DSH desktop config not found: ${config.desktopConfig}. Set config.desktopConfig to the existing official DSH desktop YAML file.`, { cause: error });
    }
    throw new Error(`Could not read DSH desktop config ${config.desktopConfig}: ${error.message}`, { cause: error });
  }
  const parsed = YAML.parseDocument(source);
  if (parsed.errors.length) {
    throw new Error(`DSH desktop provider configuration cannot be parsed: ${config.desktopConfig}: ${parsed.errors[0].message}`);
  }
  return parsed.toJS();
}

/** Read provider definitions from the official DSH desktop config. No credentials are read. */
export function providerCatalog(config) {
  const rows = readDesktopConfig(config);
  if (!Array.isArray(rows)) throw new Error(`DSH desktop config must be a YAML array of profiles: ${config.desktopConfig}`);
  const profileId = config.desktopProfileId ?? DEFAULT_DESKTOP_PROFILE;
  const profile = rows.find(row => isObject(row) && row.id === profileId);
  if (!profile) {
    const found = rows.map(row => row?.id).filter(id => typeof id === 'string' && id);
    throw new Error(`DSH desktop config does not contain profile "${profileId}" (found: ${found.join(', ') || 'none'}). Set config.desktopProfileId if your DSH build uses a different profile id.`);
  }
  const providers = profile.config?.providers;
  if (!isObject(providers)) {
    throw new Error(`DSH desktop profile "${profileId}" has no providers object: ${config.desktopConfig}`);
  }
  return providers;
}

/** Reuse a configured provider definition without its credentials or custom headers. */
export function safeProviderRoute(route, provider) {
  if (!route || typeof route !== 'object') throw new Error(`Unknown configured DSH provider: ${provider}`);
  // Secrets stay in DSH's credential store; only the named reference is copied.
  if (!route.apiKeyEnv || typeof route.apiKeyEnv !== 'string') throw new Error(`Provider ${provider} must use a named DSH credential reference`);
  if (route.apiKey || route.headers || route.extraHeaders) throw new Error(`Provider ${provider} uses inline credentials/custom headers; a separate reviewed adapter is required`);
  return Object.fromEntries(ROUTE_FIELDS.filter(k => route[k] !== undefined).map(k => [k, route[k]]));
}

/**
 * Validate an explicit, exact worker allowlist: [{provider, model}, ...].
 * No catalog route is ever added implicitly, so media/other models cannot be selected by default.
 */
export function resolveWorkerRoutes(config, catalog = providerCatalog(config)) {
  return normalizeWorkerRoutes(config.workerRoutes ?? []).map(route => {
    const routeId = `${route.provider}/${route.model}`;
    const definition = catalog[route.provider];
    if (!definition) throw new Error(`Unknown configured DSH worker route provider: ${route.provider} (${routeId})`);
    if (!definition.models?.some(m => m.id === route.model)) throw new Error(`Unknown configured DSH worker route: ${routeId}`);
    safeProviderRoute(definition, route.provider);
    return route;
  });
}

/** Fail before a task directory or SDK process is created when the root route is unknown. */
export function assertRootRoute(config, provider, model, catalog = providerCatalog(config)) {
  const root = catalog[provider];
  if (!root || !root.models?.some(m => m.id === model)) {
    throw new Error(`Unknown configured DSH route: ${provider}/${model}. Check defaultProvider/defaultModel (or the explicit provider/model) against desktopConfig, then run "doctor".`);
  }
  return safeProviderRoute(root, provider);
}

export function preparePatch(config, runDir, provider, model) {
  const providers = providerCatalog(config);
  const rootRoute = assertRootRoute(config, provider, model, providers);
  const workerRoutes = resolveWorkerRoutes(config, providers);
  const workerTools = workerRouteTools(config, providers);
  const definitions = { [provider]: rootRoute };
  for (const route of workerRoutes) definitions[route.provider] ??= safeProviderRoute(providers[route.provider], route.provider);
  const patch = [
    { id: 'credentials', config: { path: config.credentialsPath, watch: false } },
    { id: 'llm-pi-ai', config: { providers: definitions } },
    { id: 'sdk-jsonrpc-server', config: { maxTokensAsSuccess: false } },
    // No interactive desktop approver is attached. An approval-required action must fail.
    { id: 'approval', config: { policy: 'never' } },
  ];
  if (workerTools.length) {
    // SDK profile 0.2.1-rc.2 mounts tool-subagent at the unscoped Host root, so
    // modelSelectionSettings (which requires a scoped preset Context) is not
    // usable there. One official tool per exact route gives the model an
    // explicit choice with a fixed agentOptions route and no fallback.
    patch.push({
      insert: workerTools.map(worker => ({
        id: `tool-${worker.toolName}`,
        name: '@deepseek-ai/dsh-tool-subagent',
        config: { provider: 'spawn', toolName: worker.toolName, agentOptions: { provider: worker.provider, model: worker.model } },
      })),
    });
  }
  const patchFile = path.join(runDir, 'sdk.patch.yml');
  fs.writeFileSync(patchFile, YAML.stringify(patch));
  return patchFile;
}

/** Official per-route delegation tools: choosing a tool chooses an exact child route. */
export function workerRouteTools(config, catalog = providerCatalog(config)) {
  const used = new Set(['subagent', 'subagent_fork']);
  return resolveWorkerRoutes(config, catalog).map((route, index) => {
    const base = `subagent_${route.provider}_${route.model}`.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase().slice(0, 56);
    let toolName = base || `subagent_route_${index + 1}`;
    if (used.has(toolName)) toolName = `${toolName}_${index + 1}`;
    used.add(toolName);
    return { toolName, provider: route.provider, model: route.model };
  });
}
