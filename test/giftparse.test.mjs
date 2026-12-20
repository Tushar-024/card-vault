import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGiftCards, parseDate } from '../js/giftparse.js';

const today = new Date(2026, 11, 20);

test('dates', () => {
  assert.equal(parseDate('31/12/2027'), '2027-12-31');
  assert.equal(parseDate('2027-06-30'), '2027-06-30');
  assert.equal(parseDate('15th Mar 2027'), '2027-03-15');
  assert.equal(parseDate('March 15, 2027'), '2027-03-15');
  assert.equal(parseDate('Dec 2027'), '2027-12-31');
  assert.equal(parseDate('31/02/2027'), '');
});

test('amazon claim code email', () => {
  const t = `Hi, you have received an Amazon Pay Gift Card worth ₹1,000.
Claim Code: AQ7X-K2LM9P-3RT4W
Valid till 19 Dec 2027`;
  const [c, ...rest] = parseGiftCards(t, today);
  assert.equal(rest.length, 0);
  assert.deepEqual(c, { brand: 'Amazon Pay', code: 'AQ7X-K2LM9P-3RT4W', pin: '', amount: 1000, expiry: '2027-12-19' });
});

test('amazon code without label', () => {
  const [c] = parseGiftCards('Your gift: AB12-CDEF34-GH56 for Rs. 500', today);
  assert.equal(c.code, 'AB12-CDEF34-GH56');
  assert.equal(c.amount, 500);
});

test('card number + pin', () => {
  const t = `Flipkart E-Gift Voucher
Card Number: 6001 2200 1234 5678
PIN: 123456
Amount: INR 2000
Expiry Date: 31/03/2027`;
  const [c] = parseGiftCards(t, today);
  assert.deepEqual(c, { brand: 'Flipkart', code: '6001220012345678', pin: '123456', amount: 2000, expiry: '2027-03-31' });
});

test('several cards in one email', () => {
  const t = `Myntra gift cards
Card No: 1111222233334444  PIN: 1111  Value: Rs 500
Card No: 5555666677778888  PIN: 2222  Value: Rs 1000
Valid for 12 months`;
  const cards = parseGiftCards(t, today);
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map((c) => [c.code, c.pin, c.amount, c.expiry]), [
    ['1111222233334444', '1111', 500, '2027-12-20'],
    ['5555666677778888', '2222', 1000, '2027-12-20'],
  ]);
});

test('unlabelled rows from a sheet', () => {
  const t = `Card Number\tPIN\tAmount\tExpiry
6001220012345678\t654321\t500\t31/12/2027
6001220087654321\t123987\t1000\t30/06/2027`;
  const cards = parseGiftCards(t, today);
  assert.deepEqual(cards.map((c) => [c.code, c.pin, c.amount, c.expiry]), [
    ['6001220012345678', '654321', 500, '2027-12-31'],
    ['6001220087654321', '123987', 1000, '2027-06-30'],
  ]);
});

test('pin code label is not read as a card code', () => {
  const t = 'Voucher Code: SWG9KX2M7Q  PIN code: 4321';
  const [c] = parseGiftCards(t, today);
  assert.equal(c.code, 'SWG9KX2M7Q');
  assert.equal(c.pin, '4321');
});

test('nothing found', () => {
  assert.deepEqual(parseGiftCards('hello there', today), []);
  assert.deepEqual(parseGiftCards('', today), []);
});
