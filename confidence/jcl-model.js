import {
  MODEL_DEFAULTS,
  buildModelInputs,
  confidenceAt,
  jointConfidence,
  mulberry32,
  normalCdf,
  percentile,
  standardNormal,
  targetsForJointConfidence,
  triangularInverse,
} from './model.js';
import { calculateCPM, dependencyOffset } from '../schedule/cpm.js';

export const JCL_DEFAULTS = Object.freeze({
  ...MODEL_DEFAULTS,
  taskDurationSpreadScale: 1,
  riskProbabilityScale: 1,
  launchTaskId: 'T-132',
  haloWbsBranch: '1.4',
  haloHandoffTaskId: 'T-075',
  buybackBudgetUsd: 20_000_000,
});

export const TASK_DURATION_RULE = 'Illustrative duration assumptions: use the schedule duration as the most likely value. Multiply it by the level-1 WBS cost low/base ratio (clamped to 0.80–0.95) and high/base ratio (clamped to 1.10–1.45) to get the low and high durations, rounded to whole days. Where no cost ratio is available, use 0.85 and 1.25. Milestones have zero duration before any risk delay.';
export const RISK_DELAY_RULE = 'Illustrative risk assumptions: match each risk to work in its most specific linked crosswalk WBS branches, including descendants. Use milestones where a branch has no work tasks. Only if no tasks match, check for milestones coded directly to a linked parent, without expanding into sibling branches. Mission operations risks attach only to post-launch work. Divide a realized risk delay equally across its attached tasks, then let the dependencies and float determine the launch impact.';

const DAYS_PER_MONTH = 30.4375;
const REFERENCE_CONFIDENCE = 0.7;
const ANALYSIS_ITERATIONS = 2000;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const inBranch = (wbsId, branch) => wbsId === branch || wbsId?.startsWith(`${branch}.`);

function attachRiskTasks(tasks, risk, branches, launchTask, launchDate, defaults) {
  const eligible = defaults.postLaunchCategories.includes(risk.category)
    ? tasks.filter((task) => task.id !== launchTask.id && task.startDate >= launchDate)
    : tasks;
  const specificBranches = branches.filter((branch) =>
    !branches.some((other) => other !== branch && inBranch(other, branch)));
  const matches = new Set(specificBranches.flatMap((branch) => {
    const inScope = eligible.filter((task) => inBranch(task.wbsId, branch));
    const work = inScope.filter((task) => task.durationDays > 0);
    return work.length ? work : inScope;
  }));
  if (matches.size) return eligible.filter((task) => matches.has(task));
  const parentMilestones = eligible.filter((task) => task.durationDays === 0 && branches.includes(task.wbsId));
  if (parentMilestones.length) return parentMilestones;
  return eligible.includes(launchTask) && risk.onLaunchPath ? [launchTask] : [];
}

export function buildJclInputs({ cost, risks, schedule, crosswalk }, defaults = JCL_DEFAULTS) {
  const base = buildModelInputs({ cost, risks, schedule, crosswalk }, defaults);
  const baselineCpm = calculateCPM(schedule.tasks);
  const launch = baselineCpm.byId.get(defaults.launchTaskId);
  if (!launch) throw new Error(`Missing launch task ${defaults.launchTaskId}`);

  const elements = new Map(base.elements.map((element) => [element.id, element]));
  const tasks = schedule.tasks.map((task) => {
    const likely = task.durationDays;
    const element = elements.get(task.wbsId?.split('.').slice(0, 2).join('.'));
    const low = element?.base > 0 ? clamp(element.low / element.base, 0.8, 0.95) : 0.85;
    const high = element?.base > 0 ? clamp(element.high / element.base, 1.1, 1.45) : 1.25;
    return { ...task, low: Math.round(likely * low), likely, high: Math.round(likely * high) };
  });
  const taskIndices = new Map(tasks.map((task, index) => [task.id, index]));
  const launchTaskIndex = taskIndices.get(launch.id);
  const launchTask = tasks[launchTaskIndex];
  const launchPath = new Set([launch.id, ...baselineCpm.getUpstreamChain(launch.id)]);
  const riskInputs = base.risks.map((risk, index) => {
    const raw = risks.risks[index];
    const linked = crosswalk?.risk?.byId?.[risk.id]?.wbsIds;
    const branches = (linked?.length ? linked : [raw.wbsId, ...(raw.elementWbsIds ?? [])]).filter(Boolean);
    const attached = attachRiskTasks(tasks, risk, branches, launchTask, base.launchMilestone.date, defaults);
    const attachedTaskIds = attached.map((task) => task.id);
    const delayModeDays = attached.length ? (defaults.impactToSlipMonths[risk.impact] ?? 0) * DAYS_PER_MONTH : 0;
    return {
      ...risk,
      onLaunchPath: attachedTaskIds.some((id) => launchPath.has(id)),
      slipMode: delayModeDays / DAYS_PER_MONTH,
      delayModeDays,
      attachedTaskIds,
      attachedTaskIndices: attachedTaskIds.map((id) => taskIndices.get(id)),
    };
  });
  return {
    ...base,
    risks: riskInputs,
    tasks,
    milestones: schedule.milestones,
    baselineCpm,
    baselineLaunchDay: launch.earlyFinish,
    launchTaskIndex,
    order: baselineCpm.topologicalOrder.map((id) => taskIndices.get(id)),
    incoming: tasks.map((task) => baselineCpm.byId.get(task.id).predecessorLinks.map((link) => ({
      ...link,
      index: taskIndices.get(link.predecessorId),
    }))),
    outgoing: tasks.map((task) => baselineCpm.byId.get(task.id).successorLinks.map((link) => ({
      ...link,
      index: taskIndices.get(link.successorId),
    }))),
  };
}

function createCpmBuffers(size) {
  return {
    earlyStart: new Float64Array(size),
    earlyFinish: new Float64Array(size),
    lateStart: new Float64Array(size),
    lateFinish: new Float64Array(size),
    totalFloatDays: new Float64Array(size),
    isCritical: Array(size).fill(false),
  };
}

export function runJclCpm({ order, incoming, outgoing }, durations, buffers = createCpmBuffers(order.length)) {
  const { earlyStart, earlyFinish, lateStart, lateFinish, totalFloatDays, isCritical } = buffers;
  let projectFinish = 0;
  for (const index of order) {
    let start = 0;
    for (const link of incoming[index]) {
      start = Math.max(start, earlyStart[link.index] + dependencyOffset(link, durations[link.index], durations[index]));
    }
    earlyStart[index] = start;
    earlyFinish[index] = start + durations[index];
    projectFinish = Math.max(projectFinish, earlyFinish[index]);
  }
  for (let position = order.length - 1; position >= 0; position -= 1) {
    const index = order[position];
    let start = projectFinish - durations[index];
    for (const link of outgoing[index]) {
      start = Math.min(start, lateStart[link.index] - dependencyOffset(link, durations[index], durations[link.index]));
    }
    lateStart[index] = start;
    lateFinish[index] = start + durations[index];
    totalFloatDays[index] = start - earlyStart[index];
    isCritical[index] = totalFloatDays[index] <= 0;
  }
  buffers.projectFinish = projectFinish;
  return buffers;
}

export function runJclModel(inputs, settings = {}, defaults = JCL_DEFAULTS) {
  const iterations = settings.iterations ?? defaults.iterations;
  if (!Number.isSafeInteger(iterations) || iterations <= 0) throw new Error('Trial count must be a positive integer');
  const correlation = clamp(settings.correlation ?? defaults.correlation, 0, 0.99);
  const consequenceScale = Math.max(0, settings.consequenceScale ?? defaults.consequenceScale);
  const delayCostShare = clamp(settings.delayCostShare ?? defaults.delayCostShare, 0, 1);
  const durationScale = Math.max(0, settings.taskDurationSpreadScale ?? defaults.taskDurationSpreadScale);
  const probabilityScale = Math.max(0, settings.riskProbabilityScale ?? defaults.riskProbabilityScale);
  const disabled = new Set(settings.disabledRiskIds ?? defaults.excludedRiskIds);
  const [spreadLow, spreadHigh] = defaults.consequenceSpread;
  const random = mulberry32(settings.seed ?? defaults.seed);

  const { elements, pointEstimate, monthlyBurn, tasks, risks, launchTaskIndex, baselineLaunchDay, budget } = inputs;
  const active = risks.map((risk) => !disabled.has(risk.id));
  const probabilities = risks.map((risk) => clamp(
    risk.probability * probabilityScale * (settings.riskProbabilityMultipliers?.[risk.id] ?? 1),
    0,
    1,
  ));
  const sharedWeight = Math.sqrt(correlation);
  const ownWeight = Math.sqrt(1 - correlation);
  const durationLows = tasks.map(({ low, likely }) => Math.max(0, likely - (likely - low) * durationScale));
  const durationHighs = tasks.map(({ high, likely }) => likely + (high - likely) * durationScale);
  const durations = new Float64Array(tasks.length);
  const buffers = createCpmBuffers(tasks.length);

  const totals = new Float64Array(iterations);
  const slips = new Float64Array(iterations);
  const elementGrowth = new Float64Array(elements.length);
  const riskCosts = new Float64Array(risks.length);
  const riskAddedDays = new Float64Array(risks.length);
  const riskHits = new Uint32Array(risks.length);
  const criticalHits = new Uint32Array(tasks.length);
  const durationSums = new Float64Array(tasks.length);
  let delayCostSum = 0;
  let slipSum = 0;

  for (let trial = 0; trial < iterations; trial += 1) {
    const shared = standardNormal(random);
    let total = 0;
    for (let index = 0; index < elements.length; index += 1) {
      const element = elements[index];
      const u = normalCdf(sharedWeight * shared + ownWeight * standardNormal(random));
      const value = triangularInverse(u, element.low, element.base, element.high);
      total += value;
      elementGrowth[index] += value - element.base;
    }

    for (let index = 0; index < tasks.length; index += 1) {
      durations[index] = Math.round(triangularInverse(random(), durationLows[index], tasks[index].likely, durationHighs[index]));
    }

    for (let index = 0; index < risks.length; index += 1) {
      const risk = risks[index];
      const occurs = random() < probabilities[index];
      const costDraw = triangularInverse(random(), spreadLow, 1, spreadHigh);
      const delayDraw = triangularInverse(random(), spreadLow, 1, spreadHigh);
      if (!active[index] || !occurs) continue;
      const cost = risk.costMode * consequenceScale * costDraw;
      const days = Math.round(risk.delayModeDays * consequenceScale * delayDraw);
      const count = risk.attachedTaskIndices.length;
      if (count && days) {
        const share = Math.floor(days / count);
        const remainder = days % count;
        const start = trial % count;
        for (let position = 0; position < count; position += 1) {
          const taskIndex = risk.attachedTaskIndices[(start + position) % count];
          durations[taskIndex] += share + Number(position < remainder);
        }
      }
      total += cost;
      riskCosts[index] += cost;
      riskAddedDays[index] += days;
      riskHits[index] += 1;
    }

    runJclCpm(inputs, durations, buffers);
    for (let index = 0; index < tasks.length; index += 1) {
      criticalHits[index] += Number(buffers.isCritical[index]);
      durationSums[index] += durations[index];
    }
    const slip = Math.max(0, buffers.earlyFinish[launchTaskIndex] - baselineLaunchDay) / DAYS_PER_MONTH;
    const delayCost = slip * monthlyBurn * delayCostShare;
    delayCostSum += delayCost;
    slipSum += slip;
    totals[trial] = total + delayCost;
    slips[trial] = slip;
  }

  const sortedTotals = Float64Array.from(totals).sort();
  const sortedSlips = Float64Array.from(slips).sort();
  const riskStats = new Map(risks.flatMap((risk, index) => active[index] ? [[risk.id, {
    meanCostUsd: riskCosts[index] / iterations,
    meanSlipMonths: riskAddedDays[index] / (iterations * DAYS_PER_MONTH),
    hitRate: riskHits[index] / iterations,
  }]] : []));
  const sources = [
    ...elements.map((element, index) => ({
      kind: 'element', id: element.id, label: element.name, meanUsd: elementGrowth[index] / iterations,
    })),
    ...risks.filter((risk) => riskStats.has(risk.id)).map((risk) => ({
      kind: 'risk', id: risk.id, label: risk.title, meanUsd: riskStats.get(risk.id).meanCostUsd,
    })),
    { kind: 'delay', id: 'delay', label: 'Cost of launch delay', meanUsd: delayCostSum / iterations },
  ].sort((left, right) => right.meanUsd - left.meanUsd);
  const criticality = tasks.map(({ id, name, wbsId, durationDays }, index) => ({
    id,
    name,
    wbsId,
    durationDays,
    criticalityIndex: criticalHits[index] / iterations,
    meanDurationDays: durationSums[index] / iterations,
  })).sort((left, right) => right.criticalityIndex - left.criticalityIndex || left.id.localeCompare(right.id));
  const samples = { iterations, totals, slips, sortedTotals, sortedSlips };
  return {
    ...samples,
    mean: totals.reduce((sum, value) => sum + value, 0) / iterations,
    pointEstimate,
    sources,
    riskStats,
    criticality,
    baselineLaunchDay,
    meanSlipMonths: slipSum / iterations,
    p70Cost: percentile(sortedTotals, REFERENCE_CONFIDENCE),
    p50SlipMonths: percentile(sortedSlips, 0.5),
    p70SlipMonths: percentile(sortedSlips, REFERENCE_CONFIDENCE),
    confidenceInBudget: confidenceAt(sortedTotals, budget),
    jointConfidencePlan: jointConfidence(samples, budget, 0),
    joint70Targets: targetsForJointConfidence(samples, REFERENCE_CONFIDENCE),
  };
}

export const HALO_DELAY_RULE = 'The handoff case adds the delay once, to HALO readiness for environmental test. The workstream stress case adds it to every HALO WBS task, so delays can accumulate across serial work. Both preserve the schedule’s dependencies and lag.';
export const BUYBACK_RULE = 'Illustrative only: spend the whole budget on one risk. Reduce its occurrence probability by spend ÷ (modeled mean risk cost + spend). Compare mean launch delay and total modeled costs using the same draws; net cost saved subtracts the mitigation spend.';

export function runHaloDelayAnalysis(inputs, delayDays = 90, settings = {}) {
  if (!Number.isSafeInteger(delayDays) || delayDays < 0) throw new Error('HALO delay must be a nonnegative whole number of days');
  const { tasks, milestones, baselineCpm, baselineLaunchDay, launchTaskIndex, monthlyBurn } = inputs;
  const delayCostShare = clamp(settings.delayCostShare ?? JCL_DEFAULTS.delayCostShare, 0, 1);
  const taskIndices = new Map(tasks.map((task, index) => [task.id, index]));
  function measure(isDelayed) {
    let haloTaskCount = 0;
    const durations = tasks.map((task) => {
      if (!isDelayed(task)) return task.durationDays;
      haloTaskCount += 1;
      return task.durationDays + delayDays;
    });
    const { earlyFinish } = runJclCpm(inputs, durations);
    const launchSlipDays = Math.max(0, earlyFinish[launchTaskIndex] - baselineLaunchDay);
    const launchSlipMonths = launchSlipDays / DAYS_PER_MONTH;
    const affectedMilestones = milestones.flatMap(({ id, relatedTaskId: taskId, name, shortName, date }) => {
      const index = taskIndices.get(taskId);
      const task = tasks[index];
      if (!task || !(task.startDate <= date && date <= task.endDate)) return [];
      const baseline = baselineCpm.byId.get(taskId);
      const slipDays = earlyFinish[index] - baseline.earlyFinish;
      if (!(slipDays > 0)) return [];
      const shiftedDate = new Date(Date.parse(`${date}T00:00:00Z`) + slipDays * 86_400_000).toISOString().slice(0, 10);
      return [{ id, taskId, name: shortName || name, date, shiftedDate, slipDays }];
    });
    return {
      delayDays,
      launchSlipDays,
      launchSlipMonths,
      affectedMilestones,
      addedDelayCostUsd: launchSlipMonths * monthlyBurn * delayCostShare,
      haloTaskCount,
    };
  }
  const handoff = tasks.find((task) => task.id === JCL_DEFAULTS.haloHandoffTaskId);
  return {
    ...measure((task) => inBranch(task.wbsId, JCL_DEFAULTS.haloWbsBranch)),
    handoffOnly: {
      ...measure((task) => task === handoff),
      handoffTask: handoff ? { id: handoff.id, name: handoff.name, date: handoff.endDate } : null,
    },
  };
}

function analysisSettings(settings) {
  return { ...settings, iterations: ANALYSIS_ITERATIONS };
}

function measureBuyback(inputs, config, baseline, risk, stats, budgetUsd) {
  const mitigationFraction = budgetUsd / (stats.meanCostUsd + budgetUsd);
  const result = runJclModel(inputs, {
    ...config,
    riskProbabilityMultipliers: {
      ...config.riskProbabilityMultipliers,
      [risk.id]: (config.riskProbabilityMultipliers?.[risk.id] ?? 1) * (1 - mitigationFraction),
    },
  });
  const monthsBoughtBack = baseline.meanSlipMonths - result.meanSlipMonths;
  const grossCostSavedUsd = baseline.mean - result.mean;
  return {
    riskId: risk.id,
    label: risk.title,
    budgetUsd,
    mitigationFraction,
    daysBoughtBack: monthsBoughtBack * DAYS_PER_MONTH,
    monthsBoughtBack,
    grossCostSavedUsd,
    costSavedUsd: grossCostSavedUsd - budgetUsd,
  };
}

export function runBuybackAnalysis(inputs, settings = {}, budgetUsd = JCL_DEFAULTS.buybackBudgetUsd) {
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) throw new Error('Mitigation budget must be positive');
  const config = analysisSettings(settings);
  const baseline = runJclModel(inputs, config);
  return inputs.risks.flatMap((risk) => {
    const stats = baseline.riskStats.get(risk.id);
    if (!risk.onLaunchPath || !stats?.meanSlipMonths || MODEL_DEFAULTS.excludedRiskIds.includes(risk.id)) return [];
    return [measureBuyback(inputs, config, baseline, risk, stats, budgetUsd)];
  }).sort((left, right) => right.daysBoughtBack - left.daysBoughtBack || right.costSavedUsd - left.costSavedUsd);
}

export function runRiskMitigationAnalysis(inputs) {
  const config = analysisSettings({});
  const baseline = runJclModel(inputs, config);
  return inputs.risks.map((risk) => {
    const conditional = !baseline.riskStats.has(risk.id);
    const scenario = conditional ? {
      ...config,
      disabledRiskIds: JCL_DEFAULTS.excludedRiskIds.filter((id) => id !== risk.id),
    } : config;
    const reference = conditional ? runJclModel(inputs, scenario) : baseline;
    return {
      ...measureBuyback(inputs, scenario, reference, risk, reference.riskStats.get(risk.id), JCL_DEFAULTS.buybackBudgetUsd),
      conditional,
    };
  });
}

const TORNADO_ASSUMPTIONS = [
  { key: 'consequenceScale', label: 'Risk consequence scale', low: 0.5, high: 1.5 },
  { key: 'correlation', label: 'Element cost correlation', low: 0, high: 0.6 },
  { key: 'delayCostShare', label: 'Burn continuing during delay', low: 0.15, high: 0.55 },
  { key: 'taskDurationSpreadScale', label: 'Task duration spread scale', low: 0.5, high: 1.5 },
  { key: 'riskProbabilityScale', label: 'Risk probability scale', low: 0.5, high: 1.5 },
];

export function runTornadoAnalysis(inputs, settings = {}) {
  const config = analysisSettings(settings);
  const baseline = runJclModel(inputs, config);
  return TORNADO_ASSUMPTIONS.map(({ key, label, low, high }) => {
    const current = config[key] ?? JCL_DEFAULTS[key];
    const lowValue = Math.min(low, current);
    const highValue = Math.max(high, current);
    const lowResult = runJclModel(inputs, { ...config, [key]: lowValue });
    const highResult = runJclModel(inputs, { ...config, [key]: highValue });
    return {
      key,
      label,
      lowLabel: `${Math.round(lowValue * 100)}%`,
      highLabel: `${Math.round(highValue * 100)}%`,
      baseP70Cost: baseline.p70Cost,
      lowP70Cost: lowResult.p70Cost,
      highP70Cost: highResult.p70Cost,
      baseP50Slip: baseline.p50SlipMonths,
      lowP50Slip: lowResult.p50SlipMonths,
      highP50Slip: highResult.p50SlipMonths,
    };
  }).sort((left, right) => Math.abs(right.highP70Cost - right.lowP70Cost) - Math.abs(left.highP70Cost - left.lowP70Cost));
}

export function runSensitivityAnalysis(inputs, settings = {}) {
  return [
    { label: 'Optimistic assumptions', scale: 0.75 },
    { label: 'Baseline assumptions', scale: 1 },
    { label: 'Stressed assumptions', scale: 1.25 },
  ].map(({ label, scale }) => {
    // Full trial count, so the middle column is the same result as the headline tiles.
    const scenario = { ...settings };
    for (const key of ['consequenceScale', 'taskDurationSpreadScale', 'riskProbabilityScale', 'delayCostShare']) {
      scenario[key] = (settings[key] ?? JCL_DEFAULTS[key]) * scale;
    }
    const { p70Cost, p50SlipMonths, confidenceInBudget, jointConfidencePlan } = runJclModel(inputs, scenario);
    return { label, scale, p70Cost, p50SlipMonths, confidenceInBudget, jointConfidencePlan };
  });
}
