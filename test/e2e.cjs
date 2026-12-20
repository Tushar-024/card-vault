const { chromium } = require('playwright');
const fs = require('fs');
const OUT = process.argv[2]; const URL = process.argv[3] || 'http://localhost:5173/';
const shot = (p, n) => p.screenshot({ path: `${OUT}/${n}.png` });
(async () => {
  const b = await chromium.launch({ channel: 'chrome', headless: true });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'dark', acceptDownloads: true });
  const p = await ctx.newPage();
  const problems = [];
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
  p.on('pageerror', (e) => { problems.push('PAGEERROR ' + e.message); console.log('PAGEERROR', e.message, e.stack?.split('\n')[1]); });
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });

  await p.goto(URL); await p.waitForSelector('.gate'); await shot(p, '01-setup');
  await p.fill('input[placeholder=Passphrase]', 'correct horse battery');
  await p.fill('input[placeholder="Repeat passphrase"]', 'correct horse battery');
  await p.click('text=Create vault');
  await p.waitForSelector('text=Turn on Face ID'); await shot(p, '02-faceid-offer');
  await p.click('text=Turn on Face ID');
  await p.waitForSelector('.tabs'); await p.waitForTimeout(300);
  console.log('faceId after setup:', await p.evaluate(() => new Promise(r => { const q = indexedDB.open('card-vault'); q.onsuccess = () => { const g = q.result.transaction('kv').objectStore('kv').get('meta'); g.onsuccess = () => r(!!g.result.faceId); }; })));
  await shot(p, '03-cards-empty');

  // add two cards
  const add = async (num, exp, cvv, bank, name, opts = {}) => {
    await p.click('.head >> text=Add');
    await p.fill('input[name=number]', num); await p.fill('input[name=exp]', exp); await p.fill('input[name=cvv]', cvv);
    await p.fill('input[name=holder]', 'TEST USER'); await p.fill('input[name=bank]', bank); await p.fill('input[name=cardname]', name);
    if (opts.due) { await p.selectOption('select[name=dueMode]', 'day'); await p.selectOption('select[name=dueDay]', String(opts.due)); }
    if (opts.bill) { await p.selectOption('select[name=dueMode]', 'bill'); await p.selectOption('select[name=billDay]', String(opts.bill)); await p.fill('input[name=after]', '20'); }
    if (opts.fee) { await p.fill('input[name=limit]', '500000'); await p.fill('input[name=fee]', '2500'); await p.selectOption('select[name=feeMonth]', '1'); await p.fill('input[name=waiver]', '300000'); await p.fill('textarea[name=rewards]', 'Swiggy, Zomato 10x\nFuel surcharge waiver\n8 lounge visits a year'); }
    if (opts.shot) await shot(p, opts.shot);
    await p.click('button[type=submit]'); await p.waitForSelector('.tabs');
  };
  await add('4111111111111111', '0829', '123', 'HDFC Bank', 'Regalia Gold', { due: 5, fee: true, shot: '04-add-card' });
  await add('6521123456789012', '1128', '456', 'SBI Card', 'BPCL Octane', { bill: 22 });
  await add('378282246310005', '0127', '7890', 'American Express', 'Platinum Travel');
  await p.waitForTimeout(400); await shot(p, '05-cards-list');
  await p.click('.cc-item >> nth=0'); await p.waitForSelector('.detail');
  await p.click('[aria-label="Show Card number"]');
  console.log('revealed:', await p.locator('.field .val.mono').first().textContent());
  await shot(p, '06-card-detail');
  await p.click('text=Mark paid'); await p.waitForSelector('text=Undo');
  console.log('after mark paid:', (await p.locator('.detail .group >> nth=1').innerText()).replace(/\n/g, ' | '));
  await p.evaluate(() => window.scrollTo(0, 500)); await shot(p, '06b-card-detail-paid');
  await p.click('[aria-label=Back]');
  console.log('nudge before backup:', await p.locator('.nudge').count()); await shot(p, '05d-nudge');
  console.log('card chips:', JSON.stringify(await p.locator('.chip-col').allInnerTexts()));
  await p.click('.fchips >> text=Due soon');
  await p.click('.fchips >> text=All');
  await p.fill('input.search', 'fuel'); console.log('search fuel:', await p.locator('.cc-item').count(), await p.locator('.reward-hit').allInnerTexts());
  await shot(p, '05c-reward-search'); await p.fill('input.search', '');

  // search + filters on cards
  await p.fill('input.search', 'sbi'); console.log('filter sbi:', await p.locator('.cc-item').count());
  await p.fill('input.search', '0005'); console.log('filter 0005:', await p.locator('.cc-item').count());
  await p.fill('input.search', '');
  await p.click('.fchips >> text=HDFC Bank'); console.log('chip HDFC:', await p.locator('.cc-item').count());
  await p.click('.fchips >> text=Due soon'); console.log('chip due soon:', await p.locator('.cc-item').count(), await p.locator('.none').textContent().catch(() => ''));
  await p.click('.fchips >> text=All'); await p.fill('input.search', 'visa'); await shot(p, '05b-cards-filter'); await p.fill('input.search', '');
  // gift cards via paste
  await p.click('.tab >> text=Gift cards');
  await p.click('.head >> text=Paste');
  await p.fill('textarea', `Myntra gift cards\nCard No: 1111222233334444  PIN: 1111  Value: Rs 500\nCard No: 5555666677778888  PIN: 2222  Value: Rs 1000\nValid till 31/01/2027`);
  await p.waitForSelector('.found'); await p.waitForTimeout(300); await shot(p, '07-paste');
  await p.click('text=Save selected'); await p.waitForSelector('.gift-list');
  await p.click('.head >> text=Add'); await p.fill('.form input >> nth=0', 'Amazon Pay'); await p.fill('.form input >> nth=1', 'AQ7X-K2LM9P-3RT4W'); await p.fill('.form input >> nth=3', '2000');
  await p.click('button[type=submit]'); await p.waitForSelector('.gift-list'); await p.waitForTimeout(300); await shot(p, '08-gifts');
  await p.click('.fchips >> text=Myntra'); console.log('chip Myntra:', await p.locator('.gift-item').count(), await p.locator('.total b').textContent());
  await p.click('.fchips >> text=Expiring soon'); console.log('chip expiring:', await p.locator('.gift-item').count());
  await p.click('.fchips >> text=All'); await p.fill('input.search', 'amazon'); console.log('search amazon:', await p.locator('.gift-item').count());
  await shot(p, '08b-gifts-filter'); await p.fill('input.search', '');
  // spends on a gift card
  await p.click('.gift-item >> text=…4444'); await p.click('text=Record a spend');
  await p.fill('.form input >> nth=0', '200'); await p.fill('.form input >> nth=1', 'Shoes'); await p.click('text=Save spend');
  await p.waitForSelector('text=Spends'); console.log('after spend:', await p.locator('.gift-hero').innerText().then((t) => t.replace(/\n/g, ' ')));
  await shot(p, '08c-gift-spend');
  await p.click('text=Record a spend'); await p.click('text=Spent it all'); await p.click('text=Save spend'); await p.waitForTimeout(200);
  await p.click('[aria-label=Back]');
  console.log('gift total after spends:', await p.locator('.total b').textContent(), 'used:', await p.locator('.old summary').textContent());
  await shot(p, '08d-gifts-after-spend');

  // loyalty cards, decoded with Chrome's barcode reader
  await p.click('.tab >> text=Loyalty');
  const addLoyalty = async (name, number, format) => {
    await p.click('.head >> text=Add');
    await p.fill('.form input >> nth=0', name); await p.fill('.form input >> nth=1', number); await p.selectOption('.form select', format);
    await p.click('button[type=submit]'); await p.waitForSelector('.scan');
    const decoded = await p.evaluate(async () => {
      const svg = document.querySelector('.scan svg'); if (!svg) return 'no svg';
      if (!('BarcodeDetector' in window)) return 'no detector';
      const vb = svg.viewBox.baseVal; const scale = Math.max(4, Math.ceil(800 / vb.width));
      const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
      await img.decode();
      const c = document.createElement('canvas'); c.width = vb.width * scale; c.height = vb.height * scale;
      const g = c.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(img, 0, 0, c.width, c.height);
      const r = await new BarcodeDetector().detect(c);
      return r.map((x) => `${x.format}:${x.rawValue}`).join(',') || 'nothing found';
    });
    console.log(`loyalty ${format}:`, decoded);
    return decoded;
  };
  await addLoyalty('Starbucks Rewards', 'SBUX-12345678', 'qr'); await shot(p, '13-loyalty-qr'); await p.click('[aria-label=Back]');
  await addLoyalty('Decathlon', 'DC2026123456', 'code128'); await shot(p, '13b-loyalty-128'); await p.click('[aria-label=Back]');
  await addLoyalty('More Rewards', '400638133393', 'ean13'); await p.click('[aria-label=Back]');
  await p.click('.head >> text=Add'); await p.fill('.form input >> nth=0', 'Bad'); await p.fill('.form input >> nth=1', '123'); await p.selectOption('.form select', 'ean13');
  console.log('ean13 bad number:', await p.locator('.form .err').textContent()); await p.click('[aria-label=Back]');
  await shot(p, '13c-loyalty-list');

  // more, calendar, backup
  await p.click('.tab >> text=More'); await p.waitForTimeout(200); await shot(p, '09-more');
  const [ics] = await Promise.all([p.waitForEvent('download'), p.click('text=Add to Calendar')]);
  await ics.saveAs(`${OUT}/bills.ics`);
  console.log('calendar:', await p.locator('text=Adds ').first().textContent());
  await p.click('text=Back up');
  await p.fill('.form input >> nth=0', 'backup pass 123'); await p.fill('.form input >> nth=1', 'backup pass 123');
  const [bk] = await Promise.all([p.waitForEvent('download'), p.click('text=Create backup file')]);
  await bk.saveAs(`${OUT}/backup.cvault`);
  await p.waitForTimeout(300);
  await p.click('.tab >> text=Cards'); console.log('nudge after backup:', await p.locator('.nudge').count());

  // lock + face id unlock
  await p.click('[aria-label="Lock now"]'); await p.waitForSelector('text=Vault locked'); await shot(p, '10-locked');
  console.log('dom has number while locked:', (await p.content()).includes('4111'));
  await p.click('text=Unlock with Face ID'); await p.waitForSelector('.tabs');
  console.log('cards after faceid unlock:', await p.locator('.cc-item').count());

  // lock + wrong / right passphrase
  await p.click('[aria-label="Lock now"]');
  await p.click('text=Use passphrase'); await p.fill('input[type=password]', 'nope nope nope'); await p.click('form >> text=Unlock');
  await p.waitForSelector('text=Wrong passphrase.');
  await p.fill('input[type=password]', 'correct horse battery'); await p.click('form >> text=Unlock'); await p.waitForSelector('.tabs');
  console.log('unlocked with passphrase');

  // auto-lock on hide (Immediately)
  await p.waitForTimeout(10500);
  await p.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
  console.log('locked on hide:', await p.locator('text=Vault locked').count() === 1);
  await p.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); });

  // stored data has no plaintext
  const raw = await p.evaluate(() => new Promise(r => { const q = indexedDB.open('card-vault'); q.onsuccess = () => { const s = q.result.transaction('kv').objectStore('kv'); const a = s.get('vault'); a.onsuccess = () => r(JSON.stringify(a.result)); }; }));
  console.log('plaintext in IDB:', /4111|Regalia|Myntra/.test(raw));

  // restore into a fresh vault on a "new phone"
  const ctx2 = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const p2 = await ctx2.newPage(); p2.on('pageerror', (e) => problems.push('P2 ' + e.message));
  await p2.goto(URL); await p2.waitForSelector('.gate');
  const [fc] = await Promise.all([p2.waitForEvent('filechooser'), p2.click('text=Restore from a backup instead')]);
  await fc.setFiles(`${OUT}/backup.cvault`);
  await p2.fill('input[type=password]', 'wrong'); await p2.click('text=Open backup'); await p2.waitForSelector('text=Wrong backup passphrase, or the file is damaged.');
  await p2.fill('input[type=password]', 'backup pass 123'); await p2.click('text=Open backup');
  await p2.waitForSelector('text=Set a passphrase'); await shot(p2, '11-restore-setpass');
  await p2.fill('input[placeholder=Passphrase]', 'another passphrase'); await p2.fill('input[placeholder="Repeat passphrase"]', 'another passphrase');
  await p2.click('text=Create vault'); await p2.click('text=Not now'); await p2.waitForSelector('.tabs');
  console.log('restored cards:', await p2.locator('.cc-item').count());
  await p2.click('.tab >> text=Gift cards'); console.log('restored gifts:', await p2.locator('.gift-item').count());
  await p2.click('.tab >> text=Loyalty'); console.log('restored loyalty:', await p2.locator('.gift-item').count()); await p2.click('.tab >> text=Gift cards');
  await p2.waitForTimeout(300); await shot(p2, '12-light-gifts');

  // install screen for iPhone Safari
  const ctx3 = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  const p3 = await ctx3.newPage(); await p3.goto(URL); await p3.waitForSelector('text=Install Card Vault'); await shot(p3, '00-install');

  console.log('PROBLEMS:', problems.length ? problems : 'none');
  await b.close();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
