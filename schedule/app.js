import {
  applySuiteNav,
  buildOpenInHtml,
  buildScopeEmptyStateHtml,
  buildScopePillHtml,
  buildSuiteHref,
  getSharedContextEntries,
  hasSharedContext,
  loadSuiteCrosswalk,
  mergeQueryState,
  readSharedContext,
  resolveScope,
} from '../suite-assets/suite-context.js';
import { createDemoModel, shiftDate } from '../suite-assets/demo-scenario.js';
import {
  connectDemoSync, demoQuery, DEMO_DAYS_PER_MONTH, MAX_DEMO_DAYS, readDemoQuery, readDemoScenario, syncDemoUrl,
} from '../suite-assets/demo-sync.js';

const DATA_URL = './data/gateway-schedule.json';
const CROSSWALK_URL = '../suite-assets/data/gateway-crosswalk.json';

const appTitle = document.getElementById('appTitle');
const appSubtitle = document.getElementById('appSubtitle');
const generatedAt = document.getElementById('generatedAt');
const stageFrame = document.getElementById('stageFrame');
const overviewContent = document.getElementById('overviewContent');
const timelineChart = document.getElementById('timelineChart');
const detailPanel = document.getElementById('detailPanel');
const detailHeading = document.getElementById('detailHeading');
const detailSubtitle = document.getElementById('detailSubtitle');
const detailContent = document.getElementById('detailContent');
const demoPanel = document.getElementById('demoPanel');
const DAY_MS = 86_400_000;

// The six dates that anchor the chart's Key set alongside every phase's
// curated keyMilestoneIds. No other milestone id list exists in the app;
// everything else derives from the dataset.
const TIMELINE_ANCHORS = ['M-001', 'M-009', 'M-017', 'M-024', 'M-030', 'M-037'];

const dateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
});
const scenarioDateFormatter = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeZone: 'UTC',
});

const state = {
  data: null,
  milestonesById: new Map(),
  tasksById: new Map(),
  phasesById: new Map(),
  yearsById: new Map(),
  driversById: new Map(),
  selection: null,
  activeDriverId: null,
  milestoneDensity: 'key',
  crosswalk: null,
  sharedContext: {},
  demoModel: null,
  demoProjection: null,
  demoError: false,
};

let drag = null;
const publishDemo = connectDemoSync((scenario) => {
  if (!state.demoModel || drag) return;
  setDemo(scenario?.taskId, scenario?.slipDays || 0);
});

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function firstSentence(value) {
  const text = cleanText(value);
  const match = text.match(/^.*?[.!?](?:\s|$)/);
  return match ? match[0].trim() : text;
}

function pluralize(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function dateValue(value) {
  return new Date(`${value}T00:00:00Z`).getTime();
}

function formatScenarioDate(value) {
  return scenarioDateFormatter.format(new Date(`${value}T00:00:00Z`));
}

function shiftedTaskDateRange(task) {
  const days = state.demoProjection?.taskSlips.get(task?.id) || 0;
  if (!days) return null;
  const baseline = state.tasksById.get(task.id) || task;
  return `${formatScenarioDate(shiftDate(baseline.startDate, days))} to ${formatScenarioDate(shiftDate(baseline.endDate, days))} · Baseline: ${formatScenarioDate(baseline.startDate)} to ${formatScenarioDate(baseline.endDate)}`;
}

function shiftedMilestoneDate(milestone) {
  const shifted = state.demoProjection?.affectedMilestones.get(milestone.id);
  return shifted ? `${formatScenarioDate(shifted.shiftedDate)} · Baseline: ${milestone.dateLabel}` : milestone.dateLabel;
}

function uniqueById(items) {
  const seen = new Map();
  items.filter(Boolean).forEach((item) => {
    if (!seen.has(item.id)) seen.set(item.id, item);
  });
  return [...seen.values()];
}

function tagClass(tone) {
  switch (tone) {
    case 'forest':
      return 'tag tag--forest';
    case 'copper':
      return 'tag tag--copper';
    case 'plum':
      return 'tag tag--plum';
    case 'danger':
      return 'tag tag--danger';
    default:
      return 'tag tag--brand';
  }
}

function buildMaps(data) {
  state.milestonesById = new Map(data.milestones.map((item) => [item.id, item]));
  state.tasksById = new Map((data.tasks || []).map((item) => [item.id, item]));
  state.phasesById = new Map(data.phases.map((item) => [item.id, item]));
  state.yearsById = new Map(data.years.map((item) => [String(item.year), item]));
  state.driversById = new Map(data.drivers.map((item) => [item.id, item]));
}

function getScope() {
  return resolveScope(state.crosswalk, state.sharedContext?.wbs);
}

// The crosswalk is the join table between WBS and schedule: the scoped
// milestone set is the union of schedule.milestoneIds over every crosswalk
// WBS node inside the scope subtree. Returns null when no scope is active.
function getScopedMilestoneIdSet() {
  const scope = getScope();
  if (!scope) return null;

  const ids = new Set();
  Object.values(state.crosswalk?.wbs?.byId || {}).forEach((node) => {
    if (!scope.has(node.id)) return;
    (node.schedule?.milestoneIds || []).forEach((id) => ids.add(id));
  });
  return ids;
}

function isMilestoneInScope(milestoneId, scopedIds = getScopedMilestoneIdSet()) {
  return !scopedIds || scopedIds.has(milestoneId);
}

function getSelectedMilestone() {
  return state.selection?.type === 'milestone' ? state.milestonesById.get(state.selection.id) || null : null;
}

function taskCoversMilestone(task, milestone) {
  return task && task.startDate <= milestone.date && milestone.date <= task.endDate;
}

function getSelectedTask() {
  if (state.selection?.type === 'task') return state.tasksById.get(state.selection.id) || null;
  const milestone = getSelectedMilestone();
  if (!milestone) return null;
  const task = state.tasksById.get(milestone.relatedTaskId);
  return taskCoversMilestone(task, milestone) ? task : null;
}

function getSelectedPhase() {
  return state.selection?.type === 'phase' ? state.phasesById.get(state.selection.id) || null : null;
}

function getFocusedPhase() {
  const milestone = getSelectedMilestone();
  if (milestone) return state.phasesById.get(milestone.phaseId) || null;
  return getSelectedPhase();
}

function getPhaseDrivers(phaseId) {
  return state.data.drivers.filter((driver) => driver.primaryPhaseId === phaseId);
}

function getMilestoneDrivers(milestone) {
  return state.data.drivers.filter((driver) => driver.linkedMilestones.some((item) => item.id === milestone.id));
}

function getActiveDriver() {
  return state.driversById.get(state.activeDriverId) || state.driversById.get(state.data.defaultDriverId) || state.data.drivers[0] || null;
}

function getSelectedContext() {
  const milestone = getSelectedMilestone();
  if (milestone) {
    const milestoneContext = state.crosswalk?.schedule?.byMilestoneId?.[milestone.id];
    return {
      milestone,
      phase: state.phasesById.get(milestone.phaseId) || null,
      wbsId: milestoneContext?.primaryWbsId || milestone.task?.wbsId || '',
      riskId: milestoneContext?.risks.ids?.[0] || milestone.linkedRisks[0]?.id || '',
      docId: milestoneContext?.documents.sourceDocIds?.[0] || '',
      moduleKey: milestoneContext?.simulation.moduleKeys?.[0] || '',
      body: milestoneContext?.reason || `Selected because ${milestone.shortName} is the strongest linked schedule anchor in the current crosswalk.`,
    };
  }

  const phase = getSelectedPhase();
  if (phase) {
    const phaseContext = state.crosswalk?.schedule?.byPhaseId?.[phase.id];
    return {
      milestone: phaseContext?.primaryMilestoneId ? state.milestonesById.get(phaseContext.primaryMilestoneId) || null : null,
      phase,
      wbsId: phaseContext?.primaryWbsId || '',
      riskId: phaseContext?.riskIds?.[0] || '',
      docId: phaseContext?.documents.sourceDocIds?.[0] || '',
      moduleKey: phaseContext?.simulation.moduleKeys?.[0] || '',
      body: phaseContext?.reason || `Selected because ${phase.name} is the clearest phase-level schedule grouping in the current data.`,
    };
  }

  const task = getSelectedTask();
  return {
    milestone: null,
    phase: null,
    wbsId: task?.wbsId || '',
    riskId: '',
    docId: '',
    moduleKey: '',
    body: '',
  };
}

// Top suite nav carries only the origin and an explicitly set scope. It never
// derives wbs/milestone/risk/doc/module from the current selection.
function buildTopNavContext() {
  return {
    from: 'schedule',
    wbs: getScope()?.id || '',
  };
}

function syncSuiteNavigation() {
  applySuiteNav(buildTopNavContext(), { currentRoute: 'schedule' });
}

function getDefaultSelection() {
  return state.data?.defaultSelection || null;
}

function isDefaultSelection(selection) {
  const defaultSelection = getDefaultSelection();
  if (!selection && !defaultSelection) return true;
  if (!selection || !defaultSelection) return false;
  return selection.type === defaultSelection.type && selection.id === defaultSelection.id;
}

function syncUrlState() {
  const milestone = getSelectedMilestone();
  const phase = getSelectedPhase();
  const contextIsActive = hasSharedContext(state.sharedContext);
  const selectionIsDefault = isDefaultSelection(state.selection);
  const shouldPersistSelection = contextIsActive || !selectionIsDefault;

  mergeQueryState({
    ...getSharedContextEntries(state.sharedContext),
    milestone: shouldPersistSelection ? milestone?.id || '' : '',
    phase: shouldPersistSelection ? (milestone ? milestone.phaseId : phase?.id || '') : '',
    task: state.selection?.type === 'task' ? state.selection.id : '',
  });
  if (state.demoModel) syncDemoUrl(state.demoProjection?.scenario, { ownsModule: Boolean(state.demoProjection) });
}

function resolveInitialSelection() {
  const taskFromUrl = new URLSearchParams(window.location.search).get('task');
  if (state.tasksById.has(taskFromUrl)) return { type: 'task', id: taskFromUrl };

  const milestoneFromUrl = state.sharedContext.milestone;
  if (milestoneFromUrl && state.milestonesById.has(milestoneFromUrl)) {
    return { type: 'milestone', id: milestoneFromUrl };
  }

  const phaseFromUrl = state.sharedContext.phase;
  if (phaseFromUrl && state.phasesById.has(phaseFromUrl)) {
    return { type: 'phase', id: phaseFromUrl };
  }

  const wbsContext = state.sharedContext.wbs ? state.crosswalk?.wbs?.byId?.[state.sharedContext.wbs] : null;
  if (wbsContext?.schedule.primaryMilestoneId && state.milestonesById.has(wbsContext.schedule.primaryMilestoneId)) {
    return { type: 'milestone', id: wbsContext.schedule.primaryMilestoneId };
  }
  if (wbsContext?.schedule.phaseId && state.phasesById.has(wbsContext.schedule.phaseId)) {
    return { type: 'phase', id: wbsContext.schedule.phaseId };
  }

  const riskContext = state.sharedContext.risk ? state.crosswalk?.risk?.byId?.[state.sharedContext.risk] : null;
  if (riskContext?.primaryMilestoneId && state.milestonesById.has(riskContext.primaryMilestoneId)) {
    return { type: 'milestone', id: riskContext.primaryMilestoneId };
  }

  const moduleContext = state.sharedContext.module
    ? state.crosswalk?.simulation?.byModuleKey?.[state.sharedContext.module]
    : null;
  if (moduleContext?.primaryMilestoneId && state.milestonesById.has(moduleContext.primaryMilestoneId)) {
    return { type: 'milestone', id: moduleContext.primaryMilestoneId };
  }

  return state.data.defaultSelection || null;
}

function renderContextBanner() {
  if (getScope()) return '';
  const context = getSelectedContext();
  if (!hasSharedContext(state.sharedContext) || (!context.milestone && !context.phase)) return '';

  const title = context.wbsId
    ? `Showing schedule activity related to WBS ${context.wbsId}`
    : context.milestone
      ? `Showing schedule activity for ${context.milestone.shortName}`
      : `Showing schedule activity for ${context.phase.name}`;

  return `
    <section class="suite-context-banner">
      <p class="suite-context-banner__eyebrow">Cross-App Context</p>
      <h3 class="suite-context-banner__title">${escapeHtml(title)}</h3>
      <p class="suite-context-banner__body">${escapeHtml(context.body)}</p>
      <div class="suite-context-banner__chips">
        ${context.phase ? `<span class="suite-context-chip"><strong>Phase</strong>${escapeHtml(context.phase.name)}</span>` : ''}
        ${context.milestone ? `<span class="suite-context-chip"><strong>Milestone</strong>${escapeHtml(context.milestone.id)}</span>` : ''}
        ${context.wbsId ? `<span class="suite-context-chip"><strong>WBS</strong>${escapeHtml(context.wbsId)}</span>` : ''}
      </div>
      <div class="suite-context-actions">
        <button class="suite-context-action" type="button" data-action="reset-view">Reset view</button>
      </div>
    </section>
  `;
}

function renderContextActions() {
  const context = getSelectedContext();
  const milestoneId = context.milestone?.id || '';
  return buildOpenInHtml([
    { label: 'WBS', href: buildSuiteHref('wbs', { from: 'schedule', wbs: context.wbsId, milestone: milestoneId }) },
    {
      label: 'Cost',
      href: buildSuiteHref('cost', { from: 'schedule', wbs: context.wbsId, milestone: milestoneId, view: 'module' }),
    },
    {
      label: 'Risk',
      href: buildSuiteHref('risk', { from: 'schedule', wbs: context.wbsId, milestone: milestoneId, risk: context.riskId }),
    },
    {
      label: 'Documents',
      href: buildSuiteHref('documents', { from: 'schedule', wbs: context.wbsId, milestone: milestoneId, doc: context.docId }),
    },
  ]);
}

function buildEmptyState(title, body) {
  return `
    <div class="empty-state">
      <strong>${escapeHtml(title)}</strong>
      <p>${escapeHtml(body)}</p>
    </div>
  `;
}

function syncActiveDriver(selection) {
  if (!selection) {
    state.activeDriverId = state.data.defaultDriverId;
    return;
  }

  if (selection.type === 'phase') {
    const driver = getPhaseDrivers(selection.id)[0];
    state.activeDriverId = driver?.id || state.data.defaultDriverId;
    return;
  }

  if (selection.type === 'milestone') {
    const milestone = state.milestonesById.get(selection.id);
    if (!milestone) {
      state.activeDriverId = state.data.defaultDriverId;
      return;
    }

    const driver = getMilestoneDrivers(milestone)[0] || getPhaseDrivers(milestone.phaseId)[0];
    state.activeDriverId = driver?.id || state.data.defaultDriverId;
    return;
  }

  state.activeDriverId = state.data.defaultDriverId;
}

function setSelection(selection) {
  state.selection = selection;
  syncActiveDriver(selection);
  renderApp();
}

function getKeyMilestoneIdSet() {
  return new Set([
    ...TIMELINE_ANCHORS,
    ...state.data.phases.flatMap((phase) => phase.keyMilestoneIds || []),
  ]);
}

// Milestones drawn on the lanes: scope-filtered, then thinned to the Key set
// unless density is `all`. The current selection always stays visible.
function getTimelineMilestones() {
  const scopedIds = getScopedMilestoneIdSet();
  const keyIds = getKeyMilestoneIdSet();
  const selectedId = state.selection?.type === 'milestone' ? state.selection.id : '';

  return state.data.milestones
    .filter((milestone) => isMilestoneInScope(milestone.id, scopedIds))
    .filter(
      (milestone) =>
        state.milestoneDensity === 'all' || keyIds.has(milestone.id) || milestone.id === selectedId,
    )
    .sort((left, right) => dateValue(left.date) - dateValue(right.date));
}

function getScopedMilestoneCount() {
  const scopedIds = getScopedMilestoneIdSet();
  if (!scopedIds) return state.data.milestones.length;
  return state.data.milestones.filter((milestone) => scopedIds.has(milestone.id)).length;
}

function getTimelineMetrics() {
  const minTime = dateValue(state.data.timeline.start);
  const latestMilestone = Math.max(...[...(state.demoProjection?.affectedMilestones.values() || [])]
    .map(({ shiftedDate }) => dateValue(shiftedDate)));
  const maxTime = Math.max(dateValue(state.data.timeline.end), latestMilestone);
  const total = maxTime - minTime;
  return { minTime, maxTime, total };
}

function getTimelinePosition(date) {
  const { minTime, total } = getTimelineMetrics();
  return ((dateValue(date) - minTime) / total) * 100;
}

function buildStageOverview() {
  const scope = getScope();
  overviewContent.innerHTML = `
    ${scope ? buildScopePillHtml(scope) : ''}
    ${renderContextBanner()}
  `;
}

function buildScheduleAxis() {
  return state.data.years
    .map((year) => {
      const position = getTimelinePosition(year.start);
      return `
        <div class="schedule-axis__year" style="left:${position}%;">
          <span class="schedule-axis__label">${escapeHtml(year.label)}</span>
        </div>
      `;
    })
    .join('');
}

function buildLaneMilestones(phase, visibleMilestones) {
  const selectedMilestone = getSelectedMilestone();

  const keyIds = getKeyMilestoneIdSet();

  return visibleMilestones
    .filter((milestone) => milestone.phaseId === phase.id)
    .map((milestone) => {
      const shifted = state.demoProjection?.affectedMilestones.get(milestone.id);
      const date = shifted?.shiftedDate || milestone.date;
      const label = shifted
        ? `${milestone.shortName}, ${formatScenarioDate(date)} · Baseline: ${milestone.dateLabel} (+${shifted.days} days)`
        : `${milestone.shortName}, ${milestone.dateLabel}`;
      const classes = [
        'lane-milestone',
        `lane-milestone--${milestone.tone || 'brand'}`,
        keyIds.has(milestone.id) ? 'lane-milestone--key' : '',
        selectedMilestone?.id === milestone.id ? 'lane-milestone--active' : '',
        shifted ? 'lane-milestone--shifted' : '',
      ]
        .filter(Boolean)
        .join(' ');

      return `
        <button
          class="${classes}"
          type="button"
          data-select-type="milestone"
          data-select-id="${escapeHtml(milestone.id)}"
          style="left:${getTimelinePosition(date)}%;"
          data-schedule-date="${date}"
          aria-label="${escapeHtml(label)}"
          title="${escapeHtml(label)}"
          aria-pressed="${String(selectedMilestone?.id === milestone.id)}"
        ><span class="lane-milestone__diamond" aria-hidden="true"></span></button>
      `;
    })
    .join('');
}

function buildScheduleLanes() {
  const focusedPhase = getFocusedPhase();
  const visibleMilestones = getTimelineMilestones();

  return state.data.phases
    .map((phase) => {
      const left = getTimelinePosition(phase.start);
      const width = Math.max(getTimelinePosition(phase.end) - left, 7);
      const classes = [
        'schedule-lane',
        `schedule-lane--${phase.tone || 'brand'}`,
        focusedPhase?.id === phase.id ? 'schedule-lane--active' : '',
        focusedPhase && focusedPhase.id !== phase.id ? 'schedule-lane--muted' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const barClasses = [
        'schedule-lane__bar',
        `schedule-lane__bar--${phase.tone || 'brand'}`,
        focusedPhase?.id === phase.id ? 'schedule-lane__bar--active' : '',
      ]
        .filter(Boolean)
        .join(' ');

      return `
        <div class="${classes}">
          <button
            class="schedule-lane__select"
            type="button"
            data-select-type="phase"
            data-select-id="${escapeHtml(phase.id)}"
            aria-pressed="${String(focusedPhase?.id === phase.id)}"
            title="${escapeHtml(`${phase.name}: ${phase.rangeLabel}`)}"
          >
            <div class="schedule-lane__label">
              <strong>${escapeHtml(phase.name)}</strong>
              <span class="mono">${escapeHtml(phase.rangeLabel)}</span>
            </div>
          </button>
          <div class="schedule-lane__plot">
            <div class="schedule-lane__baseline"></div>
            <button
              class="${barClasses}"
              type="button"
              data-select-type="phase"
              data-select-id="${escapeHtml(phase.id)}"
              aria-label="${escapeHtml(`${phase.name}: ${phase.rangeLabel}`)}"
              style="left:${left}%; width:${Math.max(width, 8)}%;"
            ></button>
            ${buildLaneMilestones(phase, visibleMilestones)}
          </div>
        </div>
      `;
    })
    .join('');
}

function buildDensityToggle() {
  const options = [
    { id: 'key', label: 'Key' },
    { id: 'all', label: 'All' },
  ];

  return `
    <div class="density-toggle" role="group" aria-label="Milestone density">
      ${options
        .map(
          (option) => `
            <button
              class="density-toggle__button${state.milestoneDensity === option.id ? ' is-active' : ''}"
              type="button"
              data-density="${option.id}"
              aria-pressed="${String(state.milestoneDensity === option.id)}"
            >
              ${escapeHtml(option.label)}
            </button>
          `,
        )
        .join('')}
    </div>
  `;
}

function formatSlack(task) {
  return task.isCritical ? `${task.totalFloatDays}d slack (Critical)` : `+${task.totalFloatDays}d slack`;
}

function getTaskNeighbors(task) {
  return {
    upstream: task.predecessorLinks.map((link) => ({ task: state.tasksById.get(link.predecessorId), ...link })),
    downstream: task.successorLinks.map((link) => ({ task: state.tasksById.get(link.successorId), ...link })),
  };
}

function buildDependencyTimeline(task) {
  if (!task) return '';
  const { upstream, downstream } = getTaskNeighbors(task);
  const originals = [...upstream.map((item) => item.task), task, ...downstream.map((item) => item.task)];
  const tasks = originals.map((item) => {
    const days = state.demoProjection?.taskSlips.get(item.id) || 0;
    return days ? { ...item, startDate: shiftDate(item.startDate, days), endDate: shiftDate(item.endDate, days), days } : item;
  });
  const tasksByRow = new Map(tasks.map((item, index) => [item.id, index]));
  const shownSlip = state.demoProjection?.scenario.taskId === task.id ? state.demoProjection.scenario.slipDays : 0;
  const start = Math.min(...originals.map((item) => dateValue(item.startDate)));
  const end = Math.max(
    Math.max(...originals.map((item) => dateValue(item.endDate))) + (state.demoModel ? Math.max(120, shownSlip + 30) * DAY_MS : 0),
    ...tasks.map((item) => dateValue(item.endDate)),
  );
  const daysInView = (end - start) / DAY_MS;
  const current = tasks.find(({ id }) => id === task.id);
  const x = (date) => 4 + 92 * (dateValue(date) - start) / (end - start || 1);
  const y = (item) => 100 * (tasksByRow.get(item.id) + 0.5) / tasks.length;
  const dependencyPath = (from, to, type) => {
    const x1 = x(type === 'SS' ? from.startDate : from.endDate);
    const x2 = x(type === 'FF' ? to.endDate : to.startDate);
    const y1 = y(from);
    const y2 = y(to);
    const mid = (y1 + y2) / 2;
    return `<path class="dependency-path" d="M ${x1} ${y1} V ${mid} H ${x2} V ${y2}" marker-end="url(#dependency-arrow)"></path>`;
  };

  return `
    <section class="dependency-timeline" aria-label="Selected task dependencies" data-days-in-view="${daysInView}">
      <div class="dependency-timeline__heading">
        <h3>Task dependency timeline</h3>
        <span class="dependency-slack">${escapeHtml(formatSlack(task))}</span>
      </div>
      <div class="dependency-timeline__axis mono"><span>${new Date(start).toISOString().slice(0, 10)}</span><span>${new Date(end).toISOString().slice(0, 10)}</span></div>
      <div class="dependency-timeline__rows">
        ${tasks.map((item) => {
          const left = x(item.startDate);
          const width = x(item.endDate) - left;
          const dateRange = shiftedTaskDateRange(item) || `${item.startDate} to ${item.endDate}`;
          return `
            <div class="dependency-timeline__row" data-dependency-task="${escapeHtml(item.id)}" data-schedule-start="${item.startDate}">
              <span class="mono">${escapeHtml(item.id)}${item.days ? `<span class="demo-task-slip"> +${item.days}d</span>` : ''}</span>
              <div class="dependency-timeline__track">
                ${item.days ? `<span class="dependency-timeline__bar demo-baseline-bar" aria-hidden="true"
                  style="left:${x(state.tasksById.get(item.id).startDate)}%;width:${width}%"></span>` : ''}
                ${item.id === task.id && state.demoModel
                  ? `<button class="dependency-timeline__bar is-selected demo-drag-bar${width ? '' : ' is-milestone'}"
                      type="button" role="slider" aria-label="Delay selected task" aria-valuemin="0" aria-valuemax="${MAX_DEMO_DAYS}"
                      aria-valuenow="${shownSlip}" aria-valuetext="${shownSlip} days of delay" data-demo-drag
                      title="${escapeHtml(`${item.name}: ${dateRange}`)}"
                      style="left:${left}%;width:${width}%"></button>`
                  : `<span class="dependency-timeline__bar${item.id === task.id ? ' is-selected' : ''}${width ? '' : ' is-milestone'}${item.days ? ' is-shifted' : ''}"
                      title="${escapeHtml(`${item.name}: ${dateRange}`)}"
                      style="left:${left}%;width:${width}%"></span>`}
              </div>
            </div>`;
        }).join('')}
        <svg class="dependency-timeline__lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <defs><marker id="dependency-arrow" markerWidth="5" markerHeight="5" refX="5" refY="2.5" orient="auto">
            <path d="M0 0 L5 2.5 L0 5 Z" fill="currentColor"></path>
          </marker></defs>
          ${upstream.map((item) => dependencyPath(tasks[tasksByRow.get(item.task.id)], current, item.type)).join('')}
          ${downstream.map((item) => dependencyPath(current, tasks[tasksByRow.get(item.task.id)], item.type)).join('')}
        </svg>
      </div>
      ${state.demoModel ? `<div class="demo-controls" role="group" aria-label="Selected task delay">
        <button type="button" data-demo-adjust="-30">−1 mo</button>
        <button type="button" data-demo-adjust="30">+1 mo</button>
        <button type="button" data-demo-adjust="90">+3 mo</button>
        <button type="button" data-demo-adjust="reset">Reset</button>
        <span>Drag the bar or use its arrow keys. 1 demo month = 30 days.</span>
      </div>` : ''}
    </section>`;
}

function renderTimeline() {
  const scope = getScope();
  const scopeIsEmpty = scope && !getScopedMilestoneCount();

  timelineChart.innerHTML = `
    <div class="schedule-map">
      <div class="schedule-map__heading">
        <span class="schedule-map__hint">Milestones shown</span>
        ${buildDensityToggle()}
      </div>

      <div class="schedule-axis">
        <div class="schedule-axis__gutter"></div>
        <div class="schedule-axis__plot">${buildScheduleAxis()}</div>
      </div>

      <div class="schedule-lane-stack">
        ${buildScheduleLanes()}
      </div>

      ${scopeIsEmpty ? buildScopeEmptyStateHtml(scope, 'milestones') : ''}
    </div>
    ${buildDependencyTimeline(getSelectedTask())}
  `;
}

function buildPhaseMilestoneRows(phase) {
  const scopedIds = getScopedMilestoneIdSet();
  const keyIds = getKeyMilestoneIdSet();
  const phaseMilestones = (phase.milestones || [])
    .map((item) => state.milestonesById.get(item.id) || item)
    .filter((milestone) => isMilestoneInScope(milestone.id, scopedIds))
    .sort((left, right) => dateValue(left.date) - dateValue(right.date));

  if (!phaseMilestones.length) {
    const scope = getScope();
    if (scope) return buildScopeEmptyStateHtml(scope, 'milestones in this phase');
    return buildEmptyState('No milestones', 'No milestones are recorded for this phase in the current dataset.');
  }

  return `
    <div class="milestone-choice-grid">
      ${phaseMilestones
        .map(
          (item) => `
            <button
              class="linked-moment${state.selection?.id === item.id ? ' linked-moment--active' : ''}"
              type="button"
              data-select-type="milestone"
              data-select-id="${escapeHtml(item.id)}"
              aria-pressed="${String(state.selection?.id === item.id)}"
            >
              <span class="linked-moment__date mono">${escapeHtml(shiftedMilestoneDate(item))}${keyIds.has(item.id) ? ' <span class="key-badge">Key</span>' : ''}</span>
              <strong>${escapeHtml(item.shortName)}</strong>
            </button>
          `,
        )
        .join('')}
    </div>
  `;
}

function buildPhaseDetail(phase) {
  const scopedIds = getScopedMilestoneIdSet();
  const totalCount = (phase.milestones || []).length;
  const inScopeCount = scopedIds
    ? (phase.milestones || []).filter((item) => scopedIds.has(item.id)).length
    : totalCount;
  const keyIds = getKeyMilestoneIdSet();
  const keyCount = (phase.milestones || []).filter((item) => keyIds.has(item.id)).length;
  const countCopy = scopedIds
    ? `${inScopeCount} of ${totalCount} milestones in scope, ${keyCount} key`
    : `${pluralize(totalCount, 'milestone')}, ${keyCount} key`;

  detailHeading.textContent = phase.name;
  detailSubtitle.textContent = `${phase.rangeLabel} · ${countCopy}`;

  return `
    <div class="focus-layout focus-layout--phase">
      <section class="focus-card focus-card--primary">
        <div class="focus-header">
          <h3>${escapeHtml(phase.name)}</h3>
          <div class="focus-meta">
            <span class="mono">${escapeHtml(phase.rangeLabel)}</span>
            <span>${escapeHtml(countCopy)}</span>
          </div>
        </div>

        <p class="focus-summary">${escapeHtml(firstSentence(phase.whyItMatters || phase.summary))}</p>

        ${renderContextActions()}
      </section>

      <section class="focus-card focus-card--secondary">
        <div class="focus-header">
          <h3>Milestones in ${escapeHtml(phase.name)}</h3>
        </div>
        ${buildPhaseMilestoneRows(phase)}
      </section>
    </div>
  `;
}

function buildDependencyInspector(task) {
  if (!task) return '';
  const { upstream, downstream } = getTaskNeighbors(task);
  const typeLabel = { FS: 'Finish-to-start', SS: 'Start-to-start', FF: 'Finish-to-finish' };
  const list = (links, empty) => links.length ? `<ul>${links.map((link) => `
    <li>
      <button type="button" class="dependency-jump" data-select-type="task" data-select-id="${escapeHtml(link.task.id)}">
        ${escapeHtml(link.task.id)} · ${escapeHtml(link.task.name)}
      </button>
      <span class="mono" title="${typeLabel[link.type]}">${link.type} · ${link.lagDays > 0 ? '+' : ''}${link.lagDays}d lag</span>
    </li>`).join('')}</ul>` : `<p>${empty}</p>`;

  return `
    <div class="dependency-inspector">
      <p class="dependency-inspector__slack"><span class="dependency-slack">${escapeHtml(formatSlack(task))}</span>
        <span>Task ${escapeHtml(task.id)} · Illustrative network float to project finish</span>
      </p>
      <div class="dependency-inspector__grid">
        <section>
          <h3>What is this waiting on?</h3>
          ${list(upstream, 'No direct predecessors.')}
        </section>
        <section>
          <h3>What does this hold up?</h3>
          ${list(downstream, 'No direct successors.')}
        </section>
      </div>
    </div>`;
}

function buildMilestoneSupport(milestone) {
  const phase = state.phasesById.get(milestone.phaseId);
  const driver = getMilestoneDrivers(milestone)[0] || getPhaseDrivers(milestone.phaseId)[0] || null;

  // Plain-language explanation with fallback to whyItMatters
  const explanation = milestone.plainLanguage || milestone.whyItMatters;
  const hasPlainLanguage = Boolean(milestone.plainLanguage);

  // Build inline evidence strings (not ID dumps)
  const taskStory = taskCoversMilestone(milestone.task, milestone)
    ? `Anchored to task <strong>${escapeHtml(milestone.task.name)}</strong> (${escapeHtml(shiftedTaskDateRange(milestone.task) || milestone.task.windowLabel)}, WBS ${escapeHtml(milestone.task.wbsId)}).`
    : '';

  const riskStory = milestone.linkedRisks.length
    ? `<strong>${escapeHtml(milestone.linkedRisks.length)} risk${milestone.linkedRisks.length === 1 ? '' : 's'}</strong> tied to this date: ${milestone.linkedRisks.slice(0, 3).map(r => escapeHtml(r.title)).join('; ')}${milestone.linkedRisks.length > 3 ? '; …' : ''}.`
    : '';

  const docStory = milestone.linkedDocuments.length
    ? `Backed by <strong>${escapeHtml(milestone.linkedDocuments.length)} document${milestone.linkedDocuments.length === 1 ? '' : 's'}</strong>: ${milestone.linkedDocuments.slice(0, 3).map(d => escapeHtml(d.name)).join('; ')}${milestone.linkedDocuments.length > 3 ? '; …' : ''}.`
    : '';

  const sourceStory = milestone.linkedSources.length
    ? `Public source${milestone.linkedSources.length === 1 ? '' : 's'}: ${milestone.linkedSources.slice(0, 2).map(s => s.href ? `<a class="evidence-inline-link" href="${escapeHtml(s.href)}" target="_blank" rel="noreferrer">${escapeHtml(s.title)}</a>` : escapeHtml(s.title)).join('; ')}.`
    : '';

  const driverStory = driver
    ? `Pacing driver: <strong>${escapeHtml(driver.name)}</strong> (${escapeHtml(driver.windowLabel)}).`
    : '';

  const evidenceParts = [taskStory, driverStory, riskStory, docStory, sourceStory].filter(Boolean);

  const confidenceTone = (milestone.confidenceLabel || 'unknown')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/-confidence$/, '');

  return `
    <div class="milestone-slim">
      <div class="milestone-slim__meta">
        ${milestone.name !== milestone.shortName ? `<p class="milestone-slim__fullname">${escapeHtml(milestone.name)}</p>` : ''}
        <span class="milestone-slim__pill milestone-slim__pill--${escapeHtml(confidenceTone)}">${escapeHtml(milestone.confidenceLabel)}</span>
      </div>

      ${renderContextActions()}

      ${buildDependencyInspector(getSelectedTask())}

      <p class="milestone-slim__why">${escapeHtml(explanation)}</p>

      ${evidenceParts.length ? `
        <div class="milestone-slim__evidence-inline">
          <p class="milestone-slim__evidence-label">Evidence behind this date</p>
          <ul class="evidence-inline-list">
            ${evidenceParts.map(part => `<li>${part}</li>`).join('')}
          </ul>
        </div>
      ` : ''}

      ${hasPlainLanguage ? `
        <details class="milestone-slim__technical">
          <summary><span>Technical framing</span><span class="milestone-slim__chevron" aria-hidden="true">▾</span></summary>
          <p>${escapeHtml(milestone.whyItMatters)}</p>
        </details>
      ` : ''}
    </div>
  `;
}

// One detail panel below the timeline: a phase selection shows the phase's
// full milestone list; a milestone selection shows the evidence content.
function renderDetail() {
  const milestone = getSelectedMilestone();
  const phase = getFocusedPhase();
  const task = getSelectedTask();

  if (milestone) {
    detailPanel.hidden = false;
    detailHeading.textContent = milestone.shortName;
    detailSubtitle.textContent = `${shiftedMilestoneDate(milestone)} · ${milestone.phaseName}`;
    detailContent.innerHTML = buildMilestoneSupport(milestone);
    return;
  }

  if (phase) {
    detailPanel.hidden = false;
    detailContent.innerHTML = buildPhaseDetail(phase);
    return;
  }

  if (task) {
    detailPanel.hidden = false;
    detailHeading.textContent = task.name;
    detailSubtitle.textContent = `${shiftedTaskDateRange(task) || `${task.startDate} to ${task.endDate}`} · WBS ${task.wbsId}`;
    detailContent.innerHTML = `${renderContextActions()}${buildDependencyInspector(task)}`;
    return;
  }

  detailPanel.hidden = true;
  detailContent.innerHTML = '';
}

function renderCostCurve(scenario) {
  const { baselineByYear, shiftedByYear } = scenario;
  const max = Math.max(1, ...shiftedByYear.map(({ amountUsd }) => amountUsd), ...baselineByYear.map(({ amountUsd }) => amountUsd));
  const x = (index) => 44 + index * 372 / Math.max(1, baselineByYear.length - 1);
  const points = (series) => series.map(({ amountUsd }, index) => x(index) + ',' + (154 - amountUsd * 130 / max)).join(' ');
  const money = (usd) => '$' + Math.round(usd / 1e6).toLocaleString('en-US') + 'M';
  return [
    '<h3>Cost Curve Shift</h3>',
    '<svg class="demo-cost-curve" viewBox="0 0 432 182" role="img" aria-labelledby="demo-cost-title">',
    '<title id="demo-cost-title">Baseline versus shifted annual Gateway spending</title>',
    '<path d="M44 24V154H416" class="demo-cost-axis" />',
    '<text x="39" y="25" text-anchor="end">' + money(max) + '</text>',
    '<text x="39" y="154" text-anchor="end">$0</text>',
    baselineByYear.map(({ fy }, i) => i % 3 === 0 || i === baselineByYear.length - 1
      ? '<text x="' + x(i) + '" y="174" text-anchor="middle">' + escapeHtml(fy) + '</text>' : '').join(''),
    '<polyline class="demo-cost-baseline" data-demo-series="baseline" points="' + points(baselineByYear) + '" />',
    '<polyline class="demo-cost-shifted" data-demo-series="shifted" points="' + points(shiftedByYear) + '" /></svg>',
    '<p class="demo-cost-legend"><span>Baseline (dashed)</span><span>Shifted (solid)</span></p>',
    '<details><summary>Annual amounts</summary><table><thead><tr><th scope="col">Fiscal year</th><th scope="col">Baseline</th><th scope="col">Shifted</th></tr></thead><tbody>',
    baselineByYear.map(({ fy, amountUsd }, index) => '<tr><th scope="row">' + escapeHtml(fy) + '</th><td>' + money(amountUsd) +
      '</td><td>' + money(shiftedByYear[index].amountUsd) + '</td></tr>').join(''),
    '</tbody></table></details>',
  ].join('');
}

function renderDemoPanel() {
  const projection = state.demoProjection;
  if (!projection) {
    const task = state.tasksById.get('T-044');
    demoPanel.innerHTML = state.demoError ? '<p>Cost phasing is unavailable. The baseline schedule is unchanged.</p>'
      : state.demoModel && !getSelectedTask() && task
        ? '<p>Try the connected demo: <button class="text-action" type="button" data-select-type="task" data-select-id="T-044">PPE Pre-Shipment Review</button></p>'
        : '';
    return;
  }
  const { scenario, launchDate, shiftedLaunchDate, phasedWbsId, affectedMilestones } = projection;
  const { taskId, taskName, moduleKey, slipDays, launchSlipDays, affectedTaskCount, costDeltaM } = scenario;
  const href = moduleKey ? buildSuiteHref('simulation', { ...demoQuery(scenario), from: 'schedule' }) : '';
  demoPanel.innerHTML = [
    '<section aria-label="Schedule slip scenario"><h3>Schedule slip scenario</h3>',
    '<p><strong>' + escapeHtml(taskName) + ' · +' + slipDays + ' days</strong></p>',
    '<p>' + pluralize(affectedTaskCount, 'downstream task') + ' shifted · ' + pluralize(affectedMilestones.size, 'milestone') + ' shifted</p>',
    '<p>Launch slip: +' + launchSlipDays + ' days · ' + launchDate + (launchSlipDays ? ' → ' + shiftedLaunchDate : ' (unchanged)') + '</p>',
    '<p>Modelled cost delta: +$' + costDeltaM.toFixed(2) + ' million</p>',
    href ? '<p><a class="demo-station-link" href="' + escapeHtml(href) + '">View affected module on 3D Station</a> · ' + escapeHtml(moduleKey) + '</p>'
      : '<p>No 3D station module is mapped to this task.</p>',
    getSelectedTask()?.id !== taskId ? '<p><button type="button" data-select-type="task" data-select-id="' + escapeHtml(taskId) + '">Open delayed task</button> <button type="button" data-demo-adjust="reset">Reset</button></p>' : '',
    affectedMilestones.size ? '<details><summary>Shifted milestones</summary><ul>' +
      [...affectedMilestones.values()].map(({ shortName, date, shiftedDate }) =>
        '<li>' + escapeHtml(shortName) + ' · ' + date + ' → ' + shiftedDate + '</li>').join('') + '</ul></details>' : '',
    renderCostCurve(scenario),
    '<p class="demo-method">Illustrative: ' + (phasedWbsId ? 'WBS ' + escapeHtml(phasedWbsId) +
      ' spend moves by the selected delay, spread evenly within each fiscal year. ' : 'No task phasing is available. ') +
      'Only launch slippage adds cost, using the Stage 3 continuing-burn assumption.</p></section>',
  ].join('');
}

function setDemo(taskId, days, { persist = false, preview = false, focus } = {}) {
  if (!state.demoModel) return;
  const value = Math.max(0, Math.min(MAX_DEMO_DAYS, Math.round(days)));
  state.demoProjection = value && taskId ? state.demoModel(taskId, value) : null;
  if (persist) publishDemo(state.demoProjection?.scenario ?? null);
  renderTimeline();
  if (!preview) renderDetail();
  renderDemoPanel();
  if (!preview) {
    syncUrlState();
    const scenario = state.demoProjection?.scenario;
    document.getElementById('demoAnnouncement').textContent = scenario
      ? scenario.slipDays + ' days of task delay; ' + scenario.launchSlipDays + ' days of launch slip.' : 'Schedule slip reset.';
  }
  if (focus) document.querySelector(focus)?.focus({ preventScroll: true });
}

async function loadDemoModel(query, keepSelection) {
  try {
    const response = await fetch('../cost/data/gateway-cost.json');
    if (!response.ok) throw new Error('Cost phasing unavailable');
    state.demoModel = createDemoModel(state.data, await response.json(), state.crosswalk);
    const saved = readDemoScenario();
    const initial = query || saved;
    if (initial && state.tasksById.has(initial.taskId)) {
      if (!keepSelection && (query || !getSelectedTask())) {
        state.selection = { type: 'task', id: initial.taskId };
        syncActiveDriver(state.selection);
      }
      state.demoProjection = state.demoModel(initial.taskId, initial.slipDays);
      if (query && (saved?.taskId !== query.taskId || saved.slipDays !== query.slipDays)) publishDemo(state.demoProjection.scenario);
    }
    renderApp();
  } catch {
    state.demoError = true;
    renderDemoPanel();
  }
}

function selectedSlip(task) {
  const scenario = state.demoProjection?.scenario;
  return scenario && task?.id === scenario.taskId ? scenario.slipDays : 0;
}

timelineChart.addEventListener('pointerdown', (event) => {
  const handle = event.target.closest('[data-demo-drag]');
  if (!handle || !event.isPrimary || event.button !== 0) return;
  const task = getSelectedTask();
  if (!task) return;
  const width = handle.parentElement.getBoundingClientRect().width;
  const { daysInView } = handle.closest('.dependency-timeline').dataset;
  drag = {
    pointerId: event.pointerId, taskId: task.id, x: event.clientX, start: selectedSlip(task),
    daysPerPixel: Number(daysInView) / (width * 0.92), previous: state.demoProjection, moved: false,
  };
  timelineChart.setPointerCapture(event.pointerId);
});

timelineChart.addEventListener('pointermove', (event) => {
  if (event.pointerId !== drag?.pointerId) return;
  if (!drag.moved && Math.abs(event.clientX - drag.x) < 4) return;
  drag.moved = true;
  const days = Math.max(0, Math.min(MAX_DEMO_DAYS, Math.round(drag.start + (event.clientX - drag.x) * drag.daysPerPixel)));
  if (days === drag.days) return;
  drag.days = days;
  setDemo(drag.taskId, days, { preview: true });
});

function finishDrag(event) {
  if (event.pointerId !== drag?.pointerId) return;
  const { moved, taskId, days, previous } = drag;
  drag = null;
  if (!moved) return;
  if (event.type !== 'pointerup') {
    setDemo(previous?.scenario.taskId, previous?.scenario.slipDays || 0);
    return;
  }
  const snapped = Math.round(days / DEMO_DAYS_PER_MONTH) * DEMO_DAYS_PER_MONTH;
  setDemo(taskId, snapped, { persist: true, focus: '[data-demo-drag]' });
}

timelineChart.addEventListener('pointerup', finishDrag);
timelineChart.addEventListener('pointercancel', finishDrag);
timelineChart.addEventListener('lostpointercapture', finishDrag);

function renderApp() {
  appTitle.textContent = 'Schedule Explorer';
  appSubtitle.textContent = 'Visual schedule map of Gateway across major phases and milestone dates.';
  generatedAt.textContent = `Updated ${dateTimeFormatter.format(new Date(state.data.generatedAt))}`;

  const totalMilestones = state.data.milestones.length;
  const inScopeCount = getScopedMilestoneCount();
  stageFrame.textContent = `${state.data.overview.spanLabel}. ${pluralize(state.data.phases.length, 'phase')}. ${
    getScope() ? `${inScopeCount} of ${totalMilestones} milestones in scope.` : `${pluralize(totalMilestones, 'milestone')}.`
  }`;

  buildStageOverview();
  renderTimeline();
  renderDemoPanel();
  renderDetail();
  syncUrlState();
  syncSuiteNavigation();
}

function clearScope() {
  if (!state.sharedContext?.wbs) return;
  delete state.sharedContext.wbs;
  renderApp();
}

function setScope(wbsId) {
  if (!wbsId) return;
  state.sharedContext.wbs = wbsId;
  renderApp();
}

function handleAction(target) {
  const action = target.dataset.action;
  if (!action) return;

  if (action === 'clear-scope') {
    clearScope();
    return;
  }

  if (action === 'scope-view-parent') {
    setScope(target.dataset.parentId);
    return;
  }

  if (action === 'clear-focus') {
    state.selection = null;
    syncActiveDriver(null);
    renderApp();
    return;
  }

  if (action === 'reset-view') {
    state.sharedContext = {};
    state.selection = getDefaultSelection();
    syncActiveDriver(state.selection);
    renderApp();
  }
}

function handleSelection(target) {
  const type = target.dataset.selectType;
  const id = target.dataset.selectId;
  if (!type || !id) return;

  setSelection({ type, id });
  if (type === 'task') detailHeading.focus();
}

function handleDensity(target) {
  const density = target.dataset.density;
  if (!density || density === state.milestoneDensity) return;
  state.milestoneDensity = density === 'all' ? 'all' : 'key';
  renderApp();
}

async function loadData() {
  const [response, crosswalk] = await Promise.all([
    fetch(DATA_URL),
    loadSuiteCrosswalk(CROSSWALK_URL),
  ]);
  if (!response.ok) {
    throw new Error(`Unable to load schedule data (${response.status})`);
  }

  const data = await response.json();
  const demoRequest = readDemoQuery();
  state.data = data;
  state.crosswalk = crosswalk;
  state.sharedContext = readSharedContext();
  if (demoRequest) delete state.sharedContext.module;
  buildMaps(data);
  state.activeDriverId = data.defaultDriverId;
  state.selection = resolveInitialSelection();
  const keepSelection = state.selection?.type === 'task' ||
    (state.selection?.type === 'milestone' && state.selection.id === state.sharedContext.milestone);
  syncActiveDriver(state.selection);

  renderApp();
  loadDemoModel(demoRequest, keepSelection);
}

function renderError(error) {
  const message = error instanceof Error ? error.message : 'Unknown error';
  overviewContent.innerHTML = `
    <section class="loading-state">
      <h3>Unable to load the Schedule Explorer</h3>
      <p>${escapeHtml(message)}</p>
    </section>
  `;
  timelineChart.innerHTML = '';
  detailPanel.hidden = true;
  generatedAt.textContent = 'Schedule data unavailable';
}

document.body.addEventListener('click', (event) => {
  const adjust = event.target.closest('[data-demo-adjust]');
  if (adjust) {
    const task = getSelectedTask();
    const value = adjust.dataset.demoAdjust;
    setDemo(task?.id, value === 'reset' ? 0 : selectedSlip(task) + Number(value), {
      persist: true,
      focus: '[data-demo-adjust="' + value + '"]',
    });
    return;
  }
  const actionTarget = event.target.closest('[data-action]');
  if (actionTarget) {
    handleAction(actionTarget);
    return;
  }

  const densityTarget = event.target.closest('[data-density]');
  if (densityTarget) {
    handleDensity(densityTarget);
    return;
  }

  const selectionTarget = event.target.closest('[data-select-type]');
  if (selectionTarget) {
    handleSelection(selectionTarget);
  }
});

document.body.addEventListener('keydown', (event) => {
  if (event.target.matches('[data-demo-drag]') && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
    const task = getSelectedTask();
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowUp';
    const days = event.key === 'Home' ? 0 : event.key === 'End' ? MAX_DEMO_DAYS : selectedSlip(task) + (forward ? DEMO_DAYS_PER_MONTH : -DEMO_DAYS_PER_MONTH);
    event.preventDefault();
    setDemo(task.id, days, { persist: true, focus: '[data-demo-drag]' });
    return;
  }
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const selectionTarget = event.target.closest('[data-select-type]');
  if (!selectionTarget) return;
  event.preventDefault();
  handleSelection(selectionTarget);
});

loadData().catch(renderError);
