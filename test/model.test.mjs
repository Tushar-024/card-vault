import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectNetwork, luhnValid, formatNumber, parseExpiry, upcomingDues, nextDue, fmtDate } from '../js/model.js';

test('network detection', () => {
  assert.equal(detectNetwork('4111 1111 1111 1111'), 'visa');
  assert.equal(detectNetwork('5500 0000 0000 0004'), 'mastercard');
  assert.equal(detectNetwork('2221000000000009'), 'mastercard');
  assert.equal(detectNetwork('378282246310005'), 'amex');
  assert.equal(detectNetwork('6011111111111117'), 'discover');
  assert.equal(detectNetwork('6521123456789012'), 'rupay');
  assert.equal(detectNetwork('6074123456789012'), 'rupay');
  assert.equal(detectNetwork('8172123456789012'), 'rupay');
  assert.equal(detectNetwork('36227206271667'), 'diners');
  assert.equal(detectNetwork('3589111333300000'), 'jcb');
  assert.equal(detectNetwork(''), 'other');
});

test('luhn', () => {
  assert.ok(luhnValid('4111 1111 1111 1111'));
  assert.ok(luhnValid('378282246310005'));
  assert.ok(!luhnValid('4111 1111 1111 1112'));
  assert.ok(!luhnValid('1234'));
});

test('formatting', () => {
  assert.equal(formatNumber('4111111111111111'), '4111 1111 1111 1111');
  assert.equal(formatNumber('378282246310005'), '3782 822463 10005');
  assert.equal(formatNumber('36227206271667'), '3622 720627 1667');
});

test('expiry parsing', () => {
  assert.deepEqual(parseExpiry('08/29'), { m: 8, y: 2029 });
  assert.deepEqual(parseExpiry('8/2029'), { m: 8, y: 2029 });
  assert.deepEqual(parseExpiry('0829'), { m: 8, y: 2029 });
  assert.equal(parseExpiry('13/29'), null);
});

const d = (y, m, day) => new Date(y, m - 1, day);

test('fixed due day, clamped to month end', () => {
  const card = { dueMode: 'day', dueDay: 31 };
  assert.equal(fmtDate(nextDue(card, d(2027, 2, 10))), '28/02/2027');
  assert.equal(fmtDate(nextDue(card, d(2027, 3, 1))), '31/03/2027');
  const c5 = { dueMode: 'day', dueDay: 5 };
  assert.equal(fmtDate(nextDue(c5, d(2026, 12, 5))), '05/12/2026');
  assert.equal(fmtDate(nextDue(c5, d(2026, 12, 6))), '05/01/2027');
});

test('due from bill day', () => {
  const card = { dueMode: 'bill', billDay: 25, dueAfterBill: 20 };
  // Bill 25/11 → due 15/12; bill 25/12 → due 14/01.
  assert.equal(fmtDate(nextDue(card, d(2026, 12, 10))), '15/12/2026');
  assert.equal(fmtDate(nextDue(card, d(2026, 12, 16))), '14/01/2027');
  const list = upcomingDues(card, d(2026, 12, 1), 3).map(fmtDate);
  assert.deepEqual(list, ['15/12/2026', '14/01/2027', '14/02/2027']);
});

test('no due set', () => {
  assert.equal(nextDue({ dueMode: null }), null);
  assert.equal(nextDue({ dueMode: 'bill', billDay: 3 }), null);
});
