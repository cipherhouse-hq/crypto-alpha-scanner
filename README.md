# Crypto Alpha Scanner

By [CipherHouse](https://cipherhouse-hq.github.io/) · [@cipher__house](https://x.com/cipher__house)

Live client-side terminal for **Hyperliquid** and **Binance USDⓈ-M Futures** funding comparisons and **Polymarket** bid–ask spreads.

- [Live terminal](https://cipherhouse-hq.github.io/crypto-alpha-scanner/) — compare active contracts, model net funding carry after taker fees and compose an X post from the current funding leader.
- [Pro Alert Bot Kit](https://cipherhouse-hq.github.io/crypto-alpha-scanner/#pro-kit) — ZIP with Python scanner, Telegram and Discord alerts, CSV/JSON export, tests and setup guide. The checkout accepts 19 USDC with manual delivery.

## X snapshot CLI

```sh
python scripts/alpha_snapshot.py
```

The CLI prints one ready-to-post X message under 280 characters on stdout. It reads public endpoints and exits nonzero with a diagnostic on stderr if a feed is unavailable or no funding contracts match. A six-hour publishing job can consume stdout on exit code 0. The CLI performs no publication itself.

## Market scope and calculator

- Hyperliquid's core hourly perps and Binance's active USDT/USDC perpetuals are matched by underlying ticker. Binance `fundingInfo` supplies interval overrides. Other listed contracts use the 8-hour default.
- The calculator splits total collateral evenly and uses equal USD notionals on both legs. Net daily yield spreads four taker fills across the selected holding period. Net APR annualizes that daily estimate on total capital. Break-even is round-trip fees divided by gross daily funding.
- The Polymarket table ranks valid two-sided quotes using Gamma's `bestAsk - bestBid` for a sample of the 50 highest-volume active markets. Rates and quotes can move between observations.

## Run Tests

```bash
# Dashboard unit tests (Node.js)
node test.js

# Pro Bot Kit unit tests (Python 3.10+)
python -m unittest discover -s pro-bot-kit -v
python -m unittest discover -s scripts -v
```
