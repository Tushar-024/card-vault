import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIcs } from '../js/ics.js';

const from = new Date(2026, 11, 20);
const now = new Date(Date.UTC(2026, 11, 20, 8, 0));

test('bill events with alarms and no card number', () => {
  const card = { id: 'c1', bank: 'HDFC Bank', name: 'Regalia', number: '4111111111111111', dueMode: 'day', dueDay: 5, remindDays: [3, 0], remindAt: 600 };
  const { text, counts } = buildIcs({ cards: [card, { id: 'c2', number: '5500000000000004' }] }, { from, months: 3, now });
  assert.equal(counts.bills, 3);
  assert.match(text, /DTSTART:20270105T100000/);
  assert.match(text, /DTSTART:20270305T100000/);
  assert.match(text, /SUMMARY:Pay HDFC Bank Regalia bill/);
  assert.match(text, /TRIGGER:-P3D/);
  assert.match(text, /TRIGGER:PT0M/);
  assert.doesNotMatch(text, /4111|1111/);
  assert.ok(text.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75));
});

test('paid bills are left out', () => {
  const card = { id: 'c1', dueMode: 'day', dueDay: 5, paidDues: [{ due: '2027-01-05', at: 1 }] };
  const { text, counts } = buildIcs({ cards: [card] }, { from, months: 3, now });
  assert.equal(counts.bills, 2);
  assert.doesNotMatch(text, /DTSTART:20270105/);
});

test('annual fee, card expiry and gift card expiry', () => {
  const card = { id: 'c1', bank: 'SBI Card', name: 'Elite', expMonth: 2, expYear: 2027, feeMonth: 3, annualFee: 4999, feeWaiverSpend: 1000000 };
  const gifts = [
    { id: 'g1', brand: 'Myntra', amount: 500, spends: [{ amount: 200 }], expiry: '2027-01-31' },
    { id: 'g2', brand: 'Old', amount: 500, expiry: '2026-11-01' },
    { id: 'g3', brand: 'Spent', amount: 500, spends: [{ amount: 500 }], expiry: '2027-05-01' },
  ];
  const { text, counts } = buildIcs({ cards: [card], gifts }, { from, now });
  assert.deepEqual(counts, { bills: 0, fees: 1, expiry: 1, gifts: 1 });
  assert.match(text, /DTSTART:20270201T090000/); // fee: 1st of Feb for a March fee
  assert.match(text, /annual fee is charged in March/);
  assert.match(text, /DTSTART:20270129T090000/); // expiry 28/02/2027 minus 30 days
  assert.match(text, /DTSTART:20270124T090000/); // gift 31/01 minus 7 days
  assert.match(text, /Myntra ₹300 gift card/);
});
