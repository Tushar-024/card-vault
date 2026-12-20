import * as C from './crypto.js';
import * as S from './store.js';
import {
  NETWORKS, digits, detectNetwork, cardNetwork, luhnValid, formatNumber, last4, formatExpiry,
  parseExpiry, isExpired, hasDue, nextDue, daysUntil, fmtDate, DEFAULT_REMIND_AT,
  isoDay, isPaid, nextUnpaidDue, cardExpiryEnd, feeSoon, MONTH_NAMES, giftBalance, giftSpent,
} from './model.js';
import { FORMATS, toSvg, validate as validateCode } from './barcode.js';
import { parseGiftCards, BRANDS } from './giftparse.js';
import { buildIcs, cardLabel } from './ics.js';

const VERSION = '1.4.0';
const IDLE_LOCK_MS = 2 * 60_000;
const REVEAL_MS = 20_000;
const CLIPBOARD_CLEAR_MS = 45_000;
const BANKS = ['HDFC Bank', 'ICICI Bank', 'SBI Card', 'Axis Bank', 'Kotak Mahindra Bank', 'IDFC FIRST Bank', 'AU Small Finance Bank',
  'Yes Bank', 'IndusInd Bank', 'RBL Bank', 'HSBC', 'Standard Chartered', 'American Express', 'OneCard', 'Federal Bank',
  'Bank of Baroda', 'Scapia', 'Jupiter', 'Tata Neu', 'Amazon Pay'];
const AUTO_LOCK = [[0, 'Immediately'], [60, 'After 1 minute'], [300, 'After 5 minutes'], [900, 'After 15 minutes']];
const REMIND_CHOICES = [0, 1, 3, 5, 7];

// ---------- state ----------
let meta = null;   // stored key material (no secrets in the clear)
let dek = null;    // vault key, only while unlocked
let vault = null;  // decrypted { cards, gifts, settings }
let tab = 'cards';
const freshFilters = () => ({ cards: { q: '', chip: 'all' }, gifts: { q: '', chip: 'all' }, loyalty: { q: '', chip: 'all' } });
let filters = freshFilters();
let stack = [];    // pushed screens: functions returning a DOM node
let hiddenAt = 0;
// Before opening a share sheet, file picker or Face ID: if the app is hidden within 10 s,
// that trip gets 2 minutes before locking instead of locking at once.
let awayStartBy = 0;
let awayGranted = false;
const AWAY_GRACE_MS = 2 * 60_000;
const expectAway = () => { awayStartBy = Date.now() + 10_000; };
let idleTimer = 0;
const root = document.getElementById('app');

// ---------- tiny DOM helper (text is always set as text, never parsed as HTML) ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') Object.assign(el.style, v);
    else if (k === 'value') el.value = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const ICONS = {
  lock: 'M7 10V7a5 5 0 0 1 10 0v3M5 10h14v11H5z',
  card: 'M3 6h18v12H3zM3 10h18',
  gift: 'M4 11h16v10H4zM3 7h18v4H3zM12 7v14M12 7c-2-4-6-3-5 0M12 7c2-4 6-3 5 0',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  plus: 'M12 5v14M5 12h14',
  back: 'M15 18l-6-6 6-6',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  pin: 'M12 17v5M8 3h8l-1 6 3 4H6l3-4z',
  face: 'M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3M9 9v1M15 9v1M12 9v4h-1M9 16c1.5 1 4.5 1 6 0',
  cal: 'M4 6h16v15H4zM4 10h16M8 3v4M16 3v4',
  paste: 'M9 4h6v3H9zM7 5H5v16h14V5h-2',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5',
  loyalty: 'M4 5v14M7.5 5v14M10 5v14M14 5v14M16.5 5v14M20 5v14',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  refresh: 'M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4',
};
function icon(name, cls = 'ic') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICONS[name]);
  svg.append(p);
  return svg;
}

// ---------- feedback ----------
let toastTimer = 0;
function toast(msg) {
  document.querySelector('.toast')?.remove();
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 2600);
}

function confirmBox(title, body, okLabel = 'OK', danger = false) {
  return new Promise((resolve) => {
    const close = (v) => { wrap.remove(); resolve(v); };
    const wrap = h('div', { class: 'modal-wrap', onclick: (e) => e.target === wrap && close(false) },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
        h('h3', null, title), body && h('p', { class: 'muted' }, body),
        h('div', { class: 'row-btns' },
          h('button', { class: 'btn ghost', onclick: () => close(false) }, 'Cancel'),
          h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => close(true) }, okLabel))));
    document.body.append(wrap);
  });
}

async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
    setTimeout(() => navigator.clipboard.writeText('').catch(() => {}), CLIPBOARD_CLEAR_MS);
  } catch {
    toast('Could not copy');
  }
}

// ---------- persistence ----------
/** touch=false for changes that don't need a new backup (settings, backup time). */
async function save({ touch = true } = {}) {
  if (touch) vault.settings.lastChangeAt = Date.now();
  const box = await C.encryptJson(dek, vault);
  await S.put('vault', box);
}

function emptyVault() {
  return { v: 1, cards: [], gifts: [], loyalty: [], settings: { autoLock: 0, lastBackupAt: null, lastChangeAt: null } };
}

// ---------- lock / unlock ----------
function lock() {
  dek = null; vault = null; stack = []; tab = 'cards'; filters = freshFilters();
  document.querySelectorAll('.modal-wrap, .toast').forEach((m) => m.remove());
  clearTimeout(idleTimer); clearTimeout(toastTimer);
  render();
}

async function openVault(key) {
  const box = await S.get('vault');
  vault = box ? await C.decryptJson(key, box) : emptyVault();
  vault.settings ??= { autoLock: 0, lastBackupAt: null };
  vault.loyalty ??= [];
  dek = key;
  bumpIdle();
  render();
}

function bumpIdle() {
  clearTimeout(idleTimer);
  if (!dek) return;
  const ms = Math.max(IDLE_LOCK_MS, (vault?.settings.autoLock ?? 0) * 1000);
  idleTimer = setTimeout(lock, ms);
}

['pointerdown', 'keydown', 'input', 'scroll'].forEach((e) => addEventListener(e, bumpIdle, { passive: true, capture: true }));

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    document.body.classList.add('shield');
    hiddenAt = Date.now();
    awayGranted = hiddenAt <= awayStartBy;
    awayStartBy = 0;
    if (dek && (vault?.settings.autoLock ?? 0) === 0 && !awayGranted) lock();
  } else {
    const allowed = Math.max((vault?.settings.autoLock ?? 0) * 1000, awayGranted ? AWAY_GRACE_MS : 0);
    if (dek && hiddenAt && Date.now() - hiddenAt >= allowed) lock();
    awayGranted = false;
    document.body.classList.remove('shield');
  }
});
addEventListener('pagehide', () => document.body.classList.add('shield'));
addEventListener('pageshow', () => !document.hidden && document.body.classList.remove('shield'));

async function unlockFaceId(errEl) {
  errEl.textContent = '';
  try {
    const prf = await C.passkeyPrf(C.unb64(meta.faceId.credId));
    if (!prf) throw new Error('nopfr');
    await openVault(await C.unwrapWithPrf(meta.faceId, prf));
  } catch (e) {
    errEl.textContent = e?.name === 'NotAllowedError' ? 'Face ID was cancelled. Try again or use your passphrase.' : 'Face ID could not open the vault. Use your passphrase.';
  }
}

async function enableFaceId() {
  try {
    expectAway();
    const { credId, prf } = await C.createPasskey();
    if (!prf) {
      toast('This device cannot unlock with Face ID here. Keep using your passphrase.');
      return false;
    }
    meta.faceId = { credId: C.b64(credId), ...(await C.wrapWithPrf(dek, prf)) };
    await S.put('meta', meta);
    toast('Face ID is on');
    return true;
  } catch (e) {
    toast(e?.name === 'NotAllowedError' ? 'Face ID setup cancelled' : 'Could not set up Face ID');
    return false;
  }
}

// ---------- gate screens ----------
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function installScreen(onSkip) {
  return h('main', { class: 'gate' },
    h('div', { class: 'mark' }, icon('lock', 'ic big')),
    h('h1', null, 'Install Card Vault'),
    h('p', { class: 'muted' }, 'Set it up from the Home Screen app, not Safari. Safari and the Home Screen app keep separate storage, and only the Home Screen app is kept safe from Safari clearing site data.'),
    h('ol', { class: 'steps' },
      h('li', null, 'Tap ', h('b', null, 'Share'), ' in Safari'),
      h('li', null, 'Choose ', h('b', null, 'Add to Home Screen')),
      h('li', null, 'Open ', h('b', null, 'Vault'), ' from your Home Screen')),
    h('button', { class: 'link', onclick: onSkip }, 'Continue in the browser'));
}

function setupScreen() {
  const err = h('p', { class: 'err', role: 'alert' });
  const p1 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Passphrase', minLength: 10 });
  const p2 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Repeat passphrase' });
  const btn = h('button', { class: 'btn primary wide', type: 'submit' }, 'Create vault');
  const form = h('form', {
    class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      if (p1.value.length < 10) return (err.textContent = 'Use at least 10 characters. A few random words work well.');
      if (p1.value !== p2.value) return (err.textContent = 'The passphrases do not match.');
      btn.disabled = true; btn.textContent = 'Creating…';
      const key = await C.newDek();
      meta = { version: 1, passphrase: await C.wrapWithPassphrase(key, p1.value), faceId: null };
      const fresh = pendingRestore ?? emptyVault();
      pendingRestore = null;
      await S.putMany([['meta', meta], ['vault', await C.encryptJson(key, fresh)]]);
      await S.persist();
      dek = key; vault = fresh;
      stack = [faceIdOfferScreen];
      render();
    },
  }, p1, p2, err, btn);
  return h('main', { class: 'gate' },
    h('div', { class: 'mark' }, icon('lock', 'ic big')),
    h('h1', null, pendingRestore ? 'Set a passphrase' : 'Create your vault'),
    h('p', { class: 'muted' }, pendingRestore
      ? `Backup read: ${pendingRestore.cards.length} cards, ${pendingRestore.gifts.length} gift cards, ${pendingRestore.loyalty.length} loyalty cards. Choose the passphrase for this phone.`
      : 'Your cards are encrypted on this phone and never leave it. The passphrase opens the vault if Face ID is unavailable. It cannot be recovered, so write it down somewhere safe.'),
    form,
    !pendingRestore && h('button', { class: 'link', onclick: () => restoreFlow(true) }, 'Restore from a backup instead'));
}
let pendingRestore = null;

function faceIdOfferScreen() {
  return h('main', { class: 'gate' },
    h('div', { class: 'mark' }, icon('face', 'ic big')),
    h('h1', null, 'Unlock with Face ID'),
    h('p', { class: 'muted' }, 'Card Vault saves a passkey for this app. Face ID releases a secret from it that unlocks your vault. Your passphrase keeps working as a fallback.'),
    C.passkeysSupported()
      ? h('button', { class: 'btn primary wide', onclick: async () => { await enableFaceId(); stack = []; render(); } }, 'Turn on Face ID')
      : h('p', { class: 'err' }, 'Passkeys are not available in this browser.'),
    h('button', { class: 'link', onclick: () => { stack = []; render(); } }, 'Not now'));
}

function lockedScreen() {
  const err = h('p', { class: 'err', role: 'alert' });
  const pass = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Passphrase' });
  const btn = h('button', { class: 'btn wide', type: 'submit' }, 'Unlock');
  const form = h('form', {
    class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      btn.disabled = true; btn.textContent = 'Unlocking…';
      try {
        await openVault(await C.unwrapWithPassphrase(meta.passphrase, pass.value));
      } catch {
        err.textContent = 'Wrong passphrase.';
        btn.disabled = false; btn.textContent = 'Unlock';
      }
    },
  }, pass, btn);
  const faceErr = h('p', { class: 'err', role: 'alert' });
  return h('main', { class: 'gate' },
    h('div', { class: 'mark' }, icon('lock', 'ic big')),
    h('h1', null, 'Vault locked'),
    meta.faceId && h('button', { class: 'btn primary wide', onclick: () => unlockFaceId(faceErr) }, icon('face'), 'Unlock with Face ID'),
    faceErr,
    meta.faceId ? h('details', { class: 'alt' }, h('summary', null, 'Use passphrase'), form) : form,
    err);
}

// ---------- shell ----------
function push(screen) { stack.push(screen); render(); window.scrollTo(0, 0); }
function pop() { stack.pop(); render(); }

function topBar(title, { back = false, actions = [] } = {}) {
  return h('header', { class: 'bar' },
    back ? h('button', { class: 'iconbtn', 'aria-label': 'Back', onclick: pop }, icon('back')) : h('span', { class: 'brand' }, icon('lock', 'ic sm'), 'Vault'),
    back && h('h2', null, title),
    h('div', { class: 'actions' }, ...actions,
      !back && h('button', { class: 'iconbtn', 'aria-label': 'Lock now', onclick: lock }, icon('lock'))));
}

function tabBar() {
  const t = (id, label, ic) => h('button', {
    class: `tab ${tab === id ? 'on' : ''}`, 'aria-current': tab === id ? 'page' : null,
    onclick: () => { tab = id; stack = []; render(); window.scrollTo(0, 0); },
  }, icon(ic), h('span', null, label));
  return h('nav', { class: 'tabs' }, t('cards', 'Cards', 'card'), t('gifts', 'Gift cards', 'gift'), t('loyalty', 'Loyalty', 'loyalty'), t('more', 'More', 'more'));
}

let revealTimers = [];
function render() {
  revealTimers.forEach(clearTimeout); revealTimers = [];
  root.replaceChildren();
  if (!meta) {
    if (isIos() && !isStandalone() && !sessionStorage.getItem('skipInstall')) {
      root.append(installScreen(() => { sessionStorage.setItem('skipInstall', '1'); render(); }));
    } else root.append(setupScreen());
    return;
  }
  if (!dek) return root.append(lockedScreen());
  if (stack.length) return root.append(stack[stack.length - 1]());
  const body = tab === 'cards' ? cardsTab() : tab === 'gifts' ? giftsTab() : tab === 'loyalty' ? loyaltyTab() : moreTab();
  root.append(body, tabBar());
}

// ---------- reveal-able value ----------
function secretRow(label, value, { display = (v) => v, masked, what = label, mono = true } = {}) {
  const val = h('span', { class: `val ${mono ? 'mono' : ''}` }, masked);
  let shown = false, t = 0;
  const eyeBtn = h('button', { class: 'iconbtn', 'aria-label': `Show ${label}` }, icon('eye'));
  const hide = () => { shown = false; val.textContent = masked; eyeBtn.classList.remove('on'); };
  eyeBtn.addEventListener('click', () => {
    if (shown) return hide();
    shown = true; val.textContent = display(value); eyeBtn.classList.add('on');
    clearTimeout(t); t = setTimeout(hide, REVEAL_MS); revealTimers.push(t);
  });
  return h('div', { class: 'field' },
    h('div', { class: 'fl' }, h('span', { class: 'lbl' }, label), val),
    h('div', { class: 'fa' }, eyeBtn, h('button', { class: 'iconbtn', 'aria-label': `Copy ${label}`, onclick: () => copy(value, what) }, icon('copy'))));
}

function plainRow(label, value, extra) {
  if (value == null || value === '') return null;
  return h('div', { class: 'field' }, h('div', { class: 'fl' }, h('span', { class: 'lbl' }, label), h('span', { class: 'val' }, value)), extra);
}

// ---------- credit cards ----------
const EXPIRY_WARN_DAYS = 60;

function dueText(n) {
  return n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : `Due in ${n} days`;
}

/** Status chips in the corner of a card: expiry, bill, annual fee. */
function cardChips(card) {
  const chips = [];
  const expEnd = cardExpiryEnd(card);
  if (expEnd) {
    const n = daysUntil(expEnd);
    if (n < 0) chips.push(h('span', { class: 'chip bad' }, 'Expired'));
    else if (n <= EXPIRY_WARN_DAYS) chips.push(h('span', { class: 'chip warn' }, `Expires in ${n} days`));
  }
  if (hasDue(card)) {
    const due = nextDue(card);
    if (isPaid(card, due)) chips.push(h('span', { class: 'chip ok' }, icon('check', 'ic xs'), 'Paid'));
    else { const n = daysUntil(due); chips.push(h('span', { class: `chip ${n <= 3 ? 'warn' : ''}` }, dueText(n))); }
  }
  if (feeSoon(card)) chips.push(h('span', { class: 'chip' }, `Fee in ${MONTH_NAMES[card.feeMonth - 1].slice(0, 3)}`));
  return chips.length ? h('div', { class: 'chip-col' }, chips) : null;
}

function cardFace(card, { big = false } = {}) {
  const net = cardNetwork(card);
  const expired = isExpired(card.expMonth, card.expYear);
  return h('div', { class: `cc ${big ? 'big' : ''}`, 'data-net': net },
    h('div', { class: 'cc-top' }, h('span', { class: 'cc-bank' }, card.bank || 'Card'), card.pinned && icon('pin', 'ic sm')),
    h('div', { class: 'cc-name' }, card.name || ''),
    h('div', { class: 'cc-num mono' }, '•••• ', last4(card.number)),
    h('div', { class: 'cc-bot' },
      h('span', { class: `cc-exp mono ${expired ? 'expired' : ''}` }, formatExpiry(card.expMonth, card.expYear) || ''),
      h('span', { class: 'cc-net' }, NETWORKS[net])));
}

function sortedCards() {
  return [...vault.cards].sort((a, b) => (b.pinned - a.pinned) || (a.addedAt - b.addedAt));
}

// ---------- search + filter chips ----------
const norm = (s) => String(s ?? '').toLowerCase();
const uniq = (xs) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b));

/** Search box plus a row of chips. Updates `f` and calls onChange; never re-renders the page, so the keyboard stays up. */
function filterBar(f, chips, onChange, placeholder) {
  if (!chips.some(([id]) => id === f.chip)) f.chip = 'all';
  const q = h('input', { type: 'search', class: 'search', placeholder, value: f.q, autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'search', 'aria-label': placeholder });
  q.addEventListener('input', () => { f.q = q.value; onChange(); });
  q.addEventListener('keydown', (e) => e.key === 'Enter' && q.blur());
  const btns = chips.map(([id, label]) => {
    const b = h('button', { type: 'button', class: `chip-btn ${f.chip === id ? 'on' : ''}`, 'aria-pressed': String(f.chip === id) }, label);
    b.addEventListener('click', () => {
      f.chip = id;
      btns.forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
      onChange();
    });
    return b;
  });
  return h('div', { class: 'filter' }, h('div', { class: 'search-wrap' }, icon('search', 'ic sm'), q), chips.length > 1 && h('div', { class: 'fchips' }, btns));
}

const DUE_SOON_DAYS = 7;
const EXPIRING_DAYS = 30;

function cardMatches(c, f) {
  if (f.chip === 'due') { const d = hasDue(c) && nextDue(c); if (!d || isPaid(c, d) || daysUntil(d) > DUE_SOON_DAYS) return false; }
  else if (f.chip.startsWith('bank:') && c.bank !== f.chip.slice(5)) return false;
  const q = norm(f.q).trim();
  if (!q) return true;
  const hay = norm([c.bank, c.name, c.holder, NETWORKS[cardNetwork(c)], last4(c.number), c.notes, c.rewards].join(' '));
  return q.split(/\s+/).every((w) => hay.includes(w));
}

/** The rewards line that matches the search, so "which card for fuel?" shows the answer under each card. */
function rewardHit(c, q) {
  const words = norm(q).trim().split(/\s+/).filter(Boolean);
  if (!words.length || !c.rewards) return null;
  return c.rewards.split('\n').map((l) => l.trim()).find((l) => words.some((w) => norm(l).includes(w))) ?? null;
}

function cardsTab() {
  const cards = sortedCards();
  const f = filters.cards;
  const banks = uniq(cards.map((c) => c.bank));
  const chips = [['all', 'All'], ['due', 'Due soon'], ...(banks.length > 1 ? banks.map((b) => [`bank:${b}`, b]) : [])];
  const list = h('div', { class: 'cc-list' });
  const fill = () => {
    const shown = cards.filter((c) => cardMatches(c, f));
    list.replaceChildren(...(shown.length
      ? shown.map((c) => { const hit = rewardHit(c, f.q); return h('div', { class: 'cc-wrap' }, h('button', { class: 'cc-item', onclick: () => push(() => cardDetail(c.id)) }, cardFace(c), cardChips(c)), hit && h('p', { class: 'reward-hit' }, icon('check', 'ic xs'), hit)); })
      : [h('p', { class: 'none muted' }, f.chip === 'due' && !f.q ? `No bills due in the next ${DUE_SOON_DAYS} days.` : 'No cards match.')]));
  };
  return h('div', { class: 'page' },
    topBar('Cards'),
    h('div', { class: 'head' }, h('h1', null, 'Cards'), h('button', { class: 'btn primary sm', onclick: () => push(() => cardForm()) }, icon('plus'), 'Add')),
    backupNudge(),
    cards.length > 1 && filterBar(f, chips, fill, 'Search bank, card, last 4, reward'),
    cards.length
      ? (fill(), list)
      : h('div', { class: 'empty' }, h('p', null, 'No cards yet.'), h('p', { class: 'muted' }, 'Tip: in the card number field, iOS can scan the card with the camera from the AutoFill bar or with Scan Text.')));
}

function cardDetail(id) {
  const card = vault.cards.find((c) => c.id === id);
  if (!card) { stack.pop(); return cardsTab(); }
  const net = cardNetwork(card);
  const due = hasDue(card) ? nextDue(card) : null;
  const dueRule = card.dueMode === 'day' ? `Day ${card.dueDay} of each month`
    : card.dueMode === 'bill' ? `${card.dueAfterBill} days after the bill on day ${card.billDay}` : '';
  return h('div', { class: 'page' },
    topBar(cardLabel(card), {
      back: true, actions: [h('button', { class: 'btn ghost sm', onclick: () => push(() => cardForm(card)) }, 'Edit')],
    }),
    h('div', { class: 'detail' },
      cardFace(card, { big: true }),
      h('div', { class: 'group' },
        secretRow('Card number', digits(card.number), { display: (v) => formatNumber(v, net), masked: `•••• •••• •••• ${last4(card.number)}` }),
        plainRow('Expiry', expiryText(card), card.expMonth && h('div', { class: 'fa' }, h('button', { class: 'iconbtn', 'aria-label': 'Copy expiry', onclick: () => copy(formatExpiry(card.expMonth, card.expYear), 'Expiry') }, icon('copy')))),
        card.cvv && secretRow('CVV', card.cvv, { masked: '•'.repeat(card.cvv.length) }),
        plainRow('Name on card', card.holder, h('div', { class: 'fa' }, h('button', { class: 'iconbtn', 'aria-label': 'Copy name', onclick: () => copy(card.holder, 'Name') }, icon('copy')))),
        plainRow('Network', NETWORKS[net])),
      due && paymentGroup(card, due, dueRule),
      cardInfoGroup(card),
      card.rewards && h('div', { class: 'group' }, h('div', { class: 'field col' }, h('span', { class: 'lbl' }, 'Rewards and benefits'), h('p', { class: 'notes' }, card.rewards))),
      card.notes && h('div', { class: 'group' }, h('div', { class: 'field col' }, h('span', { class: 'lbl' }, 'Notes'), h('p', { class: 'notes' }, card.notes))),
      h('div', { class: 'row-btns' },
        h('button', {
          class: 'btn ghost', onclick: async () => { card.pinned = !card.pinned; await save(); render(); },
        }, card.pinned ? 'Unpin' : 'Pin to top'),
        h('button', {
          class: 'btn danger', onclick: async () => {
            if (!(await confirmBox('Delete this card?', `${cardLabel(card)} •••• ${last4(card.number)} will be removed from the vault.`, 'Delete', true))) return;
            vault.cards = vault.cards.filter((c) => c.id !== id); await save(); stack = []; render(); toast('Card deleted');
          },
        }, 'Delete'))));
}

function expiryText(card) {
  const base = formatExpiry(card.expMonth, card.expYear);
  const end = cardExpiryEnd(card);
  if (!end) return base;
  const n = daysUntil(end);
  if (n < 0) return `${base} · expired`;
  if (n <= EXPIRY_WARN_DAYS) return `${base} · expires in ${n} days`;
  return base;
}

function paymentGroup(card, due, dueRule) {
  const iso = isoDay(due);
  const paid = (card.paidDues ?? []).find((p) => p.due === iso);
  const setPaid = async (on) => {
    const rest = (card.paidDues ?? []).filter((p) => p.due !== iso);
    card.paidDues = on ? [...rest, { due: iso, at: Date.now() }].slice(-24) : rest;
    await save(); render(); toast(on ? `Marked paid for ${fmtDate(due)}` : 'Marked unpaid');
  };
  const following = paid ? nextUnpaidDue(card) : null;
  return h('div', { class: 'group' },
    h('div', { class: 'field' },
      h('div', { class: 'fl' }, h('span', { class: 'lbl' }, 'Next payment due'), h('span', { class: 'val' }, fmtDate(due)), h('span', { class: 'lbl' }, dueRule)),
      paid
        ? h('button', { class: 'btn ghost sm', onclick: () => setPaid(false) }, 'Undo')
        : h('button', { class: 'btn primary sm', onclick: () => setPaid(true) }, icon('check'), 'Mark paid')),
    paid && plainRow('Status', `Paid, marked on ${fmtDate(new Date(paid.at))}`),
    following && plainRow('Following due date', fmtDate(following)),
    plainRow('Reminders', remindText(card)));
}

function cardInfoGroup(card) {
  const rows = [];
  if (card.creditLimit) rows.push(plainRow('Credit limit', money(card.creditLimit)));
  if (card.annualFee || card.feeMonth) {
    const parts = [card.annualFee ? money(card.annualFee) : 'Annual fee', card.feeMonth && `charged in ${MONTH_NAMES[card.feeMonth - 1]}`].filter(Boolean);
    rows.push(plainRow('Annual fee', parts.join(', ')));
    if (card.feeWaiverSpend) rows.push(plainRow('Fee waived at', `${money(card.feeWaiverSpend)} spend in the card year`));
  }
  return rows.length ? h('div', { class: 'group' }, rows) : null;
}

function remindText(card) {
  const days = (card.remindDays ?? []).slice().sort((a, b) => b - a);
  const at = card.remindAt ?? DEFAULT_REMIND_AT;
  const time = `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
  if (!days.length) return 'On the due date';
  return days.map((d) => (d === 0 ? 'on the day' : `${d} day${d > 1 ? 's' : ''} before`)).join(', ') + ` at ${time}`;
}

function input(label, el, hint) {
  return h('label', { class: 'in' }, h('span', { class: 'lbl' }, label), el, hint);
}

function cardForm(existing) {
  const c = existing ?? {};
  const err = h('p', { class: 'err', role: 'alert' });
  const num = h('input', { name: 'number', inputmode: 'numeric', autocomplete: 'cc-number', placeholder: '1234 5678 9012 3456', value: c.number ? formatNumber(c.number, cardNetwork(c)) : '' });
  const numHint = h('span', { class: 'hint' });
  const exp = h('input', { name: 'exp', inputmode: 'numeric', autocomplete: 'cc-exp', placeholder: 'MM/YY', value: formatExpiry(c.expMonth, c.expYear) });
  const cvv = h('input', { name: 'cvv', inputmode: 'numeric', autocomplete: 'cc-csc', placeholder: '123', maxLength: 4, value: c.cvv ?? '' });
  const holder = h('input', { name: 'holder', autocomplete: 'cc-name', autocapitalize: 'characters', value: c.holder ?? '' });
  const bank = h('input', { name: 'bank', list: 'banks', autocomplete: 'off', placeholder: 'HDFC Bank', value: c.bank ?? '' });
  const name = h('input', { name: 'cardname', autocomplete: 'off', placeholder: 'Regalia Gold', value: c.name ?? '' });
  const netSel = h('select', { name: 'network' },
    h('option', { value: '' }, 'Detect from number'),
    Object.entries(NETWORKS).map(([k, v]) => h('option', { value: k, selected: c.network === k }, v)));
  const notes = h('textarea', { name: 'notes', rows: 3, value: c.notes ?? '' });
  const money_ = (name, v, ph) => h('input', { name, type: 'number', inputmode: 'numeric', min: 0, step: 1, placeholder: ph, value: v ?? '' });
  const limit = money_('limit', c.creditLimit, '5,00,000');
  const fee = money_('fee', c.annualFee, '2,500');
  const waiver = money_('waiver', c.feeWaiverSpend, '3,00,000');
  const feeMonth = h('select', { name: 'feeMonth' }, h('option', { value: '' }, 'Not set'),
    MONTH_NAMES.map((m, i) => h('option', { value: i + 1, selected: c.feeMonth === i + 1 }, m)));
  const rewards = h('textarea', { name: 'rewards', rows: 3, placeholder: 'One per line, e.g.\nSwiggy, Zomato 10x\nFuel surcharge waiver\n8 lounge visits a year', value: c.rewards ?? '' });

  const dueMode = h('select', { name: 'dueMode' },
    h('option', { value: '' }, 'No reminder'),
    h('option', { value: 'day', selected: c.dueMode === 'day' }, 'Same day each month'),
    h('option', { value: 'bill', selected: c.dueMode === 'bill' }, 'Days after the bill date'));
  const dayOpts = (sel) => Array.from({ length: 31 }, (_, i) => h('option', { value: i + 1, selected: sel === i + 1 }, String(i + 1)));
  const dueDay = h('select', { name: 'dueDay' }, dayOpts(c.dueDay ?? 5));
  const billDay = h('select', { name: 'billDay' }, dayOpts(c.billDay ?? 1));
  const after = h('input', { name: 'after', type: 'number', inputmode: 'numeric', min: 0, max: 60, value: c.dueAfterBill ?? 20 });
  const at = c.remindAt ?? DEFAULT_REMIND_AT;
  const time = h('input', { name: 'time', type: 'time', value: `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}` });
  const chosen = new Set(c.remindDays?.length ? c.remindDays : [3, 0]);
  const chips = h('div', { class: 'chips' }, REMIND_CHOICES.map((d) => {
    const b = h('button', { type: 'button', class: `chip-btn ${chosen.has(d) ? 'on' : ''}`, 'aria-pressed': String(chosen.has(d)) }, d === 0 ? 'On the day' : `${d}d before`);
    b.addEventListener('click', () => { chosen.has(d) ? chosen.delete(d) : chosen.add(d); b.classList.toggle('on'); b.setAttribute('aria-pressed', String(chosen.has(d))); });
    return b;
  }));
  const dayBox = h('div', { class: 'sub' }, input('Due day', dueDay, h('span', { class: 'hint' }, 'Short months use their last day.')));
  const billBox = h('div', { class: 'sub' }, h('div', { class: 'two' }, input('Bill day', billDay), input('Due after (days)', after)));
  const remindBox = h('div', { class: 'sub' }, h('span', { class: 'lbl' }, 'Remind me'), chips, input('At', time));
  const syncDue = () => {
    dayBox.hidden = dueMode.value !== 'day'; billBox.hidden = dueMode.value !== 'bill'; remindBox.hidden = !dueMode.value;
  };
  dueMode.addEventListener('change', syncDue); syncDue();

  const syncNum = () => {
    const d = digits(num.value);
    const net = netSel.value || detectNetwork(d);
    const pos = num.selectionStart, before = num.value.length;
    num.value = formatNumber(d.slice(0, 19), net);
    if (pos != null && document.activeElement === num) { const p = pos + (num.value.length - before); num.setSelectionRange(p, p); }
    numHint.textContent = d.length >= 12 ? `${NETWORKS[net]}${luhnValid(d) ? '' : ' · number fails the check digit, please re-check'}` : '';
    numHint.classList.toggle('bad', d.length >= 12 && !luhnValid(d));
  };
  num.addEventListener('input', syncNum); netSel.addEventListener('change', syncNum); syncNum();
  exp.addEventListener('input', (e) => {
    if (e.inputType?.startsWith('delete')) return;
    const d = digits(exp.value).slice(0, 4);
    exp.value = d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
  });

  const form = h('form', {
    class: 'stack form', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const d = digits(num.value);
      if (d.length < 12) return (err.textContent = 'Enter the full card number.');
      let em = null, ey = null;
      if (exp.value.trim()) {
        const pe = parseExpiry(exp.value);
        if (!pe) return (err.textContent = 'Expiry should look like 08/29.');
        ({ m: em, y: ey } = pe);
      }
      const [hh, mm] = (time.value || '09:00').split(':').map(Number);
      const amountOrNull = (el) => (el.value === '' ? null : Math.max(0, Number(el.value)));
      const rec = {
        ...c,
        creditLimit: amountOrNull(limit), annualFee: amountOrNull(fee), feeWaiverSpend: amountOrNull(waiver), feeMonth: feeMonth.value ? +feeMonth.value : null,
        rewards: rewards.value.trim(),
        id: c.id ?? crypto.randomUUID(), addedAt: c.addedAt ?? Date.now(), pinned: c.pinned ?? false,
        number: d, expMonth: em, expYear: ey, cvv: digits(cvv.value), holder: holder.value.trim(),
        bank: bank.value.trim(), name: name.value.trim(), network: netSel.value || null, notes: notes.value.trim(),
        dueMode: dueMode.value || null, dueDay: +dueDay.value, billDay: +billDay.value, dueAfterBill: +after.value,
        remindDays: [...chosen].sort((a, b) => b - a), remindAt: hh * 60 + mm,
      };
      const dupe = vault.cards.find((x) => x.number === d && x.id !== rec.id);
      if (dupe && !(await confirmBox('This card is already saved', `${cardLabel(dupe)} has the same number. Save another copy?`, 'Save'))) return;
      const i = vault.cards.findIndex((x) => x.id === rec.id);
      if (i >= 0) vault.cards[i] = rec; else vault.cards.push(rec);
      await save();
      stack = existing ? [() => cardDetail(rec.id)] : [];
      render();
      toast(existing ? 'Saved' : 'Card added');
      if (existing && rec.dueMode && (existing.dueMode !== rec.dueMode || existing.dueDay !== rec.dueDay || existing.billDay !== rec.billDay || existing.dueAfterBill !== rec.dueAfterBill)) {
        setTimeout(() => dek && toast('Due date changed: add reminders to Calendar again from More'), 2700);
      }
    },
  },
  input('Card number', num, numHint),
  h('div', { class: 'two' }, input('Expiry', exp), input('CVV', cvv)),
  input('Name on card', holder),
  input('Bank', bank),
  h('datalist', { id: 'banks' }, BANKS.map((b) => h('option', { value: b }))),
  input('Card name', name),
  input('Network', netSel),
  h('h3', { class: 'sect' }, 'Bill due date'),
  input('Due date', dueMode), dayBox, billBox, remindBox,
  h('h3', { class: 'sect' }, 'Limit and fees'),
  input('Credit limit (₹)', limit),
  h('div', { class: 'two' }, input('Annual fee (₹)', fee), input('Fee charged in', feeMonth)),
  input('Fee waived at spend of (₹)', waiver, h('span', { class: 'hint' }, 'You get a reminder on the 1st of the month before the fee.')),
  input('Rewards and benefits', rewards, h('span', { class: 'hint' }, 'Searchable from the Cards list: try "fuel" or "lounge".')),
  input('Notes', notes),
  err,
  h('button', { class: 'btn primary wide', type: 'submit' }, existing ? 'Save changes' : 'Add card'));

  return h('div', { class: 'page' }, topBar(existing ? 'Edit card' : 'Add card', { back: true }), form);
}

// ---------- gift cards ----------
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const isoToDmy = (s) => (s ? s.split('-').reverse().join('/') : '');
const money = (n) => (n == null || n === '' ? '' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

function giftState(g) {
  const bal = giftBalance(g);
  if (g.used || (bal != null && bal <= 0)) return 'used';
  if (g.expiry && g.expiry < todayIso()) return 'expired';
  return 'active';
}

function giftItem(g) {
  const st = giftState(g);
  const days = g.expiry ? daysUntil(new Date(g.expiry + 'T00:00:00')) : null;
  return h('button', { class: `gift-item ${st}`, onclick: () => push(() => giftDetail(g.id)) },
    h('div', { class: 'gi-main' }, h('span', { class: 'gi-brand' }, g.brand || 'Gift card'), h('span', { class: 'gi-code mono' }, '…', String(g.code).slice(-4))),
    h('div', { class: 'gi-side' }, h('span', { class: 'gi-amt' }, money(giftBalance(g) ?? g.amount), giftSpent(g) > 0 && h('small', { class: 'gi-of' }, ` of ${money(g.amount)}`)),
      st === 'active' && g.expiry && h('span', { class: `gi-exp ${days <= 30 ? 'warn' : ''}` }, days <= 30 ? `${days} days left` : `till ${isoToDmy(g.expiry)}`),
      st !== 'active' && h('span', { class: 'gi-exp' }, st === 'used' ? 'Used' : 'Expired')));
}

function giftMatches(g, f) {
  if (f.chip === 'soon') {
    if (giftState(g) !== 'active' || !g.expiry || daysUntil(new Date(g.expiry + 'T00:00:00')) > EXPIRING_DAYS) return false;
  } else if (f.chip.startsWith('brand:') && g.brand !== f.chip.slice(6)) return false;
  const q = norm(f.q).trim();
  if (!q) return true;
  const hay = norm([g.brand, String(g.code).slice(-4), g.amount, giftBalance(g), g.notes].join(' '));
  return q.split(/\s+/).every((w) => hay.includes(w));
}

function giftsTab() {
  const gifts = [...vault.gifts].sort((a, b) => (a.expiry || '9999').localeCompare(b.expiry || '9999'));
  const f = filters.gifts;
  const brands = uniq(gifts.map((g) => g.brand));
  const chips = [['all', 'All'], ['soon', 'Expiring soon'], ...(brands.length > 1 ? brands.map((b) => [`brand:${b}`, b]) : [])];
  const totalBox = h('div', { class: 'total' });
  const activeList = h('div', { class: 'gift-list' });
  const oldSummary = h('summary');
  const oldList = h('div', { class: 'gift-list' });
  const oldBox = h('details', { class: 'old' }, oldSummary, oldList);
  const fill = () => {
    const shown = gifts.filter((g) => giftMatches(g, f));
    const active = shown.filter((g) => giftState(g) === 'active');
    const old = shown.filter((g) => giftState(g) !== 'active');
    const total = active.reduce((s, g) => s + (giftBalance(g) ?? 0), 0);
    totalBox.hidden = !active.length;
    totalBox.replaceChildren(h('span', { class: 'muted' }, `${active.length} active`), h('b', null, money(total)));
    activeList.replaceChildren(...(active.length ? active.map(giftItem)
      : [h('p', { class: 'none muted' }, f.chip === 'soon' && !f.q ? `Nothing expires in the next ${EXPIRING_DAYS} days.` : 'No active gift cards match.')]));
    oldBox.hidden = !old.length;
    oldSummary.textContent = `Used or expired (${old.length})`;
    oldList.replaceChildren(...old.map(giftItem));
  };
  if (gifts.length) fill();
  return h('div', { class: 'page' },
    topBar('Gift cards'),
    h('div', { class: 'head' }, h('h1', null, 'Gift cards'),
      h('div', { class: 'row-btns tight' },
        h('button', { class: 'btn ghost sm', onclick: () => push(() => giftForm()) }, icon('plus'), 'Add'),
        h('button', { class: 'btn primary sm', onclick: () => push(pasteScreen) }, icon('paste'), 'Paste'))),
    gifts.length > 1 && filterBar(f, chips, fill, 'Search brand, last 4, amount'),
    gifts.length
      ? [totalBox, activeList, oldBox]
      : h('div', { class: 'empty' }, h('p', null, 'No gift cards yet.'), h('p', { class: 'muted' }, 'Copy the voucher email or SMS, then tap Paste. Card Vault finds the codes, PINs, amounts and expiry dates.')));
}

function giftDetail(id) {
  const g = vault.gifts.find((x) => x.id === id);
  if (!g) { stack.pop(); return giftsTab(); }
  return h('div', { class: 'page' },
    topBar(g.brand || 'Gift card', { back: true, actions: [h('button', { class: 'btn ghost sm', onclick: () => push(() => giftForm(g)) }, 'Edit')] }),
    h('div', { class: 'detail' },
      h('div', { class: 'gift-hero' }, h('span', null, g.brand || 'Gift card'),
        h('div', null, h('b', null, money(giftBalance(g) ?? g.amount) || '—'), giftSpent(g) > 0 && h('small', null, ` left of ${money(g.amount)}`))),
      g.amount != null && giftState(g) !== 'expired' && h('button', { class: 'btn primary', onclick: () => push(() => spendScreen(g.id)) }, icon('plus'), 'Record a spend'),
      spendsGroup(g),
      h('div', { class: 'group' },
        secretRow('Code', g.code, { masked: `•••• ${String(g.code).slice(-4)}` }),
        g.pin && secretRow('PIN', g.pin, { masked: '•'.repeat(String(g.pin).length) }),
        plainRow('Expires', isoToDmy(g.expiry)),
        plainRow('Status', { active: 'Active', used: 'Used', expired: 'Expired' }[giftState(g)])),
      g.notes && h('div', { class: 'group' }, h('div', { class: 'field col' }, h('span', { class: 'lbl' }, 'Notes'), h('p', { class: 'notes' }, g.notes))),
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn ghost', onclick: async () => { g.used = !g.used; await save(); render(); toast(g.used ? 'Marked as used' : 'Marked as unused'); } }, g.used ? 'Mark unused' : 'Mark used'),
        h('button', {
          class: 'btn danger', onclick: async () => {
            if (!(await confirmBox('Delete this gift card?', `${g.brand || 'Gift card'} …${String(g.code).slice(-4)}`, 'Delete', true))) return;
            vault.gifts = vault.gifts.filter((x) => x.id !== id); await save(); stack = []; render(); toast('Gift card deleted');
          },
        }, 'Delete'))));
}

function spendsGroup(g) {
  const spends = [...(g.spends ?? [])].sort((a, b) => b.at - a.at);
  if (!spends.length) return null;
  return h('div', { class: 'group' },
    h('div', { class: 'field' }, h('span', { class: 'lbl' }, `Spends (${money(giftSpent(g))})`)),
    spends.map((x) => h('div', { class: 'field' },
      h('div', { class: 'fl' }, h('span', { class: 'val' }, `−${money(x.amount)}`), h('span', { class: 'lbl' }, [fmtDate(new Date(x.at)), x.note].filter(Boolean).join(' · '))),
      h('button', {
        class: 'iconbtn', 'aria-label': 'Delete spend', onclick: async () => {
          if (!(await confirmBox('Delete this spend?', `${money(x.amount)} goes back on the balance.`, 'Delete', true))) return;
          g.spends = g.spends.filter((y) => y.id !== x.id); await save(); render();
        },
      }, icon('trash')))));
}

function spendScreen(id) {
  const g = vault.gifts.find((x) => x.id === id);
  const bal = giftBalance(g);
  const amt = h('input', { type: 'number', inputmode: 'decimal', min: 0, step: '0.01', placeholder: String(bal) });
  const note = h('input', { autocomplete: 'off', placeholder: 'e.g. Shoes' });
  const err = h('p', { class: 'err', role: 'alert' });
  return h('div', { class: 'page' }, topBar('Record a spend', { back: true }),
    h('form', {
      class: 'stack form', onsubmit: async (e) => {
        e.preventDefault(); err.textContent = '';
        const n = Math.round(Number(amt.value) * 100) / 100;
        if (!(n > 0)) return (err.textContent = 'Enter the amount spent.');
        if (n > bal) return (err.textContent = `That is more than the balance of ${money(bal)}.`);
        g.spends = [...(g.spends ?? []), { id: crypto.randomUUID(), at: Date.now(), amount: n, note: note.value.trim() }];
        await save(); pop();
        const left = giftBalance(g);
        toast(left <= 0 ? 'Balance used up: moved to Used' : `${money(left)} left`);
      },
    },
    h('p', { class: 'muted' }, `${g.brand || 'Gift card'} balance: ${money(bal)}`),
    input('Amount spent (₹)', amt),
    h('button', { type: 'button', class: 'link', onclick: () => { amt.value = String(bal); } }, `Spent it all (${money(bal)})`),
    input('What for (optional)', note), err,
    h('button', { class: 'btn primary wide', type: 'submit' }, 'Save spend')));
}

function giftFields(g = {}) {
  const f = {
    brand: h('input', { list: 'brands', autocomplete: 'off', value: g.brand ?? '' }),
    code: h('input', { autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', autocorrect: 'off', value: g.code ?? '' }),
    pin: h('input', { autocomplete: 'off', inputmode: 'text', spellcheck: 'false', autocorrect: 'off', value: g.pin ?? '' }),
    amount: h('input', { type: 'number', inputmode: 'decimal', min: 0, step: '0.01', value: g.amount ?? '' }),
    expiry: h('input', { type: 'date', value: g.expiry ?? '' }),
  };
  f.read = () => ({
    brand: f.brand.value.trim(), code: f.code.value.trim(), pin: f.pin.value.trim(),
    amount: f.amount.value === '' ? null : Number(f.amount.value), expiry: f.expiry.value,
  });
  return f;
}
const brandList = () => h('datalist', { id: 'brands' }, BRANDS.map((b) => h('option', { value: b })));

function giftForm(existing) {
  const g = existing ?? {};
  const f = giftFields(g);
  const notes = h('textarea', { rows: 3, value: g.notes ?? '' });
  const err = h('p', { class: 'err', role: 'alert' });
  const form = h('form', {
    class: 'stack form', onsubmit: async (e) => {
      e.preventDefault();
      const v = f.read();
      if (!v.code) return (err.textContent = 'Enter the code.');
      const rec = { ...g, id: g.id ?? crypto.randomUUID(), addedAt: g.addedAt ?? Date.now(), used: g.used ?? false, ...v, notes: notes.value.trim() };
      const i = vault.gifts.findIndex((x) => x.id === rec.id);
      if (i >= 0) vault.gifts[i] = rec; else vault.gifts.push(rec);
      await save();
      stack = existing ? [() => giftDetail(rec.id)] : [];
      render(); toast(existing ? 'Saved' : 'Gift card added');
    },
  }, input('Brand', f.brand), brandList(), input('Code or card number', f.code), input('PIN', f.pin),
  h('div', { class: 'two' }, input('Amount (₹)', f.amount), input('Expires', f.expiry)),
  input('Notes', notes), err, h('button', { class: 'btn primary wide', type: 'submit' }, existing ? 'Save changes' : 'Add gift card'));
  return h('div', { class: 'page' }, topBar(existing ? 'Edit gift card' : 'Add gift card', { back: true }), form);
}

function pasteScreen() {
  const ta = h('textarea', { rows: 9, placeholder: 'Paste the voucher email, SMS or sheet rows here', spellcheck: 'false', autocorrect: 'off' });
  const out = h('div', { class: 'stack' });
  const pasteBtn = navigator.clipboard?.readText && h('button', {
    type: 'button', class: 'btn ghost', onclick: async () => {
      try { ta.value = await navigator.clipboard.readText(); run(); } catch { toast('Paste into the box instead'); }
    },
  }, icon('paste'), 'Paste from clipboard');

  function run() {
    out.replaceChildren();
    const found = parseGiftCards(ta.value);
    if (!ta.value.trim()) return;
    if (!found.length) return out.append(h('p', { class: 'err' }, 'No gift card codes found. Add it by hand instead.'));
    const rows = found.map((g) => {
      const known = vault.gifts.some((x) => x.code === g.code);
      const f = giftFields(g);
      const keep = h('input', { type: 'checkbox', checked: !known });
      return { f, keep, el: h('div', { class: `found ${known ? 'known' : ''}` },
        h('label', { class: 'keep' }, keep, h('span', null, known ? 'Already saved' : 'Save this card')),
        input('Brand', f.brand), input('Code', f.code), input('PIN', f.pin),
        h('div', { class: 'two' }, input('Amount (₹)', f.amount), input('Expires', f.expiry))) };
    });
    out.append(h('h3', { class: 'sect' }, `Found ${found.length} gift card${found.length > 1 ? 's' : ''}. Check before saving.`), brandList(), ...rows.map((r) => r.el),
      h('button', {
        class: 'btn primary wide', onclick: async () => {
          const picked = rows.filter((r) => r.keep.checked).map((r) => r.f.read()).filter((v) => v.code);
          if (!picked.length) return toast('Nothing selected');
          for (const v of picked) vault.gifts.push({ id: crypto.randomUUID(), addedAt: Date.now(), used: false, notes: '', ...v });
          await save(); stack = []; tab = 'gifts'; render(); toast(`Saved ${picked.length} gift card${picked.length > 1 ? 's' : ''}`);
        },
      }, 'Save selected'));
  }
  ta.addEventListener('input', () => { clearTimeout(ta._t); ta._t = setTimeout(run, 250); });
  return h('div', { class: 'page' }, topBar('Paste gift cards', { back: true }),
    h('div', { class: 'stack form' }, pasteBtn, ta, h('p', { class: 'hint' }, 'The text is read on this phone only and is not kept after you leave this screen.'), out));
}

// ---------- loyalty and membership cards ----------
const PROGRAMS = ['Starbucks Rewards', 'Air India Maharaja Club', 'IndiGo BluChip', 'Club Vistara', 'Decathlon', 'Shoppers Stop First Citizen',
  'Lifestyle Rewards', 'Reliance One', 'Tata Neu', 'More Rewards', 'DMart', 'Spencer\'s', 'Croma', 'Nykaa Prive', 'Taj InnerCircle',
  'Marriott Bonvoy', 'IHG One Rewards', 'Hilton Honors', 'Gym membership', 'Library card', 'Parking pass'];

function loyaltyMatches(l, f) {
  const q = norm(f.q).trim();
  if (!q) return true;
  const hay = norm([l.name, l.number, l.holder, l.notes].join(' '));
  return q.split(/\s+/).every((w) => hay.includes(w));
}

function loyaltyTab() {
  const items = [...vault.loyalty].sort((a, b) => a.name.localeCompare(b.name));
  const f = filters.loyalty;
  const list = h('div', { class: 'gift-list' });
  const fill = () => {
    const shown = items.filter((l) => loyaltyMatches(l, f));
    list.replaceChildren(...(shown.length ? shown.map((l) => h('button', { class: 'gift-item', onclick: () => push(() => loyaltyDetail(l.id)) },
      h('div', { class: 'gi-main' }, h('span', { class: 'gi-brand' }, l.name), h('span', { class: 'gi-code mono' }, l.number)),
      h('div', { class: 'gi-side' }, h('span', { class: 'gi-exp' }, l.format === 'none' ? 'Number' : l.format === 'qr' ? 'QR' : 'Barcode'))))
      : [h('p', { class: 'none muted' }, 'No loyalty cards match.')]));
  };
  if (items.length) fill();
  return h('div', { class: 'page' },
    topBar('Loyalty'),
    h('div', { class: 'head' }, h('h1', null, 'Loyalty'), h('button', { class: 'btn primary sm', onclick: () => push(() => loyaltyForm()) }, icon('plus'), 'Add')),
    items.length > 1 && filterBar(f, [], fill, 'Search name or number'),
    items.length ? list
      : h('div', { class: 'empty' }, h('p', null, 'No loyalty cards yet.'), h('p', { class: 'muted' }, 'Store membership and rewards cards, and show the barcode or QR code at the counter.')));
}

function loyaltyDetail(id) {
  const l = vault.loyalty.find((x) => x.id === id);
  if (!l) { stack.pop(); return loyaltyTab(); }
  let code = null;
  try { code = toSvg(l.format, l.number); } catch { code = h('p', { class: 'err' }, 'This number cannot be drawn in the chosen format. Edit the card to pick another.'); }
  return h('div', { class: 'page' },
    topBar(l.name, { back: true, actions: [h('button', { class: 'btn ghost sm', onclick: () => push(() => loyaltyForm(l)) }, 'Edit')] }),
    h('div', { class: 'detail' },
      h('div', { class: `scan ${l.format}` },
        h('span', { class: 'scan-name' }, l.name),
        code,
        h('span', { class: 'scan-num mono' }, l.number),
        code && h('span', { class: 'scan-hint' }, 'Turn screen brightness up if the scanner struggles')),
      h('div', { class: 'group' },
        plainRow('Number', l.number, h('div', { class: 'fa' }, h('button', { class: 'iconbtn', 'aria-label': 'Copy number', onclick: () => copy(l.number, 'Number') }, icon('copy')))),
        plainRow('Name on card', l.holder),
        plainRow('Format', FORMATS[l.format])),
      l.notes && h('div', { class: 'group' }, h('div', { class: 'field col' }, h('span', { class: 'lbl' }, 'Notes'), h('p', { class: 'notes' }, l.notes))),
      h('button', {
        class: 'btn danger wide', onclick: async () => {
          if (!(await confirmBox('Delete this loyalty card?', l.name, 'Delete', true))) return;
          vault.loyalty = vault.loyalty.filter((x) => x.id !== id); await save(); stack = []; render(); toast('Loyalty card deleted');
        },
      }, 'Delete')));
}

function loyaltyForm(existing) {
  const l = existing ?? {};
  const name = h('input', { list: 'programs', autocomplete: 'off', value: l.name ?? '', placeholder: 'Starbucks Rewards' });
  const number = h('input', { autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', autocorrect: 'off', value: l.number ?? '', placeholder: 'Member number' });
  const holder = h('input', { autocomplete: 'off', value: l.holder ?? '' });
  const format = h('select', null, Object.entries(FORMATS).map(([k, v]) => h('option', { value: k, selected: (l.format ?? 'code128') === k }, v)));
  const notes = h('textarea', { rows: 3, value: l.notes ?? '' });
  const preview = h('div', { class: 'scan small-scan' });
  const err = h('p', { class: 'err', role: 'alert' });
  const sync = () => {
    err.textContent = '';
    const v = number.value.trim();
    if (!v || format.value === 'none') { preview.hidden = true; return; }
    try { preview.replaceChildren(toSvg(format.value, v)); preview.hidden = false; } catch (x) { preview.hidden = true; err.textContent = x.message; }
  };
  number.addEventListener('input', sync); format.addEventListener('change', sync);
  const form = h('form', {
    class: 'stack form', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const rec = { ...l, id: l.id ?? crypto.randomUUID(), addedAt: l.addedAt ?? Date.now(), name: name.value.trim(), number: number.value.trim(), holder: holder.value.trim(), format: format.value, notes: notes.value.trim() };
      if (!rec.name) return (err.textContent = 'Enter the program name.');
      if (!rec.number) return (err.textContent = 'Enter the card or member number.');
      try { validateCode(rec.format, rec.number); } catch (x) { return (err.textContent = x.message); }
      const i = vault.loyalty.findIndex((x) => x.id === rec.id);
      if (i >= 0) vault.loyalty[i] = rec; else vault.loyalty.push(rec);
      await save();
      stack = [() => loyaltyDetail(rec.id)];
      render(); toast(existing ? 'Saved' : 'Loyalty card added');
    },
  },
  input('Program', name), h('datalist', { id: 'programs' }, PROGRAMS.map((p) => h('option', { value: p }))),
  input('Card or member number', number, h('span', { class: 'hint' }, 'Tip: iOS Scan Text in the keyboard can read the number off the card.')),
  input('Show as', format, h('span', { class: 'hint' }, 'Match what is printed on the card. Most store cards use Code 128; product-style 13-digit codes are EAN-13.')),
  preview,
  input('Name on card', holder),
  input('Notes', notes), err,
  h('button', { class: 'btn primary wide', type: 'submit' }, existing ? 'Save changes' : 'Add loyalty card'));
  sync();
  return h('div', { class: 'page' }, topBar(existing ? 'Edit loyalty card' : 'Add loyalty card', { back: true }), form);
}

// ---------- backup reminder ----------
const BACKUP_NUDGE_DAYS = 7;

function backupNudge() {
  const s = vault.settings;
  const items = vault.cards.length + vault.gifts.length + vault.loyalty.length;
  if (!items || (s.backupSnoozeUntil ?? 0) > Date.now()) return null;
  const changed = !s.lastBackupAt || (s.lastChangeAt ?? 0) > s.lastBackupAt;
  const stale = !s.lastBackupAt || Date.now() - s.lastBackupAt > BACKUP_NUDGE_DAYS * 86400000;
  if (!changed || !stale) return null;
  const text = s.lastBackupAt
    ? `Your last backup is from ${fmtDate(new Date(s.lastBackupAt))} and doesn't have your latest changes.`
    : 'You have no backup yet. If this phone is lost or reset, the vault is gone.';
  return h('div', { class: 'nudge' },
    h('p', null, h('b', null, 'Back up your vault'), h('span', null, text)),
    h('div', { class: 'row-btns tight' },
      h('button', { class: 'btn ghost sm', onclick: async () => { s.backupSnoozeUntil = Date.now() + 3 * 86400000; await save({ touch: false }); render(); } }, 'Later'),
      h('button', { class: 'btn primary sm', onclick: () => push(backupScreen) }, 'Back up')));
}

// ---------- more ----------
function moreTab() {
  const s = vault.settings;
  const autoSel = h('select', {
    onchange: async (e) => { s.autoLock = Number(e.target.value); await save({ touch: false }); bumpIdle(); toast('Saved'); },
  }, AUTO_LOCK.map(([v, l]) => h('option', { value: v, selected: s.autoLock === v }, l)));
  const cal = buildIcs({ cards: vault.cards, gifts: vault.gifts }).counts;
  const calParts = [[cal.bills, 'bill due date', 'bill due dates'], [cal.fees, 'annual fee', 'annual fees'], [cal.expiry, 'card expiry', 'card expiries'], [cal.gifts, 'gift card expiry', 'gift card expiries']]
    .filter(([n]) => n).map(([n, one, many]) => `${n} ${n > 1 ? many : one}`);
  const last = s.lastBackupAt ? fmtDate(new Date(s.lastBackupAt)) : 'Never';
  return h('div', { class: 'page' },
    topBar('More'),
    h('div', { class: 'head' }, h('h1', null, 'More')),
    h('div', { class: 'group' },
      h('div', { class: 'field' }, h('div', { class: 'fl' }, h('span', { class: 'val' }, 'Auto-lock'), h('span', { class: 'lbl' }, 'After you leave the app')), autoSel),
      h('div', { class: 'field' }, h('div', { class: 'fl' }, h('span', { class: 'val' }, 'Face ID'), h('span', { class: 'lbl' }, meta.faceId ? 'On' : 'Off')),
        meta.faceId
          ? h('button', {
            class: 'btn ghost sm', onclick: async () => {
              if (!(await confirmBox('Turn off Face ID?', 'You will unlock with your passphrase. The passkey stays in the Passwords app until you delete it there.', 'Turn off', true))) return;
              meta.faceId = null; await S.put('meta', meta); render(); toast('Face ID is off');
            },
          }, 'Turn off')
          : h('button', { class: 'btn primary sm', onclick: async () => { if (await enableFaceId()) render(); } }, 'Turn on')),
      h('button', { class: 'field link-row', onclick: () => push(changePassScreen) }, h('span', { class: 'val' }, 'Change passphrase'), icon('back', 'ic flip'))),
    h('h3', { class: 'sect' }, 'Reminders'),
    h('div', { class: 'group' },
      h('div', { class: 'field col' },
        h('p', { class: 'muted small' }, calParts.length
          ? `Adds ${calParts.join(', ')} to your Calendar, with alerts. Only names go into Calendar, never numbers, codes or PINs. Paid bills are left out. Add again after changes.`
          : 'Set a bill due date, annual fee month or expiry on a card, or an expiry on a gift card, first.'),
        h('button', { class: 'btn primary', disabled: !calParts.length, onclick: exportCalendar }, icon('cal'), 'Add to Calendar'))),
    h('h3', { class: 'sect' }, 'Backup'),
    h('div', { class: 'group' },
      h('div', { class: 'field col' },
        h('p', { class: `small ${s.lastBackupAt ? 'muted' : 'warn-text'}` }, `Last backup: ${last}. Without a backup, losing this phone means losing the vault.`),
        h('div', { class: 'row-btns' },
          h('button', { class: 'btn primary', onclick: () => push(backupScreen) }, 'Back up'),
          h('button', { class: 'btn ghost', onclick: () => restoreFlow(false) }, 'Restore')))),
    h('h3', { class: 'sect' }, 'About'),
    h('div', { class: 'group' },
      h('div', { class: 'field col' }, h('p', { class: 'muted small' },
        `Card Vault ${VERSION}. Works offline. The page is not allowed to make network requests, so your data cannot leave this phone. Vault: AES-256-GCM. Passphrase: PBKDF2-SHA256, 600,000 rounds. Face ID: passkey PRF. Revealed values hide after 20 s.`))),
    h('button', { class: 'btn danger wide', onclick: eraseAll }, 'Erase everything'));
}

function changePassScreen() {
  const cur = h('input', { type: 'password', autocomplete: 'current-password' });
  const p1 = h('input', { type: 'password', autocomplete: 'new-password' });
  const p2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const err = h('p', { class: 'err', role: 'alert' });
  return h('div', { class: 'page' }, topBar('Change passphrase', { back: true }),
    h('form', {
      class: 'stack form', onsubmit: async (e) => {
        e.preventDefault(); err.textContent = '';
        try { await C.unwrapWithPassphrase(meta.passphrase, cur.value); } catch { return (err.textContent = 'Current passphrase is wrong.'); }
        if (p1.value.length < 10) return (err.textContent = 'Use at least 10 characters.');
        if (p1.value !== p2.value) return (err.textContent = 'The new passphrases do not match.');
        meta.passphrase = await C.wrapWithPassphrase(dek, p1.value);
        await S.put('meta', meta); pop(); toast('Passphrase changed');
      },
    }, input('Current passphrase', cur), input('New passphrase', p1), input('Repeat new passphrase', p2), err,
    h('button', { class: 'btn primary wide', type: 'submit' }, 'Change passphrase')));
}

async function shareOrDownload(bytes, filename, type) {
  const file = new File([bytes], filename, { type });
  expectAway();
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; } catch (e) { if (e?.name === 'AbortError') return false; }
  }
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return true;
}

function exportCalendar() {
  const { text, events } = buildIcs({ cards: vault.cards, gifts: vault.gifts });
  expectAway();
  // Opening the file directly lets iOS show its "Add All" calendar sheet.
  const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar' }));
  const a = h('a', { href: url, download: 'card-vault-reminders.ics' });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  toast(`${events} reminders ready: tap Add All in Calendar`);
}

function backupScreen() {
  const p1 = h('input', { type: 'password', autocomplete: 'new-password' });
  const p2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const err = h('p', { class: 'err', role: 'alert' });
  const btn = h('button', { class: 'btn primary wide', type: 'submit' }, 'Create backup file');
  return h('div', { class: 'page' }, topBar('Back up', { back: true }),
    h('form', {
      class: 'stack form', onsubmit: async (e) => {
        e.preventDefault(); err.textContent = '';
        if (p1.value.length < 10) return (err.textContent = 'Use at least 10 characters.');
        if (p1.value !== p2.value) return (err.textContent = 'The passphrases do not match.');
        btn.disabled = true; btn.textContent = 'Encrypting…';
        const bytes = await C.encryptBackup({ app: 'card-vault', v: 1, at: Date.now(), cards: vault.cards, gifts: vault.gifts, loyalty: vault.loyalty }, p1.value);
        const d = new Date();
        const name = `card-vault-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.cvault`;
        const ok = await shareOrDownload(bytes, name, 'application/octet-stream');
        btn.disabled = false; btn.textContent = 'Create backup file';
        if (!ok) return;
        vault.settings.lastBackupAt = Date.now(); vault.settings.backupSnoozeUntil = 0; await save({ touch: false }); pop(); toast('Backup created');
      },
    },
    h('p', { class: 'muted' }, 'The backup is one encrypted file. Save it to Files or iCloud Drive. It opens only with the backup passphrase you set here, which can be the same as your vault passphrase.'),
    input('Backup passphrase', p1), input('Repeat', p2), err, btn));
}

function pickFile() {
  return new Promise((resolve) => {
    const inp = h('input', { type: 'file', style: { display: 'none' } });
    inp.addEventListener('change', () => { resolve(inp.files?.[0] ?? null); inp.remove(); });
    expectAway();
    document.body.append(inp); inp.click();
  });
}

async function restoreFlow(duringSetup) {
  const file = await pickFile();
  if (!file) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const pass = h('input', { type: 'password', autocomplete: 'off' });
  const err = h('p', { class: 'err', role: 'alert' });
  const btn = h('button', { class: 'btn primary wide', type: 'submit' }, 'Open backup');
  const screen = () => h('div', { class: 'page' }, topBar('Restore', { back: true }),
    h('form', {
      class: 'stack form', onsubmit: async (e) => {
        e.preventDefault(); err.textContent = ''; btn.disabled = true; btn.textContent = 'Decrypting…';
        let data;
        try { data = await C.decryptBackup(bytes, pass.value); } catch (x) {
          err.textContent = x instanceof C.BackupError ? x.message : 'Could not read this file.';
          btn.disabled = false; btn.textContent = 'Open backup'; return;
        }
        const arr = (x) => (Array.isArray(x) ? x : []);
        const cards = arr(data.cards), gifts = arr(data.gifts), loyalty = arr(data.loyalty);
        if (duringSetup) {
          pendingRestore = { ...emptyVault(), cards, gifts, loyalty };
          stack = []; render(); return;
        }
        // Merge: add what is missing, update what the backup also has. Nothing is dropped.
        let added = 0, updated = 0;
        for (const [list, incoming] of [[vault.cards, cards], [vault.gifts, gifts], [vault.loyalty, loyalty]]) {
          for (const r of incoming) {
            const i = list.findIndex((x) => x.id === r.id);
            if (i >= 0) { list[i] = r; updated++; } else { list.push(r); added++; }
          }
        }
        await save(); stack = []; render(); toast(`Restored: ${added} added, ${updated} updated`);
      },
    }, h('p', { class: 'muted' }, `${file.name}. Cards, gift cards and loyalty cards in the backup are added to this vault; existing entries with the same ID are replaced by the backup copy.`),
    input('Backup passphrase', pass), err, btn));
  push(screen);
  if (duringSetup) { root.replaceChildren(screen()); }
}

async function eraseAll() {
  if (!(await confirmBox('Erase everything?', 'All cards, gift cards and keys are deleted from this phone. Only a backup file can bring them back.', 'Erase', true))) return;
  if (!(await confirmBox('Are you sure?', 'This cannot be undone.', 'Erase now', true))) return;
  await S.wipe();
  meta = null; dek = null; vault = null; stack = []; tab = 'cards';
  render();
  toast('Vault erased. Delete the Card Vault passkey in the Passwords app too.');
}

// ---------- app updates ----------
// A new version installs in the background and waits. The bar below lets you switch to it;
// switching reloads the page, which locks the vault (everything is already saved).
let wantReload = false;

function showUpdateBar(worker) {
  if (document.querySelector('.update-bar')) return;
  const bar = h('div', { class: 'update-bar', role: 'status' },
    h('span', null, h('b', null, 'Update available'), h('small', null, 'The app restarts and locks')),
    h('button', {
      class: 'btn primary sm', onclick: (e) => {
        e.currentTarget.disabled = true; e.currentTarget.textContent = 'Updating…';
        wantReload = true;
        worker.postMessage({ type: 'SKIP_WAITING' });
      },
    }, 'Update now'));
  document.body.append(bar);
  document.body.classList.add('has-update');
}

async function watchForUpdates() {
  if (!('serviceWorker' in navigator)) return;
  let reg;
  try { reg = await navigator.serviceWorker.register('/sw.js'); } catch { return; }
  const check = () => { if (reg.waiting && navigator.serviceWorker.controller) showUpdateBar(reg.waiting); };
  check();
  reg.addEventListener('updatefound', () => {
    const w = reg.installing;
    w?.addEventListener('statechange', () => { if (w.state === 'installed') check(); });
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (wantReload) location.reload(); });
  const poll = () => { if (navigator.onLine !== false) reg.update().catch(() => {}); };
  poll();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
}

// ---------- pull down to refresh ----------
// Home Screen apps on iOS have no pull-to-refresh, and a real reload would lock the vault.
// Pulling down instead checks for a new version (installs it if found) and redraws the screen.
const PULL_TRIGGER = 64;
let pullStartY = null, pullDist = 0, refreshing = false;
const ptr = h('div', { class: 'ptr', 'aria-hidden': 'true' }, icon('refresh'));

function waitInstalled(worker, ms) {
  return new Promise((resolve) => {
    if (!worker || worker.state === 'installed' || worker.state === 'activated') return resolve();
    const t = setTimeout(resolve, ms);
    worker.addEventListener('statechange', () => { if (worker.state !== 'installing') { clearTimeout(t); resolve(); } });
  });
}

async function pullRefresh() {
  refreshing = true;
  ptr.classList.add('spin');
  const started = Date.now();
  let offline = navigator.onLine === false, waiting = null;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg && !offline) {
      try { await reg.update(); } catch { offline = true; }
      await waitInstalled(reg.installing, 15_000);
      if (reg.waiting && navigator.serviceWorker.controller) waiting = reg.waiting;
    }
  } catch { /* no service worker: just redraw */ }
  await new Promise((r) => setTimeout(r, Math.max(0, 500 - (Date.now() - started))));
  if (waiting) {
    toast('Installing the new version…');
    wantReload = true;
    waiting.postMessage({ type: 'SKIP_WAITING' });
    return;
  }
  // Redraw (due dates, chips) unless a form is open, so nothing typed is lost.
  if (!root.querySelector('form')) render();
  ptr.classList.remove('spin', 'show');
  ptr.style.transform = '';
  refreshing = false;
  toast(offline ? 'Offline: could not check for updates' : 'Up to date');
}

addEventListener('touchstart', (e) => {
  if (refreshing || e.touches.length !== 1 || window.scrollY > 0 || document.querySelector('.modal-wrap')) return;
  if (e.target.closest?.('textarea, select, .fchips')) return;
  pullStartY = e.touches[0].clientY; pullDist = 0;
}, { passive: true });

addEventListener('touchmove', (e) => {
  if (pullStartY == null) return;
  const dy = e.touches[0].clientY - pullStartY;
  if (dy <= 0 || window.scrollY > 0) { pullDist = 0; ptr.classList.remove('show'); ptr.style.transform = ''; return; }
  pullDist = Math.min(dy * 0.5, 110);
  if (!ptr.isConnected) document.body.append(ptr);
  ptr.classList.add('show');
  ptr.classList.toggle('ready', pullDist >= PULL_TRIGGER);
  ptr.style.transform = `translate(-50%, ${pullDist}px) rotate(${Math.min(pullDist / PULL_TRIGGER, 1) * 270}deg)`;
}, { passive: true });

addEventListener('touchend', () => {
  if (pullStartY == null) return;
  pullStartY = null;
  if (pullDist >= PULL_TRIGGER) {
    ptr.style.transform = `translate(-50%, ${PULL_TRIGGER}px)`;
    pullRefresh();
  } else {
    ptr.classList.remove('show', 'ready'); ptr.style.transform = '';
  }
  pullDist = 0;
}, { passive: true });

// ---------- boot ----------
async function boot() {
  watchForUpdates();
  try {
    meta = (await S.get('meta')) ?? null;
  } catch {
    root.replaceChildren(h('main', { class: 'gate' }, h('h1', null, 'Storage unavailable'), h('p', { class: 'muted' }, 'This browser is blocking storage, so the vault cannot open here.')));
    return;
  }
  render();
}
boot();
