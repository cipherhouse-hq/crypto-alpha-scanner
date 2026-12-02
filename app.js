/* Crypto Alpha Scanner — Pure Client-Side Logic + Testable Exports */

const API_URLS = {
  hyperliquid: 'https://api.hyperliquid.xyz/info',
  binance: 'https://fapi.binance.com/fapi/v1/premiumIndex',
  binanceIntervals: 'https://fapi.binance.com/fapi/v1/fundingInfo',
  binanceContracts: 'https://fapi.binance.com/fapi/v1/exchangeInfo',
  polymarket: 'https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=50&order=volume24hr&ascending=false',
  x402FreeFunding: 'https://cipherhouse-x402-api.pages.dev/v1/free/funding',
  x402ProFunding: 'https://cipherhouse-x402-api.pages.dev/v1/pro/funding-alpha',
};

const PRO_WALLET = '0x9bf9be52795B16B15984Cb031bA26A8718a05737';
const TERMINAL_URL = 'https://cipherhouse-hq.github.io/crypto-alpha-scanner/';

const number = (value) => value == null || value === '' ? NaN : Number(value);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);

function annualizeRate(rate, periodsPerDay) {
  const num = Number(rate);
  if (!Number.isFinite(num)) return 0;
  return num * periodsPerDay * 365 * 100;
}

function normalizeSymbol(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/USDT$|USDC$|USD$|PERP$/g, '');
}

function parseHyperliquidFunding(payload) {
  if (!Array.isArray(payload) || payload.length < 2) return [];
  const universe = payload[0]?.universe || [];
  const ctxs = payload[1] || [];
  const rows = [];
  for (let i = 0; i < Math.min(universe.length, ctxs.length); i++) {
    const asset = universe[i];
    const ctx = ctxs[i];
    if (!asset?.name || asset.isDelisted || !ctx) continue;
    const rate = number(ctx.funding);
    const markPx = number(ctx.markPx);
    const dayVol = Number(ctx.dayNtlVlm);
    if (!Number.isFinite(rate) || !Number.isFinite(markPx) || markPx <= 0) continue;
    const apr = annualizeRate(rate, 24);
    rows.push({
      symbol: asset.name,
      base: asset.name.toUpperCase(),
      venue: 'Hyperliquid',
      markPrice: markPx,
      periodRate: rate,
      periodLabel: '1h',
      apr,
      absApr: Math.abs(apr),
      volume24h: Number.isFinite(dayVol) ? dayVol : 0,
      bias: apr >= 0 ? 'Short Perp / Long Spot' : 'Long Perp / Short Spot',
    });
  }
  return rows;
}

function parseBinanceFunding(payload, intervals, contracts) {
  if (!Array.isArray(payload) || !Array.isArray(intervals) || !Array.isArray(contracts?.symbols)) return [];
  const hoursBySymbol = new Map(intervals.map((item) => [item.symbol, item.fundingIntervalHours]));
  const active = new Map(contracts.symbols.filter((item) =>
    item.status === 'TRADING' && item.contractType === 'PERPETUAL' && ['USDT', 'USDC'].includes(item.quoteAsset)
  ).map((item) => [item.symbol, item.baseAsset]));
  const rows = [];
  for (const item of payload) {
    const base = active.get(item?.symbol);
    if (!base) continue;
    const rate = number(item.lastFundingRate);
    const markPx = number(item.markPrice);
    const hours = hoursBySymbol.has(item.symbol) ? number(hoursBySymbol.get(item.symbol)) : 8;
    if (!Number.isFinite(rate) || !Number.isFinite(markPx) || markPx <= 0) continue;
    if (!Number.isFinite(hours) || hours <= 0) continue;
    const apr = annualizeRate(rate, 24 / hours);
    rows.push({
      symbol: item.symbol,
      base,
      venue: 'Binance',
      markPrice: markPx,
      periodRate: rate,
      periodLabel: `${hours}h`,
      apr,
      absApr: Math.abs(apr),
      volume24h: 0,
      bias: apr >= 0 ? 'Short Perp / Long Spot' : 'Long Perp / Short Spot',
    });
  }
  return rows;
}

function computeCrossVenueArb(hlRows, bnRows) {
  const hlMap = new Map();
  for (const r of hlRows) hlMap.set(r.base, r);
  const arb = [];
  for (const bn of bnRows) {
    const hl = hlMap.get(bn.base);
    if (!hl) continue;
    const diff = hl.apr - bn.apr;
    const absSpread = Math.abs(diff);
    const hlName = hl.symbol ?? hl.base;
    const bnName = bn.symbol ?? bn.base;
    const suggestion =
      diff >= 0
        ? `Short HL ${hlName} / Long Binance ${bnName}`
        : `Short Binance ${bnName} / Long HL ${hlName}`;
    arb.push({
      id: bnName,
      base: bn.base,
      hlName,
      bnName,
      hlApr: hl.apr,
      bnApr: bn.apr,
      spreadApr: absSpread,
      suggestion,
    });
  }
  return arb.sort((a, b) => b.spreadApr - a.spreadApr);
}

function parsePolymarketMarkets(payload) {
  if (!Array.isArray(payload)) return [];
  return payload.flatMap((m) => {
      const bid = number(m?.bestBid);
      const ask = number(m?.bestAsk);
      if (!m?.acceptingOrders || !m.question || !(bid > 0 && ask < 1 && ask >= bid)) return [];
      const eventSlug = m.events?.[0]?.slug;
      return [{
        id: m.id,
        question: m.question,
        url: eventSlug ? `https://polymarket.com/event/${encodeURIComponent(eventSlug)}` : 'https://polymarket.com',
        bid,
        ask,
        bookSpread: ask - bid,
        volume24h: Number(m.volume24hr) || 0,
        liquidity: Number(m.liquidity) || 0,
      }];
    });
}

function estimateCarry(pair, { capital, leverage, days, hlFee, bnFee }) {
  if (!pair || ![capital, leverage, days, hlFee, bnFee].every(Number.isFinite) ||
      capital <= 0 || leverage < 1 || days <= 0 || hlFee < 0 || bnFee < 0) return null;
  const notional = capital * leverage / 2;
  const dailyGross = notional * pair.spreadApr / 100 / 365;
  const roundTrip = notional * 2 * (hlFee + bnFee) / 100;
  const dailyNet = dailyGross - roundTrip / days;
  const netApr = dailyNet / capital * 365 * 100;
  const breakEven = dailyGross > 0 ? roundTrip / dailyGross : roundTrip === 0 ? 0 : Infinity;
  if (![notional, dailyNet, netApr].every(Number.isFinite)) return null;
  return { notional, roundTrip, dailyNet, netApr, breakEven };
}

function parseX402FreeFunding(payload) {
  const markets = Array.isArray(payload?.markets) ? payload.markets : [];
  const rows = [];
  for (const m of markets) {
    const rate = number(m?.fundingRateHourly);
    const markPx = number(m?.markPrice);
    const dayVol = Number(m?.volume24hUsd);
    if (!m?.symbol || !Number.isFinite(rate) || !Number.isFinite(markPx) || markPx <= 0) continue;
    const apr = annualizeRate(rate, 24);
    rows.push({
      symbol: m.symbol,
      base: String(m.symbol).toUpperCase(),
      venue: 'Hyperliquid',
      markPrice: markPx,
      periodRate: rate,
      periodLabel: '1h',
      apr,
      absApr: Math.abs(apr),
      volume24h: Number.isFinite(dayVol) ? dayVol : 0,
      bias: apr >= 0 ? 'Short Perp / Long Spot' : 'Long Perp / Short Spot',
    });
  }
  return rows;
}

function computeSingleVenueCarry(hlRows) {
  if (!Array.isArray(hlRows) || !hlRows.length) return [];
  return hlRows
    .map((r) => {
      const hlName = r.symbol ?? r.base;
      const spreadApr = Math.abs(Number(r.apr) || 0);
      const suggestion =
        r.apr >= 0
          ? `Short HL ${hlName} / Long Spot`
          : `Long HL ${hlName} / Short Spot`;
      return {
        id: `HL-${r.base}`,
        base: r.base,
        mode: 'single-venue',
        hlName,
        bnName: 'Spot',
        hlApr: r.apr,
        bnApr: 0,
        spreadApr,
        suggestion,
      };
    })
    .sort((a, b) => b.spreadApr - a.spreadApr);
}

function buildPairActionSnippets(pair, result) {
  if (!pair) return null;
  const thresholdApr = Math.max(15, Math.min(250, Math.round(((pair.spreadApr || 0) * 0.6) / 5) * 5));
  const botCmd = `python3 scanner_pro.py --min-apr ${thresholdApr} --watch 300 --csv alerts.csv`;
  const x402Curl = `curl -s "${API_URLS.x402ProFunding}?minApr=${thresholdApr}"`;
  const binanceLabel =
    pair.mode === 'single-venue'
      ? `Hedge ${pair.base} on Binance Futures ↗`
      : `Trade ${pair.bnName} on Binance Futures ↗`;
  const title =
    pair.mode === 'single-venue'
      ? `${pair.hlName} Spot-vs-Perp Carry · ${pair.spreadApr.toFixed(1)}% APR`
      : `${pair.hlName} / ${pair.bnName} Arb · ${pair.spreadApr.toFixed(1)}% Spread`;
  const meta = result
    ? `Est. ${result.dailyNet.toFixed(2)} USDC/day net · break-even ${Number.isFinite(result.breakEven) ? `${result.breakEven.toFixed(1)}d` : 'n/a'} · alert threshold ≥${thresholdApr}% APR`
    : `Alert threshold ≥${thresholdApr}% APR · self-host, hosted alerts, or x402 agent API`;
  return { thresholdApr, botCmd, x402Curl, binanceLabel, title, meta };
}

function shareText(top, updated) {
  const time = updated.toISOString().slice(11, 16);
  const apr = `${top.apr >= 0 ? '+' : ''}${top.apr.toFixed(1)}%`;
  return `Funding watch ${time} UTC: ${top.symbol} on ${top.venue} at ${apr} annualized (${(top.periodRate * 10000).toFixed(2)} bps/${top.periodLabel}). Snapshot; rates change.\n${TERMINAL_URL}`;
}

function formatUsd(n) {
  if (!Number.isFinite(n) || n === 0) return '—';
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(2)}`;
}

function formatPrice(n) {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1000) return `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (n >= 1) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(6)}`;
}

/* Browser UI Controller */
if (typeof document !== 'undefined') {
  const state = {
    funding: [],
    arb: [],
    polymarket: [],
    timer: null,
  };

  const els = {
    pillHl: document.getElementById('pill-hl'),
    pillBn: document.getElementById('pill-bn'),
    pillPm: document.getElementById('pill-pm'),
    kpiTopApr: document.getElementById('kpiTopApr'),
    kpiTopAprMeta: document.getElementById('kpiTopAprMeta'),
    kpiCrossSpread: document.getElementById('kpiCrossSpread'),
    kpiCrossSpreadMeta: document.getElementById('kpiCrossSpreadMeta'),
    kpiPolySpread: document.getElementById('kpiPolySpread'),
    kpiPolySpreadMeta: document.getElementById('kpiPolySpreadMeta'),
    kpiCount: document.getElementById('kpiCount'),
    kpiUpdated: document.getElementById('kpiUpdated'),
    fundingBody: document.getElementById('fundingTableBody'),
    arbBody: document.getElementById('arbTableBody'),
    polyBody: document.getElementById('polyTableBody'),
    fundingSearch: document.getElementById('fundingSearch'),
    venueFilter: document.getElementById('venueFilter'),
    minAprFilter: document.getElementById('minAprFilter'),
    polySearch: document.getElementById('polySearch'),
    polySort: document.getElementById('polySort'),
    refreshBtn: document.getElementById('refreshBtn'),
    autoRefreshToggle: document.getElementById('autoRefreshToggle'),
    copyWalletBtn: document.getElementById('copyWalletBtn'),
    copyFeedback: document.getElementById('copyFeedback'),
    calculator: document.getElementById('calculator'),
    pair: document.getElementById('calcPair'),
    calcStatus: document.getElementById('calcStatus'),
    netApr: document.getElementById('calcNetApr'),
    dailyNet: document.getElementById('calcDaily'),
    breakEven: document.getElementById('calcBreakEven'),
    calcActionStrip: document.getElementById('calcActionStrip'),
    calcActionTitle: document.getElementById('calcActionTitle'),
    calcActionMeta: document.getElementById('calcActionMeta'),
    calcBinanceCta: document.getElementById('calcBinanceCta'),
    calcBotCmd: document.getElementById('calcBotCmd'),
    calcX402Cmd: document.getElementById('calcX402Cmd'),
    copyBotCmdBtn: document.getElementById('copyBotCmdBtn'),
    copyX402CmdBtn: document.getElementById('copyX402CmdBtn'),
    share: document.getElementById('shareAlpha'),
  };

  function setPill(el, label, status) {
    if (!el) return;
    el.textContent = label;
    el.className = `pill ${status === 'live' ? 'pill-live' : status === 'fallback' ? 'pill-fallback' : 'pill-loading'}`;
  }

  async function fetchJson(url, options) {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000), cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  async function refreshAll() {
    if (els.refreshBtn.disabled) return;
    els.refreshBtn.disabled = true;
    setPill(els.pillHl, 'Hyperliquid: ...', 'loading');
    setPill(els.pillBn, 'Binance: ...', 'loading');
    setPill(els.pillPm, 'Polymarket: ...', 'loading');

    const [hlRes, bnRes, pmRes] = await Promise.allSettled([
      fetchJson(API_URLS.hyperliquid, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
      }),
      Promise.all([API_URLS.binance, API_URLS.binanceIntervals, API_URLS.binanceContracts].map((url) => fetchJson(url))),
      fetchJson(API_URLS.polymarket),
    ]);

    let hlRows = hlRes.status === 'fulfilled' ? parseHyperliquidFunding(hlRes.value) : [];
    let hlFallbackUsed = false;
    if (!hlRows.length) {
      try {
        const x402Free = await fetchJson(API_URLS.x402FreeFunding);
        hlRows = parseX402FreeFunding(x402Free);
        hlFallbackUsed = hlRows.length > 0;
      } catch {
        hlRows = [];
      }
    }
    const bnRows = bnRes.status === 'fulfilled' ? parseBinanceFunding(...bnRes.value) : [];
    const pmRows = pmRes.status === 'fulfilled' ? parsePolymarketMarkets(pmRes.value) : [];

    setPill(
      els.pillHl,
      `Hyperliquid: ${hlRows.length ? (hlFallbackUsed ? 'EDGE' : 'LIVE') : 'ERR'}`,
      hlRows.length ? 'live' : 'fallback'
    );
    setPill(
      els.pillBn,
      `Binance: ${bnRows.length ? 'LIVE' : 'GEO/ERR'}`,
      bnRows.length ? 'live' : 'fallback'
    );
    setPill(
      els.pillPm,
      `Polymarket: ${pmRows.length ? 'LIVE' : 'ERR'}`,
      pmRows.length ? 'live' : 'fallback'
    );

    state.funding = [...hlRows, ...bnRows].sort((a, b) => b.absApr - a.absApr);
    const crossArb = computeCrossVenueArb(hlRows, bnRows);
    state.arb = crossArb.length ? crossArb : computeSingleVenueCarry(hlRows);
    state.arbMode = crossArb.length ? 'cross-venue' : (state.arb.length ? 'single-venue' : 'none');
    state.polymarket = pmRows;
    state.updated = new Date();
    els.refreshBtn.disabled = false;
    els.share.disabled = !state.funding.length;

    renderKpis();
    renderFunding();
    renderArb();
    renderPolymarket();
    const selected = els.pair.value;
    els.pair.replaceChildren(
      ...state.arb.map((row) =>
        new Option(
          row.mode === 'single-venue' ? `${row.hlName} / Spot (HL)` : `${row.hlName} / ${row.bnName}`,
          row.id
        )
      )
    );
    if (state.arb.some((row) => row.id === selected)) els.pair.value = selected;
    els.pair.disabled = !state.arb.length;
    renderCalculator();
  }

  function renderCalculator() {
    const pair = state.arb.find((row) => row.id === els.pair.value);
    const fields = ['capital', 'leverage', 'days', 'hlFee', 'bnFee'];
    const inputs = fields.map((name) => els.calculator.elements.namedItem(name));
    const result = inputs.every((input) => input.validity.valid) && estimateCarry(pair,
      Object.fromEntries(fields.map((name, i) => [name, inputs[i].valueAsNumber])));
    els.netApr.textContent = result ? `${result.netApr.toFixed(2)}%` : '—';
    els.netApr.classList.toggle('neg', Boolean(result && result.netApr < 0));
    els.dailyNet.textContent = result ? `${result.dailyNet.toFixed(2)} USDC` : '—';
    els.breakEven.textContent = result ? (Number.isFinite(result.breakEven) ? `${result.breakEven.toFixed(2)} days` : 'No break-even') : '—';
    const modeNote = pair?.mode === 'single-venue' ? ' (Binance feed unavailable; HL Spot-vs-Perp fallback)' : '';
    els.calcStatus.textContent = result
      ? `${pair.suggestion} · ${formatUsd(result.notional)} per leg · ${result.roundTrip.toFixed(2)} USDC round-trip fees${modeNote}`
      : pair ? 'Enter valid capital, leverage, holding period and fees.' : 'Waiting for matching live contracts from both venues.';

    const snippets = buildPairActionSnippets(pair, result || null);
    if (els.calcActionStrip) {
      els.calcActionStrip.hidden = !snippets;
      if (snippets) {
        els.calcActionTitle.textContent = snippets.title;
        els.calcActionMeta.textContent = snippets.meta;
        if (els.calcBinanceCta) els.calcBinanceCta.textContent = snippets.binanceLabel;
        els.calcBotCmd.textContent = snippets.botCmd;
        els.calcX402Cmd.textContent = snippets.x402Curl;
      }
    }
  }

  function selectPairInCalculator(pairId, baseFallback) {
    let target = state.arb.find((row) => row.id === pairId);
    if (!target && baseFallback) {
      target = state.arb.find((row) => row.base === baseFallback);
    }
    if (!target) return;
    els.pair.value = target.id;
    renderCalculator();
    window.umami?.track?.('pair-model');
    els.calculator.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function renderKpis() {
    const top = state.funding[0];
    if (top) {
      els.kpiTopApr.textContent = `${top.apr >= 0 ? '+' : ''}${top.apr.toFixed(1)}%`;
      els.kpiTopAprMeta.textContent = `${top.symbol} on ${top.venue} (${top.bias})`;
    } else {
      els.kpiTopApr.textContent = '—';
      els.kpiTopAprMeta.textContent = 'Funding feeds unavailable';
    }
    const topArb = state.arb[0];
    if (topArb) {
      els.kpiCrossSpread.textContent = `${topArb.spreadApr.toFixed(1)}% APR`;
      els.kpiCrossSpreadMeta.textContent = topArb.suggestion;
    } else {
      els.kpiCrossSpread.textContent = '—';
      els.kpiCrossSpreadMeta.textContent = 'No matching live contracts';
    }
    const topPoly = [...state.polymarket].sort((a, b) => b.bookSpread - a.bookSpread)[0];
    if (topPoly) {
      els.kpiPolySpread.textContent = `${(topPoly.bookSpread * 100).toFixed(1)}¢`;
      els.kpiPolySpreadMeta.textContent = topPoly.question.slice(0, 56);
    } else {
      els.kpiPolySpread.textContent = '—';
      els.kpiPolySpreadMeta.textContent = 'Live quotes unavailable';
    }
    els.kpiCount.textContent = String(state.funding.length + state.polymarket.length);
    els.kpiUpdated.textContent = `Checked ${state.updated.toISOString().slice(11, 19)} UTC`;
  }

  function renderFunding() {
    const q = (els.fundingSearch.value || '').trim().toUpperCase();
    const venue = els.venueFilter.value;
    const minApr = Number(els.minAprFilter.value) || 0;
    const filtered = state.funding
      .filter((r) => (venue === 'all' ? true : r.venue === venue))
      .filter((r) => (q ? r.symbol.includes(q) || r.base.includes(q) : true))
      .filter((r) => r.absApr >= minApr)
      .slice(0, 80);

    if (!filtered.length) {
      els.fundingBody.innerHTML = '<tr><td colspan="8" class="empty-cell">No matching perp markets.</td></tr>';
      return;
    }

    const arbBases = new Set(state.arb.map((a) => a.base));
    els.fundingBody.innerHTML = filtered
      .map(
        (r) => `
      <tr>
        <td class="mono"><strong>${escapeHtml(r.symbol)}</strong></td>
        <td><span class="badge-venue">${r.venue}</span></td>
        <td class="mono">${formatPrice(r.markPrice)}</td>
        <td class="mono">${(r.periodRate * 10000).toFixed(2)} bps / ${r.periodLabel}</td>
        <td class="mono ${r.apr >= 0 ? 'pos' : 'neg'}">${r.apr >= 0 ? '+' : ''}${r.apr.toFixed(2)}%</td>
        <td>${r.bias}</td>
        <td class="mono">${formatUsd(r.volume24h)}</td>
        <td>${arbBases.has(r.base) ? `<button class="btn btn-copy btn-xs" type="button" data-model-base="${escapeHtml(r.base)}">Model →</button>` : '—'}</td>
      </tr>`
      )
      .join('');
  }

  function renderArb() {
    const rows = state.arb.slice(0, 60);
    if (!rows.length) {
      els.arbBody.innerHTML = '<tr><td colspan="6" class="empty-cell">No overlapping tickers found.</td></tr>';
      return;
    }
    els.arbBody.innerHTML = rows
      .map(
        (r) => `
      <tr>
        <td class="mono"><strong>${escapeHtml(r.mode === 'single-venue' ? `${r.hlName} (HL Spot)` : r.bnName)}</strong></td>
        <td class="mono ${r.hlApr >= 0 ? 'pos' : 'neg'}">${r.hlApr >= 0 ? '+' : ''}${r.hlApr.toFixed(2)}%</td>
        <td class="mono ${r.bnApr >= 0 ? 'pos' : 'neg'}">${r.mode === 'single-venue' ? '0.00% (Spot)' : `${r.bnApr >= 0 ? '+' : ''}${r.bnApr.toFixed(2)}%`}</td>
        <td class="mono pos">${r.spreadApr.toFixed(2)}%</td>
        <td>${escapeHtml(r.suggestion)}</td>
        <td><button class="btn btn-copy btn-xs" type="button" data-model-pair="${escapeHtml(r.id)}">Model →</button></td>
      </tr>`
      )
      .join('');
  }

  function renderPolymarket() {
    const q = (els.polySearch.value || '').trim().toLowerCase();
    const sortBy = els.polySort.value;
    const rows = state.polymarket
      .filter((m) => (q ? m.question.toLowerCase().includes(q) : true))
      .sort((a, b) => {
        if (sortBy === 'volume') return b.volume24h - a.volume24h;
        if (sortBy === 'liquidity') return b.liquidity - a.liquidity;
        return b.bookSpread - a.bookSpread;
      });

    if (!rows.length) {
      els.polyBody.innerHTML = '<tr><td colspan="6" class="empty-cell">No matching Polymarket markets.</td></tr>';
      return;
    }

    els.polyBody.innerHTML = rows
      .map(
        (m) => `
      <tr>
        <td class="question-cell">${escapeHtml(m.question)}</td>
        <td class="mono">${(m.bid * 100).toFixed(1)}¢ / ${(m.ask * 100).toFixed(1)}¢</td>
        <td class="mono">${(m.bookSpread * 100).toFixed(1)}¢</td>
        <td class="mono">${formatUsd(m.volume24h)}</td>
        <td class="mono">${formatUsd(m.liquidity)}</td>
        <td><a class="btn btn-copy" href="${m.url}" target="_blank" rel="noopener">View ↗</a></td>
      </tr>`
      )
      .join('');
  }

  // Tab switching
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => {
        t.classList.remove('active');
        t.setAttribute('aria-selected', 'false');
      });
      document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      btn.setAttribute('aria-selected', 'true');
      document.getElementById(`panel-${btn.dataset.tab}`)?.classList.add('active');
    });
  });

  els.calculator.addEventListener('submit', (event) => event.preventDefault());
  els.calculator.addEventListener('input', renderCalculator);
  els.share.addEventListener('click', () => {
    if (!state.funding.length) return;
    const url = new URL('https://x.com/intent/tweet');
    url.searchParams.set('text', shareText(state.funding[0], state.updated));
    url.searchParams.set('via', 'cipher__house');
    window.open(url, '_blank', 'noopener');
  });

  // Filters & actions
  [els.fundingSearch, els.venueFilter, els.minAprFilter].forEach((el) =>
    el?.addEventListener('input', renderFunding)
  );
  [els.polySearch, els.polySort].forEach((el) => el?.addEventListener('input', renderPolymarket));
  els.refreshBtn?.addEventListener('click', refreshAll);

  els.copyWalletBtn?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(PRO_WALLET);
      els.copyFeedback.textContent = 'Copied USDC address (19 USDC) to clipboard!';
    } catch {
      els.copyFeedback.textContent = 'Copy manually: ' + PRO_WALLET;
    }
  });

  function wireCopySnippet(btn, codeEl, defaultLabel) {
    btn?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(codeEl.textContent || '');
        btn.textContent = 'Copied ✓';
        setTimeout(() => { btn.textContent = defaultLabel; }, 1600);
      } catch {
        btn.textContent = 'Copy failed';
        setTimeout(() => { btn.textContent = defaultLabel; }, 1600);
      }
    });
  }
  wireCopySnippet(els.copyBotCmdBtn, els.calcBotCmd, 'Copy CLI');
  wireCopySnippet(els.copyX402CmdBtn, els.calcX402Cmd, 'Copy cURL');

  els.arbBody?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-model-pair]');
    if (btn) selectPairInCalculator(btn.dataset.modelPair);
  });
  els.fundingBody?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-model-base]');
    if (btn) selectPairInCalculator(null, btn.dataset.modelBase);
  });

  function setupAutoRefresh() {
    if (state.timer) clearInterval(state.timer);
    if (els.autoRefreshToggle?.checked) {
      state.timer = setInterval(refreshAll, 60000);
    }
  }
  els.autoRefreshToggle?.addEventListener('change', setupAutoRefresh);

  refreshAll();
  setupAutoRefresh();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    API_URLS,
    PRO_WALLET,
    annualizeRate,
    normalizeSymbol,
    parseHyperliquidFunding,
    parseX402FreeFunding,
    parseBinanceFunding,
    computeCrossVenueArb,
    computeSingleVenueCarry,
    buildPairActionSnippets,
    parsePolymarketMarkets,
    estimateCarry,
    shareText,
    formatUsd,
    formatPrice,
  };
}
