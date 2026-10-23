import test from 'node:test';
import assert from 'node:assert/strict';
import {recommendRoute, routingBrief} from '../src/model-router.mjs';

const now = Date.parse('2026-06-01T00:00:00Z');
function fixture() {
  const profiles = [
    {id: 'a', provider: 'p', model: 'v1', note: 'First route', evidence: ['review-a.md']},
    {id: 'b', provider: 'q', model: 'v1', note: 'Alternate', evidence: []},
    {id: 'c', provider: 'p', model: 'v2', note: 'Other version', evidence: 'review-c.md'}
  ];
  return {policy: {version: 1, profiles, tasks: {
    code: {label: '编码', candidates: ['a', 'b', 'c']},
    review: {label: '审查', candidates: ['c', 'a']}
  }}, catalog: {p: {models: [{id: 'v1'}, {id: 'v2'}]}, q: {models: [{id: 'v1'}]}},
  workerTools: [{toolName: 'worker_q_v1', provider: 'q', model: 'v1'}], feedback: []};
}
const select = (state, request = {}) => recommendRoute(state, {taskType: 'code', ...request}, now);
const review = (verdict, day, extra = {}) => ({taskId: `task-${day}`, taskType: 'code',
  provider: 'p', model: 'v1', verdict, failureClass: verdict === 'pass' ? 'none' : 'quality',
  recordedAt: `2026-05-${String(day).padStart(2, '0')}T00:00:00Z`, evidenceFile: 'review.md', ...extra});

test('task-specific policy order, metadata and empty validation are preserved', () => {
  const state = fixture(), result = select(state);
  assert.deepEqual(result.candidates.map(row => row.profileId), ['a', 'b', 'c']);
  assert.deepEqual(result.selected, {profileId: 'a', provider: 'p', model: 'v1',
    note: 'First route', evidence: ['review-a.md'], validation: {pass: 0, rework: 0, fail: 0, notRun: 0}});
  assert.equal(result.label, '编码');
  assert.equal(result.role, 'root');
  assert.equal(result.policyVersion, 1);
  assert.equal(select(state, {taskType: 'review'}).selected.profileId, 'c');
  assert.throws(() => select(state, {taskType: 'unknown'}), /Unknown taskType/);
  assert.throws(() => select(state, {taskType: 'toString'}), /Unknown taskType/);
  assert.throws(() => select(state, {role: 'worker'}), /Unknown role/);
});

test('invalid policies reject globally, including unused task references', () => {
  const mutations = [
    state => { state.policy.version = 2; },
    state => { state.policy.profiles.push({...state.policy.profiles[0], model: 'different'}); },
    state => { state.policy.profiles.push({...state.policy.profiles[0], id: 'duplicate-route'}); },
    state => { state.policy.tasks.review.candidates.push('missing'); },
    state => { delete state.policy.tasks.code.candidates; },
    state => { state.policy.tasks.code.candidates.push('a'); },
    state => { delete state.policy.profiles[0].provider; },
    state => { delete state.policy.profiles[0].evidence; }
  ];
  for (const mutate of mutations) {
    const state = fixture(); mutate(state);
    assert.throws(() => select(state), /Invalid routing policy/);
  }
});

test('catalog and child tool eligibility require exact provider and model', () => {
  const state = fixture();
  state.catalog.p.models = [{id: 'v2'}];
  let result = select(state);
  assert.equal(result.selected.profileId, 'b');
  assert.deepEqual(result.excluded, [{provider: 'p', model: 'v1', reason: 'not-in-catalog'}]);
  state.workerTools.push({toolName: 'wrong_version', provider: 'p', model: 'v3'});
  result = select(state, {role: 'child'});
  assert.deepEqual(result.candidates.map(row => row.toolName), ['worker_q_v1']);
  assert.equal(result.excluded[1].reason, 'not-in-worker-tools');
  state.workerTools = [];
  assert.equal(select(state, {role: 'child'}).selected, null);
  delete state.catalog.p;
  assert.deepEqual(select(state).candidates.map(row => row.profileId), ['b']);
});

test('two latest quality fail/rework reviews skip a route; one does not', () => {
  const state = fixture(); state.feedback = [review('fail', 1)];
  assert.equal(select(state).selected.profileId, 'a');
  state.feedback.push(review('rework', 2));
  const result = select(state);
  assert.equal(result.selected.profileId, 'b');
  assert.equal(result.excluded[0].reason, 'consecutive-quality-reviews');
});

test('passes reset the quality streak using timestamp order, independent of input order', () => {
  const state = fixture();
  state.feedback = [review('fail', 4), review('fail', 1), review('pass', 3), review('rework', 2)];
  assert.equal(select(state).selected.profileId, 'a');
  state.feedback.push(review('rework', 5));
  assert.equal(select(state).selected.profileId, 'b');
});

test('transport, budget and environment reviews never count as quality failures or reset them', () => {
  for (const failureClass of ['transport', 'environment', 'budget']) {
    const state = fixture();
    state.feedback = [review('fail', 1), review('fail', 2, {failureClass}),
      review('rework', 3, {failureClass}), review('not-run', 4, {failureClass})];
    const result = select(state);
    assert.equal(result.selected.profileId, 'a');
    assert.deepEqual(result.selected.validation, {pass: 0, rework: 1, fail: 2, notRun: 1});
    state.feedback.push(review('rework', 5));
    assert.equal(select(state).selected.profileId, 'b');
  }
});

test('feedback stays isolated by exact provider, model version and task type', () => {
  for (const extra of [{provider: 'q'}, {model: 'v2'}, {taskType: 'review'}]) {
    const state = fixture(); state.feedback = [review('fail', 1, extra), review('rework', 2, extra)];
    assert.equal(select(state).selected.profileId, 'a');
    assert.deepEqual(select(state).selected.validation, {pass: 0, rework: 0, fail: 0, notRun: 0});
  }
});

test('explicit exact avoidance can exclude all routes without fallback', () => {
  const state = fixture();
  assert.equal(select(state, {avoidRoutes: [{provider: 'p', model: 'v2'}]}).selected.profileId, 'a');
  const result = select(state, {avoidRoutes: state.policy.profiles});
  assert.equal(result.selected, null);
  assert.deepEqual(result.candidates, []);
  assert.equal(result.excluded.length, 3);
  assert.ok(result.excluded.every(row => row.reason === 'explicitly-avoided'));
});

test('fixed-time output is deterministic and inputs remain unchanged; invalid/future dates are ignored', () => {
  const state = fixture();
  state.feedback = [review('pass', 1), review('fail', 2, {recordedAt: 'invalid'}),
    review('rework', 3, {recordedAt: '2099-01-01T00:00:00Z'})];
  const before = structuredClone(state), first = select(state);
  assert.deepEqual(select(state), first);
  assert.deepEqual(state, before);
  assert.deepEqual(first.selected.validation, {pass: 1, rework: 0, fail: 0, notRun: 0});
});

test('worker brief lists only eligible tools and includes the work-order reminders', () => {
  const state = fixture();
  const brief = routingBrief(state.policy, state.catalog, state.workerTools);
  assert.equal(brief.split('\n')[0], 'code（编码）：worker_q_v1');
  assert.equal(brief.split('\n')[1], 'review（审查）：无可用工具');
  assert.doesNotMatch(brief, /GPT|subagent_p|wrong_version/i);
  for (const reminder of ['角色可灵活', 'transport / budget / quality / environment', '独立测试', '已授权']) {
    assert.ok(brief.includes(reminder));
  }
});
