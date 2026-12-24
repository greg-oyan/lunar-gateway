import { escapeHtml } from '../suite-assets/suite-kit.js';
import { importProgram, PROGRAM_SHEETS, SAMPLE_LABEL, saveProgram, validateProgram, watchProgram } from '../suite-assets/program-loader.js';

const preview = document.getElementById('programPreview');
const loaderTitle = document.getElementById('programLoaderTitle');
const status = document.getElementById('programStatus');
const errors = document.getElementById('programErrors');
const upload = document.getElementById('programUpload');
const sample = document.getElementById('programSample');
const files = document.getElementById('programFiles');
const labels = { structure: 'Structure', cost: 'Cost', schedule: 'Schedule', risks: 'Risks', documents: 'Documents' };
const columns = {
  id: 'ID', name: 'Name', parent_id: 'Parent ID', wbs_id: 'Structure ID', cost_usd: 'Cost (USD)',
  start_date: 'Starts', end_date: 'Ends', duration_days: 'Calendar days', likelihood: 'Likelihood',
  impact: 'Impact', mitigation: 'Mitigation', title: 'Title', reference: 'Reference',
};
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const pageSize = 25;
let activeProgram, sheet = 'structure', page = 0;

function displayErrors(messages) {
  status.textContent = '';
  errors.innerHTML = messages.length ? '<p><strong>Program not loaded. Fix these items and try again:</strong></p><ul>' +
    messages.map((message) => '<li>' + escapeHtml(message) + '</li>').join('') + '</ul>' : '';
}

function renderTable(focusPage) {
  const all = activeProgram.sheets[sheet];
  const headings = PROGRAM_SHEETS[sheet];
  const panel = document.getElementById('programSheet');
  panel.setAttribute('aria-labelledby', 'program-tab-' + sheet);
  panel.innerHTML = all.length ? [
    '<table><thead><tr>',
    headings.map((key) => '<th scope="col">' + columns[key] + '</th>').join(''),
    '</tr></thead><tbody>',
    all.slice(page * pageSize, (page + 1) * pageSize).map((row) => '<tr>' +
      headings.map((key) => '<td>' + (key === 'cost_usd' ? money.format(row[key]) : escapeHtml(row[key] || (row[key] === 0 ? '0' : '—'))) + '</td>').join('') + '</tr>').join(''),
    '</tbody></table>',
    all.length > pageSize ? '<div class="program-actions"><button type="button" data-program-page="-1"' + (page ? '' : ' disabled') +
      '>Previous rows</button><span role="status">Rows ' + (page * pageSize + 1) + '–' + Math.min((page + 1) * pageSize, all.length) + ' of ' + all.length +
      '</span><button type="button" data-program-page="1"' + ((page + 1) * pageSize < all.length ? '' : ' disabled') + '>Next rows</button></div>' : '',
  ].join('') : '<p>No ' + labels[sheet].toLowerCase() + ' rows in this program.</p>';
  if (focusPage) (panel.querySelector('[data-program-page="' + focusPage + '"]:not(:disabled)') || panel).focus();
}

function renderProgram(program) {
  activeProgram = program;
  for (const element of document.querySelectorAll('[data-gateway-overview]')) element.hidden = Boolean(program);
  document.getElementById('programOverviewTitle').hidden = !program;
  document.getElementById('programOverviewLead').hidden = !program;
  preview.hidden = !program;
  if (!program) {
    preview.replaceChildren();
    return;
  }
  sheet = 'structure';
  page = 0;
  const { structure, cost, schedule, risks, documents } = program.sheets;
  const starts = schedule.map((row) => row.start_date).sort();
  const ends = schedule.map((row) => row.end_date).sort();
  const totals = [
    ['Structure', structure.length + ' rows'],
    ['Estimated cost', money.format(cost.reduce((sum, row) => sum + row.cost_usd, 0))],
    ['Schedule', starts.length ? starts.length + ' tasks · ' + starts[0] + ' to ' + ends.at(-1) : 'No tasks'],
    ['Risks', risks.length + ' recorded'],
    ['Documents', documents.length + ' references'],
  ];
  preview.innerHTML = [
    '<h2 id="programPreviewTitle" tabindex="-1">' + escapeHtml(program.name) + '</h2>',
    '<p class="program-label">' + (program.kind === 'sample' ? SAMPLE_LABEL : 'Uploaded program — stored in this browser') + '</p>',
    '<dl class="program-totals">' + totals.map(([label, value]) => '<div><dt>' + label + '</dt><dd>' + escapeHtml(value) + '</dd></div>').join('') + '</dl>',
    '<div class="program-actions"><button type="button" data-program-export>Export program JSON</button>',
    '<button type="button" data-program-reset>Return to Lunar Gateway</button></div>',
    '<div class="program-actions program-tabs" role="tablist" aria-label="Program sheets">',
    ...Object.entries(labels).map(([key, label]) => '<button type="button" id="program-tab-' + key + '" data-program-sheet="' +
      key + '" role="tab" aria-controls="programSheet" aria-selected="' + (key === sheet) +
      '" tabindex="' + (key === sheet ? 0 : -1) + '">' + label + '</button>'),
    '</div><div id="programSheet" role="tabpanel" tabindex="0"></div>',
  ].join('');
  renderTable();
}

function selectSheet(next, focus) {
  sheet = next;
  page = 0;
  for (const button of preview.querySelectorAll('[data-program-sheet]')) {
    const selected = button.dataset.programSheet === next;
    button.setAttribute('aria-selected', selected);
    button.tabIndex = selected ? 0 : -1;
    if (selected && focus) button.focus();
  }
  renderTable();
}

function loadResult({ program, errors: messages }) {
  if (!program) { displayErrors(messages); return; }
  try {
    saveProgram(program);
    files.value = '';
    status.textContent = 'Program loaded and saved in this browser.';
    document.getElementById('programPreviewTitle')?.focus();
  } catch {
    displayErrors(['This browser could not save the program. Allow local storage or try a smaller program.']);
  }
}

async function withLoading(work) {
  if (upload.getAttribute('aria-busy') === 'true') return;
  displayErrors([]);
  status.textContent = 'Checking program data…';
  upload.setAttribute('aria-busy', 'true');
  try { loadResult(await work()); }
  catch { displayErrors(['Program data could not be opened. Try again or use the download templates.']); }
  finally { upload.removeAttribute('aria-busy'); }
}

upload.addEventListener('submit', (event) => {
  event.preventDefault();
  withLoading(() => importProgram([...files.files]));
});
sample.addEventListener('click', () => withLoading(async () => {
  const response = await fetch(new URL('../suite-assets/data/sample-hospital-wing.json', import.meta.url));
  if (!response.ok) throw new Error('Sample unavailable');
  return validateProgram((await response.json()).sheets, { sample: true });
}));
preview.addEventListener('click', (event) => {
  const target = event.target.closest('button');
  if (!target) return;
  if (target.matches('[data-program-sheet]')) selectSheet(target.dataset.programSheet, false);
  else if (target.matches('[data-program-page]')) {
    page += Number(target.dataset.programPage);
    renderTable(target.dataset.programPage);
  } else if (target.matches('[data-program-reset]')) {
    try {
      saveProgram(null);
      displayErrors([]);
      status.textContent = 'Lunar Gateway is active.';
      loaderTitle.focus();
    } catch { displayErrors(['This browser could not clear the saved program. Check your site storage settings.']); }
  } else if (target.matches('[data-program-export]')) {
    const payload = { ...activeProgram, ...(activeProgram.kind === 'sample' ? { label: SAMPLE_LABEL } : {}) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'program-data.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
});

preview.addEventListener('keydown', (event) => {
  if (!event.target.matches('[data-program-sheet]')) return;
  const keys = Object.keys(labels);
  const index = keys.indexOf(sheet);
  const next = { ArrowLeft: (index + keys.length - 1) % keys.length, ArrowRight: (index + 1) % keys.length,
    Home: 0, End: keys.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  selectSheet(keys[next], true);
});
watchProgram(renderProgram);
