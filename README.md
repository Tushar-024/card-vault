# Card Vault

Private, offline vault for credit cards and gift cards, installed on iPhone as a Home Screen web app.
Static files only: no server, no account, no tracking. Host it on your own domain (see [Deploy your own](#deploy-your-own)).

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
- `node test/serve.mjs "$PWD" 5173 &` then `node test/e2e.cjs <outdir>` (needs Playwright and Chrome installed): full browser run with a virtual Face ID passkey (setup, cards, paste, calendar, backup, lock/unlock, restore), screenshots in `<outdir>`

## Deploy your own
There is no build step. Serve the repo root over HTTPS from any static host, on your own domain.

- **Vercel:** import the repo, or run `vercel deploy --prod`. `vercel.json` already sets the security headers.
- **Any other host:** copy the headers from `vercel.json` into your host's config. The CSP (`connect-src 'none'`) is what stops the app from making network requests, so don't skip it.
- **Choose the hostname before you add cards.** The Face ID passkey and the stored vault belong to that exact hostname. To move later, export a backup and restore it on the new one.
- **Shipping an update:** bump `VERSION` in both `sw.js` and `js/app.js`. Installed phones then show an "Update available" bar.

Then open the site in Safari on the iPhone and choose Share → Add to Home Screen.

## License
MIT, see [LICENSE](LICENSE). Vendored code keeps its own licence, see `js/vendor/README.md`.
