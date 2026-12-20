# Card Vault

Private, offline vault for credit cards and gift cards, installed on iPhone as a Home Screen web app.
Live: https://vault.example.com (static files only; no server stores anything).

Inspired by TorchKeep (Android). Own code, not a port.

## Security model
- Page CSP has `connect-src 'none'`: the app cannot make network requests. Only `sw.js` may fetch, and only the app's own files.
- DEK: random AES-256-GCM key, held in memory only while unlocked. The vault (`kv/vault` in IndexedDB) is AES-GCM(DEK, JSON).
- DEK stored wrapped twice:
  - passphrase: PBKDF2-SHA256, 600k rounds
  - Face ID: platform passkey (rpId = host) with the WebAuthn PRF extension → HKDF → wrap key. The PRF secret only comes out after Face ID.
- Auto-lock: Immediately (default, plus 2 min idle) / 1 / 5 / 15 min. Opening a share sheet, file picker or Face ID gives that trip 2 min.
- The screen is blanked when the app goes to the background. Revealed values hide after 20 s.
- Reminders: an .ics with the next 12 unpaid due dates per card, the annual-fee month, card expiry and gift card expiry (labels only, never numbers, codes or PINs). iPhone Calendar alerts offline.
- Backup: `.cvault` = `CVAULT1 | salt(16) | iv(12) | AES-GCM(PBKDF2-600k(passphrase), JSON)`.
- iOS web limits: clipboard is not reliably auto-cleared, screenshots can't be blocked, no NFC.

## Code
- `js/model.js`: networks, Luhn, formatting, due dates
- `js/giftparse.js`: gift card text parser
- `js/ics.js`: calendar file (bill dues minus paid ones, annual fee, card expiry, gift card expiry)
- `js/barcode.js`: Code 128 / EAN-13 encoders + QR via `js/vendor/qrcode.js` (MIT, see vendor/README.md)
- `js/crypto.js`: keys, passkey PRF, backup format
- `js/store.js`: IndexedDB
- `js/app.js`: UI, lock, flows
- `sw.js`: offline cache. **Bump `VERSION` on every deploy.**

## Test
- `npm test`: unit tests (node only)
- `node test/serve.mjs "$PWD" 5173 &` then `NODE_PATH=~/.cache/site-shots/node_modules node test/e2e.cjs <outdir>`: full browser run with a virtual Face ID passkey (setup, cards, paste, calendar, backup, lock/unlock, restore), screenshots in `<outdir>`

Deploy: see `.claude/skills/deploy/SKILL.md`.
