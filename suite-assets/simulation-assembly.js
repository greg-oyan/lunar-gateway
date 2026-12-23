const DAY = 86400000;
const START = Date.UTC(2027, 0, 1);
const EVENTS = {
  PPE: ['M-026', 'NRHO insertion', 'M-024'],
  MHC: ['M-026', 'NRHO insertion', 'M-024'],
  IHAB: ['M-031', 'Berthing and activation'],
  EVR: ['T-117', 'First scheduled on-orbit work', 'M-034'],
  AIRLOCK: ['T-164', 'Start of docking and commissioning', 'M-036'],
};
const COLORS = {
  neutral: '#94a3b8', planned: '#fbbf24', transit: '#60a5fa', assembled: '#34d399',
  critical: '#fb7185', high: '#fb923c', moderate: '#facc15', watch: '#34d399',
};

async function readData(file) {
  const res = await fetch(new URL(file, import.meta.url));
  if (!res.ok) throw new Error('Planning data unavailable');
  return res.json();
}

export async function setupAssembly(catalog, crosswalk, onUpdate) {
  const panel = document.getElementById('assembly');
  const scrub = document.getElementById('assembly-scrub');
  const date = document.getElementById('assembly-date');
  const play = document.getElementById('assembly-play');
  const reset = document.getElementById('assembly-reset');
  const lens = document.getElementById('assembly-lens');
  const legend = document.getElementById('assembly-legend');
  const list = document.getElementById('assembly-list');
  const inputs = document.getElementById('assembly-inputs');
  let datasets;
  try {
    datasets = await Promise.all([
      readData('../schedule/data/gateway-schedule.json'),
      readData('../cost/data/gateway-cost.json'),
      readData('../risk/data/risks.json'),
      crosswalk,
    ]);
  } catch {
    legend.textContent = 'Planning data unavailable. The assembled reference is still available.';
    return () => {};
  }
  const [schedule, cost, risk, mapping] = datasets;
  const milestones = new Map(schedule.milestones.map(row => [row.id, row]));
  const tasks = new Map([...schedule.milestones.map(row => row.task),
    ...schedule.drivers.flatMap(driver => driver.representativeTasks ?? [])]
    .filter(row => row?.startDate).map(row => [row.id, row]));
  const modules = Object.keys(catalog).map(key => {
    const [id, event, launchId] = EVENTS[key] ?? [];
    const arrival = milestones.get(id)?.date ?? tasks.get(id)?.startDate;
    const launch = milestones.get(launchId)?.date;
    const link = mapping.simulation.byModuleKey[key];
    return {
      key, id, event, arrival, launch,
      cost: cost.categories.find(row => row.id === link?.primaryWbsId)?.baseUsd,
      risk: risk.risks.find(row => row.id === link?.primaryRiskId)?.priority,
      basis: link?.relation === 'closest' ? ' (closest WBS match)' : '',
    };
  });
  const maxCost = Math.max(...modules.map(item => item.cost || 0), 1);
  scrub.max = (Date.parse(schedule.timeline.end) - START) / DAY;
  const formatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
  const money = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', notation: 'compact' });
  const formatDate = iso => formatter.format(Date.parse(iso));
  const rows = new Map(modules.map(item => {
    const row = document.createElement('li');
    row.dataset.module = item.key;
    list.append(row);
    return [item.key, row];
  }));
  let timeline = false;
  let playing = false;
  let fractionalDay = 0;

  function update() {
    const ms = START + Number(scrub.value) * DAY;
    const iso = new Date(ms).toISOString().slice(0, 10);
    date.textContent = timeline ? formatter.format(ms) : 'Assembled reference';
    scrub.setAttribute('aria-valuetext', formatter.format(ms));
    const mode = lens.value;
    legend.textContent = {
      normal: 'Modules appear at their on-orbit plan gates. The assembled reference includes legacy hardware.',
      cost: 'Lighter blue = higher illustrative WBS base estimate. Gray = no linked estimate.',
      risk: 'Primary linked risk score: red 16–25, orange 12–15, yellow 8–11, green 1–7; gray = no linked risk.',
      schedule: 'Green on orbit, blue in transit, amber planned, gray no date. In the assembled reference, colors show status on Jan 1, 2027.',
    }[mode];
    onUpdate(modules.map(item => {
      let status = 'No scheduled arrival';
      let color = COLORS.neutral;
      const arrived = Boolean(item.arrival && item.arrival <= iso);
      if (arrived) { status = 'On orbit'; color = COLORS.assembled; }
      else if (item.launch && item.launch <= iso) { status = 'In transit'; color = COLORS.transit; }
      else if (item.arrival) { status = 'Planned'; color = COLORS.planned; }

      let value = '';
      if (mode === 'cost') {
        color = item.cost == null ? COLORS.neutral : `hsl(208, 88%, ${36 + 44 * item.cost / maxCost}%)`;
        value = item.cost == null ? 'No linked estimate' : money.format(item.cost) + item.basis;
      }
      if (mode === 'risk') {
        const score = item.risk;
        const band = score >= 16 ? 'critical' : score >= 12 ? 'high' : score >= 8 ? 'moderate' : 'watch';
        color = score == null ? COLORS.neutral : COLORS[band];
        value = score == null ? 'No linked risk' : `${score}/25 · ${band}${item.basis}`;
      }
      if (!timeline && mode !== 'schedule') status = item.arrival ? 'Assembly reference' : status;
      const row = rows.get(item.key);
      row.style.setProperty('--module-color', mode === 'normal' ? COLORS.neutral : color);
      const name = item.key === 'MHC' ? 'HALO (MHC model)' : item.key === 'EVR' ? 'Canadarm3 (EVR model)' : catalog[item.key].abbr;
      const gate = item.arrival ? `${item.event} · ${formatDate(item.arrival)} (${item.id})` : '';
      const description = [name + ': ' + status, value, gate].filter(Boolean).join(' · ');
      if (row.textContent !== description) row.textContent = description;
      return { key: item.key, visible: !timeline || arrived, color: mode === 'normal' ? null : color };
    }));
  }

  function setPlaying(value) {
    playing = value;
    play.textContent = value ? 'Pause build' : 'Play build';
  }
  inputs.disabled = false;
  scrub.addEventListener('input', () => {
    timeline = true;
    setPlaying(false);
    update();
  });
  play.addEventListener('click', () => {
    if (playing) { setPlaying(false); return; }
    if (!timeline || scrub.value === scrub.max) scrub.value = 0;
    timeline = true;
    fractionalDay = 0;
    setPlaying(true);
    update();
  });
  reset.addEventListener('click', () => {
    timeline = false;
    scrub.value = 0;
    setPlaying(false);
    update();
  });
  lens.addEventListener('change', () => {
    update();
  });
  panel.addEventListener('toggle', () => { if (!panel.open) setPlaying(false); });
  update();

  return dt => {
    if (!playing) return;
    fractionalDay += dt * 60;
    const days = Math.floor(fractionalDay);
    if (!days) return;
    fractionalDay -= days;
    scrub.value = Math.min(Number(scrub.max), Number(scrub.value) + days);
    if (scrub.value === scrub.max) setPlaying(false);
    update();
  };
}
