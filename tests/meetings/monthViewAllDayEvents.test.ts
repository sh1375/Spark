import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MonthView } from '../../src/components/Calendar/MonthView';
import type { CalendarViewProps } from '../../src/components/Calendar/CalendarViewTypes';

type AllDayEvent = { id: string; title: string; type: string };
function renderMonth(events: AllDayEvent[]) {
  const calls: number[][] = [];
  const props = {
    mainMonthDays: [null, 8, 9, 10],
    currentJy: 1405, currentJm: 9,
    isToday: () => false, isSelected: () => false,
    getOccasionsForDay: () => [],
    getAllDayEventsForDay: (jy: number, jm: number, jd: number) => {
      calls.push([jy, jm, jd]);
      return jy === 1405 && jm === 9 && jd === 9 ? events : [];
    },
    getMeetings: (_jy: number, _jm: number, jd: number) => jd === 9
      ? [{ id: 'm1', subject: 'Timed meeting', start_time: '10:00' }] : [],
    getMeetingColor: () => '#123456', toFarsiTime: (t: string) => t,
  } as unknown as CalendarViewProps;
  return { html: renderToStaticMarkup(createElement(MonthView, props)), calls };
}

test('monthly view displays saved all-day events on the correct Jalali date alongside timed meetings', () => {
  const { html, calls } = renderMonth([
    { id: 'e1', title: 'All-day meeting', type: 'meeting' },
    { id: 'e2', title: 'Annual leave', type: 'leave' },
  ]);
  assert.deepEqual(calls, [[1405, 9, 8], [1405, 9, 9], [1405, 9, 10]]);
  assert.ok(html.includes('All-day meeting'));
  assert.ok(html.includes('Annual leave'));
  assert.ok(html.includes('Timed meeting'));
});

test('monthly view indicates additional all-day events without hiding timed meetings', () => {
  const { html } = renderMonth([
    { id: 'e1', title: 'First all-day', type: 'other' },
    { id: 'e2', title: 'Second all-day', type: 'leave' },
    { id: 'e3', title: 'Hidden all-day', type: 'meeting' },
  ]);
  assert.ok(html.includes('First all-day'));
  assert.ok(html.includes('Second all-day'));
  assert.ok(!html.includes('Hidden all-day'));
  assert.ok(html.includes('+۱ مورد دیگر'));
  assert.ok(html.includes('Timed meeting'));
});
