import { calendarDay, calculateScheduleCPM } from '../schedule/cpm.js';
import { MODEL_DEFAULTS } from '../confidence/model.js';
import { DEMO_DAYS_PER_MONTH } from './demo-sync.js';

const DAY_MS = 86_400_000;
const MODEL_DAYS_PER_MONTH = 30.4375;

export function shiftDate(date, days) {
  return new Date((calendarDay(date) + days) * DAY_MS).toISOString().slice(0, 10);
}

function fiscalYear(date) {
  return Number(date.slice(0, 4)) + (Number(date.slice(5, 7)) >= 10 ? 1 : 0);
}

function phasedCategory(categories, wbsId) {
  for (let id = wbsId; id; id = id.includes('.') ? id.slice(0, id.lastIndexOf('.')) : '') {
    const match = categories.find((row) => row.id === id && row.yearly.some(({ totalUsd }) => totalUsd > 0));
    if (match) return match;
  }
  return null;
}

function projectCost(cost, category, slipDays, launchDate, launchSlipDays) {
  const baseline = new Map(cost.years.map(({ fy, totalUsd }) => [fy, totalUsd]));
  const shifted = new Map(baseline);
  const add = (fy, amount) => shifted.set(fy, (shifted.get(fy) || 0) + amount);
  const fyStart = (fy) => Date.UTC(fy - 1, 9, 1) / DAY_MS;

  for (const { fy, totalUsd } of category?.yearly || []) {
    if (!totalUsd || !slipDays) continue;
    const year = Number(fy.slice(2));
    const start = fyStart(year) + slipDays;
    const finish = fyStart(year + 1) + slipDays;
    add(fy, -totalUsd);
    for (let target = year; fyStart(target) < finish; target += 1) {
      const overlap = Math.min(finish, fyStart(target + 1)) - Math.max(start, fyStart(target));
      if (overlap > 0) add('FY' + target, totalUsd * overlap / (finish - start));
    }
  }

  const launchFy = fiscalYear(launchDate);
  const burnYears = cost.years.filter(({ fy }) => Number(fy.slice(2)) <= launchFy && Number(fy.slice(2)) > launchFy - 3);
  const monthlyBurn = burnYears.length ? burnYears.reduce((sum, { directUsd }) => sum + directUsd, 0) / (burnYears.length * 12) : 0;
  const addedUsd = launchSlipDays / MODEL_DAYS_PER_MONTH * monthlyBurn * MODEL_DEFAULTS.delayCostShare;
  if (addedUsd) add('FY' + fiscalYear(shiftDate(launchDate, launchSlipDays)), addedUsd);

  const years = [...new Set([...baseline.keys(), ...shifted.keys()])].sort();
  return {
    costDeltaM: addedUsd / 1e6,
    baselineByYear: years.map((fy) => ({ fy, amountUsd: baseline.get(fy) || 0 })),
    shiftedByYear: years.map((fy) => ({ fy, amountUsd: shifted.get(fy) || 0 })),
  };
}

export function createDemoModel(schedule, cost, crosswalk) {
  const { tasks, milestones } = schedule;
  const base = calculateScheduleCPM(tasks);
  const launch = milestones.find(({ id }) => id === MODEL_DEFAULTS.launchMilestoneId);
  if (!launch || !base.byId.has(launch.relatedTaskId)) throw new Error('Demo launch milestone unavailable');

  return function project(taskId, slipDays) {
    const task = tasks.find(({ id }) => id === taskId);
    if (!task) return null;

    const shifted = slipDays ? calculateScheduleCPM(tasks, {
      notBeforeById: new Map([[task.id, base.byId.get(task.id).earlyStart + slipDays]]),
    }) : base;
    const taskSlips = new Map(tasks.map(({ id }) => [id, shifted.byId.get(id).earlyStart - base.byId.get(id).earlyStart]));
    const affectedMilestones = new Map(milestones.flatMap((milestone) => {
      const anchor = tasks.find(({ id }) => id === milestone.relatedTaskId);
      const days = taskSlips.get(anchor?.id) || 0;
      return days && anchor.startDate <= milestone.date && milestone.date <= anchor.endDate
        ? [[milestone.id, { ...milestone, shiftedDate: shiftDate(milestone.date, days), days }]] : [];
    }));
    const launchSlipDays = taskSlips.get(launch.relatedTaskId);
    const category = phasedCategory(cost.categories, task.wbsId);

    return {
      scenario: {
        taskId, taskName: task.name, wbsId: task.wbsId,
        moduleKey: crosswalk?.wbs?.byId?.[task.wbsId]?.simulation?.moduleKeys?.[0] || '',
        slipDays, slipMonths: slipDays / DEMO_DAYS_PER_MONTH, launchSlipDays,
        affectedTaskCount: base.getDownstreamChain(taskId).filter((id) => taskSlips.get(id) > 0).length,
        ...projectCost(cost, category, slipDays, launch.date, launchSlipDays),
        updatedAt: 0,
      },
      taskSlips, affectedMilestones, launchDate: launch.date, shiftedLaunchDate: shiftDate(launch.date, launchSlipDays),
      phasedWbsId: category?.id || '',
    };
  };
}
