import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIcs } from '../js/ics.js';

test('calendar file has events with alarms and no card number', () => {
  const card = { id: 'c1', bank: 'HDFC Bank', name: 'Regalia', number: '4111111111111111', dueMode: 'day', dueDay: 5, remindDays: [3, 0], remindAt: 600 };
  const { text, events } = buildIcs([card, { id: 'c2', number: '5500000000000004' }], { from: new Date(2026, 11, 20), months: 3, now: new Date(Date.UTC(2026, 11, 20, 8, 0)) });
  assert.equal(events, 3);
  assert.match(text, /DTSTART:20270105T100000/);
  assert.match(text, /DTSTART:20270305T100000/);
  assert.match(text, /SUMMARY:Pay HDFC Bank Regalia bill/);
  assert.match(text, /TRIGGER:-P3D/);
  assert.match(text, /TRIGGER:PT0M/);
  assert.doesNotMatch(text, /4111|1111/);
  assert.ok(text.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75));
});
