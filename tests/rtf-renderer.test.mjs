import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRtf, renderRtfHtml } from '../documents/rtf-renderer.js';

test('RTF preserves paragraph styles, scoped emphasis and sentence addresses', () => {
  const blocks = parseRtf(String.raw`{\rtf1{\stylesheet{\s1 Heading 1;}}
{\pard\s1\b Section title\par}
\pard One {\b bold {\i and italic}} word. Next sentence.\par
\pard\bullet\tab Item one.\par
\pard\bullet\tab Item two.\par
\pard 1.\tab First numbered item.\par
\pard 2.\tab Second numbered item.\par}`);
  assert.deepEqual(blocks[1].sentences.map(({ id, text }) => [id, text]), [
    ['p2-s1', 'One bold and italic word. '], ['p2-s2', 'Next sentence.'],
  ]);
  const html = renderRtfHtml(blocks);
  assert.match(html, /<h4>.*<strong>Section title<\/strong>.*<\/h4>/);
  assert.match(html, /<strong>bold <\/strong><strong><em>and italic<\/em><\/strong> word\./);
  assert.match(html, /<ul>\s*<li>.*Item one.*<\/li>\s*<li>.*Item two.*<\/li>\s*<\/ul>/);
  assert.match(html, /<ol type="1">\s*<li value="1">.*<\/li>\s*<li value="2">.*<\/li>\s*<\/ol>/);
});

test('RTF decodes punctuation and Unicode while keeping file content inert', () => {
  const source = String.raw`{\rtf1\ansi\ansicpg1252{\*\metadata ignored}{\pict hidden}
\ldblquote Cost\rdblquote\emdash \u8364?565M and \'a310; \uc2\u8217?? \{a\}\\
<script> & $4.50.\par}`;
  const html = renderRtfHtml(parseRtf(source));
  assert.match(html, /“Cost”—€565M and £10; ’ \{a\}\\&lt;script&gt; &amp; \$4\.50\./);
  assert.doesNotMatch(html, /ignored|hidden|<script>/);
});

test('RTF accepts an empty document and rejects malformed input', () => {
  assert.deepEqual(parseRtf(String.raw`{\rtf1{\fonttbl{\f0 Arial;}}\pard\par}`), []);
  assert.throws(() => parseRtf('Not RTF'), /Invalid RTF/);
  assert.throws(() => parseRtf(String.raw`{\rtf1{Unclosed}`), /Incomplete RTF/);
});
