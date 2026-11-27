#!/usr/bin/env python3
"""
Crypto Alpha Scanner Pro v1.0
Zero-dependency CLI scanner & alert bot for Hyperliquid, Binance Futures, and Polymarket.
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

HYPERLIQUID_URL = "https://api.hyperliquid.xyz/info"
BINANCE_URL = "https://fapi.binance.com/fapi/v1/premiumIndex"
POLYMARKET_URL = "https://gamma-api.polymarket.com/markets?closed=false&limit=25"


def annualize_rate(rate: float, periods_per_day: int) -> float:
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


def parse_hyperliquid(payload: Any) -> list[dict[str, Any]]:
    if not isinstance(payload, list) or len(payload) < 2:
        return []
    universe = payload[0].get("universe", []) if isinstance(payload[0], dict) else []
    ctxs = payload[1] if isinstance(payload[1], list) else []
    rows: list[dict[str, Any]] = []
    for asset, ctx in zip(universe, ctxs):
        name = asset.get("name")
        if not name:
            continue
        try:
            rate = float(ctx["funding"])
            mark_px = float(ctx["markPx"])
        except (KeyError, TypeError, ValueError):
            continue
        apr = annualize_rate(rate, 24)
        rows.append(
            {
                "symbol": name,
                "base": normalize_symbol(name),
                "venue": "Hyperliquid",
                "mark_price": mark_px,
                "period_rate": rate,
                "apr": apr,
                "abs_apr": abs(apr),
                "volume_24h": float(ctx.get("dayNtlVlm", 0) or 0),
            }
        )
    return rows


def parse_binance(payload: Any) -> list[dict[str, Any]]:
    if not isinstance(payload, list):
        return []
    rows: list[dict[str, Any]] = []
    for item in payload:
        sym = str(item.get("symbol", ""))
        if not sym.endswith("USDT"):
            continue
        try:
            rate = float(item["lastFundingRate"])
            mark_px = float(item["markPrice"])
        except (KeyError, TypeError, ValueError):
            continue
        if mark_px <= 0:
            continue
        apr = annualize_rate(rate, 3)
        rows.append(
            {
                "symbol": sym,
                "base": normalize_symbol(sym),
                "venue": "Binance",
                "mark_price": mark_px,
                "period_rate": rate,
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
                "hl_apr": hl["apr"],
                "bn_apr": bn["apr"],
                "spread_apr": abs(diff),
                "direction": (
                    f"Short HL {bn['base']} / Long Binance {bn['base']}"
                    if diff >= 0
                    else f"Short Binance {bn['base']} / Long HL {bn['base']}"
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
        raw_prices = m.get("outcomePrices", "[0.5, 0.5]")
        try:
            prices = json.loads(raw_prices) if isinstance(raw_prices, str) else raw_prices
            yes = float(prices[0])
            no = float(prices[1])
        except (TypeError, ValueError, IndexError, json.JSONDecodeError):
            yes, no = 0.5, 0.5
        mispricing = abs(1.0 - (yes + no))
        book_spread = float(m.get("spread") or 0.0)
        rows.append(
            {
                "id": m.get("id"),
                "question": m.get("question", "Untitled"),
                "slug": m.get("slug", ""),
                "yes": yes,
                "no": no,
                "mispricing": mispricing,
                "effective_spread": max(book_spread, mispricing),
                "volume_24h": float(m.get("volume24hr") or 0.0),
                "liquidity": float(m.get("liquidity") or 0.0),
            }
        )
    rows.sort(key=lambda x: x["effective_spread"], reverse=True)
    return rows


def run_scan(min_apr: float = 15.0, min_spread: float = 0.02, min_volume: float = 0.0) -> dict[str, Any]:
    hl_raw = http_post_json(HYPERLIQUID_URL, {"type": "metaAndAssetCtxs"})
    bn_raw = http_get_json(BINANCE_URL)
    pm_raw = http_get_json(POLYMARKET_URL)

    hl_rows = parse_hyperliquid(hl_raw)
    bn_rows = parse_binance(bn_raw)
    arb_rows = compute_cross_venue_arb(hl_rows, bn_rows)
    pm_rows = parse_polymarket(pm_raw)

    top_funding = sorted(
        [r for r in (hl_rows + bn_rows) if r["abs_apr"] >= min_apr],
        key=lambda x: x["abs_apr"],
        reverse=True,
    )
    top_arb = [a for a in arb_rows if a["spread_apr"] >= min_apr]
    top_poly = [
        p
        for p in pm_rows
        if p["effective_spread"] >= min_spread and p["volume_24h"] >= min_volume
    ]

    return {
        "funding": top_funding,
        "arb": top_arb,
        "polymarket": top_poly,
    }


def export_csv(path: str, rows: list[dict[str, Any]]) -> None:
    if not rows:
        Path(path).write_text("", encoding="utf-8")
        return
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)


def send_webhook(url: str, summary_text: str) -> int:
    body = json.dumps({"content": summary_text, "text": summary_text}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json", "User-Agent": "CryptoAlphaScannerPro/1.0"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        return int(resp.status)


def format_alert_summary(result: dict[str, Any]) -> str:
    lines = ["Crypto Alpha Scanner Pro Alert:"]
    if result["arb"]:
        top = result["arb"][0]
        lines.append(f"- Top Arb: {top['base']} {top['spread_apr']:.1f}% APR ({top['direction']})")
    if result["funding"]:
        f0 = result["funding"][0]
        lines.append(f"- Top Funding: {f0['symbol']} ({f0['venue']}) {f0['apr']:+.1f}% APR")
    if result["polymarket"]:
        p0 = result["polymarket"][0]
        lines.append(f"- Top Polymarket Spread: {p0['effective_spread']*100:.1f}c | {p0['question'][:60]}")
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
    args = parser.parse_args(argv)

    while True:
        try:
            result = run_scan(min_apr=args.min_apr, min_spread=args.min_spread, min_volume=args.min_volume)
        except urllib.error.URLError as exc:
            print(f"Network error: {exc}", file=sys.stderr)
            return 1

        if args.csv:
            export_csv(args.csv, result["funding"])

        if args.json:
            print(json.dumps(result, indent=2))
        else:
            print(format_alert_summary(result))

        if args.webhook and (result["arb"] or result["funding"] or result["polymarket"]):
            send_webhook(args.webhook, format_alert_summary(result))

        if args.watch <= 0:
            break
        time.sleep(args.watch)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
