const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const app = require('./app.js');

function runTests() {
  let passed = 0;
  function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  }

  test('annualizeRate computes 1h and 8h APR accurately', () => {
    assert.ok(Math.abs(app.annualizeRate(0.0001, 24) - 87.6) < 1e-6);
    assert.ok(Math.abs(app.annualizeRate(0.0001, 3) - 10.95) < 1e-6);
    assert.equal(app.annualizeRate('bad', 24), 0);
  });

  test('parseHyperliquidFunding extracts valid rows', () => {
    const payload = [
      { universe: [{ name: 'BTC' }, { name: 'ETH' }] },
      [
        { funding: '0.0001', markPx: '65000', dayNtlVlm: '1200000' },
        { funding: '-0.00005', markPx: '3200', dayNtlVlm: '800000' },
      ],
    ];
    const rows = app.parseHyperliquidFunding(payload);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].venue, 'Hyperliquid');
    assert.ok(Math.abs(rows[0].apr - 87.6) < 1e-6);
    assert.equal(rows[1].bias, 'Long Perp / Short Spot');
  });

  test('parseBinanceFunding filters USDT perps and computes 8h APR', () => {
    const payload = [
      { symbol: 'BTCUSDT', lastFundingRate: '0.0001', markPrice: '65010' },
      { symbol: 'ETHUSDC', lastFundingRate: '0.0001', markPrice: '3200' },
    ];
    const rows = app.parseBinanceFunding(payload);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].base, 'BTC');
    assert.ok(Math.abs(rows[0].apr - 10.95) < 1e-6);
  });

  test('computeCrossVenueArb pairs matching tickers and sorts by spread', () => {
    const hl = [
      { base: 'BTC', apr: 87.6 },
      { base: 'SOL', apr: -20.0 },
    ];
    const bn = [
      { base: 'BTC', apr: 10.95 },
      { base: 'SOL', apr: 15.0 },
    ];
    const arb = app.computeCrossVenueArb(hl, bn);
    assert.equal(arb.length, 2);
    assert.equal(arb[0].base, 'BTC');
    assert.ok(Math.abs(arb[0].spreadApr - 76.65) < 1e-6);
    assert.match(arb[0].suggestion, /Short HL BTC/);
    assert.match(arb[1].suggestion, /Short Binance SOL/);
  });

  test('parsePolymarketMarkets detects YES+NO mispricing and spreads', () => {
    const rows = app.parsePolymarketMarkets(app.FALLBACK_POLYMARKET);
    assert.equal(rows.length, 2);
    assert.ok(Math.abs(rows[0].sum - 0.97) < 1e-6);
    assert.ok(Math.abs(rows[0].mispricing - 0.03) < 1e-6);
    assert.equal(rows[0].url, 'https://polymarket.com/event/fed-rate-cut-next-fomc');
  });

  test('index.html includes USDC wallet, mailto, and ZIP reference', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.ok(html.includes('0x9bf9be52795B16B15984Cb031bA26A8718a05737'));
    assert.ok(html.includes('mailto:alborotv@gmail.com'));
    assert.ok(html.includes('crypto-alpha-scanner-pro-v1.0.zip'));
    assert.ok(html.includes('$19'));
  });

  test('crypto-alpha-scanner-pro-v1.0.zip exists and is non-empty', () => {
    const zipPath = path.join(__dirname, 'crypto-alpha-scanner-pro-v1.0.zip');
    assert.ok(fs.existsSync(zipPath), 'ZIP package missing');
    assert.ok(fs.statSync(zipPath).size > 500, 'ZIP package too small');
  });

  console.log(`\nAll ${passed} dashboard tests passed.`);
}

runTests();
