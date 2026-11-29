import json
from pathlib import Path
import unittest

from provider import decode
from signature import sign, verify


class SignatureVectors(unittest.TestCase):
    def test_raw_signatures_and_audiences(self):
        fixture = json.loads(Path(__file__).with_name("golden-vectors.json").read_text(encoding="utf-8"))
        key, now = fixture["secret"], fixture["timestamp"]
        for vector in fixture["vectors"]:
            with self.subTest(vector=vector["name"]):
                raw, header = vector["raw"].encode("utf-8"), vector["signature"]
                self.assertEqual(sign(key, raw, now), header)
                self.assertEqual(verify(key, raw, header, now), now)
                self.assertIsNone(verify(key, raw + b" ", header, now))
                self.assertIsNone(verify(key, raw, header, now + 301))
                self.assertEqual(decode(raw)["aud"] == vector["expectedAud"], vector["audAccepted"])
