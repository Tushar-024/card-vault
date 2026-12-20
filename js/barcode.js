// Barcodes for loyalty cards: Code 128, EAN-13 and QR. Encoders return plain data so node tests can check them;
// toSvg() builds the picture (needs a DOM).
import qrcode from './vendor/qrcode.js';

export const FORMATS = { qr: 'QR code', code128: 'Barcode (Code 128)', ean13: 'Barcode (EAN-13)', none: 'Number only' };

// Code 128 symbol patterns (bars/spaces as 1/0, 11 modules each; stop is 13). Table from JsBarcode (MIT).
const BARS = [11011001100, 11001101100, 11001100110, 10010011000, 10010001100, 10001001100, 10011001000, 10011000100, 10001100100, 11001001000, 11001000100, 11000100100, 10110011100, 10011011100, 10011001110, 10111001100, 10011101100, 10011100110, 11001110010, 11001011100, 11001001110, 11011100100, 11001110100, 11101101110, 11101001100, 11100101100, 11100100110, 11101100100, 11100110100, 11100110010, 11011011000, 11011000110, 11000110110, 10100011000, 10001011000, 10001000110, 10110001000, 10001101000, 10001100010, 11010001000, 11000101000, 11000100010, 10110111000, 10110001110, 10001101110, 10111011000, 10111000110, 10001110110, 11101110110, 11010001110, 11000101110, 11011101000, 11011100010, 11011101110, 11101011000, 11101000110, 11100010110, 11101101000, 11101100010, 11100011010, 11101111010, 11001000010, 11110001010, 10100110000, 10100001100, 10010110000, 10010000110, 10000101100, 10000100110, 10110010000, 10110000100, 10011010000, 10011000010, 10000110100, 10000110010, 11000010010, 11001010000, 11110111010, 11000010100, 10001111010, 10100111100, 10010111100, 10010011110, 10111100100, 10011110100, 10011110010, 11110100100, 11110010100, 11110010010, 11011011110, 11011110110, 11110110110, 10101111000, 10100011110, 10001011110, 10111101000, 10111100010, 11110101000, 11110100010, 10111011110, 10111101110, 11101011110, 11110101110, 11010000100, 11010010000, 11010011100, 1100011101011].map(String);
const START_B = 104, START_C = 105, STOP = 106;

/** Code values for the text: set C for an all-digit, even-length string (denser), otherwise set B. */
export function code128Values(text) {
  const s = String(text);
  if (!s) throw new Error('Nothing to encode');
  let vals;
  if (/^(\d\d)+$/.test(s)) {
    vals = [START_C];
    for (let i = 0; i < s.length; i += 2) vals.push(Number(s.slice(i, i + 2)));
  } else {
    if (!/^[\x20-\x7e]+$/.test(s)) throw new Error('Code 128 here supports plain letters, digits and symbols only');
    vals = [START_B, ...[...s].map((c) => c.charCodeAt(0) - 32)];
  }
  const check = vals.reduce((sum, v, i) => sum + v * (i || 1), 0) % 103;
  return [...vals, check, STOP];
}

export const code128Bits = (text) => code128Values(text).map((v) => BARS[v]).join('');

// EAN-13. Tables from JsBarcode (MIT).
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export function eanCheckDigit(first12) {
  const sum = [...first12].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return String((10 - (sum % 10)) % 10);
}

/** Accepts 12 digits (check digit added) or 13 (check digit verified). Returns the 13-digit number. */
export function ean13Normalize(text) {
  const d = String(text).replace(/\s/g, '');
  if (/^\d{12}$/.test(d)) return d + eanCheckDigit(d);
  if (/^\d{13}$/.test(d) && eanCheckDigit(d.slice(0, 12)) === d[12]) return d;
  throw new Error('EAN-13 needs 13 digits with a valid last (check) digit');
}

export function ean13Bits(text) {
  const d = ean13Normalize(text);
  const par = PARITY[+d[0]];
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (par[i - 1] === 'L' ? L : G)[+d[i]];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[+d[i]];
  return bits + '101';
}

export function qrMatrix(text) {
  const q = qrcode(0, 'M');
  q.addData(String(text));
  q.make();
  const n = q.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => q.isDark(r, c)));
}

/** Throws with a readable message if the number can't be drawn in this format. */
export function validate(format, text) {
  if (format === 'code128') code128Values(text);
  else if (format === 'ean13') ean13Normalize(text);
  else if (format === 'qr') qrMatrix(text);
}

const SVGNS = 'http://www.w3.org/2000/svg';

/** A black-on-white SVG, scaled to its container. Returns null for 'none'. */
export function toSvg(format, text) {
  if (format === 'none') return null;
  const svg = document.createElementNS(SVGNS, 'svg');
  const path = document.createElementNS(SVGNS, 'path');
  let d = '', w, hgt;
  if (format === 'qr') {
    const m = qrMatrix(text);
    const quiet = 4;
    w = hgt = m.length + quiet * 2;
    m.forEach((row, r) => row.forEach((dark, c) => { if (dark) d += `M${c + quiet} ${r + quiet}h1v1h-1z`; }));
  } else {
    const bits = format === 'ean13' ? ean13Bits(text) : code128Bits(text);
    const quiet = 10;
    w = bits.length + quiet * 2; hgt = Math.round(w * 0.32);
    for (let i = 0; i < bits.length;) {
      if (bits[i] === '1') { let j = i; while (bits[j] === '1') j++; d += `M${i + quiet} 0h${j - i}v${hgt}h-${j - i}z`; i = j; } else i++;
    }
  }
  svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('class', `code ${format}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `${FORMATS[format]} for ${text}`);
  const bg = document.createElementNS(SVGNS, 'rect');
  bg.setAttribute('width', w); bg.setAttribute('height', hgt); bg.setAttribute('fill', '#fff');
  path.setAttribute('d', d); path.setAttribute('fill', '#000');
  svg.append(bg, path);
  return svg;
}
