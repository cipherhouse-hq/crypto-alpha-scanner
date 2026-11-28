import unittest
from unittest.mock import patch

import alpha_snapshot


class SnapshotTest(unittest.TestCase):
    def test_post_is_short_and_links_to_terminal(self):
        result = {"checked_at": "2026-11-28T03:29:53+00:00",
                  "funding": [{"symbol": "HAEDALUSDT", "venue": "Binance", "apr": -3606.7}],
                  "arb": [{"base": "BLUR", "spread_apr": 459.8}],
                  "polymarket": [{"question": "Will this be long? " * 30, "book_spread": .26}]}
        post = alpha_snapshot.format_post(result)
        self.assertLess(len(post), 280)
        self.assertTrue(post.endswith(alpha_snapshot.TERMINAL_URL))

    def test_partial_scan_produces_no_post(self):
        with patch("alpha_snapshot.run_scan", return_value={"errors": {"Binance": "TimeoutError"}}), patch(
            "sys.stdout"
        ) as stdout, patch("sys.stderr"):
            self.assertEqual(alpha_snapshot.main(), 1)
            stdout.write.assert_not_called()
