# Crypto Alpha Scanner Pro v1.0

Zero-dependency Python 3.10+ CLI scanner & alert bot for:
- **Hyperliquid** 1h perpetual funding rates
- **Binance Futures** 8h perpetual funding rates
- **Cross-venue delta-neutral funding arbitrage** (Hyperliquid vs Binance)
- **Polymarket Gamma API** mispriced spreads (YES + NO != $1.00) & high-volume markets

## Quickstart

```bash
# Run once with default thresholds (min 15% APR, min $0.02 Polymarket spread)
python scanner_pro.py

# Filter for >= 30% APR and export CSV
python scanner_pro.py --min-apr 30 --csv funding_opportunities.csv

# Output JSON for downstream automation
python scanner_pro.py --json

# Poll every 60 seconds and send Discord/Slack webhook alerts
python scanner_pro.py --watch 60 --webhook https://discord.com/api/webhooks/YOUR_WEBHOOK
```

## Run Tests

```bash
python -m unittest -v test_scanner_pro.py
```
