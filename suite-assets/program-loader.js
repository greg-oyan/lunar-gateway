export const PROGRAM_SHEETS = {
  structure: ['id', 'name', 'parent_id'],
  cost: ['id', 'wbs_id', 'name', 'cost_usd'],
  schedule: ['id', 'wbs_id', 'name', 'start_date', 'end_date', 'duration_days'],
  risks: ['id', 'wbs_id', 'name', 'likelihood', 'impact', 'mitigation'],
  documents: ['id', 'wbs_id', 'title', 'reference'],
};
export const SAMPLE_LABEL = 'Invented sample data — illustrative example';
export const PROGRAM_STORAGE_KEY = 'gateway-suite-active-program';
const PROGRAM_CHANGED = 'gateway-program-changed';
const MAX_ERRORS = 40;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_STORAGE = 1_000_000;
const numeric = {
  cost_usd: 'Enter a non-negative USD amount without currency symbols or commas.',
  duration_days: 'Enter a non-negative whole number of calendar days.',
  likelihood: 'Enter a whole number from 1 to 5.',
  impact: 'Enter a whole number from 1 to 5.',
};

function isoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateProgram(input, { sample = false } = {}) {
  const errors = [];
  let moreErrors = false;
  const fail = (sheet, row, message) => {
    if (errors.length < MAX_ERRORS) errors.push(sheet + ', row ' + row + ': ' + message);
    else moreErrors = true;
  };
  const sheets = {};
  const indexes = {};
  for (const [sheet, columns] of Object.entries(PROGRAM_SHEETS)) {
    const source = input?.[sheet];
    const entries = [];
    sheets[sheet] = [];
    indexes[sheet] = entries;
    if (!Array.isArray(source) || !source.length) {
      fail(sheet, 1, 'This sheet is missing or blank. Add the ' + sheet + ' template with its header row.');
      continue;
    }
    const headings = source[0].map((value) => String(value ?? '').trim().toLowerCase());
    const missing = columns.filter((column) => !headings.includes(column));
    if (missing.length) fail(sheet, 1, 'Missing columns: ' + missing.join(', ') + '. Copy the header row from the ' + sheet + ' template.');
    if (new Set(headings.filter(Boolean)).size !== headings.filter(Boolean).length) {
      fail(sheet, 1, 'A column name appears twice. Keep each template column once.');
    }
    if (missing.length) continue;
    const ids = new Set();
    for (const [index, cells] of source.entries()) {
      if (!index || !cells.some((value) => String(value ?? '').trim())) continue;
      const row = index + 1;
      if (cells.slice(headings.length).some((value) => String(value ?? '').trim())) {
        fail(sheet, row, 'A value has no column heading. Remove the extra value or fix the header.');
      }
      const record = {};
      for (const column of columns) {
        const value = String(cells[headings.indexOf(column)] ?? '').trim();
        if (!value && !['parent_id', 'mitigation', 'reference'].includes(column)) {
          fail(sheet, row, column + ' is blank. Enter a value for this column.');
        } else if (Object.hasOwn(numeric, column)) {
          const number = Number(value);
          const valid = /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) &&
            Number.isFinite(number) && number >= 0 && (column === 'cost_usd' || Number.isSafeInteger(number)) &&
            (!['likelihood', 'impact'].includes(column) || (number >= 1 && number <= 5));
          if (!valid) fail(sheet, row, column + ' is not valid. ' + numeric[column]);
          record[column] = number;
          continue;
        } else if (column.endsWith('_date') && !isoDate(value)) {
          fail(sheet, row, column + ' is not a valid date. Use YYYY-MM-DD, for example 2027-01-31.');
        }
        record[column] = value;
      }
      if (record.id && ids.has(record.id)) fail(sheet, row, 'ID "' + record.id + '" is already used. Give each row a unique ID.');
      ids.add(record.id);
      if (sheet === 'schedule' && isoDate(record.start_date) && isoDate(record.end_date) && record.end_date < record.start_date) {
        fail(sheet, row, 'The end date is before the start date. Correct the dates so the end is on or after the start.');
      }
      entries.push({ row, record });
      sheets[sheet].push(record);
    }
  }
  const roots = indexes.structure.filter(({ record }) => !record.parent_id);
  if (!roots.length) fail('structure', 2, 'Add one program row with a name and a blank parent_id.');
  for (const { row } of roots.slice(1)) fail('structure', row, 'Only the program row can have a blank parent_id. Enter its parent structure ID.');
  const byId = new Map(indexes.structure.map(({ record }) => [record.id, record]));
  const checked = new Set();
  for (const { row, record } of indexes.structure) {
    if (record.parent_id && !byId.has(record.parent_id)) {
      fail('structure', row, 'Parent ID "' + record.parent_id + '" was not found. Use an ID from the structure sheet.');
    }
    const path = new Set();
    let node = record;
    while (node && !checked.has(node.id)) {
      if (path.has(node.id)) {
        fail('structure', row, 'Parent IDs form a loop. Make sure parents lead back to the program row.');
        break;
      }
      path.add(node.id);
      node = node.parent_id ? byId.get(node.parent_id) : null;
    }
    for (const id of path) checked.add(id);
  }
  for (const sheet of ['cost', 'schedule', 'risks', 'documents']) {
    for (const { row, record } of indexes[sheet]) {
      if (record.wbs_id && !byId.has(record.wbs_id)) {
        fail(sheet, row, 'WBS ID "' + record.wbs_id + '" was not found. Use an ID from the structure sheet.');
      }
    }
  }
  if (sheets.cost.length && !Number.isFinite(sheets.cost.reduce((sum, row) => sum + row.cost_usd, 0))) {
    fail('cost', 2, 'The cost total is too large. Check the USD amounts.');
  }
  if (moreErrors) errors.push('More errors were found. Fix the items above, then try again.');
  if (errors.length) return { errors, program: null };
  const program = { version: 1, kind: sample ? 'sample' : 'upload', name: roots[0].record.name, sheets };
  if (JSON.stringify(program).length > MAX_STORAGE) {
    return { errors: ['The program is too large to save in this browser. Remove unused rows or shorten long text and try again.'], program: null };
  }
  return { errors: [], program };
}

export async function importProgram(files) {
  try {
    if (!files.length) throw new Error('Choose one .xlsx workbook or all five template CSV files.');
    if (files.reduce((sum, file) => sum + file.size, 0) > MAX_BYTES) {
      throw new Error('The selected files are larger than 8 MB. Remove unused rows and try again.');
    }
    const { parseCsv, readXlsx } = await import('./program-xlsx.js');
    if (files.length === 1 && /\.xlsx$/i.test(files[0].name)) {
      return validateProgram(await readXlsx(await files[0].arrayBuffer()));
    }
    const sheets = Object.create(null);
    for (const file of files) {
      const name = file.name.toLowerCase().replace(/\.csv$/, '');
      if (!/\.csv$/i.test(file.name) || !Object.hasOwn(PROGRAM_SHEETS, name)) {
        throw new Error('Use one .xlsx workbook or the five CSV files named structure.csv, cost.csv, schedule.csv, risks.csv and documents.csv.');
      }
      if (sheets[name]) throw new Error(name + ', row 1: two files have this sheet name. Choose one CSV per sheet.');
      try { sheets[name] = parseCsv(await file.text()); }
      catch (error) { throw new Error(name + ', ' + error.message); }
    }
    return validateProgram(sheets);
  } catch (error) {
    return { program: null, errors: [error.message || 'The files could not be read. Check the template and try again.'] };
  }
}

export function readProgram() {
  try {
    const stored = JSON.parse(localStorage.getItem(PROGRAM_STORAGE_KEY));
    if (stored?.version !== 1 || !['sample', 'upload'].includes(stored.kind) || typeof stored.name !== 'string') return null;
    if (!Object.keys(PROGRAM_SHEETS).every((sheet) => Array.isArray(stored.sheets?.[sheet]))) return null;
    return stored;
  } catch { return null; }
}

export function saveProgram(program) {
  if (program) localStorage.setItem(PROGRAM_STORAGE_KEY, JSON.stringify(program));
  else localStorage.removeItem(PROGRAM_STORAGE_KEY);
  window.dispatchEvent(new Event(PROGRAM_CHANGED));
}

export function watchProgram(callback) {
  window.addEventListener(PROGRAM_CHANGED, () => callback(readProgram()));
  window.addEventListener('storage', ({ key }) => {
    if (key === PROGRAM_STORAGE_KEY || key === null) callback(readProgram());
  });
  callback(readProgram());
}
