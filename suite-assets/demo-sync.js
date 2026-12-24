import { mergeQueryState } from './suite-context.js';

export const DEMO_STORAGE_KEY = 'gateway-suite-demo';
export const DEMO_DAYS_PER_MONTH = 30;
export const MAX_DEMO_DAYS = 360;
const CHANNEL = 'gateway-suite-sync';

function validScenario(value) {
  return value && /^[\w-]+$/.test(value.taskId) && typeof value.taskName === 'string' &&
    typeof value.wbsId === 'string' && typeof value.moduleKey === 'string' &&
    Number.isInteger(value.slipDays) && value.slipDays > 0 && value.slipDays <= MAX_DEMO_DAYS &&
    value.slipMonths === value.slipDays / DEMO_DAYS_PER_MONTH &&
    [value.launchSlipDays, value.affectedTaskCount, value.costDeltaM, value.updatedAt].every(Number.isFinite) &&
    [value.baselineByYear, value.shiftedByYear].every((years) => Array.isArray(years) &&
      years.every((entry) => /^FY\d{4}$/.test(entry?.fy) && Number.isFinite(entry.amountUsd)));
}

export function readDemoScenario() {
  try {
    const value = JSON.parse(localStorage.getItem(DEMO_STORAGE_KEY));
    return validScenario(value) ? value : null;
  } catch {
    return null;
  }
}

export function readDemoQuery(search = window.location.search) {
  const params = new URLSearchParams(search);
  const taskId = params.get('demoTask');
  const days = Math.round(Number(params.get('slipMonths')) * DEMO_DAYS_PER_MONTH);
  return taskId && days > 0 && days <= MAX_DEMO_DAYS ? { taskId, slipDays: days } : null;
}

export function demoQuery(scenario) {
  return {
    demoTask: scenario?.taskId || '',
    slipMonths: scenario ? Number(scenario.slipMonths.toFixed(4)) : '',
    module: scenario?.moduleKey || '',
  };
}

export function syncDemoUrl(scenario, { ownsModule = false } = {}) {
  const { module, ...params } = demoQuery(scenario);
  mergeQueryState(ownsModule ? { ...params, module } : params);
}

export function connectDemoSync(onUpdate) {
  let channel;
  try {
    if (typeof BroadcastChannel !== 'undefined') channel = new BroadcastChannel(CHANNEL);
  } catch {
    // The storage event can still synchronize same-origin tabs.
  }

  let last = readDemoScenario()?.updatedAt ?? null;
  function receive(scenario) {
    if (scenario !== null && !validScenario(scenario)) return;
    const version = scenario?.updatedAt ?? null;
    if (version === last) return;
    last = version;
    onUpdate(scenario);
  }

  channel?.addEventListener('message', ({ data }) => {
    if (data?.type === 'demo-scenario') receive(data.scenario);
  });
  window.addEventListener('storage', ({ key }) => {
    if (key === DEMO_STORAGE_KEY || key === null) receive(readDemoScenario());
  });

  return (scenario) => {
    const value = scenario && { ...scenario, updatedAt: Math.max(Date.now(), (last ?? 0) + 1) };
    last = value?.updatedAt ?? null;
    try {
      if (value) localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(value));
      else localStorage.removeItem(DEMO_STORAGE_KEY);
    } catch {
      // The active tab and BroadcastChannel still work without persistence.
    }
    channel?.postMessage({ type: 'demo-scenario', scenario: value });
    return value;
  };
}
