# Crypto Alpha Scanner

Live client-side terminal for **Hyperliquid** & **Binance Futures** perpetual funding-rate arbitrage and **Polymarket** mispriced spreads.

- **Live Dashboard:** https://quietstack-labs.github.io/crypto-alpha-scanner/
- **Zero Dependencies:** Pure HTML/CSS/JS client-side fetching with graceful CORS/snapshot fallback.
- **Pro Bot Kit ($19 USDC):** Includes `scanner_pro.py` (24/7 CLI + Discord/Slack webhook alerts + CSV/JSON export) and `test_scanner_pro.py`.

## Run Tests

```bash
# Dashboard unit tests (Node.js)
node test.js

# Pro Bot Kit unit tests (Python 3.10+)
python -m unittest discover -s pro-bot-kit -v
```
