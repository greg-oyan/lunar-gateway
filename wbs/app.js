import {
  applySuiteNav,
  buildOpenInHtml,
  buildSuiteHref,
  getSharedContextEntries,
  hasSharedContext,
  loadSuiteCrosswalk,
  mergeQueryState,
  readSharedContext,
  resolveScope,
} from '../suite-assets/suite-context.js';

const DATA_URL = './data/gateway-wbs.json';
const DRAFT_DATA_URL = './data/wbs-plain-summaries.draft.json';
const DRAFT_STATUS = "draft - pending Greg's review";
const CROSSWALK_URL = '../suite-assets/data/gateway-crosswalk.json';

const COST_AREA_LABELS = {
  ppe: 'PPE',
  halo: 'HALO',
  airlock: 'Airlock',
  ihab: 'I-HAB',
  esprit: 'ESPRIT',
  canadarm3: 'Canadarm3',
  launch: 'Launch Services',
  backbone: 'Program Backbone',
};

const SOURCE_LABELS = {
  simulation: 'Simulation',
  documents: 'Documents',
  wbs: 'WBS',
  schedule: 'Schedule',
  cost: 'Cost',
  risk: 'Risk',
  overview: 'Overview',
  confidence: 'Confidence',
  search: 'Search',
};

const DETAIL_META = {
  cost: { label: 'Cost' },
  schedule: { label: 'Schedule' },
  risks: { label: 'Risks' },
  documents: { label: 'Documents' },
};

const appTitle = document.getElementById('appTitle');
const appSubtitle = document.getElementById('appSubtitle');
const workspace = document.getElementById('workspace');
const searchInput = document.getElementById('searchInput');
const expandTopBtn = document.getElementById('expandTopBtn');
const collapseBtn = document.getElementById('collapseBtn');
const explorerViewBtn = document.getElementById('explorerViewBtn');
const structureViewBtn = document.getElementById('structureViewBtn');
const navActions = document.querySelector('.nav-zone__actions');
const treeStatus = document.getElementById('treeStatus');
const treeElement = document.getElementById('tree');
const draftSummaryToggle = document.getElementById('draftSummaryToggle');
const draftSummaryStatus = document.getElementById('draftSummaryStatus');
const structureView = document.getElementById('structureView');
const structureLevelSummary = document.getElementById('structureLevelSummary');
const structureViewport = document.getElementById('structureViewport');
const structureSvg = document.getElementById('structureSvg');
const structureSelectedSummary = document.getElementById('structureSelectedSummary');
const overviewContent = document.getElementById('overviewContent');

const moneyFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const dateFormatter = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });

const state = {
  data: null,
  showDraftSummaries: false,
  draftSummaries: null,
  draftRequest: null,
  nodesById: new Map(),
  selectedId: '',
  expandedIds: new Set(),
  searchQuery: '',
  searchMatches: new Set(),
  visibleIds: null,
  autoExpandedIds: new Set(),
  activeDetail: null,
  viewMode: 'explorer',
  expandedPreviewByDetail: {
    cost: false,
    schedule: false,
    risks: false,
    documents: false,
  },
  structureLayout: null,
  crosswalk: null,
  sharedContext: {},
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMillions(value) {
  return `$${moneyFormatter.format(Math.round(Number(value) || 0))}M`;
}

// $1.12B, $208M. Input is USD millions, as carried in the WBS dataset.
function formatCompactMillions(value) {
  const millions = Number(value) || 0;
  if (millions >= 1000) return `$${(millions / 1000).toFixed(2).replace(/\.?0+$/, '')}B`;
  return `$${moneyFormatter.format(Math.round(millions))}M`;
}

function formatNumber(value) {
  return moneyFormatter.format(Number(value) || 0);
}

function formatDate(value) {
  if (!value) return 'Not scheduled';
  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return value;
  return dateFormatter.format(parsed);
}

function formatDateRange(startDate, endDate) {
  if (!startDate && !endDate) return 'No linked schedule dates';
  if (!startDate) return `Through ${formatDate(endDate)}`;
  if (!endDate) return `Starting ${formatDate(startDate)}`;
  if (startDate === endDate) return formatDate(startDate);
  return `${formatDate(startDate)} to ${formatDate(endDate)}`;
}

function pluralize(count, singular, pluralForm = `${singular}s`) {
  return `${formatNumber(count)} ${count === 1 ? singular : pluralForm}`;
}

function compareWbsId(left, right) {
  const leftParts = String(left).split('.').map(Number);
  const rightParts = String(right).split('.').map(Number);
  const maxLength = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < maxLength; index += 1) {
    const leftPart = Number.isFinite(leftParts[index]) ? leftParts[index] : -1;
    const rightPart = Number.isFinite(rightParts[index]) ? rightParts[index] : -1;
    if (leftPart !== rightPart) return leftPart - rightPart;
  }
  return 0;
}

function truncateText(text, maxLength = 190) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLength) return clean;
  const trimmed = clean.slice(0, maxLength);
  const lastSpace = trimmed.lastIndexOf(' ');
  return `${trimmed.slice(0, lastSpace > 40 ? lastSpace : maxLength).trim()}...`;
}

function highlightText(text, query) {
  const safeText = escapeHtml(text);
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return safeText;
  const tokens = trimmedQuery
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .sort((left, right) => right.length - left.length);
  let highlighted = safeText;
  tokens.forEach((token) => {
    const escapedToken = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    highlighted = highlighted.replace(new RegExp(`(${escapedToken})`, 'ig'), '<mark>$1</mark>');
  });
  return highlighted;
}

function joinPhrases(items) {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items.at(-1)}`;
}

function countByLabel(items, key) {
  const counts = new Map();
  items.forEach((item) => {
    const label = String(item[key] ?? '').trim();
    if (label) counts.set(label, (counts.get(label) || 0) + 1);
  });
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));
}

// The dataset links risks, documents, milestones, and tasks to the branch that
// owns them, which leaves the program root with almost none. The root is the
// whole program, so it shows every unique item found anywhere in the hierarchy.
function rollUpRootLinks(data) {
  const root = state.nodesById.get(data.rootId);
  if (!root || root.related.risks.totalCount || root.related.documents.count) return;

  const risks = new Map();
  const documents = new Map();
  const milestones = new Map();
  const tasks = new Map();
  data.nodes.forEach((node) => {
    node.related.risks.items.forEach((item) => risks.set(item.id, item));
    node.related.documents.items.forEach((item) => documents.set(item.id, item));
    node.related.schedule.milestones.forEach((item) => milestones.set(item.id, item));
    node.related.schedule.tasks.forEach((item) => tasks.set(item.id, item));
  });

  const milestoneItems = [...milestones.values()].sort((left, right) => String(left.date).localeCompare(String(right.date)));
  const taskItems = [...tasks.values()].sort((left, right) => String(left.startDate).localeCompare(String(right.startDate)));
  const criticalCount = taskItems.filter((item) => item.criticalFlag).length;
  root.related.schedule = {
    ...root.related.schedule,
    taskCount: taskItems.length,
    criticalCount,
    milestoneCount: milestoneItems.length,
    tasks: taskItems,
    milestones: milestoneItems,
  };
  root.metrics.taskCount = taskItems.length;
  root.metrics.criticalTaskCount = criticalCount;

  const riskItems = [...risks.values()].sort(
    (left, right) => right.riskScore - left.riskScore || String(left.id).localeCompare(String(right.id)),
  );
  const activeCount = riskItems.filter((item) => !/closed|retired/i.test(item.status)).length;
  root.related.risks = {
    totalCount: riskItems.length,
    activeCount,
    highestScore: riskItems[0]?.riskScore || 0,
    owners: countByLabel(riskItems, 'owner'),
    byStatus: countByLabel(riskItems, 'status'),
    items: riskItems,
  };

  const documentItems = [...documents.values()].sort((left, right) => String(left.id).localeCompare(String(right.id)));
  root.related.documents = {
    count: documentItems.length,
    byType: countByLabel(documentItems, 'type'),
    byStatus: countByLabel(documentItems, 'status'),
    items: documentItems,
  };

  root.metrics.riskCount = riskItems.length;
  root.metrics.activeRiskCount = activeCount;
  root.metrics.documentCount = documentItems.length;
}

// The suite crosswalk is the shared source for which risks belong to a WBS
// branch: risks homed in the branch plus risks tied to it as an affected
// element. The Risk Explorer and the Overview scope by it, so the branch
// counts and lists here follow it too. Without this, 1.3 showed 5 risks here
// and 8 after the handoff to the Risk Explorer.
function alignRisksToCrosswalk(data) {
  const crosswalkNodes = state.crosswalk?.wbs?.byId;
  if (!crosswalkNodes) return;

  const riskById = new Map();
  data.nodes.forEach((node) => {
    node.related.risks.items.forEach((item) => riskById.set(item.id, item));
  });

  data.nodes.forEach((node) => {
    const ids = crosswalkNodes[node.id]?.risks?.ids;
    if (!Array.isArray(ids)) return;
    const current = node.related.risks.items.map((item) => item.id);
    if (ids.length === current.length && ids.every((id) => current.includes(id))) return;

    const items = ids
      .map((id) => riskById.get(id))
      .filter(Boolean)
      .sort((left, right) => right.riskScore - left.riskScore || String(left.id).localeCompare(String(right.id)));
    const activeCount = items.filter((item) => !/closed|retired/i.test(item.status)).length;
    node.related.risks = {
      totalCount: items.length,
      activeCount,
      highestScore: items[0]?.riskScore || 0,
      owners: countByLabel(items, 'owner'),
      byStatus: countByLabel(items, 'status'),
      items,
    };
    node.metrics.riskCount = items.length;
    node.metrics.activeRiskCount = activeCount;
  });
}

function buildClientIndex(data) {
  state.nodesById = new Map(data.nodes.map((node) => [node.id, node]));
  alignRisksToCrosswalk(data);
  rollUpRootLinks(data);
}

function getRootNode() {
  return state.nodesById.get(state.data?.rootId || '');
}

function getNodeContext(nodeId = state.selectedId) {
  return state.crosswalk?.wbs?.byId?.[nodeId] || null;
}

function getResolvedSharedContext(node) {
  const sharedContext = state.sharedContext || {};
  if (!node || !Object.keys(sharedContext).length) return null;
  if (!sharedContext.from || sharedContext.from === 'wbs') return null;
  return sharedContext;
}

function resolveSelectedIdFromContext(sharedContext) {
  const preferredWbsId = sharedContext.wbs;
  if (preferredWbsId && state.nodesById.has(preferredWbsId)) {
    return preferredWbsId;
  }

  const phaseContext = sharedContext.phase
    ? state.crosswalk?.schedule?.byPhaseId?.[sharedContext.phase]
    : null;
  const milestoneContext = sharedContext.milestone
    ? state.crosswalk?.schedule?.byMilestoneId?.[sharedContext.milestone]
    : null;
  const riskContext = sharedContext.risk
    ? state.crosswalk?.risk?.byId?.[sharedContext.risk]
    : null;
  const moduleContext = sharedContext.module
    ? state.crosswalk?.simulation?.byModuleKey?.[sharedContext.module]
    : null;

  const candidates = [
    phaseContext?.primaryWbsId,
    milestoneContext?.primaryWbsId,
    riskContext?.primaryWbsId,
    moduleContext?.primaryWbsId,
  ].filter(Boolean);

  return candidates.find((nodeId) => state.nodesById.has(nodeId)) || '';
}

// Top suite nav carries the origin and the current selection as scope. A
// non-root selection travels as `wbs`; the root carries no scope.
function buildTopNavContext() {
  return {
    from: 'wbs',
    wbs: getScope()?.id || '',
  };
}

function syncSuiteNavigation() {
  applySuiteNav(buildTopNavContext(), { currentRoute: 'wbs' });
}

// The current selection IS the suite scope: what the user is viewing is what
// travels across apps. Any non-root selection scopes the suite to that exact
// node; the root (or no selection) is the unscoped program view.
function getScope() {
  const rootId = state.data?.rootId || '';
  if (!state.selectedId || state.selectedId === rootId) return null;
  return resolveScope(state.crosswalk, state.selectedId);
}

function syncUrlState() {
  const rootId = state.data?.rootId || '';
  const scopedWbs = state.selectedId && state.selectedId !== rootId ? state.selectedId : '';

  mergeQueryState(
    {
      ...getSharedContextEntries(state.sharedContext),
      wbs: scopedWbs,
      detail: state.activeDetail || '',
      mode: state.viewMode === 'structure' ? 'structure' : '',
    },
    { hash: '' },
  );
}

function buildContextChips(sharedContext, nodeContext) {
  const chips = [];
  if (sharedContext.from && SOURCE_LABELS[sharedContext.from]) {
    chips.push(`<span class="suite-context-chip"><strong>From</strong>${escapeHtml(SOURCE_LABELS[sharedContext.from])}</span>`);
  }
  if (sharedContext.module) {
    chips.push(`<span class="suite-context-chip"><strong>Module</strong>${escapeHtml(sharedContext.module)}</span>`);
  }
  if (sharedContext.milestone) {
    chips.push(`<span class="suite-context-chip"><strong>Milestone</strong>${escapeHtml(sharedContext.milestone)}</span>`);
  }
  if (sharedContext.risk) {
    chips.push(`<span class="suite-context-chip"><strong>Risk</strong>${escapeHtml(sharedContext.risk)}</span>`);
  }
  if (sharedContext.doc) {
    chips.push(`<span class="suite-context-chip"><strong>Document</strong>${escapeHtml(sharedContext.doc)}</span>`);
  }
  if (nodeContext?.schedule.primaryMilestoneId && !sharedContext.milestone) {
    chips.push(`<span class="suite-context-chip"><strong>Primary schedule anchor</strong>${escapeHtml(nodeContext.schedule.primaryMilestoneId)}</span>`);
  }
  return chips.join('');
}

// The handoff row under the branch title. Always visible, same component as
// every other app.
function renderOpenIn(node) {
  const nodeContext = getNodeContext(node.id);
  if (!nodeContext) return '';
  const riskCount = node.related.risks.totalCount;

  return buildOpenInHtml([
    {
      label: 'Cost',
      href: buildSuiteHref('cost', { from: 'wbs', wbs: node.id, anchor: nodeContext.cost.anchorId, view: 'module' }),
    },
    {
      label: 'Schedule',
      href: buildSuiteHref('schedule', {
        from: 'wbs',
        wbs: node.id,
        milestone: nodeContext.schedule.primaryMilestoneId,
        phase: nodeContext.schedule.phaseId,
      }),
    },
    {
      label: riskCount ? `Risk (${riskCount})` : 'Risk',
      href: buildSuiteHref('risk', { from: 'wbs', wbs: node.id, risk: nodeContext.risks.primaryRiskId }),
    },
    {
      label: 'Documents',
      href: buildSuiteHref('documents', { from: 'wbs', wbs: node.id, doc: nodeContext.documents.sourceDocIds?.[0] || '' }),
    },
    { label: 'Overview', href: buildSuiteHref('overview', { from: 'wbs', wbs: node.id }) },
  ]);
}

function buildContextBanner(node) {
  const sharedContext = getResolvedSharedContext(node);
  const nodeContext = getNodeContext(node?.id);
  if (!sharedContext || !nodeContext) return '';

  const sourceLabel = SOURCE_LABELS[sharedContext.from] || 'another suite view';
  const title = `From ${sourceLabel}: WBS ${node.id}`;

  let body = `The best-matching branch for what you were viewing.`;
  if (sharedContext.milestone && state.crosswalk?.schedule?.byMilestoneId?.[sharedContext.milestone]?.reason) {
    body = state.crosswalk.schedule.byMilestoneId[sharedContext.milestone].reason;
  } else if (sharedContext.risk && state.crosswalk?.risk?.byId?.[sharedContext.risk]?.reason) {
    body = state.crosswalk.risk.byId[sharedContext.risk].reason;
  } else if (sharedContext.module && state.crosswalk?.simulation?.byModuleKey?.[sharedContext.module]?.note) {
    body = state.crosswalk.simulation.byModuleKey[sharedContext.module].note;
  }

  return `
    <section class="suite-context-banner">
      <h3 class="suite-context-banner__title">${escapeHtml(title)}</h3>
      <p class="suite-context-banner__body">${escapeHtml(body)}</p>
      <div class="suite-context-banner__chips">
        ${buildContextChips(sharedContext, nodeContext)}
      </div>
      <div class="suite-context-actions">
        <button class="suite-context-action" type="button" data-action="reset-view">Reset view</button>
      </div>
    </section>
  `;
}

function getDefaultExpandedIds() {
  const rootNode = getRootNode();
  return new Set(rootNode ? [rootNode.id] : []);
}

function ensureAncestorsExpanded(nodeId) {
  const node = state.nodesById.get(nodeId);
  if (!node) return;
  node.ancestorIds.forEach((ancestorId) => state.expandedIds.add(ancestorId));
}

function buildShortExplanation(node) {
  return truncateText(node.description || node.plainEnglish, 185);
}

function renderDraftSummary(node) {
  const draft = state.showDraftSummaries && state.draftSummaries?.[node.id];
  if (draft?.status !== DRAFT_STATUS) return '';
  return `
    <div class="draft-summary">
      <span class="draft-summary__badge">Draft — pending Greg's review</span>
      <p><strong>What it is:</strong> ${escapeHtml(draft.whatItIs)}</p>
      <p><strong>What fails without it:</strong> ${escapeHtml(draft.whatFailsWithoutIt)}</p>
    </div>`;
}

async function toggleDraftSummaries() {
  state.showDraftSummaries = !state.showDraftSummaries;
  draftSummaryToggle.setAttribute('aria-pressed', String(state.showDraftSummaries));
  draftSummaryStatus.textContent = '';
  if (state.showDraftSummaries && !state.draftSummaries) {
    draftSummaryStatus.textContent = 'Loading draft summaries…';
    try {
      state.draftRequest ??= fetch(DRAFT_DATA_URL).then(async (response) => {
        if (!response.ok) throw new Error('Draft summaries unavailable');
        const data = await response.json();
        if (data.status !== DRAFT_STATUS || !data.elements) throw new Error('Draft summaries unavailable');
        return data.elements;
      }).finally(() => { state.draftRequest = null; });
      state.draftSummaries = await state.draftRequest;
      if (state.showDraftSummaries) draftSummaryStatus.textContent = '';
    } catch {
      if (state.showDraftSummaries) draftSummaryStatus.textContent = 'Draft summaries are unavailable. Toggle off and back on to retry.';
    }
  }
  renderOverview();
  if (state.viewMode === 'structure') renderStructureSelectedSummary(state.nodesById.get(state.selectedId));
}

function buildWhyItMatters(node) {
  if (node.id === state.data.rootId) {
    return 'Every branch of the program rolls up here.';
  }

  const reasons = [];
  if (node.metrics.descendantCount > 0) {
    reasons.push(`${pluralize(node.metrics.descendantCount, 'lower-level part')} roll up into this branch`);
  }
  if (node.related.schedule.milestones.length > 0) {
    reasons.push(`${pluralize(node.related.schedule.milestones.length, 'milestone')} depend on it`);
  } else if (node.metrics.taskCount > 0) {
    reasons.push(`${pluralize(node.metrics.taskCount, 'scheduled activity', 'scheduled activities')} connect to it`);
  }
  if (node.metrics.activeRiskCount > 0) {
    reasons.push(`${pluralize(node.metrics.activeRiskCount, 'active risk')} are tracked here`);
  }
  if (node.metrics.documentCount > 0) {
    reasons.push(`${pluralize(node.metrics.documentCount, 'supporting document')} help define it`);
  }
  if (!reasons.length) {
    return 'A distinct piece of work inside the program.';
  }
  return `${joinPhrases(reasons.slice(0, 2))}.`;
}

function buildTreeHint(node) {
  if (node.childIds.length > 0) return pluralize(node.childIds.length, 'branch', 'branches');
  if (node.metrics.activeRiskCount > 0) return pluralize(node.metrics.activeRiskCount, 'risk');
  if (node.metrics.documentCount > 0) return pluralize(node.metrics.documentCount, 'file');
  return '';
}

function buildLensCards(node) {
  const isRoot = node.id === state.data.rootId;
  const cost = node.related.cost;
  const schedule = node.related.schedule;
  const risks = node.related.risks;
  const documents = node.related.documents;
  const activeRiskCount = node.metrics.activeRiskCount || node.metrics.riskCount;

  const costMeta = [];
  if (cost.estimates.length) costMeta.push(pluralize(cost.estimates.length, 'line item'));
  if (cost.totalBaseCost && cost.totalHighCost > cost.totalLowCost) {
    costMeta.push(`range ${formatCompactMillions(cost.totalLowCost)} to ${formatCompactMillions(cost.totalHighCost)}`);
  }
  // The element rollup excludes the program reserve, which the Cost Explorer adds.
  if (isRoot && cost.totalBaseCost) costMeta.push('before program reserve');

  const scheduleValue = schedule.milestones.length
    ? pluralize(schedule.milestones.length, 'milestone')
    : node.metrics.taskCount
      ? pluralize(node.metrics.taskCount, 'scheduled activity', 'scheduled activities')
      : 'No scheduled activity';
  const scheduleMeta = [];
  if (node.metrics.taskCount) {
    scheduleMeta.push(formatDateRange(schedule.startDate, schedule.endDate));
    if (schedule.milestones.length) scheduleMeta.push(pluralize(node.metrics.taskCount, 'task'));
    if (schedule.criticalCount) scheduleMeta.push(`${formatNumber(schedule.criticalCount)} critical`);
  }

  const riskMeta = [];
  if (risks.totalCount) {
    riskMeta.push(`top score ${formatNumber(risks.highestScore)}`);
    if (risks.items[0]?.title) riskMeta.push(risks.items[0].title);
  }

  const documentMeta = [];
  if (documents.byType[0]?.label) documentMeta.push(`mostly ${documents.byType[0].label}`);
  if (node.metrics.glossaryCount) documentMeta.push(pluralize(node.metrics.glossaryCount, 'glossary term'));

  return [
    {
      key: 'cost',
      label: 'Cost',
      value: cost.totalBaseCost
        ? formatCompactMillions(cost.totalBaseCost)
        : cost.estimates.length
          ? pluralize(cost.estimates.length, 'related item')
          : 'No linked items',
      meta: costMeta.join(' · '),
    },
    {
      key: 'schedule',
      label: 'Schedule',
      value: scheduleValue,
      meta: scheduleMeta.join(' · '),
    },
    {
      key: 'risks',
      label: 'Risks',
      value: activeRiskCount ? pluralize(activeRiskCount, 'notable risk') : 'No notable risks',
      meta: riskMeta.join(' · '),
    },
    {
      key: 'documents',
      label: 'Documents',
      value: node.metrics.documentCount ? pluralize(node.metrics.documentCount, 'supporting file') : 'No supporting files',
      meta: documentMeta.join(' · '),
    },
  ];
}

function truncateLabel(text, maxLength) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, maxLength - 1).trim()}...`;
}

function getSelectedPathIds(node) {
  if (!node) return new Set();
  return new Set([node.id, ...node.ancestorIds]);
}

function setViewMode(mode) {
  state.viewMode = mode;
  render();

  if (mode === 'structure') {
    requestAnimationFrame(() => {
      scrollStructureToSelection();
    });
  }
}

function resetView() {
  const rootNode = getRootNode();
  state.sharedContext = {};
  state.searchQuery = '';
  state.searchMatches = new Set();
  state.visibleIds = null;
  state.autoExpandedIds = new Set();
  state.activeDetail = null;
  state.viewMode = 'explorer';
  state.expandedPreviewByDetail = {
    cost: false,
    schedule: false,
    risks: false,
    documents: false,
  };
  state.expandedIds = getDefaultExpandedIds();
  state.selectedId = rootNode?.id || state.data?.rootId || '';
  if (searchInput) searchInput.value = '';
  updateSearchState();
  ensureAncestorsExpanded(state.selectedId);
  render();
}

function updateSearchState() {
  const query = state.searchQuery.trim().toLowerCase();
  state.searchMatches = new Set();
  state.visibleIds = null;
  state.autoExpandedIds = new Set();
  if (!query) return;

  const tokens = query.split(/\s+/).filter(Boolean);
  state.data.nodes.forEach((node) => {
    const matched = tokens.every((token) => node.searchText.includes(token));
    if (!matched) return;
    state.searchMatches.add(node.id);
    state.autoExpandedIds.add(node.id);
    node.ancestorIds.forEach((ancestorId) => state.autoExpandedIds.add(ancestorId));
  });

  const visibleIds = new Set(state.searchMatches);
  state.searchMatches.forEach((id) => {
    const node = state.nodesById.get(id);
    node?.ancestorIds.forEach((ancestorId) => visibleIds.add(ancestorId));
  });
  state.visibleIds = visibleIds;

  if (state.searchMatches.size > 0 && !state.searchMatches.has(state.selectedId)) {
    const firstMatch = Array.from(state.searchMatches).sort(compareWbsId)[0];
    state.selectedId = firstMatch;
    ensureAncestorsExpanded(firstMatch);
  }
}

function showTopLevels() {
  const rootNode = getRootNode();
  state.expandedIds = getDefaultExpandedIds();
  if (rootNode) rootNode.childIds.forEach((childId) => state.expandedIds.add(childId));
  render();
}

function collapseToMajorParts() {
  state.expandedIds = getDefaultExpandedIds();
  render();
}

function isExpanded(nodeId) {
  return state.expandedIds.has(nodeId) || state.autoExpandedIds.has(nodeId);
}

function toggleNode(nodeId) {
  if (state.expandedIds.has(nodeId)) state.expandedIds.delete(nodeId);
  else state.expandedIds.add(nodeId);
  renderTree();
}

function selectNode(nodeId) {
  state.selectedId = nodeId;
  ensureAncestorsExpanded(nodeId);
  render();
  if (state.viewMode === 'structure') {
    requestAnimationFrame(() => {
      scrollStructureToSelection();
    });
  }
}

function openDetail(detailKey) {
  const nextDetail = state.activeDetail === detailKey ? null : detailKey;
  if (nextDetail && state.activeDetail !== detailKey) {
    state.expandedPreviewByDetail[detailKey] = false;
  }
  state.activeDetail = nextDetail;
  render();
}

function closeDetail() {
  state.activeDetail = null;
  render();
}

function togglePreviewMore(detailKey) {
  state.expandedPreviewByDetail[detailKey] = !state.expandedPreviewByDetail[detailKey];
  render();
}

function buildStructureLayout(rootNode, viewportWidth) {
  if (!rootNode) return null;

  const layoutNodes = [];
  const layoutById = new Map();
  const leftPadding = 76;
  const rightPadding = 58;
  const topPadding = 86;
  const bottomPadding = 56;
  const leafGap = 40;
  const groupGap = 28;
  const width = Math.max(viewportWidth || 1180, 1180);
  const maxDepth = Math.max(...state.data.nodes.map((node) => node.level - 1), 0);
  let cursorY = topPadding;

  const nodeDimensions = (level) => {
    if (level === 1) return { width: 292, height: 62, radius: 20 };
    if (level === 2) return { width: 236, height: 46, radius: 18 };
    return { width: 190, height: 34, radius: 16 };
  };

  const columnGap = maxDepth > 0
    ? Math.max(292, (width - leftPadding - rightPadding - nodeDimensions(1).width) / maxDepth)
    : width - leftPadding - rightPadding - nodeDimensions(1).width;

  function getNodeX(level) {
    const depth = level - 1;
    const rightEdge = width - rightPadding - depth * columnGap;
    return rightEdge - nodeDimensions(level).width;
  }

  function assignSubtree(node, isLastLevelTwoBranch = false) {
    const dimensions = nodeDimensions(node.level);
    let centerY = cursorY;

    if (node.childIds.length > 0) {
      const childCenters = node.childIds.map((childId, index) =>
        assignSubtree(state.nodesById.get(childId), index === node.childIds.length - 1),
      );
      centerY = (childCenters[0] + childCenters.at(-1)) / 2;
      if (node.level === 2 && !isLastLevelTwoBranch) {
        cursorY += groupGap;
      }
    } else {
      centerY = cursorY;
      cursorY += leafGap;
    }

    const layoutNode = {
      id: node.id,
      parentId: node.parentId,
      level: node.level,
      name: node.name,
      x: getNodeX(node.level),
      y: centerY,
      width: dimensions.width,
      height: dimensions.height,
      radius: dimensions.radius,
    };

    layoutNodes.push(layoutNode);
    layoutById.set(node.id, layoutNode);
    return centerY;
  }

  const childCenters = rootNode.childIds.map((childId, index) =>
    assignSubtree(state.nodesById.get(childId), index === rootNode.childIds.length - 1),
  );
  const rootDimensions = nodeDimensions(rootNode.level);
  const rootY = childCenters.length
    ? (childCenters[0] + childCenters.at(-1)) / 2
    : topPadding;

  const rootLayoutNode = {
    id: rootNode.id,
    parentId: rootNode.parentId,
    level: rootNode.level,
    name: rootNode.name,
    x: getNodeX(rootNode.level),
    y: rootY,
    width: rootDimensions.width,
    height: rootDimensions.height,
    radius: rootDimensions.radius,
  };

  layoutNodes.push(rootLayoutNode);
  layoutById.set(rootNode.id, rootLayoutNode);

  const height = Math.max(cursorY + bottomPadding, 680);
  return { width, height, nodes: layoutNodes, byId: layoutById, columnGap };
}

function renderStructureSummary() {
  const countsByLevel = new Map();
  state.data.nodes.forEach((node) => {
    countsByLevel.set(node.level, (countsByLevel.get(node.level) || 0) + 1);
  });

  const cards = [
    {
      label: 'Detailed work',
      value: pluralize(countsByLevel.get(3) || 0, 'element'),
    },
    {
      label: 'Major parts',
      value: pluralize(countsByLevel.get(2) || 0, 'element'),
    },
    {
      label: 'Program roll-up',
      value: pluralize(countsByLevel.get(1) || 0, 'program node'),
    },
  ];

  structureLevelSummary.innerHTML = cards
    .map(
      (card) => `
        <article class="structure-level-card">
          <p class="structure-level-card__label">${escapeHtml(card.label)}</p>
          <p class="structure-level-card__value">${escapeHtml(card.value)}</p>
        </article>
      `,
    )
    .join('');
}

function renderStructureSelectedSummary(node) {
  if (!node) {
    structureSelectedSummary.innerHTML = '';
    return;
  }

  const summaryItems = [
    {
      label: 'Roll-up size',
      value: node.metrics.descendantCount
        ? pluralize(node.metrics.descendantCount, 'lower-level part')
        : node.childIds.length
          ? pluralize(node.childIds.length, 'direct branch', 'direct branches')
          : 'Leaf branch',
    },
    {
      label: 'Schedule signal',
      value: node.related.schedule.milestones.length
        ? pluralize(node.related.schedule.milestones.length, 'milestone')
        : node.metrics.taskCount
          ? pluralize(node.metrics.taskCount, 'activity', 'activities')
          : 'No linked schedule',
    },
    {
      label: 'Support linked',
      value: node.metrics.documentCount
        ? pluralize(node.metrics.documentCount, 'document')
        : node.metrics.activeRiskCount
          ? pluralize(node.metrics.activeRiskCount, 'active risk')
          : 'No linked support',
    },
  ];

  structureSelectedSummary.innerHTML = `
    <div class="structure-selected__main">
      <p class="structure-selected__eyebrow">Selected branch</p>
      <h3 class="structure-selected__title">
        <span class="structure-selected__code">${escapeHtml(node.id)}</span>
        ${escapeHtml(node.name)}
      </h3>
      <p class="structure-selected__text">${escapeHtml(buildShortExplanation(node))}</p>
      <p class="structure-selected__why">${escapeHtml(truncateText(buildWhyItMatters(node), 150))}</p>
      ${renderDraftSummary(node)}
    </div>

    <div class="structure-selected__meta">
      ${summaryItems
        .map(
          (item) => `
            <article class="structure-selected__metric">
              <p class="structure-selected__metric-label">${escapeHtml(item.label)}</p>
              <p class="structure-selected__metric-value">${escapeHtml(item.value)}</p>
            </article>
          `,
        )
        .join('')}
    </div>

    <div class="structure-selected__actions">
      <button class="structure-selected__button" type="button" data-action="switch-explorer">
        Open full overview in Explorer View
      </button>
    </div>
  `;
}

function renderStructureView() {
  const rootNode = getRootNode();
  if (!rootNode) {
    structureSvg.innerHTML = '';
    structureSelectedSummary.innerHTML = '';
    return;
  }

  const queryActive = Boolean(state.searchQuery.trim());
  const hasMatches = state.searchMatches.size > 0;
  treeStatus.textContent = queryActive
    ? hasMatches
      ? `${pluralize(state.searchMatches.size, 'matching branch', 'matching branches')} highlighted in Structure View while the full hierarchy remains visible.`
      : 'No matches. Full hierarchy still shown.'
    : '';

  renderStructureSummary();
  const viewportWidth = Math.max(structureViewport.clientWidth - 36, 920);
  const layout = buildStructureLayout(rootNode, viewportWidth);
  state.structureLayout = layout;

  const selectedNode = state.nodesById.get(state.selectedId);
  renderStructureSelectedSummary(selectedNode);
  const selectedPathIds = getSelectedPathIds(selectedNode);

  const columnLabels = [
    { label: 'Detailed Work', x: 88 },
    { label: 'Major Elements', x: layout.width / 2 - 96 },
    { label: 'Program Roll-Up', x: layout.width - 310 },
  ];

  const linksMarkup = layout.nodes
    .filter((node) => node.parentId && layout.byId.has(node.parentId))
    .map((node) => {
      const parent = layout.byId.get(node.parentId);
      const childRight = node.x + node.width;
      const parentLeft = parent.x;
      const curve = Math.max((parentLeft - childRight) * 0.42, 46);
      const path = `M ${childRight} ${node.y} C ${childRight + curve} ${node.y}, ${parentLeft - curve} ${parent.y}, ${parentLeft} ${parent.y}`;
      const selectedPath = selectedPathIds.has(node.id) && selectedPathIds.has(parent.id);
      return `<path class="structure-link ${selectedPath ? 'structure-link--selected-path' : ''}" d="${path}" />`;
    })
    .join('');

  const nodesMarkup = layout.nodes
    .sort((left, right) => left.level - right.level || left.y - right.y)
    .map((layoutNode) => {
      const node = state.nodesById.get(layoutNode.id);
      const isSelected = node.id === state.selectedId;
      const isMatch = state.searchMatches.has(node.id);
      const isDimmed = queryActive && hasMatches && !isMatch && !node.ancestorIds.some((id) => state.searchMatches.has(id));
      const label = truncateLabel(node.name, layoutNode.level === 3 ? 24 : layoutNode.level === 2 ? 28 : 32);
      const cardClasses = [
        'structure-node',
        `structure-node--level-${layoutNode.level}`,
        isSelected ? 'structure-node--selected' : '',
        isMatch ? 'structure-node--match' : '',
        isDimmed ? 'structure-node--dim' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const labelX = layoutNode.x + 12;
      const labelY = layoutNode.y - (layoutNode.level === 3 ? 1 : 4);

      return `
        <g class="${cardClasses}" data-structure-node="true" data-id="${escapeHtml(node.id)}" tabindex="0" role="button" aria-label="${escapeHtml(`${node.id} ${node.name}`)}">
          <rect class="structure-node__card" x="${layoutNode.x}" y="${layoutNode.y - layoutNode.height / 2}" width="${layoutNode.width}" height="${layoutNode.height}" rx="${layoutNode.radius}" ry="${layoutNode.radius}" />
          <text class="structure-node__code" x="${labelX}" y="${labelY}">${escapeHtml(node.id)}</text>
          <text class="structure-node__label" x="${labelX}" y="${labelY + (layoutNode.level === 3 ? 13 : 16)}">${escapeHtml(label)}</text>
        </g>
      `;
    })
    .join('');

  const labelsMarkup = columnLabels
    .map(
      (item) => `<text class="structure-column-label" x="${item.x}" y="38">${escapeHtml(item.label)}</text>`,
    )
    .join('');

  structureSvg.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);
  structureSvg.setAttribute('width', `${layout.width}`);
  structureSvg.setAttribute('height', `${layout.height}`);
  structureSvg.innerHTML = `${labelsMarkup}${linksMarkup}${nodesMarkup}`;
}

function scrollStructureToSelection() {
  if (!state.structureLayout || state.viewMode !== 'structure') return;
  const layoutNode = state.structureLayout.byId.get(state.selectedId);
  if (!layoutNode) return;

  const targetTop = Math.max(layoutNode.y - structureViewport.clientHeight / 2, 0);
  structureViewport.scrollTo({ top: targetTop, behavior: 'smooth' });
}

function renderTree() {
  const rootNode = getRootNode();
  if (!rootNode) {
    treeElement.innerHTML = '<div class="empty-state"><h2>No hierarchy found</h2><p>The JSON payload did not include a usable WBS tree.</p></div>';
    return;
  }

  const queryActive = Boolean(state.searchQuery.trim());
  if (queryActive && state.searchMatches.size === 0) {
    treeStatus.textContent = 'No matches. Clear search to reset.';
    treeElement.innerHTML = '<div class="tree-search-empty">No matching branches were found. Search supports WBS names, descriptions, risks, schedule terms, and linked documents.</div>';
    return;
  }

  treeStatus.textContent = queryActive
    ? `${pluralize(state.searchMatches.size, 'matching branch', 'matching branches')} shown with its context.`
    : '';

  treeElement.innerHTML = renderTreeBranch(rootNode);
}

function renderTreeBranch(node) {
  if (!node) return '';
  if (state.visibleIds && !state.visibleIds.has(node.id)) return '';
  const hasChildren = node.childIds.length > 0;
  const expanded = hasChildren && isExpanded(node.id);
  const selected = node.id === state.selectedId;
  const hint = buildTreeHint(node);
  const childrenMarkup = hasChildren && expanded
    ? node.childIds
        .map((childId) => renderTreeBranch(state.nodesById.get(childId)))
        .filter(Boolean)
        .join('')
    : '';

  return `
    <div class="tree-node">
      <div class="tree-row">
        <button class="tree-toggle" type="button" data-action="toggle" data-id="${escapeHtml(node.id)}" ${hasChildren ? '' : 'disabled'} aria-label="${expanded ? 'Collapse' : 'Expand'} ${escapeHtml(node.name)}" aria-expanded="${expanded ? 'true' : 'false'}">
          ${hasChildren ? (expanded ? '-' : '+') : '.'}
        </button>
        <button class="tree-select ${selected ? 'tree-select--selected' : ''}" type="button" data-action="select" data-id="${escapeHtml(node.id)}">
          <span class="tree-select__head">
            <span class="tree-select__code">${escapeHtml(node.id)}</span>
            ${hint ? `<span class="tree-select__hint">${escapeHtml(hint)}</span>` : ''}
          </span>
          <span class="tree-select__label">${highlightText(node.name, state.searchQuery)}</span>
        </button>
      </div>
      ${childrenMarkup ? `<div class="tree-branch">${childrenMarkup}</div>` : ''}
    </div>
  `;
}

function renderListGrid(items, renderItem) {
  if (!items.length) return '<p class="muted">Nothing is linked in this view for the selected branch.</p>';
  return `<div class="list-grid">${items.map(renderItem).join('')}</div>`;
}

// One stat line atop each lens list, replacing the takeaway card grid.
function buildLensStatLine(node, detailKey) {
  if (detailKey === 'cost') {
    if (!node.related.cost.totalBaseCost && !node.related.cost.estimates.length) return 'No linked cost.';
    const parts = [];
    if (node.related.cost.totalBaseCost) parts.push(`${formatMillions(node.related.cost.totalBaseCost)} base estimate`);
    if (node.related.cost.estimates.length) parts.push(pluralize(node.related.cost.estimates.length, 'linked item'));
    if (node.related.cost.byType[0]?.label) parts.push(`led by ${node.related.cost.byType[0].label.toLowerCase()}`);
    return parts.join(' · ');
  }

  if (detailKey === 'schedule') {
    if (!node.metrics.taskCount) return 'No linked schedule.';
    return [
      formatDateRange(node.related.schedule.startDate, node.related.schedule.endDate),
      pluralize(node.metrics.taskCount, 'task'),
      pluralize(node.related.schedule.milestones.length, 'milestone'),
      pluralize(node.related.schedule.criticalCount, 'critical task'),
    ].join(' · ');
  }

  if (detailKey === 'risks') {
    if (!node.related.risks.totalCount) return 'No linked risks.';
    return [
      `${node.related.risks.activeCount} active of ${pluralize(node.related.risks.totalCount, 'linked risk')}`,
      `highest score ${formatNumber(node.related.risks.highestScore)}`,
    ].join(' · ');
  }

  if (!node.metrics.documentCount && !node.metrics.glossaryCount) return 'No linked documents.';
  return [
    pluralize(node.metrics.documentCount, 'tracked document'),
    node.related.documents.byType[0]?.label ? `mostly ${node.related.documents.byType[0].label}` : '',
    pluralize(node.metrics.glossaryCount, 'glossary term'),
  ]
    .filter(Boolean)
    .join(' · ');
}

function renderPreviewSection({ detailKey, title, items, renderItem, expandedLabel, collapsedLabel }) {
  const expanded = state.expandedPreviewByDetail[detailKey];
  const visibleItems = items.slice(0, expanded ? 5 : 2);
  const canToggle = items.length > 2;

  return `
    <section class="focus-block">
      <h3 class="focus-block__title">${escapeHtml(title)}</h3>
      ${renderListGrid(visibleItems, renderItem)}
      ${canToggle ? `
        <div class="preview-actions">
          <button class="preview-toggle" type="button" data-action="toggle-more" data-detail="${escapeHtml(detailKey)}">
            ${escapeHtml(expanded ? expandedLabel : collapsedLabel)}
          </button>
        </div>
      ` : ''}
    </section>
  `;
}

function renderOverview() {
  const node = state.nodesById.get(state.selectedId);
  if (!node) {
    overviewContent.innerHTML = '<section class="empty-state"><h2>No branch selected</h2><p>Pick a branch from the structure to begin.</p></section>';
    return;
  }

  const lensCards = buildLensCards(node);
  overviewContent.innerHTML = `
    <section class="overview-shell">
      ${buildContextBanner(node)}
      <section class="overview-hero">
        <p class="overview-hero__code">${escapeHtml(node.id)}</p>
        <h2 class="overview-hero__title">${escapeHtml(node.name)}</h2>
        <p class="overview-hero__summary">${escapeHtml(buildShortExplanation(node))}</p>
        ${renderDraftSummary(node)}
        ${renderOpenIn(node)}
        <p><a class="wbs-dictionary-link" href="${escapeHtml(buildSuiteHref('documents', {
          doc: 'doc-wbs-dictionary', q: node.id.split('.').length === 2 ? 'WBS ' + node.id : node.id, wbs: node.id, from: 'wbs',
        }))}">WBS dictionary passage</a></p>
        <details class="overview-why">
          <summary class="overview-why__summary">
            <span>Why it matters</span>
            <span class="overview-why__chevron" aria-hidden="true">▾</span>
          </summary>
          <p class="overview-why__text">${escapeHtml(buildWhyItMatters(node))}</p>
        </details>
      </section>
      <section class="lens-grid" aria-label="Focused detail options">
        ${lensCards
          .map(
            (card) => `
              <button class="lens-card ${state.activeDetail === card.key ? 'lens-card--active' : ''}" type="button" data-action="open-detail" data-detail="${escapeHtml(card.key)}" aria-expanded="${String(state.activeDetail === card.key)}">
                <span class="lens-card__label">${escapeHtml(card.label)}<span class="lens-card__chevron" aria-hidden="true">›</span></span>
                <span class="lens-card__value">${escapeHtml(card.value)}</span>
                ${card.meta ? `<span class="lens-card__meta">${escapeHtml(card.meta)}</span>` : ''}
              </button>
            `,
          )
          .join('')}
      </section>
      ${state.activeDetail ? renderLensDetail(node) : ''}
    </section>
  `;
}

function renderCostDetail(node) {
  return `
    ${renderPreviewSection({
      detailKey: 'cost',
      title: 'Linked cost items',
      items: node.related.cost.estimates.length
        ? node.related.cost.estimates
        : node.related.cost.contractHighlights,
      renderItem: (item) => {
        const isEstimate = Object.prototype.hasOwnProperty.call(item, 'elementName');
        return `
          <article class="list-card">
            <h4 class="list-card__title">${escapeHtml(isEstimate ? item.elementName : item.description)}</h4>
            <p class="list-card__meta">
              ${isEstimate
                ? `<strong>Type:</strong> ${escapeHtml(item.costType)} | <strong>Base:</strong> ${escapeHtml(formatMillions(item.baseCost))}`
                : `<strong>Option year:</strong> ${escapeHtml(item.optionYear)} | <strong>Total:</strong> ${escapeHtml(formatMillions(item.totalPrice / 1000000))}`}
            </p>
            <p class="list-card__body">${escapeHtml(truncateText(item.notes, 150))}</p>
          </article>
        `;
      },
      expandedLabel: 'Show fewer examples',
      collapsedLabel: 'Show more examples',
    })}
  `;
}

function renderScheduleDetail(node) {
  const { milestones, tasks } = node.related.schedule;
  const priorityTasks = tasks.filter((item) => item.criticalFlag || item.milestoneFlag);
  const schedulePreviewItems = [
    ...milestones.map((item) => ({ kind: 'milestone', item })),
    ...(priorityTasks.length ? priorityTasks : tasks).map((item) => ({ kind: 'task', item })),
  ];

  return `
    ${renderPreviewSection({
      detailKey: 'schedule',
      title: 'Linked milestones and tasks',
      items: schedulePreviewItems,
      renderItem: ({ kind, item }) => `
        <article class="list-card">
          <h4 class="list-card__title">${escapeHtml(item.name)}</h4>
          <p class="list-card__meta">
            ${kind === 'milestone'
              ? `<strong>Date:</strong> ${escapeHtml(formatDate(item.date))} | <strong>Phase:</strong> ${escapeHtml(item.programPhase)}`
              : `<strong>Dates:</strong> ${escapeHtml(formatDateRange(item.startDate, item.endDate))}`}
          </p>
          <p class="list-card__body">
            ${kind === 'milestone'
              ? escapeHtml(truncateText(item.notes, 145))
              : `${item.criticalFlag ? 'Critical path activity. ' : ''}${item.milestoneFlag ? 'Milestone-linked task. ' : ''}${escapeHtml(item.organization)}`}
          </p>
        </article>
      `,
      expandedLabel: 'Show fewer timing examples',
      collapsedLabel: 'Show more timing examples',
    })}
  `;
}

function renderRiskDetail(node) {
  return `
    ${renderPreviewSection({
      detailKey: 'risks',
      title: 'Linked risks',
      items: node.related.risks.items,
      renderItem: (item) => `
        <article class="list-card list-card--risk">
          <h4 class="list-card__title">${escapeHtml(item.title)}</h4>
          <p class="list-card__meta"><strong>Score:</strong> ${formatNumber(item.riskScore)} | <strong>Status:</strong> ${escapeHtml(item.status)}</p>
          <p class="list-card__body">${escapeHtml(truncateText(item.description, 155))}</p>
          <p class="list-card__body"><strong>Mitigation:</strong> ${escapeHtml(truncateText(item.mitigation, 135))}</p>
        </article>
      `,
      expandedLabel: 'Show fewer risk examples',
      collapsedLabel: 'Show more risk examples',
    })}
  `;
}

function renderDocumentDetail(node) {
  return `
    ${renderPreviewSection({
      detailKey: 'documents',
      title: 'Linked files and terms',
      items: node.related.documents.items.length
        ? node.related.documents.items
        : node.related.glossary.items,
      renderItem: (item) => {
        const isDocument = Object.prototype.hasOwnProperty.call(item, 'name');
        return `
          <article class="list-card">
            <h4 class="list-card__title">${escapeHtml(isDocument ? item.name : `${item.term}${item.acronym ? ` (${item.acronym})` : ''}`)}</h4>
            <p class="list-card__meta">
              ${isDocument
                ? `<strong>Type:</strong> ${escapeHtml(item.type)} | <strong>Status:</strong> ${escapeHtml(item.status)}`
                : '<strong>Glossary term</strong>'}
            </p>
            <p class="list-card__body">
              ${isDocument
                ? `${escapeHtml(item.owner)}${item.dueDate ? ` | Due ${escapeHtml(formatDate(item.dueDate))}` : ''}`
                : escapeHtml(truncateText(item.definition, 145))}
            </p>
          </article>
        `;
      },
      expandedLabel: 'Show fewer support examples',
      collapsedLabel: 'Show more support examples',
    })}
  `;
}

// Lens detail expands in place inside the overview, swapping with the
// connected-views block; there is no third column.
function renderLensDetail(node) {
  const detailRenderers = {
    cost: renderCostDetail,
    schedule: renderScheduleDetail,
    risks: renderRiskDetail,
    documents: renderDocumentDetail,
  };
  const detailKey = state.activeDetail;
  if (!detailKey || !detailRenderers[detailKey]) return '';

  return `
    <section class="focus-shell">
      <header class="focus-shell__header">
        <div class="focus-shell__header-row">
          <div>
            <h2 class="focus-shell__title">${escapeHtml(DETAIL_META[detailKey].label)}</h2>
            <p class="focus-shell__subtitle">${escapeHtml(node.id)} | ${escapeHtml(node.name)}</p>
          </div>
          <button class="focus-close" type="button" data-action="close-detail">Close</button>
        </div>
        <p class="focus-summary">${escapeHtml(buildLensStatLine(node, detailKey))}</p>
      </header>
      ${detailRenderers[detailKey](node)}
    </section>
  `;
}

function renderNavigationMode() {
  const explorerActive = state.viewMode === 'explorer';

  explorerViewBtn.classList.toggle('view-switch__button--active', explorerActive);
  explorerViewBtn.setAttribute('aria-selected', explorerActive ? 'true' : 'false');
  structureViewBtn.classList.toggle('view-switch__button--active', !explorerActive);
  structureViewBtn.setAttribute('aria-selected', explorerActive ? 'false' : 'true');

  treeElement.hidden = !explorerActive;
  structureView.hidden = false;
  navActions.hidden = !explorerActive;

  workspace.classList.toggle('workspace--structure-view', !explorerActive);

  if (explorerActive) {
    renderTree();
  } else {
    renderStructureView();
  }
}

function render() {
  renderOverview();
  renderNavigationMode();
  syncUrlState();
  syncSuiteNavigation();
}

async function loadData() {
  try {
    const [dataResponse, crosswalk] = await Promise.all([
      fetch(DATA_URL, { cache: 'no-store' }),
      loadSuiteCrosswalk(CROSSWALK_URL),
    ]);
    if (!dataResponse.ok) throw new Error(`HTTP ${dataResponse.status}`);

    const data = await dataResponse.json();
    state.data = data;
    state.crosswalk = crosswalk;
    buildClientIndex(data);
    appTitle.textContent = 'WBS Explorer';
    appSubtitle.textContent = 'How Gateway is organized, from detailed work up to the full program.';

    const urlParams = new URLSearchParams(window.location.search);
    state.sharedContext = readSharedContext();
    const requestedId =
      resolveSelectedIdFromContext(state.sharedContext) ||
      (state.nodesById.has(state.sharedContext.wbs) ? state.sharedContext.wbs : '') ||
      decodeURIComponent(window.location.hash.replace(/^#/, ''));
    state.selectedId = state.nodesById.has(requestedId) ? requestedId : data.rootId;
    state.activeDetail = DETAIL_META[urlParams.get('detail')] ? urlParams.get('detail') : null;
    state.viewMode = urlParams.get('mode') === 'structure' ? 'structure' : 'explorer';
    state.expandedIds = getDefaultExpandedIds();
    ensureAncestorsExpanded(state.selectedId);
    updateSearchState();
    render();
  } catch (error) {
    overviewContent.innerHTML = `
      <section class="error-state">
        <h2>Could not load data</h2>
        <p><strong>Error:</strong> ${escapeHtml(error.message)}</p>
      </section>
    `;
    treeStatus.textContent = 'Data unavailable.';
  }
}

searchInput.addEventListener('input', (event) => {
  state.searchQuery = event.target.value || '';
  updateSearchState();
  render();
  if (state.viewMode === 'structure') {
    requestAnimationFrame(() => {
      scrollStructureToSelection();
    });
  }
});

expandTopBtn.addEventListener('click', () => {
  if (state.data) showTopLevels();
});

collapseBtn.addEventListener('click', () => {
  if (state.data) collapseToMajorParts();
});

draftSummaryToggle.addEventListener('click', () => {
  if (state.data) toggleDraftSummaries();
});

explorerViewBtn.addEventListener('click', () => {
  if (state.data) setViewMode('explorer');
});

structureViewBtn.addEventListener('click', () => {
  if (state.data) setViewMode('structure');
});

[explorerViewBtn, structureViewBtn].forEach((btn, index, tabs) => {
  btn.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const nextIndex =
      event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    const nextTab = tabs[nextIndex];
    nextTab.focus();
    if (state.data) setViewMode(nextTab.dataset.viewMode);
  });
});

treeElement.addEventListener('click', (event) => {
  const control = event.target.closest('[data-action]');
  if (!control) return;
  const nodeId = control.dataset.id;
  if (!nodeId || !state.nodesById.has(nodeId)) return;
  if (control.dataset.action === 'toggle') toggleNode(nodeId);
  if (control.dataset.action === 'select') selectNode(nodeId);
});

overviewContent.addEventListener('click', (event) => {
  const resetControl = event.target.closest('[data-action="reset-view"]');
  if (resetControl) {
    resetView();
    return;
  }

  const toggleControl = event.target.closest('[data-action="toggle-more"]');
  if (toggleControl) {
    const toggleKey = toggleControl.dataset.detail;
    if (toggleKey && DETAIL_META[toggleKey]) togglePreviewMore(toggleKey);
    return;
  }

  const closeControl = event.target.closest('[data-action="close-detail"]');
  if (closeControl) {
    closeDetail();
    return;
  }

  const control = event.target.closest('[data-action="open-detail"]');
  if (!control) return;
  const detailKey = control.dataset.detail;
  if (detailKey && DETAIL_META[detailKey]) openDetail(detailKey);
});

structureView.addEventListener('click', (event) => {
  const control = event.target.closest('[data-action="switch-explorer"]');
  if (!control) return;
  state.activeDetail = null;
  setViewMode('explorer');
});

structureSvg.addEventListener('click', (event) => {
  const control = event.target.closest('[data-structure-node]');
  if (!control) return;
  const nodeId = control.dataset.id;
  if (nodeId && state.nodesById.has(nodeId)) selectNode(nodeId);
});

structureSvg.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const control = event.target.closest('[data-structure-node]');
  if (!control) return;
  event.preventDefault();
  const nodeId = control.dataset.id;
  if (nodeId && state.nodesById.has(nodeId)) selectNode(nodeId);
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.activeDetail) closeDetail();
});

window.addEventListener('resize', () => {
  if (state.data && state.viewMode === 'structure') {
    renderStructureView();
  }
});

loadData();
