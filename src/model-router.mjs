const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const routeKey = ({provider, model}) => JSON.stringify([provider, model]);
const sameRoute = (a, b) => a.provider === b.provider && a.model === b.model;
const own = (value, key) => Object.hasOwn(value, key);

function validatePolicy(policy) {
  const invalid = message => { throw new Error(`Invalid routing policy: ${message}`); };
  if (!object(policy) || policy.version !== 1) invalid('version must be 1');
  if (!Array.isArray(policy.profiles)) invalid('profiles must be an array');
  if (!object(policy.tasks)) invalid('tasks must be an object');
  const profiles = new Map(), routes = new Set();
  for (const profile of policy.profiles) {
    if (!object(profile) || !text(profile.id) || !text(profile.provider) || !text(profile.model)) {
      invalid('each profile requires id, provider and model');
    }
    if (typeof profile.note !== 'string' || !own(profile, 'evidence')) invalid('profile requires note and evidence');
    if (profiles.has(profile.id)) invalid(`duplicate profile id: ${profile.id}`);
    const key = routeKey(profile);
    if (routes.has(key)) invalid(`duplicate exact route: ${profile.provider}/${profile.model}`);
    profiles.set(profile.id, profile);
    routes.add(key);
  }
  for (const [taskType, task] of Object.entries(policy.tasks)) {
    if (!text(taskType) || !object(task) || !text(task.label) || !Array.isArray(task.candidates)) {
      invalid(`task ${taskType} requires label and candidates`);
    }
    const seen = new Set();
    for (const id of task.candidates) {
      if (!text(id) || !profiles.has(id)) invalid(`missing candidate profile: ${String(id)}`);
      if (seen.has(id)) invalid(`duplicate candidate: ${id}`);
      seen.add(id);
    }
  }
  return profiles;
}

/** Pure policy-order selection. Counts are recorded verdicts, not runtime success or test proof. */
export function recommendRoute(
  {policy, catalog, workerTools = [], feedback = []},
  {taskType, role = 'root', avoidRoutes = []},
  now = Date.now()
) {
  const profiles = validatePolicy(policy);
  if (!own(policy.tasks, taskType)) throw new Error(`Unknown taskType: ${String(taskType)}`);
  if (role !== 'root' && role !== 'child') throw new Error(`Unknown role: ${String(role)}`);
  if (!Array.isArray(avoidRoutes) || avoidRoutes.some(route =>
    !object(route) || !text(route.provider) || !text(route.model))) {
    throw new Error('avoidRoutes must be an array of exact provider/model routes');
  }
  const candidates = [], excluded = [];
  const task = policy.tasks[taskType];
  for (const id of task.candidates) {
    const profile = profiles.get(id);
    const {provider, model, note, evidence} = profile;
    const tool = workerTools.find(row => row && sameRoute(row, profile) && text(row.toolName));
    let reason;
    if (!catalog || !own(catalog, provider) ||
        !catalog[provider]?.models?.some(row => row.id === model)) reason = 'not-in-catalog';
    else if (role === 'child' && !tool) reason = 'not-in-worker-tools';
    else if (avoidRoutes.some(route => sameRoute(route, profile))) reason = 'explicitly-avoided';

    // ISO timestamps determine recency; input order breaks ties. Invalid/future rows are ignored.
    const reviews = feedback.filter(row => row && row.taskType === taskType && sameRoute(row, profile))
      .map((row, index) => ({row, index, time: Date.parse(row.recordedAt)}))
      .filter(review => Number.isFinite(review.time) && review.time <= now)
      .sort((a, b) => b.time - a.time || b.index - a.index)
      .map(review => review.row);
    const validation = {pass: 0, rework: 0, fail: 0, notRun: 0};
    for (const row of reviews) {
      const key = row.verdict === 'not-run' ? 'notRun' : row.verdict;
      if (own(validation, key)) validation[key]++;
    }
    // Only quality fail/rework reviews count; explicit passes reset the streak.
    // Infrastructure failures and not-run rows neither count nor reset it.
    const recent = reviews.filter(row =>
      (row.verdict === 'pass' && ['none', 'quality'].includes(row.failureClass)) ||
      (row.failureClass === 'quality' && ['fail', 'rework'].includes(row.verdict))).slice(0, 10);
    if (!reason && recent.length >= 2 && recent.slice(0, 2).every(row => row.verdict !== 'pass')) {
      reason = 'consecutive-quality-reviews';
    }
    if (reason) excluded.push({provider, model, reason});
    else candidates.push({profileId: id, provider, model, note, evidence,
      ...(role === 'child' ? {toolName: tool.toolName} : {}), validation});
  }
  return {taskType, label: task.label, role, selected: candidates[0] ?? null,
    candidates, excluded, policyVersion: 1};
}

/** One task line per policy entry; tool names come only from eligible child routes. */
export function routingBrief(policy, catalog, workerTools = []) {
  validatePolicy(policy);
  const lines = Object.keys(policy.tasks).map(taskType => {
    const result = recommendRoute({policy, catalog, workerTools}, {taskType, role: 'child'});
    const tools = result.candidates.map(candidate => candidate.toolName).join(', ');
    return `${taskType}（${result.label}）：${tools || '无可用工具'}`;
  });
  lines.push('角色可灵活安排；错误分别记录为 transport / budget / quality / environment。',
    '完成不等于经过独立测试；仅执行工作单中已授权的子任务。');
  return lines.join('\n');
}
