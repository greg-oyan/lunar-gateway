const DAY_MS = 86_400_000;

export function calendarDay(date) {
  return Date.parse(`${date}T00:00:00Z`) / DAY_MS;
}

export function parsePredecessorLinks(predecessor, classified) {
  const ids = (predecessor || '').trim().split(/[\s,;]+/).filter(Boolean);
  if (!classified?.trim()) {
    return ids.map((predecessorId) => ({ predecessorId, type: 'FS', lagDays: 0 }));
  }

  const links = classified.trim().split(/\s+/).map((entry) => {
    const match = /^([^:]+):(FS|SS|FF)([+-]\d+)$/.exec(entry);
    if (!match) throw new Error(`Invalid classified dependency: ${entry}`);
    return { predecessorId: match[1], type: match[2], lagDays: Number(match[3]) };
  });
  const classifiedIds = new Set(links.map(({ predecessorId }) => predecessorId));
  if (classifiedIds.size !== links.length || ids.length !== links.length || !ids.every((id) => classifiedIds.has(id))) {
    throw new Error(`Classified dependencies do not match legacy predecessors: ${classified}`);
  }
  return links;
}

export function dependencyOffset(link, predecessorDuration, successorDuration) {
  switch (link.type) {
    case 'FS': return predecessorDuration + link.lagDays;
    case 'SS': return link.lagDays;
    case 'FF': return predecessorDuration - successorDuration + link.lagDays;
    default: throw new Error(`Unknown dependency type: ${link.type}`);
  }
}

export function calculateCPM(tasks, { notBeforeById = new Map() } = {}) {
  const byId = new Map();
  for (const { id, durationDays } of tasks) {
    if (!id || byId.has(id)) throw new Error(`Missing or duplicate task ID: ${id}`);
    if (!Number.isSafeInteger(durationDays) || durationDays < 0) {
      throw new Error(`Invalid duration for ${id}: ${durationDays}`);
    }
    const earlyStart = notBeforeById.get(id) ?? 0;
    if (!Number.isSafeInteger(earlyStart) || earlyStart < 0) throw new Error(`Invalid release day for ${id}: ${earlyStart}`);
    byId.set(id, { id, durationDays, predecessorLinks: [], successorLinks: [], earlyStart });
  }

  for (const { id, predecessorLinks = [] } of tasks) {
    const successor = byId.get(id);
    for (const link of predecessorLinks) {
      const predecessor = byId.get(link.predecessorId);
      if (!predecessor) throw new Error(`Unknown predecessor ${link.predecessorId} for ${id}`);
      if (!Number.isSafeInteger(link.lagDays)) throw new Error(`Invalid lag for ${link.predecessorId} → ${id}`);
      const offset = dependencyOffset(link, predecessor.durationDays, successor.durationDays);
      successor.predecessorLinks.push({ ...link, offset });
      predecessor.successorLinks.push({ successorId: id, type: link.type, lagDays: link.lagDays, offset });
    }
  }

  const remaining = new Map([...byId.values()].map((task) => [task.id, task.predecessorLinks.length]));
  const order = [...byId.values()].filter((task) => !remaining.get(task.id));
  let projectFinish = 0;

  for (const task of order) {
    task.earlyFinish = task.earlyStart + task.durationDays;
    projectFinish = Math.max(projectFinish, task.earlyFinish);
    for (const link of task.successorLinks) {
      const successor = byId.get(link.successorId);
      successor.earlyStart = Math.max(successor.earlyStart, task.earlyStart + link.offset);
      remaining.set(successor.id, remaining.get(successor.id) - 1);
      if (!remaining.get(successor.id)) order.push(successor);
    }
  }

  if (order.length !== byId.size) {
    throw new Error(`Dependency cycle blocks: ${[...remaining].filter(([, count]) => count).map(([id]) => id).join(', ')}`);
  }

  for (let index = order.length - 1; index >= 0; index -= 1) {
    const task = order[index];
    // Even a nonterminal SS/FF task must finish by the project finish.
    task.lateStart = projectFinish - task.durationDays;
    task.freeFloatDays = projectFinish - task.earlyFinish;
    for (const link of task.successorLinks) {
      const successor = byId.get(link.successorId);
      task.lateStart = Math.min(task.lateStart, successor.lateStart - link.offset);
      task.freeFloatDays = Math.min(task.freeFloatDays, successor.earlyStart - task.earlyStart - link.offset);
    }
    task.lateFinish = task.lateStart + task.durationDays;
    task.totalFloatDays = task.lateStart - task.earlyStart;
    task.isCritical = task.totalFloatDays <= 0;
    task.predecessorLinks = task.predecessorLinks.map(({ predecessorId, type, lagDays }) => ({ predecessorId, type, lagDays }));
    task.successorLinks = task.successorLinks.map(({ successorId, type, lagDays }) => ({ successorId, type, lagDays }));
  }

  function getChain(taskId, linksKey, idKey) {
    const seen = new Set([taskId]);
    const chain = [];
    const pending = [taskId];
    for (const id of pending) {
      for (const link of byId.get(id)?.[linksKey] || []) {
        const relatedId = link[idKey];
        if (seen.has(relatedId)) continue;
        seen.add(relatedId);
        pending.push(relatedId);
        chain.push(relatedId);
      }
    }
    return chain;
  }

  return {
    byId,
    projectFinish,
    topologicalOrder: order.map((task) => task.id),
    getUpstreamChain: (id) => getChain(id, 'predecessorLinks', 'predecessorId'),
    getDownstreamChain: (id) => getChain(id, 'successorLinks', 'successorId'),
  };
}

export function calculateScheduleCPM(rows, options) {
  return calculateCPM(rows.map((row) => row.task_id ? ({
    id: row.task_id,
    // The raw duration column does not consistently match the dated windows.
    durationDays: calendarDay(row.end_date) - calendarDay(row.start_date),
    predecessorLinks: parsePredecessorLinks(row.predecessor, row.predecessor_links),
  }) : row), options);
}
