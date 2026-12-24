import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildJclInputs,
  JCL_DEFAULTS,
  jclLaunchDate,
  runBuybackAnalysis,
  runHaloDelayAnalysis,
  runJclCpm,
  runJclModel,
  runSensitivityAnalysis,
  runTornadoAnalysis,
} from '../confidence/jcl-model.js';
import { buildModelInputs, confidenceAt, jointConfidence, percentile, runModel } from '../confidence/model.js';
import { calculateCPM } from '../schedule/cpm.js';

const read = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url)));
const payload = {
  cost: read('cost/data/gateway-cost.json'),
  risks: read('risk/data/risks.json'),
  schedule: read('schedule/data/gateway-schedule.json'),
  crosswalk: read('suite-assets/data/gateway-crosswalk.json'),
};
const inputs = buildJclInputs(payload);

test('JCL compiles the full schedule and attaches each register risk', () => {
  assert.equal(inputs.tasks.length, 165);
  assert.equal(inputs.risks.length, 22);
  const byId = new Map(inputs.tasks.map((task) => [task.id, task]));
  for (const task of inputs.tasks) {
    assert.equal(task.likely, task.durationDays);
    assert.ok([task.low, task.likely, task.high].every(Number.isInteger));
    assert.ok(task.low <= task.likely && task.likely <= task.high);
    if (!task.durationDays) assert.deepEqual([task.low, task.high], [0, 0]);
  }
  for (const risk of inputs.risks) {
    assert.ok(risk.attachedTaskIds.length > 0, risk.id);
    assert.ok(risk.delayModeDays > 0, risk.id);
    assert.ok(risk.attachedTaskIds.every((id) => byId.has(id)), risk.id);
    assert.equal(new Set(risk.attachedTaskIds).size, risk.attachedTaskIds.length, risk.id);
    if (risk.category === 'Mission Operations') {
      assert.ok(risk.attachedTaskIds.every((id) => byId.get(id).startDate >= inputs.launchMilestone.date), risk.id);
      assert.equal(risk.onLaunchPath, false, risk.id);
    }
  }
  const partnerRisk = inputs.risks.find(({ id }) => id === 'R-010');
  for (const branch of ['1.5', '1.6', '1.8']) {
    assert.ok(partnerRisk.attachedTaskIds.some((id) => byId.get(id).wbsId.startsWith(`${branch}.`)),
      `R-010 reaches descendants in partner branch ${branch}`);
  }
  const slsRisk = inputs.risks.find(({ id }) => id === 'R-013');
  const slsWbsIds = slsRisk.attachedTaskIds.map((id) => byId.get(id).wbsId);
  assert.ok(slsWbsIds.some((id) => id === '1.10.2' || id.startsWith('1.10.2.')));
  assert.ok(!slsWbsIds.some((id) => id === '1.10.1' || id.startsWith('1.10.1.')));
  assert.deepEqual(inputs.risks.find(({ id }) => id === 'R-022').attachedTaskIds, ['T-137']);
  const invalidDefaults = { ...JCL_DEFAULTS, launchTaskId: 'unknown' };
  assert.throws(() => buildJclInputs(payload, invalidDefaults), /Missing launch task/);
});

test('compiled CPM matches Stage 2 CPM on all tasks at baseline and with changed durations', () => {
  for (const durationOf of [(task) => task.likely, (task, index) => index % 2 ? task.low : task.high]) {
    const durations = inputs.tasks.map(durationOf);
    const expected = calculateCPM(inputs.tasks.map((task, index) => ({ ...task, durationDays: durations[index] })));
    const actual = runJclCpm(inputs, durations);
    assert.equal(actual.projectFinish, expected.projectFinish);
    const keys = ['earlyStart', 'earlyFinish', 'lateStart', 'lateFinish', 'totalFloatDays', 'isCritical'];
    inputs.tasks.forEach(({ id }, index) => {
      for (const key of keys) assert.equal(actual[key][index], expected.byId.get(id)[key], `${id}: ${key}`);
    });
  }
});

test('10,000 JCL trials are reproducible and track the full program critical path', () => {
  const result = runJclModel(inputs);
  assert.equal(result.iterations, 10_000);
  assert.deepEqual(result, runJclModel(inputs, { seed: 20260406 }));
  assert.equal(result.criticality.length, 165);
  assert.ok(result.criticality[0].criticalityIndex >= 0.9);
  assert.ok(result.criticality.some(({ criticalityIndex }) => criticalityIndex === 0));
  assert.ok(result.criticality.every(({ criticalityIndex: value }, index, list) =>
    value >= 0 && value <= 1 && (!index || value <= list[index - 1].criticalityIndex)));
  assert.ok(result.p50SlipMonths > 0);
  assert.equal(result.riskStats.has('R-021'), false);
  const growth = result.mean - result.pointEstimate;
  assert.ok(Math.abs(growth - result.sources.reduce((sum, source) => sum + source.meanUsd, 0)) < 0.01);
});

test('JCL charges only for realized delay, with no slip when durations are fixed and risks are off', () => {
  const iterations = 60;
  const fixed = runJclModel(inputs, {
    iterations,
    taskDurationSpreadScale: 0,
    disabledRiskIds: inputs.risks.map((risk) => risk.id),
  });
  assert.equal(fixed.sortedSlips.at(-1), 0);
  assert.equal(fixed.riskStats.size, 0);
  const priced = runJclModel(inputs, { iterations, disabledRiskIds: [] });
  const unpriced = runJclModel(inputs, { iterations, disabledRiskIds: [], delayCostShare: 0 });
  assert.ok(priced.riskStats.has('R-021'));
  assert.deepEqual(priced.slips, unpriced.slips);
  for (let index = 0; index < iterations; index += 1) {
    const expectedDelayCost = priced.slips[index] * inputs.monthlyBurn * JCL_DEFAULTS.delayCostShare;
    assert.ok(Math.abs(priced.totals[index] - unpriced.totals[index] - expectedDelayCost) < 0.01);
  }
  assert.throws(() => runJclModel(inputs, { iterations: 0 }), /Trial count/);
});

test('the JCL deadline displays the same last eligible day counted in the trials', () => {
  const deadline = 22;
  const result = runJclModel(inputs, { iterations: 200 });
  const date = (months) => jclLaunchDate(inputs.launchMilestone.date, months).toISOString().slice(0, 10);
  assert.equal(date(0), '2027-04-30');
  assert.equal(date(deadline), '2029-02-27');
  const eligible = Array.from(result.slips).filter((slip) => date(slip) <= date(deadline)).length;
  assert.ok(eligible > 0 && eligible < result.iterations);
  assert.equal(confidenceAt(result.sortedSlips, deadline), eligible / result.iterations);
});

test('HALO shocks propagate from the dated plan and use only its available gaps', () => {
  const result = runHaloDelayAnalysis(inputs);
  assert.equal(result.delayDays, 90);
  assert.ok(result.haloTaskCount > 1);
  assert.equal(result.launchSlipDays, 527);
  assert.ok(result.addedDelayCostUsd > 0);
  assert.ok(result.affectedMilestones.some(({ id, slipDays, date, shiftedDate }) =>
    id === 'M-024' && slipDays === result.launchSlipDays && shiftedDate > date));
  assert.ok(!result.affectedMilestones.some(({ id }) => id === 'M-006'));
  assert.equal(result.handoffOnly.launchSlipDays, 81);
  assert.equal(result.handoffOnly.handoffTask.id, 'T-075');
  const integration = result.handoffOnly.affectedMilestones.find(({ taskId }) => taskId === 'T-118');
  assert.equal(integration.slipDays, 90);
  assert.equal(integration.shiftedDate, '2025-12-29');
  assert.equal(result.handoffOnly.affectedMilestones.find(({ id }) => id === 'M-024').shiftedDate, '2027-07-20');
  assert.deepEqual(runHaloDelayAnalysis(inputs, 0).handoffOnly.affectedMilestones, []);
  assert.deepEqual(runHaloDelayAnalysis(inputs, 0).affectedMilestones, []);
  assert.throws(() => runHaloDelayAnalysis(inputs, -1), /HALO delay/);
});

test('buyback, tornado and sensitivity compare assumptions on common draws', () => {
  const buyback = runBuybackAnalysis(inputs);
  assert.ok(buyback[0].daysBoughtBack > 0);
  assert.ok(buyback.every(({ budgetUsd, grossCostSavedUsd, costSavedUsd, daysBoughtBack }, index, list) =>
    budgetUsd === 20_000_000 && costSavedUsd === grossCostSavedUsd - budgetUsd &&
    (!index || daysBoughtBack <= list[index - 1].daysBoughtBack)));
  assert.deepEqual(runBuybackAnalysis(inputs, { disabledRiskIds: inputs.risks.map(({ id }) => id) }), []);
  assert.throws(() => runBuybackAnalysis(inputs, {}, 0), /Mitigation budget/);

  const tornado = runTornadoAnalysis(inputs);
  assert.equal(new Set(tornado.map(({ key }) => key)).size, 5);
  const swings = tornado.map(({ highP70Cost, lowP70Cost }) => Math.abs(highP70Cost - lowP70Cost));
  assert.ok(swings[0] > 0);
  assert.ok(swings.every((swing, index) => !index || swing <= swings[index - 1]));
  const delayShare = tornado.find(({ key }) => key === 'delayCostShare');
  assert.equal(delayShare.lowP50Slip, delayShare.highP50Slip);

  const sensitivity = runSensitivityAnalysis(inputs);
  assert.deepEqual(sensitivity.map(({ scale }) => scale), [0.75, 1, 1.25]);
  assert.ok(sensitivity[0].p70Cost < sensitivity[1].p70Cost && sensitivity[1].p70Cost < sensitivity[2].p70Cost);
  for (const scenario of sensitivity) {
    assert.ok(scenario.p50SlipMonths >= 0);
    assert.ok(scenario.jointConfidencePlan >= 0 && scenario.jointConfidencePlan <= scenario.confidenceInBudget);
  }
});

test('Classic retains the original fixed-seed headline numbers', () => {
  const classic = buildModelInputs(payload);
  const result = runModel(classic);
  assert.equal(result.iterations, 10_000);
  assert.equal(confidenceAt(result.sortedTotals, classic.budget), 0.0177);
  assert.equal(percentile(result.sortedTotals, 0.7), 8979871032.793983);
  assert.equal(percentile(result.sortedSlips, 0.5), 14.04976070519218);
  assert.equal(jointConfidence(result, classic.budget, 0), 0.0015);
});
