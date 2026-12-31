import { buildSuiteHref } from '../suite-assets/suite-context.js';
import { parseRtf, renderRtfHtml } from './rtf-renderer.js';

const requests = new Map();

function comparable(text) {
  return text.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ');
}

function matchesPassage(text, query) {
  const term = comparable(query);
  if (!term) return false;
  const escaped = term.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  return new RegExp((/^\d/.test(term) ? '(?<![\\d.])' : '') + escaped +
    (/\d$/.test(term) ? '(?!\\d|\\.\\d)' : '')).test(comparable(text));
}

function findPassage(blocks, passage, context, crosswalk) {
  if (!passage) return {};
  const { id, query } = passage;
  const sentences = blocks.flatMap((block) => block.sentences);
  if (id) return { selected: sentences.find((sentence) => sentence.id === id) };
  if (/^WBS 1\.\d+$/i.test(query)) {
    const heading = blocks.find((block) => block.heading && matchesPassage(block.sentences[0].text, query));
    if (heading) return { selected: heading.sentences[0] };
  }
  const exact = sentences.find(({ text }) => matchesPassage(text, query));
  if (exact) return { selected: exact };
  if (['cost', 'wbs'].includes(context.from)) {
    const node = crosswalk?.wbs?.byId?.[context.wbs];
    const parentId = node?.topLevelWbsId;
    if (parentId && node.id !== parentId) {
      const name = crosswalk.wbs.byId[parentId]?.name;
      const selected = sentences.find(({ text }) => matchesPassage(text, 'WBS ' + parentId)) ||
        (name && sentences.find(({ text }) => matchesPassage(text, name)));
      if (selected) return { selected, related: parentId };
    }
  }
  return {};
}

function sentenceLinks(text, doc, crosswalk) {
  const { wbs, risk, cost } = crosswalk || {};
  const links = new Map();
  const openCost = (id) => links.set('cost:' + id, {
    label: 'Open in Cost Explorer · ' + id,
    href: buildSuiteHref('cost', { row: id, from: 'documents', doc }),
  });
  for (const id of text.match(/(?<![\w.$€£])1\.\d{1,2}(?:\.\d{1,2})?(?![\w]|\.\d)/g) || []) {
    if (!Object.hasOwn(wbs?.byId || {}, id)) continue;
    if (id.split('.').length === 2 && !/\bWBS\b/i.test(text) && !text.includes('(' + id + ')')) continue;
    links.set('wbs:' + id, {
      label: 'Open in WBS Explorer · ' + id,
      href: buildSuiteHref('wbs', { wbs: id, from: 'documents', doc }),
    });
    if (wbs.byId[id].cost.primaryCategoryId) openCost(wbs.byId[id].cost.primaryCategoryId);
  }
  for (const id of text.match(/\bR-\d{3}\b/g) || []) {
    if (!Object.hasOwn(risk?.byId || {}, id)) continue;
    links.set('risk:' + id, {
      label: 'Open in Risk Explorer · ' + id,
      href: buildSuiteHref('risk', { risk: id, from: 'documents', doc }),
    });
  }
  if (/[$€£]\s*\d/.test(text)) {
    const words = text.match(/[a-z]+/gi) || [];
    for (const { id, primaryWbsId } of Object.values(cost?.byAnchorId || {})) {
      const name = wbs?.byId?.[primaryWbsId]?.name;
      if ((name && matchesPassage(text, name)) || (id.length >= 3 && words.includes(id.toUpperCase()))) {
        openCost(primaryWbsId);
      }
    }
  }
  return links;
}

function linkList(links) {
  const list = document.createElement('ul');
  list.className = 'passage-links';
  for (const { href, label } of links.values()) {
    const item = document.createElement('li');
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.textContent = label;
    item.append(anchor);
    list.append(item);
  }
  return list;
}

function loadRtf(url) {
  if (!requests.has(url)) {
    const request = fetch(url).then(async (response) => {
      if (!response.ok) throw new Error('Document unavailable');
      const bytes = await response.arrayBuffer();
      let text;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        text = new TextDecoder('windows-1252').decode(bytes);
      }
      return parseRtf(text);
    }).catch((error) => {
      requests.delete(url);
      throw error;
    });
    requests.set(url, request);
  }
  return requests.get(url);
}

export async function renderRtfPreview(preview, { url, doc, passage, context, crosswalk }) {
  const status = preview.querySelector('[role="status"]');
  try {
    const blocks = await loadRtf(url);
    if (!preview.isConnected) return;
    if (!blocks.length) {
      status.textContent = 'This document contains no readable text.';
      return;
    }

    const content = preview.querySelector('.rtf-content');
    content.innerHTML = renderRtfHtml(blocks);
    const sentences = blocks.flatMap((block) => block.sentences);
    const { selected, related } = findPassage(blocks, passage, context, crosswalk);
    const references = new Map(sentences.map(({ id, text }) => [id, sentenceLinks(text, doc, crosswalk)]));
    const allLinks = new Map([...references.values()].flatMap((links) => [...links]));
    // On small screens a long document opens as its first page. A linked passage opens all of it.
    const more = preview.querySelector('.rtf-more');
    more.hidden = Boolean(selected);
    preview.classList.toggle('rtf-preview--short', !selected);
    more.onclick = () => {
      preview.classList.remove('rtf-preview--short');
      more.hidden = true;
      content.tabIndex = -1;
      content.focus({ preventScroll: true });
    };
    if (allLinks.size) {
      const details = document.createElement('details');
      details.className = 'rtf-linked';
      const summary = document.createElement('summary');
      summary.textContent = 'Linked numbers and records in this document';
      details.append(summary, linkList(allLinks));
      status.after(details);
    }
    if (!selected) {
      status.textContent = passage ? 'No matching sentence was found in this document.' : '';
      return;
    }

    status.textContent = related ? 'The requested text is not in this file. A related WBS ' + related + ' passage is highlighted.' : 'Matched sentence highlighted.';
    const target = content.querySelector('[data-sentence-id="' + selected.id + '"]');
    const mark = document.createElement('mark');
    mark.tabIndex = -1;
    mark.setAttribute('aria-describedby', 'rtf-status');
    mark.append(...target.childNodes);
    target.append(mark);

    const links = references.get(selected.id);
    const { from, wbs } = context;
    const origins = { cost: 'Cost Explorer', overview: 'Overview', wbs: 'WBS Explorer' };
    if (Object.hasOwn(origins, from) && Object.hasOwn(crosswalk?.wbs?.byId || {}, wbs)) {
      links.set('origin', {
        label: 'Back to ' + origins[from] + ' · WBS ' + wbs,
        href: buildSuiteHref(from, { from: 'documents', doc, ...(from === 'cost' ? { row: wbs } : { wbs }) }),
      });
    }
    if (links.size) {
      const block = target.closest('p, li, h4, h5, h6');
      const note = document.createElement('div');
      if (related) {
        const explanation = document.createElement('p');
        explanation.className = 'rtf-related-note';
        explanation.textContent = 'Related WBS ' + related + ' passage; the requested text is not in this file.';
        note.append(explanation);
      }
      note.append(linkList(links));
      if (block.tagName === 'LI') block.append(note);
      else block.after(note);
    }
    if (!passage.revealed) {
      passage.revealed = true;
      mark.focus({ preventScroll: true });
      mark.scrollIntoView({ block: 'center' });
    }
  } catch {
    if (preview.isConnected) status.textContent = 'The document preview could not be loaded. The raw file link is still available.';
  }
}
