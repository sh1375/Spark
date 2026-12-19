import assert from 'node:assert/strict';
import test from 'node:test';
import { readRouteContext, readSparkEntry, routeUrl, sameRoute, stateWithEntry, type SparkEntry } from '../../src/app/navigation/historyState.ts';

type Page = 'calendar' | 'minutes-detail' | 'minutes-edit' | 'minutes-new' | 'minutes-approvals';
const pages = new Set<Page>(['calendar', 'minutes-detail', 'minutes-edit', 'minutes-new', 'minutes-approvals']);
const landing: SparkEntry<Page> = { flow: 'one', user: 'u1', position: 1, page: 'calendar', kind: 'page', context: {} };

test('only the contextual parameters for the destination are retained', () => {
  const url = 'https://spark.example/?mpage=minutes-edit&meeting=m&minute=a&mtab=history';
  assert.deepEqual(readRouteContext(url, 'minutes-edit'), { minute: 'a' });
  assert.deepEqual(readRouteContext(url, 'minutes-detail'), { minute: 'a', mtab: 'history' });
  assert.deepEqual(readRouteContext(url, 'minutes-new'), { meeting: 'm' });
  assert.deepEqual(readRouteContext(url, 'minutes-approvals'), {});
});

test('returning to the source entry restores its record, not the prewritten destination', () => {
  const live = 'https://spark.example/?minute=b&mtab=approvals&other=keep#top';
  const restored = new URL(routeUrl(live, { minute: 'a', mtab: 'history' }, 'minutes-detail'));
  assert.equal(restored.searchParams.get('minute'), 'a');
  assert.equal(restored.searchParams.get('mtab'), 'history');
  assert.equal(restored.searchParams.get('other'), 'keep');
  assert.equal(restored.hash, '#top');
});

test('legacy admin path and stale detail context are normalized without touching unrelated parameters', () => {
  assert.equal(routeUrl('https://spark.example/admin/?mpage=x&minute=a&print=1&foo=1', {}, 'calendar'), 'https://spark.example/?foo=1');
});

test('history entries cannot be reused for a different logged-in account', () => {
  const state = stateWithEntry({ unrelated: true }, landing);
  assert.equal(state.unrelated, true);
  assert.deepEqual(readSparkEntry(state, pages, 'u1'), landing);
  assert.equal(readSparkEntry(state, pages, 'u2'), null);
  assert.equal(readSparkEntry(stateWithEntry(null, { ...landing, position: -1 }), pages, 'u1'), null);
});

test('route equality distinguishes records and tabs but not overlays or history positions', () => {
  const detail: SparkEntry<Page> = { ...landing, page: 'minutes-detail', context: { minute: 'a' } };
  assert.equal(sameRoute(detail, { ...detail, position: 4, kind: 'overlay', overlay: 'dialog' }), true);
  assert.equal(sameRoute(detail, { ...detail, context: { minute: 'b' } }), false);
  assert.equal(sameRoute(detail, { ...detail, context: { minute: 'a', mtab: 'history' } }), false);
});
