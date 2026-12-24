import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createDemoModel } from '../suite-assets/demo-scenario.js';

const dataset = (path) => JSON.parse(readFileSync(new URL('../' + path, import.meta.url)));
const project = createDemoModel(
  dataset('schedule/data/gateway-schedule.json'),
  dataset('cost/data/gateway-cost.json'),
  dataset('suite-assets/data/gateway-crosswalk.json'),
);
const total = (years) => years.reduce((sum, year) => sum + year.amountUsd, 0);

test('a PPE release shift preserves dependency offsets and reapportions spend plus continuing burn', () => {
  const { scenario, taskSlips, affectedMilestones, shiftedLaunchDate } = project('T-044', 90);
  assert.equal(taskSlips.get('T-044'), 90);
  assert.equal(taskSlips.get('T-045'), 90);
  assert.equal(taskSlips.get('T-043'), 0);
  assert.equal(affectedMilestones.get('M-024').shiftedDate, '2027-07-29');
  assert.equal(shiftedLaunchDate, '2027-07-29');
  assert.equal(scenario.launchSlipDays, 90);
  assert.equal(scenario.moduleKey, 'PPE');
  assert.ok(scenario.costDeltaM > 0);
  assert.ok(Math.abs(total(scenario.shiftedByYear) - total(scenario.baselineByYear) - scenario.costDeltaM * 1e6) < 0.01);
});

test('HALO delay can use float without launch or cost growth; zero and unknown tasks are safe', () => {
  const { scenario } = project('T-075', 90);
  assert.equal(scenario.moduleKey, 'MHC');
  assert.equal(scenario.launchSlipDays, 0);
  assert.equal(scenario.costDeltaM, 0);
  assert.notDeepEqual(scenario.baselineByYear, scenario.shiftedByYear);
  assert.ok(Math.abs(total(scenario.shiftedByYear) - total(scenario.baselineByYear)) < 0.01);
  const baseline = project('T-044', 0).scenario;
  assert.deepEqual(baseline.baselineByYear, baseline.shiftedByYear);
  assert.equal(project('not-a-task', 90), null);
});
