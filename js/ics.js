// Reminders as an .ics calendar file. The iPhone's Calendar app then alerts on its own, offline.
// Events carry only labels (bank, card name, brand), never a card number, CVV, code or PIN.
//   bills   next 12 due dates per card (skipping ones marked paid), alarms per the card's settings
//   fees    1st of the month before the annual-fee month
//   expiry  30 days before a card's expiry month ends
//   gifts   7 days before a gift card expires

import {
  upcomingDues, isPaid, isoDay, cardExpiryEnd, nextFeeReminder, giftBalance, fromIso, fmtDate,
  MONTH_NAMES, DEFAULT_REMIND_AT,
} from './model.js';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
const esc = (s) => String(s).replace(/[\\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** RFC 5545 line folding at 75 octets. */
function fold(line) {
  const te = new TextEncoder();
  if (te.encode(line).length <= 75) return line;
  const out = [];
  let cur = '', len = 0;
  for (const ch of line) {
    const n = te.encode(ch).length;
    if (len + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; len = 0; }
    cur += ch; len += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

export function cardLabel(card) {
  return [card.bank, card.name].filter(Boolean).join(' ') || 'Credit card';
}

const dateOnly = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

export function buildIcs({ cards = [], gifts = [] }, { from = new Date(), months = 12, now = new Date() } = {}) {
  const today = dateOnly(from);
  const stamp = `${ymd(now)}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}00Z`;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Card Vault//Reminders//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Card Vault'];
  const counts = { bills: 0, fees: 0, expiry: 0, gifts: 0 };

  const event = ({ uid, day, at = DEFAULT_REMIND_AT, summary, description, alarms }) => {
    const hh = pad(Math.floor(at / 60)), mm = pad(at % 60);
    const end = Math.min(at + 15, 1439);
    lines.push('BEGIN:VEVENT', `UID:${uid}@card-vault`, `DTSTAMP:${stamp}`,
      `DTSTART:${ymd(day)}T${hh}${mm}00`, `DTEND:${ymd(day)}T${pad(Math.floor(end / 60))}${pad(end % 60)}00`,
      fold(`SUMMARY:${esc(summary)}`), fold(`DESCRIPTION:${esc(description)}`), 'TRANSP:TRANSPARENT');
    for (const [trigger, text] of alarms) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', fold(`DESCRIPTION:${esc(text)}`), `TRIGGER:${trigger}`, 'END:VALARM');
    lines.push('END:VEVENT');
  };

  for (const card of cards) {
    const label = cardLabel(card);
    const at = card.remindAt ?? DEFAULT_REMIND_AT;
    const days = [...new Set((card.remindDays?.length ? card.remindDays : [0]).map(Number))].sort((a, b) => b - a);
    for (const due of upcomingDues(card, today, months)) {
      if (isPaid(card, due)) continue;
      event({
        uid: `${card.id}-${ymd(due)}`, day: due, at,
        summary: `Pay ${label} bill`, description: 'Credit card payment due today.',
        alarms: days.map((n) => [n ? `-P${n}D` : 'PT0M', n ? `${label} bill due in ${n} day${n > 1 ? 's' : ''}` : `${label} bill due today`]),
      });
      counts.bills++;
    }

    const fee = nextFeeReminder(card, today);
    if (fee) {
      const amount = card.annualFee ? `${inr(card.annualFee)} ` : '';
      const waiver = card.feeWaiverSpend ? ` It is waived if you spend ${inr(card.feeWaiverSpend)} in the card year: check your spend.` : '';
      event({
        uid: `${card.id}-fee-${ymd(fee)}`, day: fee, at,
        summary: `${label}: annual fee next month`,
        description: `The ${amount}annual fee is charged in ${MONTH_NAMES[card.feeMonth - 1]}.${waiver}`,
        alarms: [['PT0M', `${label} annual fee due in ${MONTH_NAMES[card.feeMonth - 1]}`]],
      });
      counts.fees++;
    }

    const expEnd = cardExpiryEnd(card);
    if (expEnd && expEnd >= today) {
      let day = new Date(expEnd.getFullYear(), expEnd.getMonth(), expEnd.getDate() - 30);
      if (day < today) day = today;
      event({
        uid: `${card.id}-expiry-${ymd(expEnd)}`, day, at,
        summary: `${label} card expires ${fmtDate(expEnd)}`,
        description: 'Check the replacement card has arrived, then update it in Card Vault.',
        alarms: [['PT0M', `${label} card expires on ${fmtDate(expEnd)}`]],
      });
      counts.expiry++;
    }
  }

  for (const g of gifts) {
    const exp = fromIso(g.expiry);
    const bal = giftBalance(g);
    if (!exp || exp < today || g.used || (bal != null && bal <= 0)) continue;
    let day = new Date(exp.getFullYear(), exp.getMonth(), exp.getDate() - 7);
    if (day < today) day = today;
    const what = `${g.brand || 'Gift card'}${bal != null ? ` ${inr(bal)}` : ''}`;
    event({
      uid: `${g.id}-gift-${isoDay(exp)}`, day,
      summary: `${what} gift card expires ${fmtDate(exp)}`,
      description: 'Use it before it expires.',
      alarms: [['PT0M', `${what} gift card expires on ${fmtDate(exp)}`]],
    });
    counts.gifts++;
  }

  lines.push('END:VCALENDAR');
  const events = counts.bills + counts.fees + counts.expiry + counts.gifts;
  return { text: lines.join('\r\n') + '\r\n', events, counts };
}
