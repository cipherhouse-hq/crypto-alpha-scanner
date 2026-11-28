#!/usr/bin/env python3
"""Print one X-ready market snapshot to stdout, or exit nonzero on an incomplete scan."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "pro-bot-kit"))
from scanner_pro import run_scan


TERMINAL_URL = "https://quietstack-labs.github.io/crypto-alpha-scanner/"


def format_post(result):
    top = result["funding"][0]
    poly = result["polymarket"][0]
    timestamp = result["checked_at"][11:16]
    cross = result["arb"]
    spread = f" | {cross[0]['base']} cross-venue {cross[0]['spread_apr']:.1f} APR pts" if cross else ""
    head = f"Funding {timestamp} UTC: {top['symbol']} {top['venue']} {top['apr']:+.1f}% ann.{spread}\n"
    prompt = f"Polymarket {poly['book_spread'] * 100:.1f}c bid-ask: "
    tail = f"\n{TERMINAL_URL}"
    # ASCII text keeps Python len() sufficient for X's weighted limit here.
    question = " ".join(poly["question"].encode("ascii", "replace").decode().split())
    room = 279 - len(head + prompt + tail)
    if len(question) > room:
        question = question[:room - 3].rstrip() + "..."
    return f"{head}{prompt}{question}{tail}"


def main():
    result = run_scan(min_apr=0, min_spread=0)
    if result["errors"] or not result["arb"]:
        errors = ", ".join(f"{venue}: {status}" for venue, status in result["errors"].items())
        print(f"No complete live snapshot: {errors or 'no matched funding contracts'}", file=sys.stderr)
        return 1
    print(format_post(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
