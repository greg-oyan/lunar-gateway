const utf8 = new TextEncoder();
const decoder = new TextDecoder();
const LIMIT = 8 * 1024 * 1024;
const MAX_ROWS = 5000;
const MAX_COLUMNS = 128;

export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], cell = '', state = 'plain';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (state === 'quoted') {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i += 1; }
      else state = 'closed';
    } else if (ch === ',' || ch === '\n' || ch === '\r') {
      row.push(cell); cell = ''; state = 'plain';
      if (row.length > MAX_COLUMNS) throw new Error('Row ' + (rows.length + 1) + ': too many columns. Use the template columns.');
      if (ch !== ',') {
        rows.push(row); row = [];
        if (rows.length > MAX_ROWS) throw new Error('Use no more than ' + MAX_ROWS + ' rows, including the header.');
        if (ch === '\r' && text[i + 1] === '\n') i += 1;
      }
    } else if (ch === '"' && !cell && state === 'plain') state = 'quoted';
    else if (state === 'closed' || ch === '"') throw new Error('Row ' + (rows.length + 1) + ': fix the quotation marks around the cell.');
    else cell += ch;
  }
  if (state === 'quoted') throw new Error('Row ' + (rows.length + 1) + ': add a closing quotation mark.');
  if (row.length || cell || state === 'closed') rows.push([...row, cell]);
  return rows;
}

export function serializeCsv(rows) {
  return rows.map((row) => row.map((value) => {
    const cell = String(value ?? '');
    return /[",\r\n]/.test(cell) ? '"' + cell.replaceAll('"', '""') + '"' : cell;
  }).join(',')).join('\r\n') + '\r\n';
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i += 1) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function header(length, fields) {
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  for (const [offset, value, size] of fields) {
    if (size === 4) view.setUint32(offset, value, true);
    else view.setUint16(offset, value, true);
  }
  return bytes;
}

function zip(files) {
  const local = [], central = [];
  let offset = 0, directorySize = 0;
  for (const [path, text] of Object.entries(files)) {
    const name = utf8.encode(path), data = utf8.encode(text), crc = crc32(data);
    local.push(header(30, [[0, 0x04034b50, 4], [4, 20], [12, 33], [14, crc, 4],
      [18, data.length, 4], [22, data.length, 4], [26, name.length]]), name, data);
    central.push(header(46, [[0, 0x02014b50, 4], [4, 20], [6, 20], [14, 33], [16, crc, 4],
      [20, data.length, 4], [24, data.length, 4], [28, name.length], [42, offset, 4]]), name);
    offset += 30 + name.length + data.length;
    directorySize += 46 + name.length;
  }
  const count = central.length / 2;
  const end = header(22, [[0, 0x06054b50, 4], [8, count], [10, count], [12, directorySize, 4], [16, offset, 4]]);
  const result = new Uint8Array(offset + directorySize + end.length);
  let cursor = 0;
  for (const bytes of [...local, ...central, end]) { result.set(bytes, cursor); cursor += bytes.length; }
  return result;
}

function zipDirectory(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (i) => view.getUint16(i, true);
  const u32 = (i) => view.getUint32(i, true);
  const fail = () => { throw new Error('The workbook archive is damaged or uses an unsupported format. Save a fresh .xlsx copy.'); };
  if (bytes.length > LIMIT) throw new Error('The workbook is larger than 8 MB. Remove unused sheets or rows and try again.');
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end -= 1) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
  }
  if (end < Math.max(0, bytes.length - 65557) || u16(end + 4) || u16(end + 6)) fail();
  const count = u16(end + 10);
  let cursor = u32(end + 16);
  if (count > 256 || cursor + u32(end + 12) !== end) fail();
  const directory = new Map();
  let expanded = 0;
  for (let i = 0; i < count; i += 1) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50) fail();
    const nameSize = u16(cursor + 28), next = cursor + 46 + nameSize + u16(cursor + 30) + u16(cursor + 32);
    if (next > end) fail();
    const path = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameSize));
    const entry = { method: u16(cursor + 10), crc: u32(cursor + 16), packed: u32(cursor + 20),
      size: u32(cursor + 24), offset: u32(cursor + 42) };
    expanded += entry.size;
    if (expanded > LIMIT * 2 || u16(cursor + 8) & 1 || directory.has(path)) fail();
    directory.set(path, entry);
    cursor = next;
  }
  if (cursor !== end) fail();

  return async function read(path) {
    const entry = directory.get(path);
    if (!entry) return null;
    const { method, crc, packed, size, offset } = entry;
    if (offset + 30 > end || u32(offset) !== 0x04034b50) fail();
    const start = offset + 30 + u16(offset + 26) + u16(offset + 28);
    if (start + packed > end) fail();
    let data = bytes.subarray(start, start + packed);
    if (method === 8) {
      if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open compressed workbooks. Use the CSV files or update your browser.');
      const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      data = new Uint8Array(size);
      let written = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (written + value.length > size) { await reader.cancel(); fail(); }
          data.set(value, written);
          written += value.length;
        }
      } catch { fail(); }
      if (written !== size) fail();
    } else if (method !== 0) fail();
    if (data.length !== size || crc32(data) !== crc) fail();
    return decoder.decode(data);
  };
}

const escapeXml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]);
function decodeXml(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity) => {
    if (entity[0] !== '#') return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[entity] ?? '';
    const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
  }).replace(/_x([\da-f]{4})_/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
}
const tags = (xml, name) => [...xml.matchAll(new RegExp('<(?:[\\w.-]+:)?' + name +
  '(?=[\\s/>])([^<>]*?)(?:/\\s*>|>([\\s\\S]*?)</(?:[\\w.-]+:)?' + name + '\\s*>)', 'g'))];
const attr = (tag, name) => {
  const result = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(["\'])(.*?)\\1').exec(tag);
  return result ? decodeXml(result[2]) : '';
};
const strings = (xml) => tags(xml.replace(/<(?:[\w.-]+:)?rPh\b[^>]*>[\s\S]*?<\/(?:[\w.-]+:)?rPh>/g, ''), 't')
  .map((entry) => decodeXml(entry[2] || '')).join('');
const xmlHeader = '<?xml version="1.0" encoding="UTF-8"?>';
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const types = 'http://schemas.openxmlformats.org/package/2006/content-types';

function columnName(index) {
  let value = '';
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) value = String.fromCharCode(65 + (n - 1) % 26) + value;
  return value;
}

export function writeXlsx(sheets) {
  const entries = Object.entries(sheets);
  const relationships = entries.map((_, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + rel +
    '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join('');
  const content = entries.map((_, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) +
    '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('');
  const files = {
    '[Content_Types].xml': xmlHeader + '<Types xmlns="' + types + '"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' + content + '</Types>',
    '_rels/.rels': xmlHeader + '<Relationships xmlns="' + packageRel + '"><Relationship Id="rId1" Type="' + rel +
      '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/_rels/workbook.xml.rels': xmlHeader + '<Relationships xmlns="' + packageRel + '">' + relationships + '</Relationships>',
    'xl/workbook.xml': xmlHeader + '<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets>' + entries.map(([name], i) =>
      '<sheet name="' + escapeXml(name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets></workbook>',
  };
  for (const [i, [, rows]] of entries.entries()) {
    const body = rows.map((row, r) => '<row r="' + (r + 1) + '">' + row.map((value, c) => {
      const id = columnName(c) + (r + 1);
      if (typeof value === 'number' && Number.isFinite(value)) return '<c r="' + id + '"><v>' + value + '</v></c>';
      return '<c r="' + id + '" t="inlineStr"><is><t xml:space="preserve">' +
        escapeXml(String(value ?? '').replace(/_x[\da-f]{4}_/gi, (token) => '_x005F_' + token.slice(1))) + '</t></is></c>';
    }).join('') + '</row>').join('');
    files['xl/worksheets/sheet' + (i + 1) + '.xml'] = xmlHeader + '<worksheet xmlns="' + main + '"><sheetData>' + body + '</sheetData></worksheet>';
  }
  return zip(files);
}

function partPath(base, target) {
  if (!target || /[:\\]/.test(target)) return '';
  const parts = target.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const part of target.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

function readWorksheet(xml, shared, name, date1904) {
  const rows = [];
  const fail = (row, reason) => { throw new Error(name + ', row ' + row + ': ' + reason); };
  for (const [, rowAttr, body = ''] of tags(xml, 'row')) {
    const r = Number(attr(rowAttr, 'r') || rows.length + 1);
    if (!Number.isInteger(r) || r < 1 || r > MAX_ROWS) fail(r, 'keep the header and data within the first ' + MAX_ROWS + ' rows.');
    if (rows[r - 1]) fail(r, 'the row appears twice. Save a fresh workbook.');
    const row = [];
    for (const [, cellAttr, cell = ''] of tags(body, 'c')) {
      const reference = attr(cellAttr, 'r');
      const letters = /^[A-Z]+/.exec(reference)?.[0];
      const col = letters ? [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : row.length;
      if (col >= MAX_COLUMNS) {
        if (cell) fail(r, 'use only the template columns.');
        continue;
      }
      const type = attr(cellAttr, 't');
      const value = decodeXml(tags(cell, 'v')[0]?.[2] || '');
      if (/<(?:[\w.-]+:)?f(?=[\s/>])/.test(cell)) fail(r, 'replace the formula with its value before uploading.');
      if (type === 's' && (!/^\d+$/.test(value) || shared[Number(value)] === undefined)) fail(r, 'the text cell could not be read. Save a fresh workbook.');
      if (type === 'e') fail(r, 'replace the spreadsheet error with a value.');
      let parsed = type === 'inlineStr' ? strings(cell) : type === 's' ? shared[Number(value)] : value;
      const column = rows[0]?.[col];
      if (name === 'schedule' && (column === 'start_date' || column === 'end_date') &&
        (!type || type === 'n') && /^\d+$/.test(parsed) && Number(parsed) < 2957000) {
        const serial = Number(parsed);
        const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, serial < 60 ? 31 : 30);
        parsed = !date1904 && serial === 60 ? '' : new Date(epoch + serial * 86400000).toISOString().slice(0, 10);
      }
      row[col] = parsed;
    }
    rows[r - 1] = Array.from(row, (cell) => cell ?? '');
  }
  return Array.from(rows, (row) => row || []);
}

export async function readXlsx(input) {
  const read = zipDirectory(input);
  const pkg = await read('_rels/.rels');
  const root = tags(pkg || '', 'Relationship').find(([, a]) => attr(a, 'Type').endsWith('/officeDocument'));
  const workbookPath = root ? partPath('', attr(root[1], 'Target')) : 'xl/workbook.xml';
  const [workbook, rels] = await Promise.all([
    read(workbookPath), read(workbookPath.replace(/([^/]+)$/, '_rels/$1.rels')),
  ]);
  if (!workbook || !rels) throw new Error('No workbook sheets were found. Save the file as .xlsx using the template.');
  const links = new Map();
  let shared = [];
  for (const [, a] of tags(rels, 'Relationship')) {
    if (attr(a, 'TargetMode') === 'External') continue;
    const path = partPath(workbookPath, attr(a, 'Target'));
    const type = attr(a, 'Type');
    if (type.endsWith('/worksheet')) links.set(attr(a, 'Id'), path);
    if (type.endsWith('/sharedStrings')) shared = tags(await read(path) || '', 'si').map(([, , value = '']) => strings(value));
  }
  const date1904 = ['1', 'true'].includes(attr(tags(workbook, 'workbookPr')[0]?.[1] || '', 'date1904'));
  const sheets = Object.create(null);
  for (const [, a] of tags(workbook, 'sheet')) {
    const name = attr(a, 'name').trim().toLowerCase();
    const path = links.get(attr(a, '[\\w.-]+:id'));
    if (!name || !path || Object.hasOwn(sheets, name)) throw new Error('Each sheet needs a unique name and a worksheet. Use the five template sheet names.');
    const xml = await read(path);
    if (!xml) throw new Error(name + ', row 1: sheet data is missing. Copy the data into a new template.');
    sheets[name] = readWorksheet(xml, shared, name, date1904);
  }
  return sheets;
}
