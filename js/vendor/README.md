# Vendored code

- `qrcode.js`: qrcode-generator 2.0.4 by Kazuhiko Arase, MIT license (header in file). The npm package's `dist/qrcode.mjs`, unmodified, renamed to .js so servers send a JavaScript MIME type.
- `js/barcode.js` uses the Code 128 bar table and EAN-13 L/G/R tables from JsBarcode 3.12.3 (MIT, Johan Lindell). These are the published symbology tables.
