/* Crypto Alpha Scanner — Pure Client-Side Logic + Testable Exports */

const API_URLS = {
  hyperliquid: 'https://api.hyperliquid.xyz/info',
  binance: 'https://fapi.binance.com/fapi/v1/premiumIndex',
  polymarket: 'https://gamma-api.polymarket.com/markets?closed=false&limit=25',
};

const PRO_WALLET = '0x9bf9be52795B16B15984Cb031bA26A8718a05737';

const FALLBACK_POLYMARKET = [
  {
    id: 'fallback-1',
    question: 'Fed rate cut at next FOMC meeting? (Sample Snapshot)',
    slug: 'fed-rate-cut-next-fomc',
    outcomePrices: '["0.42", "0.55"]',
    volume24hr: 482000,
    liquidity: 910000,
    spread: 0.03,
  },
  {
    id: 'fallback-2',
    question: 'BTC above $100k before year end? (Sample Snapshot)',
    slug: 'btc-above-100k',
    outcomePrices: '["0.63", "0.35"]',
    volume24hr: 1250000,
    liquidity: 2100000,
    spread: 0.02,
  },
];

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
    if (!asset?.name || !ctx) continue;
    const rate = Number(ctx.funding);
    const markPx = Number(ctx.markPx);
    const dayVol = Number(ctx.dayNtlVlm);
    if (!Number.isFinite(rate) || !Number.isFinite(markPx)) continue;
    const apr = annualizeRate(rate, 24);
    rows.push({
      symbol: asset.name,
      base: normalizeSymbol(asset.name),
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

function parseBinanceFunding(payload) {
  if (!Array.isArray(payload)) return [];
  const rows = [];
  for (const item of payload) {
    if (!item?.symbol || !item.symbol.endsWith('USDT')) continue;
    const rate = Number(item.lastFundingRate);
    const markPx = Number(item.markPrice);
    if (!Number.isFinite(rate) || !Number.isFinite(markPx) || markPx <= 0) continue;
    const apr = annualizeRate(rate, 3);
    rows.push({
      symbol: item.symbol,
      base: normalizeSymbol(item.symbol),
      venue: 'Binance',
      markPrice: markPx,
      periodRate: rate,
      periodLabel: '8h',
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
    const suggestion =
      diff >= 0
        ? `Short HL ${bn.base} / Long Binance ${bn.base}`
        : `Short Binance ${bn.base} / Long HL ${bn.base}`;
    arb.push({
      base: bn.base,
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
  return payload
    .map((m) => {
      let prices = [0.5, 0.5];
      try {
        const parsed =
          typeof m.outcomePrices === 'string' ? JSON.parse(m.outcomePrices) : m.outcomePrices;
        if (Array.isArray(parsed) && parsed.length >= 2) {
          prices = [Number(parsed[0]) || 0, Number(parsed[1]) || 0];
        }
      } catch {
        prices = [0.5, 0.5];
      }
      const yes = prices[0];
      const no = prices[1];
      const sum = yes + no;
      const mispricing = Math.abs(1 - sum);
      const bookSpread = Number.isFinite(Number(m.spread)) ? Number(m.spread) : mispricing;
      const effectiveSpread = Math.max(bookSpread, mispricing);
      return {
        id: m.id,
        question: m.question || 'Untitled Market',
        url: m.slug ? `https://polymarket.com/event/${m.slug}` : 'https://polymarket.com',
        yes,
        no,
        sum,
        mispricing,
        bookSpread,
        effectiveSpread,
        volume24h: Number(m.volume24hr) || 0,
        liquidity: Number(m.liquidity) || 0,
      };
    })
    .filter((m) => m.question);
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
  };

  function setPill(el, label, status) {
    if (!el) return;
    el.textContent = label;
    el.className = `pill ${status === 'live' ? 'pill-live' : status === 'fallback' ? 'pill-fallback' : 'pill-loading'}`;
  }

  async function fetchPolymarketWithFallback() {
    const candidates = [
      { url: API_URLS.polymarket, mode: 'live' },
      { url: `https://corsproxy.io/?${encodeURIComponent(API_URLS.polymarket)}`, mode: 'live' },
      { url: `https://api.allorigins.win/raw?url=${encodeURIComponent(API_URLS.polymarket)}`, mode: 'live' },
    ];
    for (const c of candidates) {
      try {
        const res = await fetch(c.url, { signal: AbortSignal.timeout(7000) });
        if (!res.ok) continue;
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) {
          return { rows: parsePolymarketMarkets(data), mode: c.mode };
        }
      } catch {
        // Try next candidate
      }
    }
    return { rows: parsePolymarketMarkets(FALLBACK_POLYMARKET), mode: 'fallback' };
  }

  async function refreshAll() {
    setPill(els.pillHl, 'Hyperliquid: ...', 'loading');
    setPill(els.pillBn, 'Binance: ...', 'loading');
    setPill(els.pillPm, 'Polymarket: ...', 'loading');

    const [hlRes, bnRes, pmRes] = await Promise.allSettled([
      fetch(API_URLS.hyperliquid, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
      }).then((r) => r.json()),
      fetch(API_URLS.binance).then((r) => r.json()),
      fetchPolymarketWithFallback(),
    ]);

    const hlRows = hlRes.status === 'fulfilled' ? parseHyperliquidFunding(hlRes.value) : [];
    const bnRows = bnRes.status === 'fulfilled' ? parseBinanceFunding(bnRes.value) : [];
    const pmData = pmRes.status === 'fulfilled' ? pmRes.value : { rows: [], mode: 'fallback' };

    setPill(els.pillHl, `Hyperliquid: ${hlRows.length ? 'LIVE' : 'ERR'}`, hlRows.length ? 'live' : 'fallback');
    setPill(els.pillBn, `Binance: ${bnRows.length ? 'LIVE' : 'ERR'}`, bnRows.length ? 'live' : 'fallback');
    setPill(
      els.pillPm,
      `Polymarket: ${pmData.mode === 'live' ? 'LIVE' : 'SNAPSHOT'}`,
      pmData.mode === 'live' ? 'live' : 'fallback'
    );

    state.funding = [...hlRows, ...bnRows].sort((a, b) => b.absApr - a.absApr);
    state.arb = computeCrossVenueArb(hlRows, bnRows);
    state.polymarket = pmData.rows;

    renderKpis();
    renderFunding();
    renderArb();
    renderPolymarket();
  }

  function renderKpis() {
    const top = state.funding[0];
    if (top) {
      els.kpiTopApr.textContent = `${top.apr >= 0 ? '+' : ''}${top.apr.toFixed(1)}%`;
      els.kpiTopAprMeta.textContent = `${top.symbol} on ${top.venue} (${top.bias})`;
    }
    const topArb = state.arb[0];
    if (topArb) {
      els.kpiCrossSpread.textContent = `${topArb.spreadApr.toFixed(1)}% APR`;
      els.kpiCrossSpreadMeta.textContent = topArb.suggestion;
    }
    const topPoly = [...state.polymarket].sort((a, b) => b.effectiveSpread - a.effectiveSpread)[0];
    if (topPoly) {
      els.kpiPolySpread.textContent = `${(topPoly.effectiveSpread * 100).toFixed(1)}¢`;
      els.kpiPolySpreadMeta.textContent = topPoly.question.slice(0, 56);
    }
    els.kpiCount.textContent = String(state.funding.length + state.polymarket.length);
    els.kpiUpdated.textContent = `Updated: ${new Date().toLocaleTimeString()}`;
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
      els.fundingBody.innerHTML = '<tr><td colspan="7" class="empty-cell">No matching perp markets.</td></tr>';
      return;
    }

    els.fundingBody.innerHTML = filtered
      .map(
        (r) => `
      <tr>
        <td class="mono"><strong>${r.symbol}</strong></td>
        <td><span class="badge-venue">${r.venue}</span></td>
        <td class="mono">${formatPrice(r.markPrice)}</td>
        <td class="mono">${(r.periodRate * 10000).toFixed(2)} bps / ${r.periodLabel}</td>
        <td class="mono ${r.apr >= 0 ? 'pos' : 'neg'}">${r.apr >= 0 ? '+' : ''}${r.apr.toFixed(2)}%</td>
        <td>${r.bias}</td>
        <td class="mono">${formatUsd(r.volume24h)}</td>
      </tr>`
      )
      .join('');
  }

  function renderArb() {
    const rows = state.arb.slice(0, 60);
    if (!rows.length) {
      els.arbBody.innerHTML = '<tr><td colspan="5" class="empty-cell">No overlapping tickers found.</td></tr>';
      return;
    }
    els.arbBody.innerHTML = rows
      .map(
        (r) => `
      <tr>
        <td class="mono"><strong>${r.base}</strong></td>
        <td class="mono ${r.hlApr >= 0 ? 'pos' : 'neg'}">${r.hlApr >= 0 ? '+' : ''}${r.hlApr.toFixed(2)}%</td>
        <td class="mono ${r.bnApr >= 0 ? 'pos' : 'neg'}">${r.bnApr >= 0 ? '+' : ''}${r.bnApr.toFixed(2)}%</td>
        <td class="mono pos">${r.spreadApr.toFixed(2)}%</td>
        <td>${r.suggestion}</td>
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
        return b.effectiveSpread - a.effectiveSpread;
      });

    if (!rows.length) {
      els.polyBody.innerHTML = '<tr><td colspan="7" class="empty-cell">No matching Polymarket markets.</td></tr>';
      return;
    }

    els.polyBody.innerHTML = rows
      .map(
        (m) => `
      <tr>
        <td class="question-cell">${m.question}</td>
        <td class="mono">${(m.yes * 100).toFixed(1)}¢ / ${(m.no * 100).toFixed(1)}¢</td>
        <td class="mono ${m.mispricing >= 0.015 ? 'warn' : ''}">$${m.sum.toFixed(3)}</td>
        <td class="mono ${m.effectiveSpread >= 0.02 ? 'pos' : ''}">${(m.effectiveSpread * 100).toFixed(1)}¢</td>
        <td class="mono">${formatUsd(m.volume24h)}</td>
        <td class="mono">${formatUsd(m.liquidity)}</td>
        <td><a class="btn btn-copy" href="${m.url}" target="_blank" rel="noopener">Trade ↗</a></td>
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

  // Filters & actions
  [els.fundingSearch, els.venueFilter, els.minAprFilter].forEach((el) =>
    el?.addEventListener('input', renderFunding)
  );
  [els.polySearch, els.polySort].forEach((el) => el?.addEventListener('input', renderPolymarket));
  els.refreshBtn?.addEventListener('click', refreshAll);

  els.copyWalletBtn?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(PRO_WALLET);
      els.copyFeedback.textContent = 'Copied USDC address to clipboard!';
    } catch {
      els.copyFeedback.textContent = 'Copy manually: ' + PRO_WALLET;
    }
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
    FALLBACK_POLYMARKET,
    annualizeRate,
    normalizeSymbol,
    parseHyperliquidFunding,
    parseBinanceFunding,
    computeCrossVenueArb,
    parsePolymarketMarkets,
    formatUsd,
    formatPrice,
  };
}
