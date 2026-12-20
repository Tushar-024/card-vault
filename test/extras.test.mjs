import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextUnpaidDue, isPaid, nextFeeReminder, feeSoon, giftBalance, cardExpiryEnd, fmtDate, nextDue } from '../js/model.js';
import { code128Values, code128Bits, ean13Bits, eanCheckDigit, ean13Normalize, qrMatrix, validate } from '../js/barcode.js';

const d = (y, m, day) => new Date(y, m - 1, day);

test('paid bills', () => {
  const card = { dueMode: 'day', dueDay: 5, paidDues: [{ due: '2027-01-05', at: 1 }] };
  assert.ok(isPaid(card, nextDue(card, d(2026, 12, 20))));
  assert.equal(fmtDate(nextUnpaidDue(card, d(2026, 12, 20))), '05/02/2027');
});

test('annual fee reminder', () => {
  assert.equal(fmtDate(nextFeeReminder({ feeMonth: 3 }, d(2026, 12, 20))), '01/02/2027');
  assert.equal(fmtDate(nextFeeReminder({ feeMonth: 1 }, d(2026, 12, 20))), '01/12/2027');
  assert.equal(fmtDate(nextFeeReminder({ feeMonth: 1 }, d(2026, 11, 20))), '01/12/2026');
  assert.ok(feeSoon({ feeMonth: 1 }, d(2026, 12, 20)));
  assert.ok(feeSoon({ feeMonth: 1 }, d(2027, 1, 31)));
  assert.ok(!feeSoon({ feeMonth: 3 }, d(2026, 12, 20)));
  assert.equal(nextFeeReminder({}), null);
});

test('card expiry end', () => {
  assert.equal(fmtDate(cardExpiryEnd({ expMonth: 2, expYear: 2028 })), '29/02/2028');
});

test('gift balance', () => {
  assert.equal(giftBalance({ amount: 1000, spends: [{ amount: 250.5 }, { amount: 100 }] }), 649.5);
  assert.equal(giftBalance({ amount: null }), null);
  assert.equal(giftBalance({ amount: 500 }), 500);
});

test('code 128', () => {
  // "PJJ123C" in set B: 104 + 48·1 + 42·2 + 42·3 + 17·4 + 18·5 + 19·6 + 35·7 = 879; 879 mod 103 = 55.
  const v = code128Values('PJJ123C');
  assert.equal(v[0], 104);
  assert.equal(v[v.length - 2], 55);
  // All digits, even length → set C pairs.
  assert.deepEqual(code128Values('123456').slice(0, 4), [105, 12, 34, 56]);
  const bits = code128Bits('ABC');
  assert.equal(bits.length, 11 * 5 + 13);
  assert.throws(() => code128Values('₹50'));
});

test('ean-13', () => {
  assert.equal(eanCheckDigit('400638133393'), '1');
  assert.equal(ean13Normalize('400638133393'), '4006381333931');
  assert.throws(() => ean13Normalize('4006381333932'));
  assert.equal(ean13Bits('4006381333931').length, 95);
});

test('qr', () => {
  const m = qrMatrix('LOYALTY-123456');
  assert.equal(m.length, m[0].length);
  assert.ok(m.length >= 21);
  assert.equal(m[0][0], true); // finder pattern corner
  assert.doesNotThrow(() => validate('qr', 'x'));
});
