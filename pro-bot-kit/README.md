# Crypto Alpha Scanner Pro Alert Bot Kit

The bot reads public Hyperliquid, Binance USDⓈ-M Futures and Polymarket Gamma feeds. It requires Python 3.10+ and uses the standard library. Telegram and Discord credentials are only needed for the delivery channels you enable.

## Run a scan

Extract the ZIP and open a terminal in the directory containing `scanner_pro.py`.

```sh
python scanner_pro.py --json
python scanner_pro.py --min-apr 25 --min-spread 0.04 --min-volume 10000 --csv funding.csv
python -m unittest discover -v
```

`--min-apr` is a percentage and `--min-spread` is in dollars per share. `--min-volume` is USD over 24 hours. Funding comparisons use the published Binance interval override or the 8-hour default, with hourly Hyperliquid funding. The spread filter uses quoted `bestAsk - bestBid` from the 50 active markets with the highest reported 24h volume. Wide spreads can reflect thin books. Annualized rates extrapolate one observation and can reverse.

## Turn on alerts

1. **Discord.** In an authorized channel, create an incoming webhook under Integrations, then set `DISCORD_WEBHOOK_URL` to its URL. [Discord webhook reference](https://docs.discord.com/developers/resources/webhook#execute-webhook)
2. **Telegram.** Create a bot in BotFather and set `TELEGRAM_BOT_TOKEN`. Start the bot from your own Telegram chat, or add it to an authorized group and send a message. Query `getUpdates` privately to find `message.chat.id`, then set `TELEGRAM_CHAT_ID`. [Telegram Bot API](https://core.telegram.org/bots/api#getupdates)
3. Run one scan from that environment to check the intended destinations. Set both channels to deliver to both.

PowerShell example with placeholders:

```powershell
$env:DISCORD_WEBHOOK_URL = 'YOUR_WEBHOOK_URL'
$env:TELEGRAM_BOT_TOKEN = 'YOUR_BOT_TOKEN'
$env:TELEGRAM_CHAT_ID = 'YOUR_CHAT_ID'
python scanner_pro.py --min-apr 0 --min-spread 0
```

For macOS/Linux, set the same variables with `export NAME='value'`. Keep tokens and webhook URLs private. Use a secret store or your service manager's environment configuration for a long-running process.

```sh
python scanner_pro.py --watch 300 --cooldown 3600 --min-apr 25 --min-spread 0.04 --min-volume 10000
```

Watch mode checks every 300 seconds and suppresses repeats of the same leaders for an hour per destination. Stop it with Ctrl+C. Provider errors go to stderr and healthy sources remain available. If a delivery fails, the next eligible watch pass can retry it. The legacy `--webhook` option still accepts a generic webhook URL. The bot monitors data and sends messages. It has no order execution or wallet access.

[Live terminal](https://quietstack-labs.github.io/crypto-alpha-scanner/)
