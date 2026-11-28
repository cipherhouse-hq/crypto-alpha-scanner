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

  test('Binance uses per-contract intervals and only active stablecoin perpetuals', () => {
    const payload = [
      { symbol: 'BTCUSDT', lastFundingRate: '0.0001', markPrice: '65010' },
      { symbol: 'ETHUSDC', lastFundingRate: '0.0001', markPrice: '3200' },
    ];
    const contracts = { symbols: [
      { symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', contractType: 'PERPETUAL', status: 'TRADING' },
      { symbol: 'ETHUSDC', baseAsset: 'ETH', quoteAsset: 'USDC', contractType: 'PERPETUAL', status: 'TRADING' },
      { symbol: 'XRPUSDT', baseAsset: 'XRP', quoteAsset: 'USDT', contractType: 'PERPETUAL', status: 'SETTLING' },
    ] };
    payload.push({ symbol: 'XRPUSDT', lastFundingRate: '0.0001', markPrice: '1' });
    const rows = app.parseBinanceFunding(payload, [{ symbol: 'BTCUSDT', fundingIntervalHours: 4 }], contracts);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].base, 'BTC');
    assert.deepEqual(rows.map((row) => row.periodLabel), ['4h', '8h']);
    assert.ok(Math.abs(rows[0].apr - 21.90) < 1e-6);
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

  test('Polymarket ranks real bid/ask quotes and ignores missing or crossed quotes', () => {
    const rows = app.parsePolymarketMarkets([
      { acceptingOrders: true, question: 'Fed cut?', bestBid: 0.42, bestAsk: 0.45, events: [{ slug: 'fed-rate-cut-next-fomc' }] },
      { acceptingOrders: true, question: 'Missing quote', bestAsk: 0.45, spread: 0.06 },
      { acceptingOrders: true, question: 'Crossed quote', bestBid: 0.60, bestAsk: 0.45 },
    ]);
    assert.equal(rows.length, 1);
    assert.ok(Math.abs(rows[0].bookSpread - 0.03) < 1e-6);
    assert.equal(rows[0].url, 'https://polymarket.com/event/fed-rate-cut-next-fomc');
  });

  test('index.html includes USDC wallet, mailto, and ZIP reference', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.ok(html.includes('0x9bf9be52795B16B15984Cb031bA26A8718a05737'));
    assert.ok(html.includes('mailto:admin@ratingplay.cc'));
    assert.ok(html.includes('crypto-alpha-pro-kit-v1.0.zip'));
    assert.ok(html.includes('$19'));
    assert.equal((html.match(/ref=VV7NYW90" target="_blank" rel="sponsored noopener noreferrer"/g) || []).length, 2);
  });

  test('carry deducts entry and exit taker fees on both equal-notional legs', () => {
    const inputs = { capital: 1000, leverage: 2, days: 30, hlFee: .045, bnFee: .05 };
    const result = app.estimateCarry({ spreadApr: 36.5 }, inputs);
    assert.equal(result.notional, 1000);
    assert.equal(result.roundTrip, 1.9);
    assert.ok(Math.abs(result.dailyNet - .9366666667) < 1e-9);
    assert.ok(Math.abs(result.netApr - 34.1883333333) < 1e-9);
    assert.equal(result.breakEven, 1.9);
    assert.equal(app.estimateCarry({ spreadApr: 0 }, inputs).breakEven, Infinity);
    assert.equal(app.estimateCarry({ spreadApr: 1 }, { ...inputs, days: 0 }), null);
  });

  test('X text identifies the snapshot and fits inside 280 characters', () => {
    const text = app.shareText({ symbol: 'BTCUSDT', venue: 'Binance', apr: -10.95, periodRate: -.0001, periodLabel: '8h' }, new Date('2026-11-28T04:01:00Z'));
    assert.match(text, /04:01 UTC: BTCUSDT on Binance at -10.9% annualized \(-1.00 bps\/8h\)/);
    assert.ok(text.includes('https://quietstack-labs.github.io/crypto-alpha-scanner/'));
    assert.ok(text.length <= 280);
  });

  console.log(`\nAll ${passed} dashboard tests passed.`);
}

runTests();
