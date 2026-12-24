import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { importProgram, PROGRAM_SHEETS, validateProgram } from '../suite-assets/program-loader.js';
import { parseCsv, readXlsx, serializeCsv, writeXlsx } from '../suite-assets/program-xlsx.js';

const read = (path) => readFileSync(new URL(path, import.meta.url));
const sample = () => JSON.parse(read('../suite-assets/data/sample-hospital-wing.json')).sheets;
const csvSheets = (sheets) => Object.fromEntries(Object.entries(sheets).map(([key, rows]) => [key, parseCsv(serializeCsv(rows))]));

test('CSV round-trips commas, quotes, multiline cells, empty fields and a BOM', () => {
  const rows = [['id', 'title', 'note'], ['01', 'Arts, Health & Science', 'The "new"\r\nwing'], ['02', 'Café', '']];
  assert.deepEqual(parseCsv('\ufeff' + serializeCsv(rows)), rows);
  assert.deepEqual(parseCsv(''), []);
  assert.throws(() => parseCsv('name\n"no close'), /Row 2: add a closing quotation mark/);
});

test('XLSX round-trips all five sheets, special text and numeric values', async () => {
  const input = sample();
  input.documents[1][3] = 'R&D <notes>\n_x0020_ “brief”';
  const loaded = await readXlsx(writeXlsx(input));
  for (const key of Object.keys(PROGRAM_SHEETS)) assert.deepEqual(loaded[key], input[key].map((row) => row.map(String)));
  const { errors, program } = validateProgram(loaded, { sample: true });
  assert.deepEqual(errors, []);
  assert.equal(program.kind, 'sample');
  assert.equal(program.sheets.cost[0].cost_usd, 3200000);
  assert.deepEqual(validateProgram(loaded).program.sheets, validateProgram(csvSheets(input)).program.sheets);
});

test('published downloads have matching columns and a standard deflated workbook reads correctly', async () => {
  const blank = await readXlsx(read('../suite-assets/templates/program-template.xlsx'));
  for (const [key, columns] of Object.entries(PROGRAM_SHEETS)) {
    assert.deepEqual(blank[key], [columns]);
    assert.deepEqual(parseCsv(read('../suite-assets/templates/' + key + '.csv').toString()), [columns]);
  }
  const compressed = await readXlsx(read('./fixtures/program-deflated.xlsx'));
  const { errors, program } = validateProgram(compressed);
  assert.deepEqual(errors, []);
  assert.equal(program.name, 'Compressed workbook example');
  assert.equal(program.sheets.schedule[0].start_date, '2027-01-01');
  await assert.rejects(readXlsx(new Uint8Array([0, 1, 2])), /Save a fresh .xlsx copy/);
});

test('empty required sheets, invalid dates, numeric bounds, IDs and WBS links identify fixes', () => {
  const input = sample();
  delete input.documents;
  input.structure[3][2] = input.structure[3][0];
  input.cost[1][1] = 'missing';
  input.cost[1][3] = '-50';
  input.cost[2][0] = input.cost[1][0];
  input.schedule[1][3] = '2027-02-30';
  input.schedule[1][5] = 3.5;
  input.schedule[2][4] = '2020-01-01';
  input.risks[1][3] = 6;
  input.risks[1][4] = 0;
  const { errors, program } = validateProgram(input);
  assert.equal(program, null);
  for (const message of [
    /documents, row 1: .* Add the documents template/, /structure, row 4: Parent IDs form a loop/,
    /cost, row 2: WBS ID "missing" was not found/, /cost, row 2: cost_usd is not valid. Enter a non-negative USD/,
    /cost, row 3: ID "C-01" is already used/, /schedule, row 2: start_date is not a valid date. Use YYYY-MM-DD/,
    /schedule, row 2: duration_days is not valid. Enter a non-negative whole number/,
    /schedule, row 3: The end date is before the start date/,
    /risks, row 2: likelihood is not valid. Enter a whole number from 1 to 5/,
    /risks, row 2: impact is not valid. Enter a whole number from 1 to 5/,
  ]) assert.ok(errors.some((error) => message.test(error)), String(message));
  assert.match(validateProgram({ ...sample(), cost: [['id', 'cost_usd']] }).errors[0], /cost, row 1: Missing columns: wbs_id, name/);
});

test('a program may contain one structure row and four header-only sheets', async () => {
  const input = Object.fromEntries(Object.entries(PROGRAM_SHEETS).map(([name, headers]) => [name, [headers]]));
  input.structure.push(['P', 'Small program', '']);
  const files = Object.entries(input).map(([key, rows]) => new File([serializeCsv(rows)], key + '.csv'));
  const { errors, program } = await importProgram(files);
  assert.deepEqual(errors, []);
  assert.equal(program.name, 'Small program');
  assert.deepEqual(program.sheets.cost, []);
  assert.match((await importProgram(files.slice(0, 1))).errors[0], /cost, row 1: This sheet is missing/);
});
