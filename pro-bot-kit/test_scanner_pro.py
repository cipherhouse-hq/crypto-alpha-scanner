import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import scanner_pro


def contracts(*symbols):
    return {"symbols": [
        {"symbol": f"{base}USDT", "baseAsset": base, "quoteAsset": "USDT",
         "contractType": "PERPETUAL", "status": "TRADING"}
        for base in symbols
    ]}


class TestScannerPro(unittest.TestCase):
    def test_annualize_rate(self):
        # 0.0001 per hour -> 0.0001 * 24 * 365 * 100 = 87.6%
        self.assertAlmostEqual(scanner_pro.annualize_rate(0.0001, 24), 87.6, places=4)
        # 0.0001 per 8h -> 0.0001 * 3 * 365 * 100 = 10.95%
        self.assertAlmostEqual(scanner_pro.annualize_rate(0.0001, 3), 10.95, places=4)

    def test_normalize_symbol(self):
        self.assertEqual(scanner_pro.normalize_symbol("BTCUSDT"), "BTC")
        self.assertEqual(scanner_pro.normalize_symbol("ETH-PERP"), "ETH-")
        self.assertEqual(scanner_pro.normalize_symbol("SOL"), "SOL")

    def test_parse_hyperliquid_and_binance_and_arb(self):
        hl_payload = [
            {"universe": [{"name": "BTC"}, {"name": "SOL"}]},
            [
                {"funding": "0.0001", "markPx": "65000", "dayNtlVlm": "1000000"},
                {"funding": "-0.00005", "markPx": "150", "dayNtlVlm": "500000"},
            ],
        ]
        bn_payload = [
            {"symbol": "BTCUSDT", "lastFundingRate": "0.0001", "markPrice": "65010"},
            {"symbol": "ETHUSDT", "lastFundingRate": "0.0002", "markPrice": "3200"},
        ]
        hl_rows = scanner_pro.parse_hyperliquid(hl_payload)
        bn_rows = scanner_pro.parse_binance(bn_payload, [
            {"symbol": "BTCUSDT", "fundingIntervalHours": 4},
        ], contracts("BTC", "ETH"))
        self.assertEqual(len(hl_rows), 2)
        self.assertEqual(len(bn_rows), 2)

        arb = scanner_pro.compute_cross_venue_arb(hl_rows, bn_rows)
        self.assertEqual(len(arb), 1)
        self.assertEqual(arb[0]["base"], "BTC")
        self.assertEqual(bn_rows[1]["interval_hours"], 8)
        self.assertAlmostEqual(arb[0]["spread_apr"], 87.6 - 21.9, places=4)
        self.assertIn("Short HL BTC", arb[0]["direction"])

    def test_parse_polymarket(self):
        pm_payload = [
            {
                "id": "1",
                "question": "Will ETH flip BTC?",
                "slug": "eth-flip-btc",
                "acceptingOrders": True,
                "bestBid": 0.10,
                "bestAsk": 0.12,
                "volume24hr": 50000,
                "liquidity": 120000,
            },
            {"acceptingOrders": True, "question": "Crossed quotes", "bestBid": 0.9, "bestAsk": 0.1},
            {"acceptingOrders": True, "question": "Missing bid", "bestAsk": 0.5},
        ]
        rows = scanner_pro.parse_polymarket(pm_payload)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["book_spread"], 0.02)

    def test_run_scan_and_export_csv(self):
        hl_payload = [{"universe": [{"name": "BTC"}]}, [{"funding": "0.0001", "markPx": "65000"}]]
        bn_payload = [{"symbol": "BTCUSDT", "lastFundingRate": "0.00005", "markPrice": "65005"}]
        pm_payload = [{"id": "1", "question": "Test Q", "acceptingOrders": True,
                       "bestBid": 0.40, "bestAsk": 0.45, "volume24hr": 1000}]

        with patch("scanner_pro.http_post_json", return_value=hl_payload), patch(
            "scanner_pro.http_get_json", side_effect=[bn_payload, [], contracts("BTC"), pm_payload]
        ):
            res = scanner_pro.run_scan(min_apr=10.0, min_spread=0.02, min_volume=500.0)
            self.assertEqual(len(res["funding"]), 1)
            self.assertEqual(len(res["arb"]), 1)
            self.assertEqual(len(res["polymarket"]), 1)
            self.assertEqual(res["errors"], {})

            with tempfile.TemporaryDirectory() as tmp:
                csv_path = Path(tmp) / "out.csv"
                scanner_pro.export_csv(str(csv_path), res["funding"])
                content = csv_path.read_text(encoding="utf-8")
                self.assertIn("Hyperliquid", content)
                self.assertIn("BTC", content)

    def test_partial_scan_keeps_healthy_feed(self):
        with patch("scanner_pro.http_post_json", return_value=[[{}], []]), patch(
            "scanner_pro.http_get_json", side_effect=[TimeoutError(), [
                {"id": "01", "question": "Valid quote", "acceptingOrders": True, "bestBid": 0.1, "bestAsk": 0.4},
            ]],
        ):
            result = scanner_pro.run_scan()
        self.assertEqual(result["counts"]["Polymarket"], 1)
        self.assertEqual(result["errors"]["Binance"], "TimeoutError")
        self.assertFalse(result["arb"])

    def test_discord_disables_mentions(self):
        with patch("scanner_pro.post_alert", return_value=(204, b"")) as post:
            self.assertEqual(scanner_pro.send_discord("https://test.invalid", "@everyone"), 204)
        post.assert_called_once_with("https://test.invalid", {"content": "@everyone", "allowed_mentions": {"parse": []}})

    def test_telegram_requires_ok_and_sends_chat_id(self):
        with patch("scanner_pro.post_alert", return_value=(200, b'{"ok": true}')) as post:
            self.assertEqual(scanner_pro.send_telegram("example-token", "-123", "alert"), 200)
        post.assert_called_once_with("https://api.telegram.org/botexample-token/sendMessage", {
            "chat_id": "-123", "text": "alert", "link_preview_options": {"is_disabled": True},
        })
        with patch("scanner_pro.post_alert", return_value=(200, b'{"ok": false}')):
            with self.assertRaises(ValueError):
                scanner_pro.send_telegram("example-token", "-123", "alert")

    def test_one_channel_failure_preserves_other_delivery(self):
        scan = {"errors": {}, "counts": {"Binance": 1}, "arb": [], "polymarket": [],
                "funding": [{"symbol": "BTCUSDT", "venue": "Binance", "apr": 100}]}
        with patch.dict("os.environ", {"DISCORD_WEBHOOK_URL": "https://test.invalid",
                                       "TELEGRAM_BOT_TOKEN": "example-token", "TELEGRAM_CHAT_ID": "123"}), patch(
            "scanner_pro.run_scan", return_value=scan
        ), patch("scanner_pro.send_discord", side_effect=TimeoutError()), patch("scanner_pro.send_telegram") as telegram, patch(
            "sys.stdout"
        ), patch("sys.stderr") as stderr:
            self.assertEqual(scanner_pro.main([]), 1)
        telegram.assert_called_once()
        self.assertIn("Discord delivery failed", str(stderr.write.call_args_list))



if __name__ == "__main__":
    unittest.main()
