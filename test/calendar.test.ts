import assert from 'node:assert/strict';
import { test } from 'node:test';
import { liveSession, nyTime, sessionOf, tokyoTime } from '../src/calendar.ts';

const at = (iso: string) => nyTime(Date.parse(iso));

test('a Tokyo night belongs to the New York day before it', () => {
  const t = at('2026-12-29T05:59:00+09:00');
  assert.equal(t.day, '2026-12-28');
  assert.equal(t.min, 15 * 60 + 59);
  assert.equal(tokyoTime(Date.parse('2026-12-28T14:30:00Z')), '2026-12-28 23:30:00');
});

test('the session opens at 9:30 and shuts at 16:00', () => {
  assert.equal(liveSession(at('2026-12-28T14:29:59Z')), null);
  assert.deepEqual(liveSession(at('2026-12-28T14:30:00Z')), { open: 570, close: 960 });
  assert.notEqual(liveSession(at('2026-12-28T20:59:59Z')), null);
  assert.equal(liveSession(at('2026-12-28T21:00:00Z')), null);
});

test('early close, holiday and weekend', () => {
  assert.equal(sessionOf('2026-12-24')?.close, 13 * 60);
  assert.equal(liveSession(at('2026-12-24T18:00:00Z')), null);
  assert.equal(sessionOf('2026-12-25'), null);
  assert.equal(sessionOf('2026-12-26'), null);
  assert.equal(sessionOf('2026-12-27'), null);
});

test('no day outside the race trades', () => {
  assert.notEqual(sessionOf('2026-12-31'), null);
  assert.equal(liveSession(at('2026-12-31T16:00:00Z')), null);
});

test('summer time moves the UTC hour, not the New York one', () => {
  assert.equal(at('2026-07-01T13:30:00Z').min, 570);
  assert.equal(at('2026-12-28T14:30:00Z').min, 570);
});
