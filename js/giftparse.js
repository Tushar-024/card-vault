// Pulls gift cards out of pasted voucher text (emails, SMS, vendor sheets).
// Returns [{ brand, code, pin, amount, expiry }] with expiry as YYYY-MM-DD or ''.

export const BRANDS = [
  'Amazon Pay', 'Amazon', 'Flipkart', 'Myntra', 'Ajio', 'Nykaa', 'Tata CLiQ', 'Tata Neu', 'Croma',
  'Reliance Digital', 'Reliance Trends', 'BigBasket', 'Swiggy', 'Zomato', 'Blinkit', 'Zepto',
  'Uber', 'Ola', 'MakeMyTrip', 'Cleartrip', 'Yatra', 'Goibibo', 'BookMyShow', 'PVR', 'INOX',
  'Starbucks', "Domino's", 'Pizza Hut', 'McDonald', 'KFC', 'Barbeque Nation', 'Shoppers Stop',
  'Lifestyle', 'Pantaloons', 'Westside', 'Max Fashion', 'Decathlon', 'IKEA', 'Pepperfry',
  'Tanishq', 'Titan', 'CaratLane', 'Apple', 'Google Play', 'Lenskart', 'Pluxee', 'Sodexo',
  'Zingoy', 'Woohoo', 'Hamleys', 'Marks & Spencer', 'H&M', 'Zara', 'Levi', 'Nike', 'Adidas', 'Puma',
];

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const lastDay = (y, m) => new Date(y, m, 0).getDate();

function validDate(y, m, d) {
  return m >= 1 && m <= 12 && d >= 1 && d <= lastDay(y, m) && y >= 2000 && y < 2200;
}

/** One date in many shapes. Numeric dates are read day first (Indian order). */
export function parseDate(s) {
  const t = s.trim().replace(/(\d)(st|nd|rd|th)\b/gi, '$1');
  let m;
  if ((m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) {
    if (validDate(+m[1], +m[2], +m[3])) return iso(+m[1], +m[2], +m[3]);
  }
  if ((m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/))) {
    let y = +m[3]; if (y < 100) y += 2000;
    if (validDate(y, +m[2], +m[1])) return iso(y, +m[2], +m[1]);
  }
  if ((m = t.match(/^(\d{1,2})[\s\-/]*([a-z]{3,9})[,.\s\-/]*(\d{2,4})/i))) {
    const mo = MONTHS[m[2].slice(0, 4).toLowerCase()] ?? MONTHS[m[2].slice(0, 3).toLowerCase()];
    let y = +m[3]; if (y < 100) y += 2000;
    if (mo && validDate(y, mo, +m[1])) return iso(y, mo, +m[1]);
  }
  if ((m = t.match(/^([a-z]{3,9})[\s.]*(\d{1,2}),?\s*(\d{4})/i))) {
    const mo = MONTHS[m[1].slice(0, 4).toLowerCase()] ?? MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mo && validDate(+m[3], mo, +m[2])) return iso(+m[3], mo, +m[2]);
  }
  if ((m = t.match(/^([a-z]{3,9})[\s\-/,]*(\d{4})/i))) { // "Dec 2027" = end of that month
    const mo = MONTHS[m[1].slice(0, 4).toLowerCase()] ?? MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mo) return iso(+m[2], mo, lastDay(+m[2], mo));
  }
  return '';
}

const DATE_SHAPE = String.raw`(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}(?:st|nd|rd|th)?[\s\-/]*[A-Za-z]{3,9}[,.\s\-/]*\d{2,4}|[A-Za-z]{3,9}[\s.]*\d{1,2},?\s*\d{4}|[A-Za-z]{3,9}[\s\-/,]*\d{4})`;
const EXPIRY_LABEL = String.raw`(?:valid\s*(?:till|until|upto|up\s*to|thru|through)|expir(?:y|es|ation)(?:\s*date)?(?:\s*on)?|validity(?:\s*date)?|exp\.?\s*date|use\s*by|redeem\s*by)`;

function findExpiries(text, today) {
  const out = [];
  const re = new RegExp(EXPIRY_LABEL + String.raw`\s*[:\-–]?\s*(?:on\s*)?` + DATE_SHAPE, 'gi');
  for (const m of text.matchAll(re)) { const d = parseDate(m[1]); if (d) out.push(d); }
  if (!out.length) {
    const rel = text.match(/valid(?:ity)?\s*(?:for|of)?\s*:?\s*(\d{1,3})\s*(day|month|year)s?/i);
    if (rel) {
      const n = +rel[1];
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      if (/day/i.test(rel[2])) d.setDate(d.getDate() + n);
      else if (/month/i.test(rel[2])) d.setMonth(d.getMonth() + n);
      else d.setFullYear(d.getFullYear() + n);
      out.push(iso(d.getFullYear(), d.getMonth() + 1, d.getDate()));
    }
  }
  return out;
}

function findAmounts(text) {
  const out = [];
  const re = /(?:₹|\brs\.?|\binr)\s*([\d,]+(?:\.\d{1,2})?)|(?:amount|value|denomination|worth|balance)\s*(?:of)?\s*[:\-]?\s*(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d{1,2})?)/gi;
  for (const m of text.matchAll(re)) {
    const n = Number((m[1] ?? m[2]).replace(/,/g, ''));
    if (n > 0 && n < 10_000_000) out.push(n);
  }
  return out;
}

export function findBrand(text) {
  const low = text.toLowerCase();
  let best = '', at = Infinity;
  for (const b of BRANDS) {
    const i = low.indexOf(b.toLowerCase());
    // Earliest mention wins; on a tie, the longer name ("Amazon Pay" over "Amazon").
    if (i >= 0 && (i < at || (i === at && b.length > best.length))) { best = b; at = i; }
  }
  return best;
}

const PIN_LABEL = /\b(?:card\s*pin|gift\s*card\s*pin|voucher\s*pin|pin(?:\s*(?:no\.?|number|code))?|security\s*code|secret\s*code|activation\s*code)\b\s*[:\-#=]?\s*([A-Za-z0-9]{4,12})\b/gi;
const CODE_LABEL = /\b(?:claim\s*code|e?-?gift\s*card\s*(?:code|number|no\.?|#)|voucher\s*(?:code|number|no\.?)|card\s*(?:number|no\.?|#)|redemption\s*code|coupon\s*code|gift\s*code|code)\b\s*[:\-#=]?\s*([A-Za-z0-9](?:[A-Za-z0-9]|[\- ](?=[A-Za-z0-9])){5,30})/gi;
const AMAZON_CODE = /\b[A-Z0-9]{4}-[A-Z0-9]{6}-[A-Z0-9]{4,5}\b/g;

const cleanCode = (c) => c.trim().replace(/\s+/g, ' ').replace(/^(\d+(?: \d+)+)$/, (s) => s.replace(/ /g, '')).toUpperCase();
const looksLikeCode = (c) => /\d/.test(c) && c.replace(/[\s-]/g, '').length >= 6;

/** Text with the given [start, end) spans blanked out, keeping offsets. */
function blank(text, spans) {
  const a = text.split('');
  for (const [s, e] of spans) for (let i = s; i < e; i++) a[i] = a[i] === '\n' ? '\n' : ' ';
  return a.join('');
}

export function parseGiftCards(text, today = new Date()) {
  const src = String(text ?? '').replace(/\r/g, '');
  if (!src.trim()) return [];
  const brand = findBrand(src);
  const expiries = findExpiries(src, today);
  const amounts = findAmounts(src);

  // Labelled PINs first, so "PIN code: 1234" is never read as a card code.
  const pins = [], pinSpans = [];
  for (const m of src.matchAll(PIN_LABEL)) {
    if (!/\d/.test(m[1])) continue;
    pins.push({ at: m.index, v: m[1].toUpperCase() });
    pinSpans.push([m.index, m.index + m[0].length]);
  }
  const rest = blank(src, pinSpans);

  let codes = [];
  for (const m of rest.matchAll(CODE_LABEL)) {
    // Cut at a following label ("... PIN") that the greedy match swallowed.
    const raw = m[1].replace(/\s+(?:pin|amount|value|expiry|valid|exp)\b.*$/i, '');
    const c = cleanCode(raw);
    if (looksLikeCode(c)) codes.push({ at: m.index, v: c });
  }
  if (!codes.length) {
    for (const m of src.matchAll(AMAZON_CODE)) codes.push({ at: m.index, v: m[0] });
  }

  // Unlabelled rows: "6001220012345678  123456  500  31/12/2027"
  if (!codes.length) {
    for (const line of src.split('\n')) {
      const m = line.match(/\b(\d{12,20})\b\D+?\b(\d{4,8})\b/);
      if (!m) continue;
      const card = { brand, code: m[1], pin: m[2], amount: null, expiry: '' };
      const after = line.slice(line.indexOf(m[2]) + m[2].length);
      const amt = after.match(/(?:₹|rs\.?|inr)?\s*\b(\d{2,7}(?:\.\d{1,2})?)\b(?![-/.]\d)/i);
      if (amt) card.amount = Number(amt[1]);
      const dm = after.match(new RegExp(DATE_SHAPE));
      if (dm) card.expiry = parseDate(dm[1]);
      if (!card.expiry && expiries.length === 1) card.expiry = expiries[0];
      if (card.amount == null && amounts.length === 1) card.amount = amounts[0];
      codes.push(card);
    }
    return dedupe(codes);
  }

  // Drop repeats of the same code (emails often show it twice).
  const seen = new Set();
  codes = codes.filter((c) => !seen.has(c.v) && seen.add(c.v)).sort((a, b) => a.at - b.at);

  const cards = codes.map((c, i) => {
    // PIN: the first one after this code and before the next code; else by position.
    const nextAt = codes[i + 1]?.at ?? Infinity;
    const pin = pins.find((p) => p.at > c.at && p.at < nextAt) ?? (pins.length === codes.length ? pins[i] : null);
    return {
      brand,
      code: c.v,
      pin: pin?.v ?? '',
      amount: amounts.length === codes.length ? amounts[i] : amounts.length ? amounts[0] : null,
      expiry: expiries.length === codes.length ? expiries[i] : expiries[0] ?? '',
    };
  });
  return dedupe(cards);
}

function dedupe(cards) {
  const seen = new Set();
  return cards.filter((c) => !seen.has(c.code) && seen.add(c.code));
}
