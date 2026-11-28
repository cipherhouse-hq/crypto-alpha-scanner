#!/usr/bin/env python3
"""
Crypto Alpha Scanner Pro v1.0
Zero-dependency CLI scanner & alert bot for Hyperliquid, Binance Futures, and Polymarket.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

HYPERLIQUID_URL = "https://api.hyperliquid.xyz/info"
BINANCE_URL = "https://fapi.binance.com/fapi/v1/premiumIndex"
BINANCE_INTERVALS_URL = "https://fapi.binance.com/fapi/v1/fundingInfo"
BINANCE_CONTRACTS_URL = "https://fapi.binance.com/fapi/v1/exchangeInfo"
POLYMARKET_URL = "https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=50&order=volume24hr&ascending=false"


def annualize_rate(rate: float, periods_per_day: float) -> float:
    return float(rate) * periods_per_day * 365 * 100.0


def normalize_symbol(raw: str) -> str:
    s = str(raw or "").upper()
    for suffix in ("USDT", "USDC", "USD", "PERP"):
        if s.endswith(suffix):
            return s[: -len(suffix)]
    return s


def http_get_json(url: str, timeout: int = 10) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": "CryptoAlphaScannerPro/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def http_post_json(url: str, payload: dict[str, Any], timeout: int = 10) -> Any:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "User-Agent": "CryptoAlphaScannerPro/1.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def finite(value: Any, default: float = math.nan) -> float:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return default
    return result if math.isfinite(result) else default


def parse_hyperliquid(payload: Any) -> list[dict[str, Any]]:
    if not isinstance(payload, list) or len(payload) < 2:
        return []
    universe = payload[0].get("universe", []) if isinstance(payload[0], dict) else []
    ctxs = payload[1] if isinstance(payload[1], list) else []
    rows: list[dict[str, Any]] = []
    for asset, ctx in zip(universe, ctxs):
        name = asset.get("name")
        if not name or asset.get("isDelisted"):
            continue
        rate = finite(ctx.get("funding"))
        mark_px = finite(ctx.get("markPx"))
        if not (math.isfinite(rate) and mark_px > 0):
            continue
        apr = annualize_rate(rate, 24)
        rows.append(
            {
                "symbol": name,
                "base": name.upper(),
                "venue": "Hyperliquid",
                "mark_price": mark_px,
                "period_rate": rate,
                "interval_hours": 1,
                "apr": apr,
                "abs_apr": abs(apr),
                "volume_24h": finite(ctx.get("dayNtlVlm"), 0),
            }
        )
    return rows


def parse_binance(payload: Any, intervals: Any, contracts: Any) -> list[dict[str, Any]]:
    if not isinstance(payload, list) or not isinstance(intervals, list) or not isinstance(contracts, dict):
        return []
    hours_by_symbol = {item["symbol"]: item.get("fundingIntervalHours") for item in intervals}
    active = {
        item["symbol"]: item["baseAsset"] for item in contracts.get("symbols", [])
        if item.get("status") == "TRADING" and item.get("contractType") == "PERPETUAL"
        and item.get("quoteAsset") in {"USDT", "USDC"}
    }
    rows: list[dict[str, Any]] = []
    for item in payload:
        sym = str(item.get("symbol", ""))
        if sym not in active:
            continue
        rate = finite(item.get("lastFundingRate"))
        mark_px = finite(item.get("markPrice"))
        hours = finite(hours_by_symbol.get(sym, 8))
        if not (math.isfinite(rate) and mark_px > 0 and hours > 0):
            continue
        apr = annualize_rate(rate, 24 / hours)
        rows.append(
            {
                "symbol": sym,
                "base": active[sym],
                "venue": "Binance",
                "mark_price": mark_px,
                "period_rate": rate,
                "interval_hours": hours,
                "apr": apr,
                "abs_apr": abs(apr),
                "volume_24h": 0.0,
            }
        )
    return rows


def compute_cross_venue_arb(
    hl_rows: list[dict[str, Any]], bn_rows: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    hl_map = {r["base"]: r for r in hl_rows}
    arb: list[dict[str, Any]] = []
    for bn in bn_rows:
        hl = hl_map.get(bn["base"])
        if not hl:
            continue
        diff = hl["apr"] - bn["apr"]
        arb.append(
            {
                "base": bn["base"],
                "binance_symbol": bn["symbol"],
                "hl_apr": hl["apr"],
                "bn_apr": bn["apr"],
                "spread_apr": abs(diff),
                "direction": (
                    f"Short HL {hl['symbol']} / Long Binance {bn['symbol']}"
                    if diff >= 0
                    else f"Short Binance {bn['symbol']} / Long HL {hl['symbol']}"
                ),
            }
        )
    arb.sort(key=lambda x: x["spread_apr"], reverse=True)
    return arb


def parse_polymarket(payload: Any) -> list[dict[str, Any]]:
    if not isinstance(payload, list):
        return []
    rows: list[dict[str, Any]] = []
    for m in payload:
        bid = finite(m.get("bestBid"))
        ask = finite(m.get("bestAsk"))
        if not (m.get("acceptingOrders") and m.get("question") and 0 < bid <= ask < 1):
            continue
        rows.append(
            {
                "id": m.get("id"),
                "question": m.get("question", "Untitled"),
                "slug": m.get("slug", ""),
                "best_bid": bid,
                "best_ask": ask,
                "book_spread": round(ask - bid, 12),
                "volume_24h": finite(m.get("volume24hr"), 0),
                "liquidity": finite(m.get("liquidity"), 0),
            }
        )
    rows.sort(key=lambda x: x["book_spread"], reverse=True)
    return rows


def run_scan(min_apr: float = 15.0, min_spread: float = 0.02, min_volume: float = 0.0) -> dict[str, Any]:
    feeds = {
        "Hyperliquid": lambda: parse_hyperliquid(http_post_json(HYPERLIQUID_URL, {"type": "metaAndAssetCtxs"})),
        "Binance": lambda: parse_binance(http_get_json(BINANCE_URL), http_get_json(BINANCE_INTERVALS_URL),
                                         http_get_json(BINANCE_CONTRACTS_URL)),
        "Polymarket": lambda: parse_polymarket(http_get_json(POLYMARKET_URL)),
    }
    results, errors = {}, {}
    for venue, fetch in feeds.items():
        try:
            results[venue] = fetch()
            if not results[venue]:
                errors[venue] = "no usable quotes"
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
            results[venue] = []
            errors[venue] = (f"HTTP {exc.code}" if isinstance(exc, urllib.error.HTTPError) else type(exc).__name__)
    hl_rows, bn_rows, pm_rows = results.values()
    arb_rows = compute_cross_venue_arb(hl_rows, bn_rows)

    top_funding = sorted(
        [r for r in (hl_rows + bn_rows) if r["abs_apr"] >= min_apr],
        key=lambda x: x["abs_apr"],
        reverse=True,
    )
    top_arb = [a for a in arb_rows if a["spread_apr"] >= min_apr]
    top_poly = [
        p
        for p in pm_rows
        if p["book_spread"] >= min_spread and p["volume_24h"] >= min_volume
    ]

    return {
        "funding": top_funding,
        "arb": top_arb,
        "polymarket": top_poly,
        "checked_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "counts": {venue: len(rows) for venue, rows in results.items()},
        "errors": errors,
    }


def export_csv(path: str, rows: list[dict[str, Any]]) -> None:
    if not rows:
        Path(path).write_text("", encoding="utf-8")
        return
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)


def post_alert(url: str, payload: dict[str, Any]) -> tuple[int, bytes]:
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "User-Agent": "CryptoAlphaScannerPro/1.0"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        return int(resp.status), resp.read()


def send_webhook(url: str, summary_text: str) -> int:
    return post_alert(url, {"content": summary_text, "text": summary_text})[0]


def send_discord(url: str, summary_text: str) -> int:
    return post_alert(url, {"content": summary_text, "allowed_mentions": {"parse": []}})[0]


def send_telegram(token: str, chat_id: str, summary_text: str) -> int:
    status, body = post_alert(f"https://api.telegram.org/bot{token}/sendMessage", {
        "chat_id": chat_id, "text": summary_text, "link_preview_options": {"is_disabled": True},
    })
    if not json.loads(body).get("ok"):
        raise ValueError("Telegram did not accept the message")
    return status


def format_alert_summary(result: dict[str, Any]) -> str:
    lines = ["Crypto Alpha Scanner Pro Alert:"]
    if result["arb"]:
        top = result["arb"][0]
        lines.append(f"- Gross spread: {top['base']} {top['spread_apr']:.1f} APR pts ({top['direction']})")
    if result["funding"]:
        f0 = result["funding"][0]
        lines.append(f"- Top Funding: {f0['symbol']} ({f0['venue']}) {f0['apr']:+.1f}% APR")
    if result["polymarket"]:
        p0 = result["polymarket"][0]
        lines.append(f"- Polymarket bid–ask spread: {p0['book_spread']*100:.1f}c | {p0['question'][:100]}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Crypto Alpha Scanner Pro CLI")
    parser.add_argument("--min-apr", type=float, default=15.0, help="Min annualized APR %% (default: 15)")
    parser.add_argument("--min-spread", type=float, default=0.02, help="Min Polymarket spread in $ (default: 0.02)")
    parser.add_argument("--min-volume", type=float, default=0.0, help="Min Polymarket 24h volume USD")
    parser.add_argument("--json", action="store_true", help="Output JSON")
    parser.add_argument("--csv", type=str, default="", help="Export funding results to CSV path")
    parser.add_argument("--webhook", type=str, default="", help="Webhook URL (Discord/Slack) for alerts")
    parser.add_argument("--watch", type=int, default=0, help="Poll interval in seconds (0 = run once)")
    parser.add_argument("--cooldown", type=int, default=3600, help="Seconds before repeating the same top markets")
    args = parser.parse_args(argv)
    if args.watch < 0 or args.cooldown < 0 or any(
        not math.isfinite(value) or value < 0 for value in (args.min_apr, args.min_spread, args.min_volume)
    ):
        parser.error("thresholds and intervals must be finite and non-negative")

    discord_url = os.getenv("DISCORD_WEBHOOK_URL")
    token, chat_id = os.getenv("TELEGRAM_BOT_TOKEN"), os.getenv("TELEGRAM_CHAT_ID")
    if bool(token) != bool(chat_id):
        parser.error("set both TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID")
    channels = {}
    if args.webhook:
        channels["Webhook"] = lambda message: send_webhook(args.webhook, message)
    if discord_url:
        channels["Discord"] = lambda message: send_discord(discord_url, message)
    if token and chat_id:
        channels["Telegram"] = lambda message: send_telegram(token, chat_id, message)
    delivered = {}

    while True:
        result = run_scan(min_apr=args.min_apr, min_spread=args.min_spread, min_volume=args.min_volume)
        for venue, error in result["errors"].items():
            print(f"{venue}: {error}", file=sys.stderr)
        if args.csv:
            export_csv(args.csv, result["funding"])

        summary = format_alert_summary(result)
        if args.json:
            print(json.dumps(result, indent=2))
        else:
            print(summary)

        key = tuple(rows[0].get(field) if rows else None for rows, field in (
            (result["arb"], "binance_symbol"), (result["funding"], "symbol"), (result["polymarket"], "id"),
        ))
        delivery_failed = False
        if any(key):
            for name, send in channels.items():
                now = time.monotonic()
                previous, sent_at = delivered.get(name, (None, 0))
                if key == previous and now - sent_at < args.cooldown:
                    continue
                try:
                    send(summary)
                except (OSError, ValueError) as exc:
                    status = f"HTTP {exc.code}" if isinstance(exc, urllib.error.HTTPError) else type(exc).__name__
                    print(f"{name} delivery failed ({status})", file=sys.stderr)
                    delivery_failed = True
                else:
                    delivered[name] = (key, now)

        if args.watch <= 0:
            return int(delivery_failed or not any(result["counts"].values()))
        time.sleep(args.watch)


if __name__ == "__main__":
    raise SystemExit(main())
