// Card data rules: networks, Luhn, formatting, due dates. No DOM, so node tests can import it.

export const NETWORKS = {
  visa: 'Visa', mastercard: 'Mastercard', rupay: 'RuPay', amex: 'Amex',
  diners: 'Diners Club', discover: 'Discover', jcb: 'JCB', other: 'Other',
};

export const digits = (s) => String(s ?? '').replace(/\D/g, '');

/** Network from the card number's leading digits. Indian RuPay ranges are checked before overlapping global ones. */
export function detectNetwork(number) {
  const d = digits(number);
  if (!d) return 'other';
  const p = (n) => (d.length >= n ? Number(d.slice(0, n)) : -1);
  if (/^3[47]/.test(d)) return 'amex';
  if (d.startsWith('6011')) return 'discover';
  if (/^(60|6521|6522|81|82|508|353|356)/.test(d)) return 'rupay';
  if (/^3[689]/.test(d) || (p(3) >= 300 && p(3) <= 305)) return 'diners';
  if (d.startsWith('4')) return 'visa';
  if ((p(2) >= 51 && p(2) <= 55) || (p(4) >= 2221 && p(4) <= 2720)) return 'mastercard';
  if (d.startsWith('65') || (p(3) >= 644 && p(3) <= 649)) return 'discover';
  if (p(4) >= 3528 && p(4) <= 3589) return 'jcb';
  return 'other';
}

export function luhnValid(number) {
  const d = digits(number);
  if (d.length < 12) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = d.charCodeAt(d.length - 1 - i) - 48;
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}

export function cardNetwork(card) {
  return card.network || detectNetwork(card.number);
}

/** Groups as printed on the card: Amex 4-6-5, 14-digit Diners 4-6-4, otherwise blocks of 4. */
export function formatNumber(number, network = detectNetwork(number)) {
  const d = digits(number);
  let groups;
  if (network === 'amex' || (network === 'diners' && d.length === 14)) groups = [4, 6, 5];
  else groups = Array(Math.ceil(d.length / 4) || 1).fill(4);
  const out = [];
  let i = 0;
  for (const g of groups) { if (i >= d.length) break; out.push(d.slice(i, i + g)); i += g; }
  if (i < d.length) out.push(d.slice(i));
  return out.join(' ');
}

export const last4 = (number) => digits(number).slice(-4);

export function formatExpiry(m, y) {
  if (!m || !y) return '';
  return `${String(m).padStart(2, '0')}/${String(y % 100).padStart(2, '0')}`;
}

/** Parses "MM/YY", "MM/YYYY", "MMYY". Returns {m, y} with a 4-digit year, or null. */
export function parseExpiry(s) {
  const t = String(s ?? '').trim();
  let m, y;
  const a = t.match(/^(\d{1,2})\s*[/\-. ]\s*(\d{2}|\d{4})$/);
  const b = t.match(/^(\d{2})(\d{2})$/);
  if (a) { m = +a[1]; y = +a[2]; } else if (b) { m = +b[1]; y = +b[2]; } else return null;
  if (m < 1 || m > 12) return null;
  if (y < 100) y += 2000;
  return { m, y };
}

export function isExpired(m, y, today = new Date()) {
  if (!m || !y) return false;
  return y < today.getFullYear() || (y === today.getFullYear() && m < today.getMonth() + 1);
}

// ---- Due dates (local calendar dates, no time zone shifts) ----

const daysInMonth = (y, m0) => new Date(y, m0 + 1, 0).getDate();
const dateOnly = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const clampDay = (y, m0, day) => new Date(y, m0, Math.min(day, daysInMonth(y, m0)));

export function hasDue(card) {
  if (card.dueMode === 'day') return !!card.dueDay;
  if (card.dueMode === 'bill') return !!card.billDay && card.dueAfterBill != null && card.dueAfterBill !== '';
  return false;
}

/** The due date that belongs to the cycle starting in month (y, m0). */
function dueForMonth(card, y, m0) {
  if (card.dueMode === 'day') return clampDay(y, m0, +card.dueDay);
  const bill = clampDay(y, m0, +card.billDay);
  return new Date(bill.getFullYear(), bill.getMonth(), bill.getDate() + +card.dueAfterBill);
}

/** The next `count` due dates on or after `from` (a Date), in order. */
export function upcomingDues(card, from = new Date(), count = 1) {
  if (!hasDue(card)) return [];
  const start = dateOnly(from);
  const out = [];
  // Start a cycle back: a bill late last month can be due this month.
  let y = start.getFullYear(), m0 = start.getMonth() - 1;
  for (let guard = 0; out.length < count && guard < count + 24; guard++) {
    const d = dueForMonth(card, y, m0);
    if (d >= start && (!out.length || d > out[out.length - 1])) out.push(d);
    m0++; if (m0 > 11) { m0 = 0; y++; }
  }
  return out;
}

export const nextDue = (card, from = new Date()) => upcomingDues(card, from, 1)[0] ?? null;

export function daysUntil(date, from = new Date()) {
  return Math.round((dateOnly(date) - dateOnly(from)) / 86400000);
}

/** dd/mm/yyyy */
export function fmtDate(d) {
  if (!d) return '';
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

export const DEFAULT_REMIND_AT = 9 * 60; // 09:00

// ---- Paid bills, card expiry, annual fee, gift balance ----

export const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const fromIso = (s) => (s ? new Date(`${s}T00:00:00`) : null);

/** Has the bill due on `due` (a Date) been marked paid? */
export const isPaid = (card, due) => !!due && (card.paidDues ?? []).some((p) => p.due === isoDay(due));

/** The next due date that is not yet marked paid, within the next 3 cycles. */
export function nextUnpaidDue(card, from = new Date()) {
  return upcomingDues(card, from, 3).find((d) => !isPaid(card, d)) ?? null;
}

/** Last day of the card's expiry month, or null. */
export function cardExpiryEnd(card) {
  if (!card.expMonth || !card.expYear) return null;
  return new Date(card.expYear, card.expMonth, 0);
}

export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Next date the fee reminder fires: the 1st of the month before the fee month. */
export function nextFeeReminder(card, from = new Date()) {
  if (!card.feeMonth) return null;
  const start = dateOnly(from);
  for (let y = start.getFullYear(); y <= start.getFullYear() + 2; y++) {
    const d = new Date(y, card.feeMonth - 2, 1); // month index -1 rolls back a year correctly
    if (d >= start) return d;
  }
  return null;
}

/** True from the 1st of the month before the fee month to the end of the fee month. */
export function feeSoon(card, from = new Date()) {
  if (!card.feeMonth) return false;
  const t = dateOnly(from);
  for (const y of [t.getFullYear() - 1, t.getFullYear(), t.getFullYear() + 1]) {
    const startD = new Date(y, card.feeMonth - 2, 1), endD = new Date(y, card.feeMonth, 0);
    if (t >= startD && t <= endD) return true;
  }
  return false;
}

export function giftSpent(g) {
  return (g.spends ?? []).reduce((s, x) => s + (Number(x.amount) || 0), 0);
}

/** Remaining balance, or null if the face value is unknown. */
export function giftBalance(g) {
  if (g.amount == null || g.amount === '') return null;
  return Math.round((Number(g.amount) - giftSpent(g)) * 100) / 100;
}
