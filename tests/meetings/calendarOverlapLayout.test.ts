import test from 'node:test';
import assert from 'node:assert/strict';
import type { MeetingData } from '../../src/components/Calendar/types';
import { computeOverlapLayers } from '../../src/components/Calendar/overlapLayout';
import { weekDragInsets } from '../../src/components/Calendar/weekInteraction';

function meeting(id: string, start_time: string, end_time: string): MeetingData {
  return { id, start_time, end_time } as MeetingData;
}

function widths(meetings: MeetingData[]) {
  return Object.fromEntries(computeOverlapLayers(meetings).map(({ meeting, leftPct, widthPct }) =>
    [meeting.id, { leftPct, widthPct }]));
}

test('back-to-back and isolated meetings use the full column', () => {
  assert.deepEqual(widths([meeting('a', '07:30', '09:00'), meeting('b', '09:00', '09:30'), meeting('c', '09:30', '12:30')]), {
    a: { leftPct: 0, widthPct: 100 }, b: { leftPct: 0, widthPct: 100 }, c: { leftPct: 0, widthPct: 100 },
  });
});

test('only actual overlapping groups divide the day column', () => {
  assert.deepEqual(widths([meeting('a', '08:00', '10:00'), meeting('b', '09:00', '11:00'), meeting('c', '13:00', '14:00')]), {
    a: { leftPct: 0, widthPct: 50 }, b: { leftPct: 50, widthPct: 50 }, c: { leftPct: 0, widthPct: 100 },
  });
});

test('three concurrent meetings are disjoint and fill the column', () => {
  const layouts = computeOverlapLayers([meeting('a', '08:00', '12:00'), meeting('b', '09:00', '11:00'), meeting('c', '10:00', '11:30')]);
  assert.equal(layouts.length, 3);
  assert.ok(layouts.every(x => Math.abs(x.widthPct - 100 / 3) < 1e-8));
  assert.ok(Math.abs(layouts.reduce((sum, x) => sum + x.widthPct, 0) - 100) < 1e-8);
  assert.ok(layouts[0].leftPct + layouts[0].widthPct <= layouts[1].leftPct + 1e-8);
  assert.ok(layouts[1].leftPct + layouts[1].widthPct <= layouts[2].leftPct + 1e-8);
});

test('removing the overlapping meeting restores a full width card', () => {
  const a = meeting('a', '08:00', '10:00');
  assert.equal(widths([a, meeting('b', '09:00', '10:30')]).a.widthPct, 50);
  assert.equal(widths([a]).a.widthPct, 100);
});

test('static card and drag preview use the same gap at every zoom', () => {
  assert.deepEqual(weekDragInsets(0, 0, 100), { right: 'calc(0% + 2px)', left: 'calc(0% + 2px)' });
  assert.deepEqual(weekDragInsets(0, 0, 50), { right: 'calc(0% + 2px)', left: 'calc(50% + 2px)' });
  assert.deepEqual(weekDragInsets(0, 50, 50), { right: 'calc(50% + 2px)', left: 'calc(0% + 2px)' });
});
