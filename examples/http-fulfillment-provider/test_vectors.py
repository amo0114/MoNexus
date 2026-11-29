import json
import sqlite3
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from contextlib import closing

from provider import Storage, decode, valid_request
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
                message = decode(raw)
                self.assertEqual(message["aud"] == vector["expectedAud"], vector["audAccepted"])
                if message["dir"] == "request":
                    self.assertTrue(valid_request(message, message["op"]))


class LegacyOperations(unittest.TestCase):
    def test_upgrades_legacy_sqlite_and_reconciles_without_replaying_unbound_delivery(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "old.sqlite"
            result = {"kind": "succeeded", "delivery": {"content": "legacy fixture"}}
            with closing(sqlite3.connect(path)) as db, db:
                db.execute("""
                    CREATE TABLE operation (
                        provider TEXT, operation_key TEXT, result TEXT, effect_count INTEGER,
                        PRIMARY KEY (provider, operation_key)
                    )
                """)
                db.execute("INSERT INTO operation VALUES (?, ?, ?, ?)", ("http_demo", "op", json.dumps(result), 1))
            storage = Storage(path)
            base = {"providerId": "http_demo", "keyId": "fixture", "operationKey": "op"}
            self.assertEqual(storage.handle({
                **base, "op": "execute", "requestId": "execute", "sku": "monthly", "input": {}, "deliveryKeys": [],
            }, 100, 100, True, "normal"), (409, None))
            self.assertEqual(storage.handle({
                **base, "op": "query", "requestId": "query",
            }, 100, 100, True, "normal"), (200, {"result": result}))
            self.assertEqual(storage.count(), 1)
