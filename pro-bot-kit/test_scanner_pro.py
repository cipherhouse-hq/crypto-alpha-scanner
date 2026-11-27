import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import scanner_pro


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
        bn_rows = scanner_pro.parse_binance(bn_payload)
        self.assertEqual(len(hl_rows), 2)
        self.assertEqual(len(bn_rows), 2)

        arb = scanner_pro.compute_cross_venue_arb(hl_rows, bn_rows)
        self.assertEqual(len(arb), 1)
        self.assertEqual(arb[0]["base"], "BTC")
        self.assertAlmostEqual(arb[0]["spread_apr"], 87.6 - 10.95, places=4)
        self.assertIn("Short HL BTC", arb[0]["direction"])

    def test_parse_polymarket(self):
        pm_payload = [
            {
                "id": "1",
                "question": "Will ETH flip BTC?",
                "slug": "eth-flip-btc",
                "outcomePrices": '["0.10", "0.85"]',
                "spread": 0.02,
                "volume24hr": 50000,
                "liquidity": 120000,
            }
        ]
        rows = scanner_pro.parse_polymarket(pm_payload)
        self.assertEqual(len(rows), 1)
        self.assertAlmostEqual(rows[0]["mispricing"], 0.05, places=4)
        self.assertAlmostEqual(rows[0]["effective_spread"], 0.05, places=4)

    def test_run_scan_and_export_csv(self):
        hl_payload = [{"universe": [{"name": "BTC"}]}, [{"funding": "0.0001", "markPx": "65000"}]]
        bn_payload = [{"symbol": "BTCUSDT", "lastFundingRate": "0.00005", "markPrice": "65005"}]
        pm_payload = [{"id": "1", "question": "Test Q", "outcomePrices": '["0.40", "0.55"]', "spread": 0.05, "volume24hr": 1000}]

        with patch("scanner_pro.http_post_json", return_value=hl_payload), patch(
            "scanner_pro.http_get_json", side_effect=[bn_payload, pm_payload]
        ):
            res = scanner_pro.run_scan(min_apr=10.0, min_spread=0.02, min_volume=500.0)
            self.assertEqual(len(res["funding"]), 1)
            self.assertEqual(len(res["arb"]), 1)
            self.assertEqual(len(res["polymarket"]), 1)

            with tempfile.TemporaryDirectory() as tmp:
                csv_path = Path(tmp) / "out.csv"
                scanner_pro.export_csv(str(csv_path), res["funding"])
                content = csv_path.read_text(encoding="utf-8")
                self.assertIn("Hyperliquid", content)
                self.assertIn("BTC", content)


if __name__ == "__main__":
    unittest.main()
