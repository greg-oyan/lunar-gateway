import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSchedulePayload } from '../schedule/server.mjs';
import { calendarDay, calculateCPM, dependencyOffset, parsePredecessorLinks } from '../schedule/cpm.js';

const task = (id, durationDays, ...predecessorLinks) => ({ id, durationDays, predecessorLinks });
const link = (predecessorId, type = 'FS', lagDays = 0) => ({ predecessorId, type, lagDays });
const dates = (network, id) => {
  const { earlyStart, earlyFinish, lateStart, lateFinish, totalFloatDays, freeFloatDays, isCritical } = network.byId.get(id);
  return [earlyStart, earlyFinish, lateStart, lateFinish, totalFloatDays, freeFloatDays, isCritical];
};

test('FS chain computes both passes and chain lookup regardless of input order', () => {
  const network = calculateCPM([task('C', 2, link('B')), task('B', 4, link('A')), task('A', 3)]);
  assert.equal(network.projectFinish, 9);
  assert.deepEqual(dates(network, 'A'), [0, 3, 0, 3, 0, 0, true]);
  assert.deepEqual(dates(network, 'B'), [3, 7, 3, 7, 0, 0, true]);
  assert.deepEqual(dates(network, 'C'), [7, 9, 7, 9, 0, 0, true]);
  assert.deepEqual(network.getUpstreamChain('C'), ['B', 'A']);
  assert.deepEqual(network.getDownstreamChain('A'), ['B', 'C']);
  assert.deepEqual(network.getDownstreamChain('C'), []);
});

test('a diamond gives the short branch slack and the merge follows the longer branch', () => {
  const network = calculateCPM([
    task('A', 2), task('B', 7, link('A')), task('C', 3, link('A')),
    task('D', 0, link('B'), link('C')),
  ]);
  assert.deepEqual(dates(network, 'C'), [2, 5, 6, 9, 4, 4, false]);
  assert.deepEqual(dates(network, 'D'), [9, 9, 9, 9, 0, 0, true]);
  assert.deepEqual(network.getDownstreamChain('A'), ['B', 'C', 'D']);
});

test('SS lag constrains starts while an overlapping nonterminal may still drive project finish', () => {
  const network = calculateCPM([task('A', 10), task('B', 4, link('A', 'SS', 2))]);
  assert.equal(network.projectFinish, 10);
  assert.deepEqual(dates(network, 'A'), [0, 10, 0, 10, 0, 0, true]);
  assert.deepEqual(dates(network, 'B'), [2, 6, 6, 10, 4, 4, false]);
});

test('positive FF lag constrains finishes and negative FS lag permits overlap', () => {
  const network = calculateCPM([
    task('A', 10), task('B', 6, link('A', 'FF', 2)), task('C', 5, link('B', 'FS', -3)),
  ]);
  assert.deepEqual(dates(network, 'B'), [6, 12, 6, 12, 0, 0, true]);
  assert.deepEqual(dates(network, 'C'), [9, 14, 9, 14, 0, 0, true]);
});

test('dangling branches share the finish; free float can differ from total float', () => {
  const network = calculateCPM([task('A', 2), task('B', 3, link('A')), task('C', 10), task('D', 1)]);
  assert.deepEqual(dates(network, 'A'), [0, 2, 5, 7, 5, 0, false]);
  assert.deepEqual(dates(network, 'B'), [2, 5, 7, 10, 5, 5, false]);
  assert.deepEqual(dates(network, 'D'), [0, 1, 9, 10, 9, 9, false]);
});

test('empty networks are valid; broken links and cycles report errors', () => {
  const network = calculateCPM([]);
  assert.equal(network.projectFinish, 0);
  assert.deepEqual(network.getUpstreamChain('missing'), []);
  assert.throws(() => calculateCPM([task('A', 1, link('B'))]), /Unknown predecessor B for A/);
  assert.throws(() => calculateCPM([task('A', 1, link('B')), task('B', 1, link('A'))]), /Dependency cycle/);
});

test('legacy predecessors default to FS+0 without allowing classified links to drop an ID', () => {
  assert.deepEqual(parsePredecessorLinks('A B'), [link('A'), link('B')]);
  assert.deepEqual(parsePredecessorLinks('', ''), []);
  assert.deepEqual(parsePredecessorLinks('A B', 'A:SS+20 B:FF-2'), [link('A', 'SS', 20), link('B', 'FF', -2)]);
  assert.throws(() => parsePredecessorLinks('A', 'A:SF+0'), /Invalid classified dependency/);
  assert.throws(() => parsePredecessorLinks('A B', 'A:SS+20'), /do not match/);
});

test('Gateway has 207 date-consistent links and a continuous driving path', async () => {
  const { tasks } = await buildSchedulePayload();
  const byId = new Map(tasks.map((activity) => [activity.id, activity]));
  assert.equal(byId.size, 165);
  assert.equal(tasks.flatMap((activity) => activity.predecessorLinks).length, 207);
  assert.equal(tasks.filter((activity) => !activity.successorLinks.length).length, 31);
  for (const activity of tasks) {
    assert.ok(Number.isFinite(activity.totalFloatDays) && activity.totalFloatDays >= 0, activity.id);
    for (const incoming of activity.predecessorLinks) {
      const predecessor = byId.get(incoming.predecessorId);
      const offset = dependencyOffset(incoming, predecessor.durationDays, activity.durationDays);
      assert.ok(calendarDay(activity.startDate) >= calendarDay(predecessor.startDate) + offset, `${predecessor.id} → ${activity.id}`);
    }
  }
  const critical = tasks.filter((activity) => activity.isCritical);
  assert.ok(critical.some((activity) => activity.earlyStart === 0));
  const finish = Math.max(...tasks.map((activity) => activity.earlyFinish));
  for (const activity of critical) {
    if (activity.earlyStart !== 0) {
      assert.ok(activity.predecessorLinks.some((incoming) => {
        const predecessor = byId.get(incoming.predecessorId);
        return predecessor.isCritical && activity.earlyStart === predecessor.earlyStart + dependencyOffset(incoming, predecessor.durationDays, activity.durationDays);
      }), `${activity.id} must have a driving critical predecessor`);
    }
    if (activity.earlyFinish !== finish) {
      assert.ok(activity.successorLinks.some((outgoing) => {
        const successor = byId.get(outgoing.successorId);
        return successor.isCritical && successor.earlyStart === activity.earlyStart + dependencyOffset(outgoing, activity.durationDays, successor.durationDays);
      }), `${activity.id} must have a driving critical successor`);
    }
  }
});
