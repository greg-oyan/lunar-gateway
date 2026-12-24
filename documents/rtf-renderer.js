const DESTINATIONS = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'objdata',
  'header', 'footer', 'footnote', 'listtable', 'listoverridetable', 'fldinst',
]);
const CHARACTERS = {
  emdash: '—', endash: '–', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”',
  bullet: '•', tab: '\t', line: '\n', '~': '\u00a0', '-': '\u00ad', '_': '‑',
  '\\': '\\', '{': '{', '}': '}',
};
const tokens = /\\(?:'([a-f0-9]{2})|([a-z]+)(-?\d+)? ?|([^a-z]))|([{}])|([^\\{}]+)/gi;
const sentenceSegments = new Intl.Segmenter('en', { granularity: 'sentence' });
const initialState = { bold: false, italic: false, heading: 0, centered: false, hidden: false, uc: 1 };
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (char) => entities[char]);
}

function splitBlock(runs, state, blockNumber) {
  const text = runs.map((run) => run.text).join('');
  const bullet = text.match(/^\s*•\s*/);
  const ordered = text.match(/^\s*(?:\(([a-z])\)\s+|(\d+)\.\t\s*)/i);
  const prefix = (bullet || ordered)?.[0].length || 0;
  const content = text.slice(prefix);
  if (!content.trim()) return null;
  const heading = state.heading || (state.centered && runs.every((run) => run.bold) && /^[A-Z\d ()&-]+$/.test(content) ? 1 : 0);
  const ranges = heading ? [{ segment: content, index: 0 }] : Array.from(sentenceSegments.segment(content));
  return {
    heading,
    list: bullet ? 'ul' : ordered ? 'ol' : null,
    numbering: ordered?.[1] ? 'a' : '1',
    order: ordered?.[1] ? ordered[1].toLowerCase().charCodeAt(0) - 96 : Number(ordered?.[2]),
    sentences: ranges.map(({ segment, index }, sentenceIndex) => {
      const start = index + prefix;
      const end = start + segment.length;
      let offset = 0;
      const fragments = [];
      for (const run of runs) {
        const next = offset + run.text.length;
        if (next > start && offset < end) {
          fragments.push({ ...run, text: run.text.slice(Math.max(start - offset, 0), Math.min(end - offset, run.text.length)) });
        }
        if (next >= end) break;
        offset = next;
      }
      return { id: 'p' + blockNumber + '-s' + (sentenceIndex + 1), text: segment, fragments };
    }),
  };
}

export function parseRtf(source) {
  const input = source.trim();
  if (!/^\{\\rtf1\b/.test(input) || !input.endsWith('}')) throw new Error('Invalid RTF document');

  const stack = [];
  const blocks = [];
  let state = { ...initialState };
  let runs = [];
  let paragraphState = state;
  let fallback = 0;
  let byteDecoder = new TextDecoder('windows-1252');
  let tokenEnd = 0;

  function append(text, skipFallback = true) {
    if (state.hidden || !text) return;
    if (skipFallback && fallback) {
      const count = Math.min(text.length, fallback);
      text = text.slice(count);
      fallback -= count;
    }
    if (!text) return;
    if (!runs.length) paragraphState = state;
    const last = runs.at(-1);
    if (last?.bold === state.bold && last.italic === state.italic) last.text += text;
    else runs.push({ text, bold: state.bold, italic: state.italic });
  }

  function finishBlock() {
    const block = splitBlock(runs, paragraphState, blocks.length + 1);
    if (block) blocks.push(block);
    runs = [];
  }

  const lexer = new RegExp(tokens, 'gy');
  let token;
  while ((token = lexer.exec(input))) {
    const [, hex, control, arg, symbol, brace, literal] = token;
    const word = control?.toLowerCase();
    tokenEnd = lexer.lastIndex;
    if (brace === '{') {
      if (!stack.length && token.index !== 0) throw new Error('Invalid RTF group');
      stack.push(state);
      state = { ...state };
      continue;
    }
    if (brace === '}') {
      if (!stack.length) throw new Error('Invalid RTF group');
      state = stack.pop();
      fallback = 0;
      continue;
    }
    if (!stack.length) throw new Error('Unexpected text after RTF document');
    if (word === 'bin') {
      const binaryEnd = lexer.lastIndex + Number(arg);
      if (!arg || Number(arg) < 0 || binaryEnd > input.length) throw new Error('Invalid RTF binary data');
      lexer.lastIndex = tokenEnd = binaryEnd;
      continue;
    }
    if (symbol === '*' || DESTINATIONS.has(word)) {
      state.hidden = true;
      continue;
    }
    if (state.hidden) continue;
    if (literal) append(literal.replace(/[\r\n]/g, ''));
    else if (hex) append(byteDecoder.decode(Uint8Array.of(Number.parseInt(hex, 16))));
    else if (symbol && Object.hasOwn(CHARACTERS, symbol)) append(CHARACTERS[symbol]);
    else if (word && Object.hasOwn(CHARACTERS, word)) append(CHARACTERS[word]);
    else if (word === 'uc') state.uc = Math.max(0, Number(arg) || 0);
    else if (word === 'u' && arg) {
      append(String.fromCharCode(Number(arg)), false);
      fallback = state.uc;
    } else if (word === 'ansicpg' && arg) {
      try {
        byteDecoder = new TextDecoder('windows-' + arg);
      } catch {
        byteDecoder = new TextDecoder('windows-1252');
      }
    } else if (word === 'b') state.bold = arg !== '0';
    else if (word === 'i') state.italic = arg !== '0';
    else if (word === 'plain') Object.assign(state, { bold: false, italic: false });
    else if (word === 'pard') Object.assign(state, { heading: 0, centered: false });
    else if (word === 's') state.heading = [1, 2, 3].includes(Number(arg)) ? Number(arg) : 0;
    else if (word === 'qc') state.centered = true;
    else if (word === 'par') finishBlock();
  }
  if (tokenEnd !== input.length || stack.length) throw new Error('Incomplete RTF document');
  finishBlock();
  return blocks;
}

export function renderRtfHtml(blocks) {
  const html = [];
  let list = null;
  let numbering;

  for (const block of blocks) {
    if (block.list !== list || block.numbering !== numbering) {
      if (list) html.push('</' + list + '>');
      list = block.list;
      numbering = block.numbering;
      if (list) html.push(list === 'ol' ? '<ol type="' + numbering + '">' : '<ul>');
    }
    const tag = list ? 'li' : block.heading ? 'h' + (block.heading + 3) : 'p';
    const sentences = block.sentences.map(({ id, fragments }) => {
      const content = fragments.map(({ text, bold, italic }) => {
        let htmlText = escapeHtml(text);
        if (italic) htmlText = '<em>' + htmlText + '</em>';
        return bold ? '<strong>' + htmlText + '</strong>' : htmlText;
      }).join('');
      return '<span data-sentence-id="' + id + '">' + content + '</span>';
    }).join('');
    const attrs = list === 'ol' ? ' value="' + block.order + '"' : '';
    html.push('<' + tag + attrs + '>' + sentences + '</' + tag + '>');
  }
  if (list) html.push('</' + list + '>');
  return html.join('\n');
}
