import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "android-client"))

from server_url import normalize_server_origin


class ServerUrlTests(unittest.TestCase):
    def test_normalizes_https_origin(self):
        self.assertEqual(
            normalize_server_origin(" https://alerta.example/ "),
            "https://alerta.example",
        )

    def test_rejects_non_https_and_non_origin_urls(self):
        for value in (
            "http://alerta.example",
            "https://user:password@alerta.example",
            "https://alerta.example/login",
            "https://alerta.example?token=secret",
            "https://alerta.example#section",
            "https://alerta.example:bad",
            "https://alerta.example:99999",
        ):
            with self.subTest(value=value), self.assertRaises(ValueError):
                normalize_server_origin(value)


if __name__ == "__main__":
    unittest.main()
