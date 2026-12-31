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
import { formatUsdWords } from '../suite-assets/suite-kit.js';

const CROSSWALK_URL = '../suite-assets/data/gateway-crosswalk.json';
const CONFIDENCE_LABELS = { high: 'High', medium: 'Medium', medium_low: 'Medium-low' };

const state = {
  data: null,
  error: null,
  view: 'module',
  selectedAnchorId: null,
  selectedYearId: null,
  explicitYear: false,
  selectedMethodId: null,
  anchors: [],
  anchorsById: new Map(),
  categoriesById: new Map(),
  yearsById: new Map(),
  methodsById: new Map(),
  yearSeriesMode: 'anchor',
  moduleViewMode: 'anchor',
  confidenceFilter: '',
  illustrativeOnly: false,
  selectedCostRowId: '',
  openCostElements: new Set(),
  illustrativeRows: new Set(),
  crosswalk: null,
  sharedContext: {},
};

const elements = {
  appTitle: document.querySelector('#appTitle'),
  appSubtitle: document.querySelector('#appSubtitle'),
  viewSwitcher: document.querySelector('#viewSwitcher'),
  snapshotStamp: document.querySelector('#snapshotStamp'),
  activeViewKicker: document.querySelector('#activeViewKicker'),
  activeViewHeading: document.querySelector('#activeViewHeading'),
  activeViewSubcopy: document.querySelector('#activeViewSubcopy'),
  activeViewContent: document.querySelector('#activeViewContent'),
};

const viewDefinitions = {
  module: {
    kicker: 'Gateway Cost Map',
    heading: 'Where the money sits',
    subcopy: 'Physical hardware on the station; program cost beside it.',
  },
  year: {
    kicker: 'Yearly Spend',
    heading: 'Spend over time',
    subcopy: 'Annual totals, reserve, and top drivers.',
  },
  method: {
    kicker: 'Defensibility',
    heading: 'Why the estimate is defensible',
    subcopy: 'Sourcing, reserve logic, and where judgment enters the estimate.',
  },
};

const anchorBlueprints = [
  {
    id: 'ppe',
    shortLabel: 'PPE',
    label: 'Power and Propulsion',
    groupIds: ['1.3'],
    tone: 'brand',
    visualId: 'ppe',
    summary: 'Power, propulsion, and early stack control sit here.',
    why: 'This is one of the earliest direct contract anchors in the station stack.',
  },
  {
    id: 'halo',
    shortLabel: 'HALO',
    label: 'HALO / Logistics',
    groupIds: ['1.4'],
    tone: 'copper',
    visualId: 'halo',
    summary: 'HALO and logistics form the early habitation core.',
    why: 'This is one of the largest physical cost areas and the clearest center of the Gateway build.',
  },
  {
    id: 'airlock',
    shortLabel: 'Airlock',
    label: 'Lunar Airlock',
    groupIds: ['1.7'],
    tone: 'danger',
    visualId: 'airlock',
    summary: 'The airlock is a later attached module rather than part of the early core.',
    why: 'It is physically mappable, but its cost arrives later and should not crowd the main stack story.',
  },
  {
    id: 'ihab',
    shortLabel: 'I-HAB',
    label: 'International Habitation',
    groupIds: ['1.5'],
    tone: 'forest',
    visualId: 'ihab',
    summary: 'I-HAB expands the long-duration habitation capability.',
    why: 'It is a major partner-reference module with clear integration significance.',
  },
  {
    id: 'esprit',
    shortLabel: 'ESPRIT',
    label: 'ESPRIT Module',
    groupIds: ['1.6'],
    tone: 'plum',
    visualId: 'esprit',
    summary: 'ESPRIT adds refueling, communications, and logistics support.',
    why: 'It is a distinct partner-reference module that rounds out the later station stack.',
  },
  {
    id: 'canadarm3',
    shortLabel: 'Canadarm3',
    label: 'Canadarm3',
    groupIds: ['1.8'],
    tone: 'brand',
    visualId: 'arm',
    summary: 'The robotic arm is a distinct cost area.',
    why: 'It is easy to recognize spatially and carries a substantial partner-reference value.',
  },
  {
    id: 'launch',
    shortLabel: 'Launch',
    label: 'Launch Services',
    groupIds: ['1.10'],
    tone: 'copper',
    visualId: null,
    summary: 'Launch is essential program cost, but it is not part of the on-orbit station body.',
    why: 'It belongs beside the station story, not on the station itself.',
  },
  {
    id: 'backbone',
    shortLabel: 'Backbone',
    label: 'Mission and Program Backbone',
    groupIds: ['1.1', '1.2', '1.9', '1.11', '1.12'],
    tone: 'forest',
    visualId: null,
    summary:
      'Program management, systems engineering, operations, ground systems, and integration/test live here.',
    why: 'These costs are structurally essential but conceptually separate from the visible hardware.',
  },
];

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCurrency(value) {
  return Number(value || 0).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  });
}

function roundedAmount(value) {
  return `<span title="${formatCurrency(value)}">${formatUsdWords(value)}</span>`;
}

function yearMetric(year) {
  return year
    ? { value: `${year.fy} - ${formatUsdWords(year.totalUsd)}`, exact: formatCurrency(year.totalUsd) }
    : { value: 'Not stated' };
}

function formatPercent(value) {
  return `${Math.round((Number(value || 0) * 1000)) / 10}%`;
}

function uniqueById(items) {
  const seen = new Set();
  return items.filter((item) => {
    if (!item?.id || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function repoSourceHref(relativePath) {
  return `../${encodeURI(relativePath)}`;
}

function sum(values) {
  return values.reduce((total, value) => total + Number(value || 0), 0);
}

function getTopLevelWbsId(wbsId) {
  const parts = String(wbsId || '').split('.').filter(Boolean);
  if (!parts.length) return '';
  if (parts.length < 2) return parts[0];
  return `${parts[0]}.${parts[1]}`;
}

function getCategoryYearValue(category, fy) {
  return category.yearly.find((entry) => entry.fy === fy)?.totalUsd || 0;
}

function buildAnchors(data) {
  return anchorBlueprints
    .map((blueprint) => {
      const categories = blueprint.groupIds
        .map((id) => state.categoriesById.get(id))
        .filter(Boolean);
      if (!categories.length) return null;

      const totalUsd = sum(categories.map((category) => category.baseUsd));
      const yearly = data.years.map((year) => ({
        fy: year.fy,
        totalUsd: sum(categories.map((category) => getCategoryYearValue(category, year.fy))),
      }));
      const topYear = [...yearly].sort((left, right) => right.totalUsd - left.totalUsd)[0] || null;
      const linkedSources = uniqueById(categories.flatMap((category) => category.linkedSources));
      const representativeDetails = categories
        .flatMap((category) => category.representativeDetails)
        .sort((left, right) => right.amountUsd - left.amountUsd)
        .slice(0, 6);
      const pricedLines = uniqueById(
        categories
          .flatMap((category) => category.pricedLines)
          .sort((left, right) => right.totalUsd - left.totalUsd)
          .slice(0, 6),
      );

      const contributors = (
        categories.length === 1
          ? categories[0].children.length
            ? categories[0].children.map((child) => ({
                id: child.id,
                name: child.name,
                value: child.baseUsd,
                note: child.scopeLabel || child.basisLabel,
              }))
            : categories[0].componentTotals.map((component, index) => ({
                id: `${categories[0].id}-component-${index}`,
                name: component.label,
                value: component.amountUsd,
                note: component.component,
              }))
          : categories.map((category) => ({
              id: category.id,
              name: category.name,
              value: category.baseUsd,
              note: category.scopeLabel,
            }))
      )
        .sort((left, right) => right.value - left.value)
        .slice(0, 5);

      return {
        ...blueprint,
        categories,
        totalUsd,
        yearly,
        yearlyById: new Map(yearly.map((entry) => [entry.fy, entry.totalUsd])),
        shareOfProgram: data.overview.totalCostUsd ? totalUsd / data.overview.totalCostUsd : 0,
        topYear,
        linkedSources,
        representativeDetails,
        pricedLines,
        contributors,
        primaryNote:
          categories.length === 1 ? categories[0].meaning || blueprint.summary : blueprint.summary,
        judgmentNote:
          categories.length === 1
            ? categories[0].judgmentNote || categories[0].includedNote
            : 'Combines several non-physical program categories.',
      };
    })
    .filter(Boolean);
}

function getDefaultAnchorId() {
  return null;
}

function getAnchorById(anchorId) {
  return anchorId ? state.anchorsById.get(anchorId) || null : null;
}

function isVisualAnchor(anchor) {
  return Boolean(anchor?.visualId);
}

function getCurrentAnchor() {
  return getAnchorById(state.selectedAnchorId);
}

function getCurrentYear() {
  return state.yearsById.get(state.selectedYearId) || state.data?.years?.[0] || null;
}

function getCurrentMethod() {
  return state.methodsById.get(state.selectedMethodId) || state.data?.methodology?.cards?.[0] || null;
}

function getAnchorContext(anchorId = state.selectedAnchorId) {
  return state.crosswalk?.cost?.byAnchorId?.[anchorId] || null;
}

function getScope() {
  return resolveScope(state.crosswalk, state.sharedContext?.wbs);
}

// Anchors whose groupIds intersect the scope subtree. Unscoped: all anchors.
function getScopedAnchors(scope = getScope()) {
  if (!scope) return state.anchors;
  return state.anchors.filter((anchor) => anchor.groupIds.some((groupId) => scope.has(groupId)));
}

// The cost category matching the scope id; every WBS id in the estimate is a
// category, so this is the scoped roll-up when it exists.
function getScopeCategory(scope = getScope()) {
  return scope ? state.categoriesById.get(scope.id) || null : null;
}

function resolveWbsContextAnchorId(wbsId = '') {
  const wbsContext = wbsId ? state.crosswalk?.wbs?.byId?.[wbsId] : null;
  return wbsContext?.cost.anchorId && state.anchorsById.has(wbsContext.cost.anchorId)
    ? wbsContext.cost.anchorId
    : '';
}

function resolveSharedContextAnchorId(sharedContext = {}) {
  const wbsAnchorId = resolveWbsContextAnchorId(sharedContext.wbs);
  if (wbsAnchorId) {
    return wbsAnchorId;
  }

  const milestoneContext = sharedContext.milestone
    ? state.crosswalk?.schedule?.byMilestoneId?.[sharedContext.milestone]
    : null;
  if (milestoneContext?.cost.anchorId && state.anchorsById.has(milestoneContext.cost.anchorId)) {
    return milestoneContext.cost.anchorId;
  }

  const phaseContext = sharedContext.phase
    ? state.crosswalk?.schedule?.byPhaseId?.[sharedContext.phase]
    : null;
  if (phaseContext?.primaryWbsId) {
    const phaseWbsContext = state.crosswalk?.wbs?.byId?.[phaseContext.primaryWbsId];
    if (phaseWbsContext?.cost.anchorId && state.anchorsById.has(phaseWbsContext.cost.anchorId)) {
      return phaseWbsContext.cost.anchorId;
    }
  }

  const riskContext = sharedContext.risk ? state.crosswalk?.risk?.byId?.[sharedContext.risk] : null;
  if (riskContext?.cost.anchorId && state.anchorsById.has(riskContext.cost.anchorId)) {
    return riskContext.cost.anchorId;
  }

  const moduleContext = sharedContext.module
    ? state.crosswalk?.simulation?.byModuleKey?.[sharedContext.module]
    : null;
  if (moduleContext?.costAnchorId && state.anchorsById.has(moduleContext.costAnchorId)) {
    return moduleContext.costAnchorId;
  }

  return '';
}

function resolveAnchorIdFromContext(sharedContext, explicitAnchorId = '') {
  const wbsAnchorId = resolveWbsContextAnchorId(sharedContext.wbs);
  if (wbsAnchorId) {
    return wbsAnchorId;
  }

  if (explicitAnchorId && state.anchorsById.has(explicitAnchorId)) {
    return explicitAnchorId;
  }

  const contextAnchorId = resolveSharedContextAnchorId({ ...sharedContext, wbs: '' });
  if (contextAnchorId) {
    return contextAnchorId;
  }

  return getDefaultAnchorId();
}

// Top suite nav carries only the origin and an explicitly set scope. It never
// derives wbs/milestone/risk/doc/module from the current selection.
function buildTopNavContext() {
  return {
    from: 'cost',
    wbs: getScope()?.id || '',
  };
}

function syncSuiteNavigation() {
  applySuiteNav(buildTopNavContext(), { currentRoute: 'cost' });
}

function getDefaultYearId() {
  return (
    state.data?.defaultSelection?.defaultYear ||
    state.data?.overview?.busiestYear?.fy ||
    state.data?.years?.[0]?.fy ||
    null
  );
}

function getDefaultMethodId() {
  return state.methodsById.has('methods')
    ? 'methods'
    : state.data?.methodology?.cards?.[0]?.id || null;
}

function hasResettableState() {
  const defaultAnchorId = getDefaultAnchorId();
  const defaultYearId = getDefaultYearId();
  const defaultMethodId = getDefaultMethodId();

  return (
    hasSharedContext(state.sharedContext) ||
    Boolean(state.selectedCostRowId) ||
    Boolean(state.selectedAnchorId && state.selectedAnchorId !== defaultAnchorId) ||
    Boolean(state.selectedYearId && state.selectedYearId !== defaultYearId) ||
    Boolean(state.selectedMethodId && state.selectedMethodId !== defaultMethodId) ||
    state.yearSeriesMode !== 'anchor'
  );
}

function syncUrlState() {
  const defaultAnchorId = getDefaultAnchorId();
  const defaultYearId = getDefaultYearId();
  const defaultMethodId = getDefaultMethodId();
  const contextIsActive = hasSharedContext(state.sharedContext);

  mergeQueryState({
    ...getSharedContextEntries(state.sharedContext),
    view: state.view !== 'module' ? state.view : '',
    anchor:
      contextIsActive || (state.selectedAnchorId && state.selectedAnchorId !== defaultAnchorId)
        ? state.selectedAnchorId || ''
        : '',
    year:
      state.view === 'year' && (state.explicitYear || contextIsActive || state.selectedYearId !== defaultYearId)
        ? state.selectedYearId || ''
        : '',
    method:
      state.view === 'method' && (contextIsActive || state.selectedMethodId !== defaultMethodId)
        ? state.selectedMethodId || ''
        : '',
  });
}

function buildCurrentContext(anchor = getCurrentAnchor()) {
  const anchorContext = getAnchorContext(anchor?.id);
  const sharedContext = state.sharedContext || {};
  const selectedWbsCategory = sharedContext.wbs ? state.categoriesById.get(sharedContext.wbs) : null;
  const selectedWbsYearly = Array.isArray(selectedWbsCategory?.yearly) ? selectedWbsCategory.yearly : [];
  const selectedWbsCostUsd = Number.isFinite(Number(selectedWbsCategory?.baseUsd))
    ? Number(selectedWbsCategory.baseUsd)
    : null;
  const selectedWbsLabel = selectedWbsCategory?.name || selectedWbsCategory?.id || '';
  const selectedWbsCostDisplay = selectedWbsCostUsd !== null ? formatUsdWords(selectedWbsCostUsd) : '';
  const candidateWbsId =
    sharedContext.wbs && (!anchor || anchor?.groupIds?.includes(getTopLevelWbsId(sharedContext.wbs)))
      ? sharedContext.wbs
      : anchorContext?.primaryWbsId || anchor?.groupIds?.[0] || '';
  const wbsContext = candidateWbsId ? state.crosswalk?.wbs?.byId?.[candidateWbsId] : null;
  const milestoneId =
    sharedContext.milestone && anchorContext?.primaryMilestoneId === sharedContext.milestone
      ? sharedContext.milestone
      : wbsContext?.schedule.primaryMilestoneId || anchorContext?.primaryMilestoneId || '';
  const riskId =
    sharedContext.risk && anchorContext?.riskIds?.includes(sharedContext.risk)
      ? sharedContext.risk
      : wbsContext?.risks.primaryRiskId || anchorContext?.riskIds?.[0] || '';
  const moduleKey =
    sharedContext.module && (wbsContext?.simulation.moduleKeys || []).includes(sharedContext.module)
      ? sharedContext.module
      : wbsContext?.simulation.moduleKeys?.[0] || anchorContext?.simulation.moduleKeys?.[0] || '';
  const docId =
    sharedContext.doc && (wbsContext?.documents.sourceDocIds || anchorContext?.documents.sourceDocIds || []).includes(sharedContext.doc)
      ? sharedContext.doc
      : wbsContext?.documents.sourceDocIds?.[0] || anchorContext?.documents.sourceDocIds?.[0] || '';
  const title = candidateWbsId
    ? `Cost area for WBS ${candidateWbsId}`
    : `Cost area: ${anchor?.label || 'Gateway'}`;
  const body = selectedWbsCostDisplay && selectedWbsLabel
    ? `${selectedWbsLabel} (${selectedWbsCostDisplay}) stays in focus here. ${anchor?.label || 'Gateway'} remains the broader cost area.`
    : candidateWbsId && wbsContext
      ? `${anchor?.label || 'This cost area'} is the best-matching roll-up for WBS ${candidateWbsId}.`
      : anchorContext?.reason || 'The best-matching cost roll-up for what you were viewing.';

  return {
    anchor,
    anchorContext,
    wbsId: candidateWbsId,
    wbsName: candidateWbsId ? state.categoriesById.get(candidateWbsId)?.name || '' : '',
    selectedWbsCategory,
    selectedWbsLabel,
    selectedWbsCostDisplay,
    selectedWbsCostUsd,
    selectedWbsYearly,
    milestoneId,
    riskId,
    moduleKey,
    docId,
    title,
    body,
    riskCount: wbsContext?.risks.ids?.length || anchorContext?.riskIds?.length || 0,
    documentCount: wbsContext?.documents.sourceDocIds?.length || anchorContext?.documents.sourceDocIds?.length || 0,
  };
}

function renderContextBanner(anchor = getCurrentAnchor()) {
  const scope = getScope();
  if (scope) {
    return buildScopePillHtml(scope, state.view === 'method' ? { note: 'Program-level view' } : {});
  }

  const context = buildCurrentContext(anchor);
  const contextIsActive = hasSharedContext(state.sharedContext);
  if (!hasResettableState()) return '';

  const defaultAnchorId = getDefaultAnchorId();
  const defaultYearId = getDefaultYearId();
  const defaultMethodId = getDefaultMethodId();
  const methodLabel = state.methodsById.get(state.selectedMethodId)?.title || state.selectedMethodId || '';
  const costAreaLabel = context.anchor?.label || 'Lunar Gateway project';
  const title = contextIsActive
    ? context.title
    : state.view === 'year'
      ? 'Filtered yearly view'
      : state.view === 'method'
        ? 'Filtered defensibility view'
        : 'Focused cost area';
  const body = contextIsActive
    ? context.body
    : state.view === 'year'
      ? 'Reset view to return to full-project Gateway spend over time.'
      : state.view === 'method'
        ? 'Reset view to return to the default Lunar Gateway defensibility view.'
        : 'Reset view to return to the default Lunar Gateway cost map.';

  return `
    <section class="suite-context-banner">
      <h3 class="suite-context-banner__title">${escapeHtml(title)}</h3>
      <p class="suite-context-banner__body">${escapeHtml(body)}</p>
      <div class="suite-context-banner__chips">
        <span class="suite-context-chip"><strong>Cost area</strong>${escapeHtml(costAreaLabel)}</span>
        ${contextIsActive && context.wbsId ? `<span class="suite-context-chip"><strong>WBS</strong>${escapeHtml(context.wbsId)}</span>` : ''}
        ${contextIsActive && context.selectedWbsCostDisplay ? `<span class="suite-context-chip"><strong>Selected cost</strong>${roundedAmount(context.selectedWbsCostUsd)}</span>` : ''}
        ${!contextIsActive && state.selectedAnchorId !== defaultAnchorId && context.anchor ? `<span class="suite-context-chip"><strong>Focus</strong>${escapeHtml(context.anchor.label)}</span>` : ''}
        ${state.view === 'year' && state.selectedYearId && state.selectedYearId !== defaultYearId ? `<span class="suite-context-chip"><strong>Year</strong>${escapeHtml(state.selectedYearId)}</span>` : ''}
        ${state.view === 'method' && methodLabel && state.selectedMethodId !== defaultMethodId ? `<span class="suite-context-chip"><strong>Method</strong>${escapeHtml(methodLabel)}</span>` : ''}
        ${state.yearSeriesMode !== 'anchor' ? `<span class="suite-context-chip"><strong>Year mode</strong>${escapeHtml(state.yearSeriesMode === 'selected-wbs' ? 'Selected WBS' : 'Broader anchor')}</span>` : ''}
        ${contextIsActive && context.milestoneId ? `<span class="suite-context-chip"><strong>Schedule</strong>${escapeHtml(context.milestoneId)}</span>` : ''}
        ${contextIsActive && context.riskId ? `<span class="suite-context-chip"><strong>Risk</strong>${escapeHtml(context.riskId)}</span>` : ''}
      </div>
      <div class="suite-context-actions">
        <button class="suite-context-action" type="button" data-action="reset-view">Reset view</button>
      </div>
    </section>
  `;
}

function renderAnchorConnections(anchor) {
  const context = buildCurrentContext(anchor);
  if (!context.anchor) return '';

  return buildOpenInHtml([
    {
      label: 'WBS',
      href: buildSuiteHref('wbs', { from: 'cost', wbs: context.wbsId, module: context.moduleKey }),
    },
    {
      label: 'Schedule',
      href: buildSuiteHref('schedule', { from: 'cost', wbs: context.wbsId, milestone: context.milestoneId }),
    },
    {
      label: context.riskCount ? `Risk (${context.riskCount})` : 'Risk',
      href: buildSuiteHref('risk', { from: 'cost', wbs: context.wbsId, risk: context.riskId }),
    },
    {
      label: 'Documents',
      href: buildSuiteHref('documents', { from: 'cost', wbs: context.wbsId, doc: context.docId }),
    },
  ]);
}

function normalizeSelections() {
  if (!state.selectedAnchorId || !state.anchorsById.has(state.selectedAnchorId)) {
    state.selectedAnchorId = getDefaultAnchorId();
  }

  if (!state.selectedYearId || !state.yearsById.has(state.selectedYearId)) {
    state.selectedYearId = getDefaultYearId();
  }

  if (!state.selectedMethodId || !state.methodsById.has(state.selectedMethodId)) {
    state.selectedMethodId = getDefaultMethodId();
  }
}

function resetView() {
  const currentView = viewDefinitions[state.view] ? state.view : 'module';
  state.sharedContext = {};
  state.selectedAnchorId = getDefaultAnchorId();
  state.selectedYearId = getDefaultYearId();
  state.explicitYear = false;
  state.selectedMethodId = getDefaultMethodId();
  state.yearSeriesMode = 'anchor';
  state.moduleViewMode = 'project';
  state.selectedCostRowId = '';
  state.confidenceFilter = '';
  state.illustrativeOnly = false;
  mergeQueryState({ row: '' });
  state.view = currentView;
  normalizeSelections();
  render();
}

function setView(view) {
  if (!viewDefinitions[view]) return;
  state.view = view;
  render();
}

function setAnchor(anchorId) {
  if (!state.anchorsById.has(anchorId)) return;
  state.selectedAnchorId = anchorId;
  state.moduleViewMode = 'anchor';
  render();
}

function setYear(fy) {
  if (!state.yearsById.has(fy)) return;
  state.selectedYearId = fy;
  render();
}

function setYearSeriesMode(mode) {
  if (!['selected-wbs', 'anchor'].includes(mode)) return;
  state.yearSeriesMode = mode;
  render();
}

function setMethod(methodId) {
  if (!state.methodsById.has(methodId)) return;
  state.selectedMethodId = methodId;
  render();
}

function renderViewSwitcher() {
  const views = [
    { id: 'module', label: 'Cost map' },
    { id: 'year', label: 'Yearly spend' },
    { id: 'method', label: 'Defensibility' },
  ];

  elements.viewSwitcher.innerHTML = views
    .map(
      (view) => `
        <button
          class="view-switcher__button${state.view === view.id ? ' is-active' : ''}"
          type="button"
          data-view="${view.id}"
          aria-pressed="${String(state.view === view.id)}"
        >
          ${escapeHtml(view.label)}
        </button>
      `,
    )
    .join('');
}

function renderHero() {
  elements.appTitle.textContent = 'Cost Explorer';
  elements.appSubtitle.textContent =
    'Where the money sits across Gateway, by module and by year.';
  elements.snapshotStamp.textContent = `Updated ${new Date(state.data.generatedAt).toLocaleString()}`;
  renderViewSwitcher();
}

function buildMetricStrip(items) {
  return `
    <div class="detail-metrics">
      ${items
        .map(
          (item) => `
            <div class="detail-metric">
              <span class="detail-metric__label">${escapeHtml(item.label)}</span>
              <span class="detail-metric__value"${item.exact ? ` title="${escapeHtml(item.exact)}"` : ''}>${escapeHtml(item.value)}</span>
            </div>
          `,
        )
        .join('')}
    </div>
  `;
}

function buildContributors(items, emptyCopy) {
  if (!items.length) {
    return `
      <div class="detail-item">
        <p class="detail-item__title">${escapeHtml(emptyCopy)}</p>
      </div>
    `;
  }

  return items
    .map(
      (item) => `
        <div class="detail-item">
          <div class="detail-item__topline">
            <span class="detail-item__title">${escapeHtml(item.name)}</span>
            <span class="detail-item__value mono">${roundedAmount(item.value ?? item.totalUsd ?? item.amountUsd)}</span>
          </div>
          ${item.note ? `<p class="detail-item__copy">${escapeHtml(item.note)}</p>` : ''}
        </div>
      `,
    )
    .join('');
}

function rtfCitation(source, row) {
  const filename = source.href?.split('/').at(-1);
  const doc = filename && state.crosswalk?.documents?.byFileName?.[filename];
  if (!doc || !filename.endsWith('.rtf')) return '';
  const q = {
    'doc-card': row && row.id !== '1.0' ? row.name : 'Independent Cost Estimate',
    'doc-wbs-dictionary': row ? row.id : 'WBS 1.0',
    'doc-authority-guide': 'traceability note fields',
    'doc-cost-basis': row && row.id.split('.').length === 3 ? 'Level-3 WBS values were then scaled' : 'Level-2 WBS current costs were set equal',
  }[doc];
  return buildSuiteHref('documents', { doc, q, from: 'cost', wbs: row?.id });
}

function buildSourceCards(sources, row = state.categoriesById.get(getScope()?.id || '1.0')) {
  if (!sources.length) {
    return `
      <div class="detail-item">
        <p class="detail-item__title">No direct source links are attached to this view.</p>
      </div>
    `;
  }

  return sources
    .slice(0, 5)
    .map(
      (source) => {
        const citation = rtfCitation(source, row);
        return `
        <article class="support-card">
          <div class="support-card__topline">
            <div>
              <h4>${escapeHtml(source.title)}</h4>
              <p class="support-card__meta">${escapeHtml(source.publisher || 'Source')}</p>
            </div>
            ${citation ? `<a class="support-link" href="${escapeHtml(citation)}">Open in Documents</a>` : source.href ? `<a class="support-link" href="${escapeHtml(source.href)}" target="_blank" rel="noreferrer">Open</a>` : ''}
          </div>
        </article>
      `;
      },
    )
    .join('');
}

function buildEvidenceDisclosure(title, bodyMarkup) {
  return `
    <details class="support-disclosure">
      <summary>${escapeHtml(title)}</summary>
      <div class="support-disclosure__body">
        ${bodyMarkup}
      </div>
    </details>
  `;
}

function buildDefensibilityDisclosure(note, title = 'How this was estimated') {
  const cards = state.data.methodology.cards.filter((card) =>
    ['methods', 'authority', 'judgment', 'reserve'].includes(card.id),
  );

  return `
    <details class="support-disclosure">
      <summary>${escapeHtml(title)}</summary>
      <div class="support-disclosure__body">
        <p class="support-copy">${escapeHtml(note)}</p>
        <div class="support-grid">
          ${cards
            .slice(0, 3)
            .map(
              (card) => `
                <article class="support-card">
                  <p class="support-card__eyebrow">${escapeHtml(card.eyebrow)}</p>
                  <h4>${escapeHtml(card.title)}</h4>
                  <p>${escapeHtml(card.summary)}</p>
                </article>
              `,
            )
            .join('')}
        </div>
      </div>
    </details>
  `;
}

function renderHotspot(anchor, activeAnchorId = state.selectedAnchorId) {
  const isActive = anchor.id === activeAnchorId;
  return `
    <button
      class="module-hit module-hit--${escapeHtml(anchor.visualId)}${isActive ? ' is-active' : ''}"
      type="button"
      data-anchor="${escapeHtml(anchor.id)}"
      aria-pressed="${String(isActive)}"
      aria-label="${escapeHtml(`${anchor.label} ${formatUsdWords(anchor.totalUsd)}`)}"
    >
      <span class="module-hit__label">${escapeHtml(anchor.shortLabel)}</span>
      <strong class="module-hit__value mono">${roundedAmount(anchor.totalUsd)}</strong>
    </button>
  `;
}

function renderProgramNode(anchor, activeAnchorId = state.selectedAnchorId) {
  const isActive = anchor.id === activeAnchorId;
  return `
    <button
      class="program-node program-node--${escapeHtml(anchor.tone)}${isActive ? ' is-active' : ''}"
      type="button"
      data-anchor="${escapeHtml(anchor.id)}"
      aria-pressed="${String(isActive)}"
    >
      <span class="program-node__label">${escapeHtml(anchor.label)}</span>
      <strong class="program-node__value mono">${roundedAmount(anchor.totalUsd)}</strong>
    </button>
  `;
}

function renderGatewayScene(selectedAnchor, activeAnchorId = state.selectedAnchorId, anchors = state.anchors) {
  const physicalAnchors = anchors.filter((anchor) => anchor.visualId);
  const adjacentAnchors = anchors.filter((anchor) => !anchor.visualId);
  const selectedVisualId = selectedAnchor?.visualId || '';

  return `
    <div class="gateway-map">
      <div class="gateway-map__scene" aria-hidden="true">
        <svg class="gateway-svg" viewBox="0 0 1080 720" role="presentation">
          <defs>
            <radialGradient id="sceneGlow" cx="50%" cy="50%" r="60%">
              <stop offset="0%" stop-color="rgba(103, 204, 255, 0.18)" />
              <stop offset="100%" stop-color="rgba(103, 204, 255, 0)" />
            </radialGradient>
            <pattern id="solarPattern" width="18" height="18" patternUnits="userSpaceOnUse">
              <rect width="18" height="18" fill="rgba(103, 204, 255, 0.04)" />
              <path d="M0 0H18M0 0V18" stroke="rgba(103, 204, 255, 0.16)" stroke-width="1" />
            </pattern>
          </defs>

          <ellipse class="gateway-svg__orbit" cx="540" cy="360" rx="430" ry="214" />
          <ellipse class="gateway-svg__halo" cx="540" cy="360" rx="290" ry="156" fill="url(#sceneGlow)" />

          <g class="gateway-svg__solar gateway-svg__solar--left">
            <rect x="38" y="246" width="220" height="226" rx="24" class="gateway-svg__solar-frame" />
            <rect x="56" y="262" width="184" height="194" rx="18" fill="url(#solarPattern)" />
          </g>

          <g class="gateway-svg__solar gateway-svg__solar--right">
            <rect x="822" y="246" width="220" height="226" rx="24" class="gateway-svg__solar-frame" />
            <rect x="840" y="262" width="184" height="194" rx="18" fill="url(#solarPattern)" />
          </g>

          <g class="gateway-svg__backbone">
            <rect x="248" y="348" width="586" height="18" rx="9" class="gateway-svg__truss" />
            <rect x="298" y="330" width="18" height="54" rx="9" class="gateway-svg__truss" />
            <rect x="764" y="330" width="18" height="54" rx="9" class="gateway-svg__truss" />
          </g>

          <g class="gateway-svg__element gateway-svg__element--ppe${selectedVisualId === 'ppe' ? ' is-active' : ''}">
            <rect x="264" y="314" width="118" height="84" rx="36" class="gateway-svg__body" />
            <circle cx="276" cy="356" r="16" class="gateway-svg__cap" />
            <circle cx="370" cy="356" r="16" class="gateway-svg__cap" />
          </g>

          <g class="gateway-svg__element gateway-svg__element--halo${selectedVisualId === 'halo' ? ' is-active' : ''}">
            <rect x="382" y="286" width="210" height="140" rx="52" class="gateway-svg__body" />
            <circle cx="398" cy="356" r="18" class="gateway-svg__cap" />
            <circle cx="576" cy="356" r="18" class="gateway-svg__cap" />
          </g>

          <g class="gateway-svg__element gateway-svg__element--ihab${selectedVisualId === 'ihab' ? ' is-active' : ''}">
            <rect x="602" y="288" width="208" height="136" rx="52" class="gateway-svg__body" />
            <circle cx="618" cy="356" r="18" class="gateway-svg__cap" />
            <circle cx="794" cy="356" r="18" class="gateway-svg__cap" />
          </g>

          <g class="gateway-svg__element gateway-svg__element--esprit${selectedVisualId === 'esprit' ? ' is-active' : ''}">
            <rect x="820" y="322" width="118" height="72" rx="30" class="gateway-svg__body" />
            <circle cx="834" cy="358" r="14" class="gateway-svg__cap" />
            <circle cx="924" cy="358" r="14" class="gateway-svg__cap" />
          </g>

          <g class="gateway-svg__element gateway-svg__element--airlock${selectedVisualId === 'airlock' ? ' is-active' : ''}">
            <circle cx="546" cy="520" r="46" class="gateway-svg__body gateway-svg__body--round" />
            <circle cx="546" cy="520" r="18" class="gateway-svg__cap" />
            <rect x="534" y="426" width="24" height="52" rx="12" class="gateway-svg__strut" />
          </g>

          <g class="gateway-svg__element gateway-svg__element--arm${selectedVisualId === 'arm' ? ' is-active' : ''}">
            <path d="M744 248L872 172L976 108" class="gateway-svg__arm" />
            <circle cx="744" cy="248" r="14" class="gateway-svg__joint" />
            <circle cx="872" cy="172" r="14" class="gateway-svg__joint" />
            <circle cx="976" cy="108" r="14" class="gateway-svg__joint" />
          </g>

          <g class="gateway-svg__tag gateway-svg__tag--ppe${selectedVisualId === 'ppe' ? ' is-active' : ''}">
            <line x1="322" y1="298" x2="322" y2="254" class="gateway-svg__tag-line" />
            <rect x="268" y="224" width="108" height="32" rx="16" class="gateway-svg__tag-box" />
            <text x="322" y="244" class="gateway-svg__tag-text">PPE</text>
          </g>

          <g class="gateway-svg__tag gateway-svg__tag--halo${selectedVisualId === 'halo' ? ' is-active' : ''}">
            <line x1="488" y1="270" x2="488" y2="226" class="gateway-svg__tag-line" />
            <rect x="424" y="194" width="128" height="32" rx="16" class="gateway-svg__tag-box" />
            <text x="488" y="214" class="gateway-svg__tag-text">HALO</text>
          </g>

          <g class="gateway-svg__tag gateway-svg__tag--ihab${selectedVisualId === 'ihab' ? ' is-active' : ''}">
            <line x1="706" y1="272" x2="706" y2="226" class="gateway-svg__tag-line" />
            <rect x="634" y="194" width="144" height="32" rx="16" class="gateway-svg__tag-box" />
            <text x="706" y="214" class="gateway-svg__tag-text">I-HAB</text>
          </g>

          <g class="gateway-svg__tag gateway-svg__tag--esprit${selectedVisualId === 'esprit' ? ' is-active' : ''}">
            <line x1="880" y1="318" x2="880" y2="280" class="gateway-svg__tag-line" />
            <rect x="812" y="248" width="136" height="32" rx="16" class="gateway-svg__tag-box" />
            <text x="880" y="268" class="gateway-svg__tag-text">ESPRIT</text>
          </g>

          <g class="gateway-svg__tag gateway-svg__tag--arm${selectedVisualId === 'arm' ? ' is-active' : ''}">
            <line x1="934" y1="104" x2="934" y2="68" class="gateway-svg__tag-line" />
            <rect x="854" y="36" width="160" height="32" rx="16" class="gateway-svg__tag-box" />
            <text x="934" y="56" class="gateway-svg__tag-text">Canadarm3</text>
          </g>

          <g class="gateway-svg__tag gateway-svg__tag--airlock${selectedVisualId === 'airlock' ? ' is-active' : ''}">
            <line x1="546" y1="566" x2="546" y2="604" class="gateway-svg__tag-line" />
            <rect x="476" y="604" width="140" height="32" rx="16" class="gateway-svg__tag-box" />
            <text x="546" y="624" class="gateway-svg__tag-text">Airlock</text>
          </g>
        </svg>
      </div>

      <div class="gateway-map__hotspots">
        ${physicalAnchors.map((anchor) => renderHotspot(anchor, activeAnchorId)).join('')}
      </div>
    </div>

    ${adjacentAnchors.length ? `
    <div class="adjacent-program">
      <p class="adjacent-program__label">Adjacent program cost</p>
      <div class="adjacent-program__nodes">
        ${adjacentAnchors.map((anchor) => renderProgramNode(anchor, activeAnchorId)).join('')}
      </div>
    </div>
    ` : ''}
  `;
}

function buildProjectOverviewContributors() {
  return state.data.overview.majorDrivers.map((driver) => ({
    id: driver.id,
    name: driver.name,
    value: driver.totalUsd,
    note: driver.scopeLabel || driver.basisLabel,
  }));
}

function renderProjectOverviewFocus(contextAnchor) {
  const overview = state.data.overview;
  const busiestYear = overview.busiestYear;
  const note = contextAnchor
    ? `${contextAnchor.label} spans more than one module, so the whole program is shown.`
    : '';

  return `
    <aside class="focus-panel detail-panel">
      <div>
        <p class="focus-panel__eyebrow">Whole program</p>
        <h3>Lunar Gateway</h3>
      </div>

      <div class="focus-panel__value mono">${roundedAmount(overview.totalCostUsd)}</div>

      ${buildMetricStrip([
        {
          label: 'Range',
          value: `${formatUsdWords(overview.lowCostUsd)} to ${formatUsdWords(overview.highCostUsd)}`,
          exact: `${formatCurrency(overview.lowCostUsd)} to ${formatCurrency(overview.highCostUsd)}`,
        },
        { label: 'Peak year', ...yearMetric(busiestYear) },
      ])}

      <p class="focus-panel__summary">${escapeHtml(overview.includedSummary)}${note ? ` ${escapeHtml(note)}` : ''}</p>

      <section class="focus-section">
        <h4>Largest cost areas</h4>
        <div class="detail-list">
          ${buildContributors(buildProjectOverviewContributors().slice(0, 4), 'No cost drivers.')}
        </div>
      </section>
    </aside>
  `;
}

function renderProjectOverviewSupport() {
  const sourceIds = state.data.overview.majorDrivers.map((driver) => driver.id);

  return `
    <section class="module-support">
      <div class="module-support__heading">
        <div>
          <h3>Evidence and sources for the project view</h3>
        </div>
      </div>

      ${buildEvidenceDisclosure(
        'Evidence',
        `
          <div class="support-grid support-grid--wide">
            <section class="support-block">
              <h4>Major cost drivers</h4>
              <div class="detail-list">
                ${buildContributors(buildProjectOverviewContributors().slice(0, 4), 'No major drivers.')}
              </div>
            </section>
          </div>
        `,
      )}

      ${buildEvidenceDisclosure(
        'Sources',
        `
          <div class="support-source-list">
            ${buildSourceCards(buildCategorySourceList(sourceIds))}
          </div>
        `,
      )}

      ${buildDefensibilityDisclosure(state.data.overview.judgmentSummary, 'How the project view was estimated')}
    </section>
  `;
}

function getModuleViewSelection() {
  const selectedAnchor = getAnchorById(state.selectedAnchorId);
  const contextAnchor = getAnchorById(resolveWbsContextAnchorId(state.sharedContext.wbs)) || selectedAnchor;
  const showProjectOverview =
    state.moduleViewMode === 'project' || !selectedAnchor;

  return {
    contextAnchor,
    selectedAnchor: showProjectOverview ? null : selectedAnchor,
    activeAnchorId: showProjectOverview ? '' : selectedAnchor?.id || '',
    showProjectOverview,
  };
}

function renderAnchorFocus(anchor) {
  const topDrivers = anchor.contributors.slice(0, 4);
  const peakYears = [...anchor.yearly]
    .filter((entry) => entry.totalUsd > 0)
    .sort((left, right) => right.totalUsd - left.totalUsd)
    .slice(0, 3)
    .map((entry) => ({ name: entry.fy, value: entry.totalUsd }));

  return `
    <aside class="focus-panel detail-panel">
      <div>
        <p class="focus-panel__eyebrow">Cost area</p>
        <h3>${escapeHtml(anchor.label)}</h3>
        <p class="focus-panel__lead">${escapeHtml(anchor.why)}</p>
      </div>

      <div class="focus-panel__value mono">${roundedAmount(anchor.totalUsd)}</div>

      ${renderAnchorConnections(anchor)}

      ${buildMetricStrip([
        { label: 'Share of program', value: formatPercent(anchor.shareOfProgram) },
        { label: 'Peak year', ...yearMetric(anchor.topYear) },
      ])}

      <p class="focus-panel__summary">${escapeHtml(anchor.primaryNote)}</p>

      <section class="focus-section">
        <h4>Main cost drivers</h4>
        <div class="detail-list">
          ${buildContributors(topDrivers, 'No cost drivers.')}
        </div>
      </section>

      <details class="focus-disclosure">
        <summary class="focus-disclosure__summary">
          <span class="focus-disclosure__title">When cost peaks</span>
          <span class="focus-disclosure__chevron" aria-hidden="true">▾</span>
        </summary>
        <div class="focus-disclosure__body">
          <div class="detail-list">
            ${buildContributors(peakYears, 'No annual phasing.')}
          </div>
        </div>
      </details>
    </aside>
  `;
}

function renderAnchorSupport(anchor) {
  return `
    <section class="module-support">
      <div class="module-support__heading">
        <div>
          <h3>Evidence and sources for ${escapeHtml(anchor.label)}</h3>
        </div>
      </div>

      ${buildEvidenceDisclosure(
        'Evidence',
        `
          <div class="support-grid support-grid--wide">
            <section class="support-block">
              <h4>Representative evidence</h4>
              <div class="detail-list">
                ${buildContributors(
                  anchor.representativeDetails.map((detail) => ({
                    name: detail.name,
                    value: detail.amountUsd,
                    note: `${detail.fy || 'No FY stated'} - ${detail.component || 'detail'}`,
                  })),
                  'No detail rows.',
                )}
              </div>
            </section>

            <section class="support-block">
              <h4>Direct priced support</h4>
              <div class="detail-list">
                ${buildContributors(
                  anchor.pricedLines.map((line) => ({
                    name: line.description,
                    value: line.totalUsd,
                    note: line.contractType || 'Priced line evidence',
                  })),
                  'No priced lines.',
                )}
              </div>
            </section>
          </div>
        `,
      )}

      ${buildEvidenceDisclosure(
        'Sources',
        `
          <div class="support-source-list">
            ${buildSourceCards(anchor.linkedSources, state.categoriesById.get(getScope()?.id) || anchor.categories[0])}
          </div>
        `,
      )}

      ${buildDefensibilityDisclosure(anchor.judgmentNote, 'How this area was estimated')}
    </section>
  `;
}

function findIllustrativeRows({ categories, traceability }) {
  const sourcesById = new Map(traceability.sources.map((source) => [source.id, source]));
  return new Set(categories.filter(({ sourceIds, linkedSources }) => {
    const sources = sourceIds.length ? sourceIds.map((id) => sourcesById.get(id)) : linkedSources;
    return sources.length && sources.every((source) => source?.authorityTier === 'illustrative_by_greg_oyan');
  }).map((row) => row.id));
}

function confidenceBadge(level, text = CONFIDENCE_LABELS[level]) {
  return text ? `<span class="cost-badge cost-badge--${escapeHtml(level)}">${escapeHtml(text)}</span>` : 'Not rated';
}

function renderCostCitations(row) {
  const labels = {
    'gateway_CARD.rtf': 'CARD passage',
    'gateway_wbs_dictionary.rtf': 'WBS dictionary',
    'gateway_data_authority_guide.rtf': 'Data guide',
    'gateway_cost_basis_of_estimate.rtf': 'Estimate basis',
  };
  const links = row.linkedSources.flatMap((source) => {
    const href = rtfCitation(source, row);
    if (!href) return [];
    const label = labels[source.href.split('/').at(-1)] || source.title;
    return [`<a href="${escapeHtml(href)}" aria-label="${escapeHtml(label + ' — ' + source.title)}">${escapeHtml(label)}</a>`];
  });
  if (!links.length) {
    const href = buildSuiteHref('documents', { doc: 'doc-cost-basis', q: 'The master schedule extract is the primary driver', from: 'cost', wbs: row.id });
    links.push(`<a href="${escapeHtml(href)}">Phasing method</a>`);
  }
  return `<span class="cost-citations">${links.join('')}</span>`;
}

// "1.3.2" belongs to "1.3". The program total and the elements stand on their own.
function costElementOf(id) {
  const parts = (id || '').split('.');
  return parts.length > 2 ? parts.slice(0, 2).join('.') : null;
}

function renderCostRows(rows) {
  const filtered = Boolean(state.confidenceFilter || state.illustrativeOnly);
  return rows.map((row) => {
    const selected = row.id === state.selectedCostRowId;
    const element = costElementOf(row.id);
    const parts = element || filtered ? 0 : state.data.categories.filter((other) => costElementOf(other.id) === row.id).length;
    const open = state.openCostElements.has(row.id);
    const name = `<span class="mono">${escapeHtml(row.id)}</span> ${escapeHtml(row.name)}`;
    return `
      <tr id="cost-row-${escapeHtml(row.id)}"${selected ? ' aria-current="true"' : ''}${element ? ' class="cost-row--part"' : ''}>
        <th scope="row">${parts ? `<button type="button" class="cost-row__toggle" data-cost-element="${escapeHtml(row.id)}" aria-expanded="${open}">${name}<span class="cost-row__parts">${parts} parts</span></button>` : name}</th>
        <td>${roundedAmount(row.baseUsd)}${renderCostCitations(row)}</td>
        <td>${confidenceBadge(row.confidenceLevel)}</td>
        <td>${state.illustrativeRows.has(row.id) ? '<span class="cost-badge cost-badge--illustrative">Illustrative only</span>' : '—'}</td>
      </tr>`;
  }).join('') || '<tr><td colspan="4">No cost rows match these filters.</td></tr>';
}

function visibleCostRows() {
  const filtered = state.confidenceFilter || state.illustrativeOnly;
  return state.data.categories.filter((row) =>
    (filtered || !costElementOf(row.id) || state.openCostElements.has(costElementOf(row.id))) &&
    (!state.confidenceFilter || row.confidenceLevel === state.confidenceFilter) &&
    (!state.illustrativeOnly || state.illustrativeRows.has(row.id)));
}

function costAllLabel() {
  return state.openCostElements.size ? 'Close all elements' : 'Open all elements';
}

function updateCostRows(focusSelector) {
  const rows = visibleCostRows();
  document.getElementById('cost-breakdown-rows').innerHTML = renderCostRows(rows);
  document.getElementById('cost-row-count').textContent = costRowCount(rows);
  const all = document.querySelector('[data-cost-all]');
  all.textContent = costAllLabel();
  all.hidden = Boolean(state.confidenceFilter || state.illustrativeOnly);
  if (focusSelector) document.querySelector(focusSelector)?.focus({ preventScroll: true });
}

function costRowCount(rows) {
  return `${rows.length} of ${state.data.categories.length} cost rows shown`;
}

function renderCostBreakdown() {
  const { categories } = state.data;
  const counts = Object.entries(CONFIDENCE_LABELS).map(([level, label]) => ({
    level, label, count: categories.filter((row) => row.confidenceLevel === level).length,
  }));
  const rows = visibleCostRows();
  return `
    <section class="cost-breakdown detail-panel" aria-labelledby="cost-breakdown-heading">
      <h3 id="cost-breakdown-heading">Cost breakdown</h3>
      <div class="cost-breakdown__legend" role="group" aria-label="Estimate confidence counts">
        ${counts.map(({ level, label, count }) => confidenceBadge(level, `${count} ${label.toLowerCase()}`)).join('')}
      </div>
      <p><strong>${state.illustrativeRows.size} of ${categories.length}</strong> rows cite only Greg Oyan’s illustrative files.</p>
      <div class="cost-breakdown__filters">
        <div>
          <label for="cost-confidence-filter">Estimate confidence</label>
          <select id="cost-confidence-filter">
            <option value="">All levels</option>
            ${counts.map(({ level, label }) => `<option value="${level}"${level === state.confidenceFilter ? ' selected' : ''}>${label}</option>`).join('')}
          </select>
        </div>
        <label><input id="cost-illustrative-filter" type="checkbox"${state.illustrativeOnly ? ' checked' : ''}> Illustrative only</label>
        <button type="button" class="cost-breakdown__all" data-cost-all>${costAllLabel()}</button>
      </div>
      <p id="cost-row-count" role="status">${costRowCount(rows)}</p>
      <div class="cost-breakdown__scroll" role="region" aria-label="Cost breakdown table" tabindex="0">
        <table aria-labelledby="cost-breakdown-heading">
          <thead><tr><th scope="col">WBS element</th><th scope="col">Base estimate</th><th scope="col">Confidence</th><th scope="col">Sources</th></tr></thead>
          <tbody id="cost-breakdown-rows">${renderCostRows(rows)}</tbody>
        </table>
      </div>
    </section>`;
}

function renderModuleView() {
  const scope = getScope();
  if (scope) {
    const scopedAnchors = getScopedAnchors(scope);
    if (!scopedAnchors.length) {
      return `
        <div class="module-story">
          ${renderContextBanner(null)}
          ${buildScopeEmptyStateHtml(scope, 'cost areas')}
          ${renderCostBreakdown()}
        </div>
      `;
    }

    const selectedAnchor =
      scopedAnchors.find((anchor) => anchor.id === state.selectedAnchorId) || scopedAnchors[0];

    return `
      <div class="module-story">
        ${renderContextBanner(selectedAnchor)}
        <div class="module-story__primary">
          <section class="hero-map">
            ${renderGatewayScene(selectedAnchor, selectedAnchor.id, scopedAnchors)}
          </section>

          ${renderAnchorFocus(selectedAnchor)}
        </div>

        ${renderCostBreakdown()}
        ${renderAnchorSupport(selectedAnchor)}
      </div>
    `;
  }

  const selection = getModuleViewSelection();
  const contextAnchor = selection.contextAnchor || getCurrentAnchor();
  const detailAnchor = selection.selectedAnchor || contextAnchor;
  const bannerAnchor = selection.showProjectOverview ? contextAnchor : detailAnchor;

  return `
    <div class="module-story">
      ${renderContextBanner(bannerAnchor)}
      <div class="module-story__primary">
        <section class="hero-map">
          ${renderGatewayScene(selection.selectedAnchor, selection.activeAnchorId)}
        </section>

        ${selection.showProjectOverview ? renderProjectOverviewFocus(contextAnchor) : renderAnchorFocus(detailAnchor)}
      </div>

      ${renderCostBreakdown()}
      ${selection.showProjectOverview ? renderProjectOverviewSupport() : renderAnchorSupport(detailAnchor)}
    </div>
  `;
}

function renderYearChartRows(years, segmented = false) {
  const maxYearTotal = Math.max(...years.map((year) => year.totalUsd), 1);

  return `
    <div class="year-chart">
      ${years
        .map((year) => {
          const totalWidth = `${Math.max((year.totalUsd / maxYearTotal) * 100, 7)}%`;
          const total = year.totalUsd || 1;
          const segments = segmented
            ? `
                <span class="year-row__segment year-row__segment--labor" style="width:${(year.laborUsd / total) * 100}%"></span>
                <span class="year-row__segment year-row__segment--material" style="width:${(year.materialUsd / total) * 100}%"></span>
                <span class="year-row__segment year-row__segment--integration" style="width:${(year.integrationUsd / total) * 100}%"></span>
                <span class="year-row__segment year-row__segment--reserve" style="width:${(year.reserveUsd / total) * 100}%"></span>
              `
            : '<span class="year-row__segment year-row__segment--labor" style="width:100%"></span>';

          return `
            <button
              class="year-row${year.fy === state.selectedYearId ? ' year-row--active' : ''}"
              type="button"
              data-year="${escapeHtml(year.fy)}"
              aria-pressed="${String(year.fy === state.selectedYearId)}"
            >
              <div class="year-row__head">
                <span class="year-row__fy">${escapeHtml(year.fy)}</span>
              </div>

              <div class="year-row__track">
                <span class="year-row__fill" style="width:${totalWidth}">
                  ${segments}
                </span>
              </div>

              <div class="year-row__value mono">${roundedAmount(year.totalUsd)}</div>
            </button>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderYearChart() {
  return renderYearChartRows(state.data.years, true);
}

function buildCategorySourceList(categoryIds) {
  const sources = [];
  categoryIds.forEach((categoryId) => {
    const category = state.categoriesById.get(categoryId);
    if (!category) return;
    category.linkedSources.forEach((source) => sources.push(source));
  });
  return uniqueById(sources);
}

function renderYearFocus(year) {
  const drivers = year.topBreakdown.slice(0, 4).map((entry) => ({
    name: entry.name,
    value: entry.totalUsd,
    note: entry.scopeLabel,
  }));
  const yearSources = buildCategorySourceList(year.topBreakdown.map((entry) => entry.id));

  return `
    <aside class="focus-panel detail-panel">
      <div>
        <p class="focus-panel__eyebrow">Fiscal year</p>
        <h3>${escapeHtml(year.fy)}</h3>
      </div>

      <div class="focus-panel__value mono">${roundedAmount(year.totalUsd)}</div>

      ${buildMetricStrip([
        { label: 'Direct cost', value: formatUsdWords(year.directUsd), exact: formatCurrency(year.directUsd) },
        { label: 'Reserve', value: formatUsdWords(year.reserveUsd), exact: formatCurrency(year.reserveUsd) },
      ])}

      <p class="focus-panel__summary">${escapeHtml(year.narrative)}</p>

      <section class="focus-section">
        <h4>Main drivers</h4>
        <div class="detail-list">
          ${buildContributors(drivers, 'No cost drivers.')}
        </div>
      </section>
    </aside>
  `;
}

function renderYearSupport(year) {
  const drivers = year.topBreakdown.slice(0, 4).map((entry) => ({
    name: entry.name,
    value: entry.totalUsd,
    note: entry.scopeLabel,
  }));
  const yearSources = buildCategorySourceList(year.topBreakdown.map((entry) => entry.id));

  return `
    <section class="module-support">
      <div class="module-support__heading">
        <div>
          <h3>Evidence and sources for ${escapeHtml(year.fy)}</h3>
        </div>
      </div>

      ${buildEvidenceDisclosure(
        'Evidence',
        `
          <div class="support-grid support-grid--wide">
            <section class="support-block">
              <h4>Driver evidence</h4>
              <div class="detail-list">
                ${buildContributors(drivers, 'No drivers.')}
              </div>
            </section>

            <section class="support-block">
              <h4>Reserve and phasing context</h4>
              <p class="support-copy">${escapeHtml(state.data.overview.directSummary)}</p>
            </section>
          </div>
        `,
      )}

      ${buildEvidenceDisclosure(
        'Sources',
        `
          <div class="support-source-list">
            ${buildSourceCards(yearSources)}
          </div>
        `,
      )}

      ${buildDefensibilityDisclosure(state.data.overview.judgmentSummary, 'How this year was estimated')}
    </section>
  `;
}

function hasSelectedWbsYearContext(context) {
  return Boolean(context.selectedWbsCategory && context.selectedWbsYearly.length);
}

function getCurrentSeriesYear(years) {
  return years.find((entry) => entry.fy === state.selectedYearId) || years.find((entry) => entry.totalUsd > 0) || years[0] || null;
}

function buildCategoryYearDrivers(category, fy) {
  const childDrivers = (category.children || [])
    .map((child) => {
      const childCategory = state.categoriesById.get(child.id);
      return {
        id: child.id,
        name: child.name,
        value: getCategoryYearValue(childCategory || { yearly: [] }, fy),
        note: child.scopeLabel || child.basisLabel,
      };
    })
    .filter((entry) => entry.value > 0)
    .sort((left, right) => right.value - left.value)
    .slice(0, 4);

  if (childDrivers.length) {
    return childDrivers;
  }

  return (category.representativeDetails || [])
    .filter((detail) => detail.fy === fy)
    .sort((left, right) => right.amountUsd - left.amountUsd)
    .slice(0, 4)
    .map((detail) => ({
      id: detail.id,
      name: detail.name,
      value: detail.amountUsd,
      note: detail.traceabilityNote || '',
    }));
}

function buildAnchorYearDrivers(anchor, fy) {
  return anchor.categories
    .map((category) => ({
      id: category.id,
      name: category.name,
      value: getCategoryYearValue(category, fy),
      note: category.scopeLabel,
    }))
    .filter((entry) => entry.value > 0)
    .sort((left, right) => right.value - left.value)
    .slice(0, 4);
}

function buildContextualYearSeries(anchor, context) {
  const scoped = Boolean(getScope());
  const showSelectedWbs =
    hasSelectedWbsYearContext(context) && (scoped || state.yearSeriesMode === 'selected-wbs');

  if (showSelectedWbs) {
    const category = context.selectedWbsCategory;
    const years = context.selectedWbsYearly;
    const currentYear = getCurrentSeriesYear(years);
    const drivers = currentYear ? buildCategoryYearDrivers(category, currentYear.fy) : [];
    const categorySourceIds = drivers.map((entry) => entry.id).filter((id) => state.categoriesById.has(id));
    const broaderLabel = anchor?.label || 'the Lunar Gateway project';

    return {
      mode: 'selected-wbs',
      title: scoped ? 'Scoped WBS item over time' : 'Selected WBS item over time',
      heading: `${category.name} (${category.id})`,
      note: scoped
        ? `Yearly figures are restricted to ${category.name} (${category.id}).`
        : `${category.name} stays in focus here. Use Broader anchor to step back to ${broaderLabel}.`,
      years,
      currentYear,
      drivers,
      metrics: [
        { label: 'Shown year', value: currentYear?.fy || 'Not stated' },
        { label: 'Selected WBS total', value: context.selectedWbsCostDisplay || 'Not stated', exact: formatCurrency(category.baseUsd) },
        { label: 'Peak year', ...yearMetric(category.topYear) },
        { label: 'Broader area', value: broaderLabel },
      ],
      summary: currentYear
        ? `${category.name} shows ${formatCurrency(currentYear.totalUsd)} in ${currentYear.fy}.`
        : category.meaning || '',
      statement: scoped
        ? `This year view is pinned to the scoped WBS item itself.`
        : `This year view is pinned to the selected WBS item itself. ${broaderLabel} remains available as broader context.`,
      breakdownTitle: currentYear ? `What drives ${category.id} in ${currentYear.fy}` : `What drives ${category.id}`,
      evidenceHeading: `Evidence and sources for ${category.name}`,
      evidenceCopy: category.meaning || category.includedNote || state.data.overview.directSummary,
      sources: categorySourceIds.length ? buildCategorySourceList(categorySourceIds) : category.linkedSources,
      defensibilityNote: category.judgmentNote || state.data.overview.judgmentSummary,
    };
  }

  const years = anchor.yearly;
  const currentYear = getCurrentSeriesYear(years);
  const drivers = currentYear ? buildAnchorYearDrivers(anchor, currentYear.fy) : [];

  return {
    mode: 'anchor',
    title: 'Broader anchor over time',
    heading: anchor.label,
    note: context.wbsId
      ? `Showing the broader ${anchor.label} area that contains WBS ${context.wbsId}.`
      : `Showing the broader ${anchor.label} cost area over time.`,
    years,
    currentYear,
    drivers,
    metrics: [
      { label: 'Shown year', value: currentYear?.fy || 'Not stated' },
      { label: 'Anchor total', value: formatUsdWords(anchor.totalUsd), exact: formatCurrency(anchor.totalUsd) },
      { label: 'Peak year', ...yearMetric(anchor.topYear) },
      { label: 'Selected WBS', value: context.wbsId || 'Not pinned' },
    ],
    summary: currentYear ? `${anchor.label} shows ${formatCurrency(currentYear.totalUsd)} in ${currentYear.fy}.` : anchor.primaryNote,
    statement: context.selectedWbsLabel
      ? `${context.selectedWbsLabel} remains preserved in the banner above while this view steps back to the broader ${anchor.label} context.`
      : `The chart steps back to the broader ${anchor.label} context.`,
    breakdownTitle: currentYear ? `What drives ${anchor.label} in ${currentYear.fy}` : `What drives ${anchor.label}`,
    evidenceHeading: `Evidence and sources for ${anchor.label}`,
    evidenceCopy: anchor.primaryNote || anchor.judgmentNote || state.data.overview.directSummary,
    sources: drivers.length ? buildCategorySourceList(drivers.map((entry) => entry.id)) : anchor.linkedSources,
    defensibilityNote: anchor.judgmentNote || state.data.overview.judgmentSummary,
  };
}

function renderContextualYearFocus(series) {
  return `
    <aside class="focus-panel detail-panel">
      <div>
        <h3>${escapeHtml(series.heading)}</h3>
        <p class="focus-panel__summary">${escapeHtml(series.summary)}</p>
      </div>

      <div class="focus-panel__value mono">${roundedAmount(series.currentYear?.totalUsd || 0)}</div>

      ${buildMetricStrip(series.metrics)}

      <section class="focus-statement">
        <h4>Why this view matters</h4>
        <p>${escapeHtml(series.statement)}</p>
      </section>

      <details class="focus-disclosure">
        <summary class="focus-disclosure__summary">
          <span class="focus-disclosure__title">${escapeHtml(series.breakdownTitle)}</span>
          <span class="focus-disclosure__chevron" aria-hidden="true">▾</span>
        </summary>
        <div class="focus-disclosure__body">
          <div class="detail-list">
            ${buildContributors(series.drivers, 'No additional cost drivers are surfaced for this year.')}
          </div>
        </div>
      </details>
    </aside>
  `;
}

function renderContextualYearSupport(series) {
  return `
    <section class="module-support">
      <div class="module-support__heading">
        <div>
          <h3>${escapeHtml(series.evidenceHeading)}</h3>
        </div>
      </div>

      ${buildEvidenceDisclosure(
        'Evidence',
        `
          <div class="support-grid support-grid--wide">
            <section class="support-block">
              <h4>Current focus</h4>
              <p class="support-copy">${escapeHtml(series.evidenceCopy)}</p>
            </section>
          </div>
        `,
      )}

      ${buildEvidenceDisclosure(
        'Sources',
        `
          <div class="support-source-list">
            ${buildSourceCards(series.sources)}
          </div>
        `,
      )}

      ${buildDefensibilityDisclosure(series.defensibilityNote, 'How this profile was estimated')}
    </section>
  `;
}

function renderContextualYearView(anchor, context) {
  const series = buildContextualYearSeries(anchor, context);
  const scoped = Boolean(getScope());

  return `
    <div class="year-story">
      ${renderContextBanner(anchor)}
      <div class="year-story__primary">
        <section class="year-panel">
          <div class="year-panel__topline">
            <div>
              <h3>${escapeHtml(series.title)}</h3>
            </div>
            ${scoped ? '' : `
            <div class="view-switcher__main" aria-label="Year series focus">
              <button
                class="view-switcher__button${series.mode === 'selected-wbs' ? ' is-active' : ''}"
                type="button"
                data-year-series-mode="selected-wbs"
                aria-pressed="${String(series.mode === 'selected-wbs')}"
              >
                Selected WBS
              </button>
              <button
                class="view-switcher__button${series.mode === 'anchor' ? ' is-active' : ''}"
                type="button"
                data-year-series-mode="anchor"
                aria-pressed="${String(series.mode === 'anchor')}"
              >
                Broader anchor
              </button>
            </div>
            `}
          </div>

          <p class="year-panel__note">${escapeHtml(series.note)}</p>

          ${renderYearChartRows(series.years)}
        </section>

        ${renderContextualYearFocus(series)}
      </div>

      ${renderContextualYearSupport(series)}
    </div>
  `;
}

function renderYearView() {
  const scope = getScope();
  if (scope && !getScopeCategory(scope)?.yearly?.length) {
    return `
      <div class="year-story">
        ${renderContextBanner(null)}
        ${buildScopeEmptyStateHtml(scope, 'cost lines')}
      </div>
    `;
  }

  const anchor = scope ? getScopedAnchors(scope)[0] || null : getCurrentAnchor();
  const context = buildCurrentContext(anchor);

  if (hasSelectedWbsYearContext(context)) {
    return renderContextualYearView(anchor, context);
  }

  const year = getCurrentYear();

  return `
    <div class="year-story">
      ${renderContextBanner(anchor)}
      <div class="year-story__primary">
        <section class="year-panel">
          <div class="year-legend">
            <span class="legend-pill"><span class="legend-pill__swatch legend-pill__swatch--labor"></span>Labor</span>
            <span class="legend-pill"><span class="legend-pill__swatch legend-pill__swatch--material"></span>Material</span>
            <span class="legend-pill"><span class="legend-pill__swatch legend-pill__swatch--integration"></span>Integration</span>
            <span class="legend-pill"><span class="legend-pill__swatch legend-pill__swatch--reserve"></span>Reserve</span>
          </div>

          ${renderYearChart()}
        </section>

        ${renderYearFocus(year)}
      </div>

      ${renderYearSupport(year)}
    </div>
  `;
}

function getMethodSupportingFiles(cardId) {
  const files = [];

  if (['included', 'methods', 'reserve', 'judgment'].includes(cardId)) {
    files.push(
      {
        id: 'gateway_cost_basis_of_estimate.rtf',
        title: 'Cost basis of estimate',
        href: repoSourceHref('Contract_Cost_Schedule Documents/docs/gateway_cost_basis_of_estimate.rtf'),
        publisher: 'Source file',
        authorityTier: 'methodology',
      },
      {
        id: 'gateway_cost_estimate_detail.csv',
        title: 'Grouped cost detail',
        href: repoSourceHref('Contract_Cost_Schedule Documents/data/gateway_cost_estimate_detail.csv'),
        publisher: 'Source file',
        authorityTier: 'detail data',
      },
    );
  }

  if (['authority', 'judgment', 'methods'].includes(cardId)) {
    files.push(
      {
        id: 'gateway_data_authority_guide.rtf',
        title: 'Data guide',
        href: repoSourceHref('Contract_Cost_Schedule Documents/docs/gateway_data_authority_guide.rtf'),
        publisher: 'Source file',
        authorityTier: 'traceability',
      },
      {
        id: 'gateway_source_reference_register.csv',
        title: 'Source reference register',
        href: repoSourceHref('Contract_Cost_Schedule Documents/data/gateway_source_reference_register.csv'),
        publisher: 'Source file',
        authorityTier: 'source register',
      },
    );
  }

  return uniqueById(files);
}

function renderMethodView() {
  const supportFiles = getMethodSupportingFiles('methods');

  return `
    <div class="method-story">
      ${renderContextBanner(getCurrentAnchor())}

      <section class="method-panel">
        <div class="method-panel__topline">
          <p class="method-panel__summary">${escapeHtml(state.data.methodology.summary)}</p>
        </div>

        <div class="method-accordion">
          ${state.data.methodology.cards
            .map(
              (card) => `
                <details class="method-accordion-item">
                  <summary class="method-accordion-item__summary">
                    <span class="method-accordion-item__eyebrow">${escapeHtml(card.eyebrow)}</span>
                    <span class="method-accordion-item__title">${escapeHtml(card.title)}</span>
                    <span class="method-accordion-item__preview">${escapeHtml(card.summary)}</span>
                    <span class="method-accordion-item__chevron" aria-hidden="true">▾</span>
                  </summary>
                  <div class="method-accordion-item__body">
                    <ul class="method-accordion-item__list">
                      ${card.items
                        .map(
                          (item) => `<li>${escapeHtml(item)}</li>`,
                        )
                        .join('')}
                    </ul>
                  </div>
                </details>
              `,
            )
            .join('')}
        </div>

        ${buildEvidenceDisclosure(
          'Sources',
          `
            <div class="support-source-list">
              ${buildSourceCards(supportFiles)}
            </div>
          `,
        )}
      </section>
    </div>
  `;
}

function renderActiveView() {
  const definition = viewDefinitions[state.view];
  elements.activeViewKicker.textContent = definition.kicker;
  elements.activeViewHeading.textContent = definition.heading;
  elements.activeViewSubcopy.textContent = definition.subcopy;

  if (state.view === 'module') {
    elements.activeViewContent.innerHTML = renderModuleView();
    return;
  }

  if (state.view === 'year') {
    elements.activeViewContent.innerHTML = renderYearView();
    return;
  }

  elements.activeViewContent.innerHTML = renderMethodView();
}

function renderError(message) {
  const safeMessage = escapeHtml(message);
  elements.viewSwitcher.innerHTML = '';
  elements.snapshotStamp.textContent = 'Data unavailable';
  elements.activeViewKicker.textContent = 'Cost Explorer';
  elements.activeViewHeading.textContent = 'Could not load data';
  elements.activeViewSubcopy.textContent = '';
  elements.activeViewContent.innerHTML = `
    <section class="loading-state">
      <h3>Could not load data</h3>
      <p>${safeMessage}</p>
    </section>
  `;
}

function render() {
  if (state.error) {
    renderError(state.error);
    return;
  }

  renderHero();
  renderActiveView();
  syncUrlState();
  syncSuiteNavigation();
}

function clearScope() {
  if (!state.sharedContext?.wbs) return;
  delete state.sharedContext.wbs;
  state.selectedCostRowId = '';
  mergeQueryState({ row: '' });
  state.yearSeriesMode = 'anchor';
  normalizeSelections();
  render();
}

function setScope(wbsId) {
  if (!wbsId) return;
  state.sharedContext.wbs = wbsId;
  state.selectedCostRowId = wbsId;
  if (costElementOf(wbsId)) state.openCostElements.add(costElementOf(wbsId));
  mergeQueryState({ row: '' });
  state.yearSeriesMode = state.categoriesById.get(wbsId)?.yearly?.length ? 'selected-wbs' : 'anchor';
  normalizeScopedSelection();
  render();
}

function normalizeScopedSelection() {
  const scope = getScope();
  if (!scope) return;
  const scopedAnchors = getScopedAnchors(scope);
  if (scopedAnchors.length && !scopedAnchors.some((anchor) => anchor.id === state.selectedAnchorId)) {
    state.selectedAnchorId = scopedAnchors[0].id;
    state.moduleViewMode = 'anchor';
  }
}

function handleClick(event) {
  const actionButton = event.target.closest('[data-action]');
  if (actionButton?.dataset.action === 'clear-scope') {
    clearScope();
    return;
  }
  if (actionButton?.dataset.action === 'scope-view-parent') {
    setScope(actionButton.dataset.parentId);
    return;
  }
  if (actionButton?.dataset.action === 'reset-view') {
    resetView();
    return;
  }

  const costElement = event.target.closest('[data-cost-element]')?.dataset.costElement;
  if (costElement) {
    if (!state.openCostElements.delete(costElement)) state.openCostElements.add(costElement);
    updateCostRows(`[data-cost-element="${costElement}"]`);
    return;
  }
  if (event.target.closest('[data-cost-all]')) {
    state.openCostElements = new Set(state.openCostElements.size ? [] :
      state.data.categories.map((row) => costElementOf(row.id)).filter(Boolean));
    updateCostRows();
    return;
  }

  const viewButton = event.target.closest('[data-view]');
  if (viewButton) {
    setView(viewButton.dataset.view);
    return;
  }

  const anchorButton = event.target.closest('[data-anchor]');
  if (anchorButton) {
    setAnchor(anchorButton.dataset.anchor);
    return;
  }

  const yearSeriesButton = event.target.closest('[data-year-series-mode]');
  if (yearSeriesButton) {
    setYearSeriesMode(yearSeriesButton.dataset.yearSeriesMode);
    return;
  }

  const yearButton = event.target.closest('[data-year]');
  if (yearButton) {
    setYear(yearButton.dataset.year);
    return;
  }

  const methodButton = event.target.closest('[data-method]');
  if (methodButton) {
    setMethod(methodButton.dataset.method);
  }
}

async function loadDataset() {
  try {
    const [response, crosswalk] = await Promise.all([
      fetch('./data/gateway-cost.json'),
      loadSuiteCrosswalk(CROSSWALK_URL),
    ]);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} while loading gateway-cost.json`);
    }

    const data = await response.json();
    const urlParams = new URLSearchParams(window.location.search);
    state.data = data;
    state.crosswalk = crosswalk;
    state.sharedContext = readSharedContext();
    state.categoriesById = new Map(data.categories.map((category) => [category.id, category]));
    state.illustrativeRows = findIllustrativeRows(data);
    const rowFromUrl = urlParams.get('row');
    state.selectedCostRowId = state.categoriesById.has(rowFromUrl) ? rowFromUrl : state.sharedContext.wbs || '';
    if (costElementOf(state.selectedCostRowId)) state.openCostElements.add(costElementOf(state.selectedCostRowId));
    state.yearsById = new Map(data.years.map((year) => [year.fy, year]));
    state.methodsById = new Map(data.methodology.cards.map((card) => [card.id, card]));
    state.anchors = buildAnchors(data);
    state.anchorsById = new Map(state.anchors.map((anchor) => [anchor.id, anchor]));
    state.yearSeriesMode =
      state.sharedContext.wbs && state.categoriesById.get(state.sharedContext.wbs)?.yearly?.length
        ? 'selected-wbs'
        : 'anchor';
    const requestedView = urlParams.get('view');
    const requestedYear = urlParams.get('year');
    state.explicitYear = state.yearsById.has(requestedYear);
    state.view = Object.hasOwn(viewDefinitions, requestedView) ? requestedView : state.explicitYear ? 'year' : 'module';
    const contextAnchorId = resolveWbsContextAnchorId(state.sharedContext.wbs);
    state.selectedAnchorId = resolveAnchorIdFromContext(state.sharedContext, urlParams.get('anchor') || '');
    state.moduleViewMode =
      state.sharedContext.wbs && (!contextAnchorId || !isVisualAnchor(getAnchorById(contextAnchorId)))
        ? 'project'
        : state.selectedAnchorId
          ? 'anchor'
          : 'project';
    state.selectedYearId = state.explicitYear ? requestedYear : data.defaultSelection?.defaultYear || null;
    state.selectedMethodId = urlParams.get('method') || null;
    normalizeSelections();
    normalizeScopedSelection();
    render();
    if (rowFromUrl && rowFromUrl === state.selectedCostRowId) {
      document.getElementById(`cost-row-${rowFromUrl}`)?.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  } catch (error) {
    console.error('Failed to load cost data', error);
    state.error = error instanceof Error ? error.message : 'Unknown load failure';
    render();
  }
}

document.addEventListener('click', handleClick);
elements.activeViewContent.addEventListener('change', (event) => {
  if (event.target.id === 'cost-confidence-filter') {
    state.confidenceFilter = event.target.value;
  } else if (event.target.id === 'cost-illustrative-filter') {
    state.illustrativeOnly = event.target.checked;
  } else {
    return;
  }
  updateCostRows();
});
loadDataset();
