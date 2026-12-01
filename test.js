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
    assert.ok(html.includes('19 USDC'));
    assert.ok(!/CYBER40|11\.40/i.test(html));
    assert.ok((html.match(/ref=VV7NYW90" target="_blank" rel="sponsored noopener noreferrer"/g) || []).length >= 2);
  });

  test('parseX402FreeFunding parses CipherHouse edge fallback payload', () => {
    const rows = app.parseX402FreeFunding({
      markets: [
        { symbol: 'XMR', markPrice: 423.94, fundingRateHourly: -0.0005, volume24hUsd: 90000000 },
        { symbol: 'BAD', markPrice: 0, fundingRateHourly: 0.0001 },
      ],
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].base, 'XMR');
    assert.equal(rows[0].venue, 'Hyperliquid');
    assert.ok(rows[0].apr < -400);
    assert.equal(rows[0].bias, 'Long Perp / Short Spot');
  });

  test('computeSingleVenueCarry enables calculator fallback when Binance is unavailable', () => {
    const hl = [
      { symbol: 'SOL', base: 'SOL', apr: 55.2 },
      { symbol: 'XMR', base: 'XMR', apr: -120.4 },
    ];
    const carry = app.computeSingleVenueCarry(hl);
    assert.equal(carry.length, 2);
    assert.equal(carry[0].id, 'HL-XMR');
    assert.equal(carry[0].mode, 'single-venue');
    assert.ok(Math.abs(carry[0].spreadApr - 120.4) < 1e-6);
    assert.match(carry[0].suggestion, /Long HL XMR \/ Short Spot/);
    const est = app.estimateCarry(carry[0], { capital: 1000, leverage: 1, days: 30, hlFee: 0.045, bnFee: 0.05 });
    assert.ok(est && est.netApr > 0);
  });

  test('buildPairActionSnippets tailors CLI, x402 curl, and Binance CTA to selected pair', () => {
    const cross = app.buildPairActionSnippets(
      { hlName: 'SOL', bnName: 'SOLUSDT', base: 'SOL', spreadApr: 80 },
      { dailyNet: 1.5, breakEven: 1.2 }
    );
    assert.equal(cross.thresholdApr, 50);
    assert.match(cross.botCmd, /scanner_pro\.py --min-apr 50/);
    assert.match(cross.x402Curl, /cipherhouse-x402-api\.pages\.dev\/v1\/pro\/funding-alpha\?minApr=50/);
    assert.match(cross.binanceLabel, /Trade SOLUSDT on Binance Futures/);

    const single = app.buildPairActionSnippets(
      { hlName: 'XMR', bnName: 'Spot', base: 'XMR', mode: 'single-venue', spreadApr: 600 },
      null
    );
    assert.equal(single.thresholdApr, 250);
    assert.match(single.binanceLabel, /Hedge XMR on Binance Futures/);
  });

  test('index.html wires all CipherHouse portals with Umami events and zero QuietStack leaks', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.ok(html.includes('https://cipherhouse-hq.github.io/crypto-alpha-scanner/#pro-kit'));
    assert.ok(html.includes('https://cipherhouse-alerts.pages.dev/'));
    assert.ok(html.includes('https://cipherhouse-x402-api.pages.dev/'));
    assert.ok(html.includes('https://cipherhouse-sponsors.pages.dev/'));
    for (const ev of ['usdc-buy-click', 'binance-click', 'alerts-click', 'x402-click', 'sponsor-click', 'share-x']) {
      assert.ok(html.includes(`data-umami-event="${ev}"`), `missing umami event ${ev}`);
    }
    const htmlWithoutGumroadHost = html.replace(/https:\/\/quietstacklabs\.gumroad\.com\//gi, '');
    assert.equal(/quietstack/i.test(htmlWithoutGumroadHost), false, 'QuietStack brand leak detected');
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
    assert.ok(text.includes('https://cipherhouse-hq.github.io/crypto-alpha-scanner/'));
    assert.ok(text.length <= 280);
  });

  console.log(`\nAll ${passed} dashboard tests passed.`);
}

runTests();
