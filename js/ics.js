// Bill reminders as an .ics calendar file. The iPhone's Calendar app then alerts on its own,
// offline. Events carry only the card's label, never its number.

import { upcomingDues, DEFAULT_REMIND_AT } from './model.js';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
const esc = (s) => String(s).replace(/[\\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n');

/** RFC 5545 line folding at 75 octets. */
function fold(line) {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out = [];
  let cur = '', len = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (len + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; len = 0; }
    cur += ch; len += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

export function cardLabel(card) {
  return [card.bank, card.name].filter(Boolean).join(' ') || 'Credit card';
}

/** Calendar events for the next `months` due dates of every card that has a due date. */
export function buildIcs(cards, { from = new Date(), months = 12, now = new Date() } = {}) {
  const stamp = `${ymd(now)}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}00Z`;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Card Vault//Bill reminders//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Card bills'];
  let events = 0;
  for (const card of cards) {
    const at = card.remindAt ?? DEFAULT_REMIND_AT;
    const hh = pad(Math.floor(at / 60)), mm = pad(at % 60);
    const endMin = at + 15;
    const eh = pad(Math.floor(endMin / 60) % 24), em = pad(endMin % 60);
    const days = [...new Set((card.remindDays?.length ? card.remindDays : [0]).map(Number))].sort((a, b) => b - a);
    for (const due of upcomingDues(card, from, months)) {
      const day = ymd(due);
      lines.push(
        'BEGIN:VEVENT',
        `UID:${card.id}-${day}@card-vault`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${day}T${hh}${mm}00`,
        `DTEND:${day}T${endMin >= 1440 ? hh + mm : eh + em}00`,
        fold(`SUMMARY:${esc(`Pay ${cardLabel(card)} bill`)}`),
        fold(`DESCRIPTION:${esc('Credit card payment due today.')}`),
        'TRANSP:TRANSPARENT',
      );
      for (const n of days) {
        lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', fold(`DESCRIPTION:${esc(n ? `${cardLabel(card)} bill due in ${n} day${n > 1 ? 's' : ''}` : `${cardLabel(card)} bill due today`)}`),
          `TRIGGER:${n ? `-P${n}D` : 'PT0M'}`, 'END:VALARM');
      }
      lines.push('END:VEVENT');
      events++;
    }
  }
  lines.push('END:VCALENDAR');
  return { text: lines.join('\r\n') + '\r\n', events };
}
