#!/usr/bin/env python3
"""MoNexus HTTP fulfillment v1 reference provider. Python 3 standard library only."""
import argparse
from contextlib import closing
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import socket
import sqlite3
import time
from urllib.parse import urlsplit

from signature import sign, verify

PROTOCOL = "monexus.fulfillment.v1"
OPERATIONS = {"probe": set(), "execute": {"operationKey", "sku", "input", "deliveryKeys"},
              "query": {"operationKey"}, "cancel": {"operationKey"}}
ENVELOPE = {"protocol", "dir", "op", "providerId", "aud", "keyId", "requestId"}
UUID4 = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
FIELD = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,31}")
PROVIDER = re.compile(r"http_[a-z][a-z0-9_]{0,26}")
KEY_ID = re.compile(r"[A-Za-z0-9._-]{1,64}")
SECRET = re.compile(r"[0-9a-f]{64}")
JSON_TYPE = re.compile(r'application/json(?:[ \t]*;[ \t]*charset[ \t]*=[ \t]*(?:utf-8|"utf-8"))?', re.I)
FAULTS = {
    "normal", "processing", "defer", "unknown", "unknown_config", "failed_without_effect", "commit_then_disconnect",
    "bad_signature", "wrong_aud", "duplicate_signature", "truncated", "redirect",
    "unauthorized", "forbidden", "not_found", "conflict", "rate_limit", "server_error", "bad_request", "no_content", "expired_signature",
}


def matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def valid_text(value, limit):
    return isinstance(value, str) and bool(value) and len(value.encode("utf-16-le")) // 2 <= limit


def distinct_object(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError("Duplicate JSON key")
        obj[key] = value
    return obj


def invalid_constant(_):
    raise ValueError("Invalid JSON constant")


def check_strings(value):
    if isinstance(value, str):
        value.encode("utf-8")
        if "\x00" in value:
            raise ValueError("NUL")
    elif isinstance(value, dict):
        for key, item in value.items():
            check_strings(key)
            check_strings(item)
    elif isinstance(value, list):
        for item in value:
            check_strings(item)


def decode(raw):
    value = json.loads(raw.decode("utf-8"), object_pairs_hook=distinct_object, parse_constant=invalid_constant)
    check_strings(value)
    return value


def valid_request(msg, op):
    if not isinstance(msg, dict) or set(msg) != ENVELOPE | OPERATIONS[op]:
        return False
    if (msg["dir"] != "request" or msg["op"] != op or msg["protocol"] != PROTOCOL
            or not matches(PROVIDER, msg["providerId"]) or not matches(KEY_ID, msg["keyId"])
            or not matches(UUID4, msg["requestId"]) or not valid_text(msg["aud"], 2037)):
        return False
    if op != "probe" and not matches(UUID4, msg["operationKey"]):
        return False
    if op == "execute":
        answers, keys = msg["input"], msg["deliveryKeys"]
        return (valid_text(msg["sku"], 64) and isinstance(answers, dict) and len(answers) <= 6
                and all(matches(FIELD, key) and valid_text(value, 500) for key, value in answers.items())
                and isinstance(keys, list) and len(keys) <= 8 and all(matches(FIELD, key) for key in keys)
                and len(keys) == len(set(keys)))
    return True


class Storage:
    def __init__(self, filename):
        self.filename = filename
        with closing(self.connect()) as db, db:
            db.executescript("""
              PRAGMA journal_mode = WAL;
              CREATE TABLE IF NOT EXISTS nonce (
                provider TEXT NOT NULL, key_id TEXT NOT NULL, request_id TEXT NOT NULL, expires INTEGER NOT NULL,
                PRIMARY KEY (provider, key_id, request_id)
              );
              CREATE INDEX IF NOT EXISTS nonce_expiry ON nonce (expires);
              CREATE TABLE IF NOT EXISTS operation (
                provider TEXT NOT NULL, operation_key TEXT NOT NULL, result TEXT NOT NULL,
                effect_count INTEGER NOT NULL CHECK (effect_count IN (0, 1)), contract_hash TEXT,
                PRIMARY KEY (provider, operation_key)
              );
            """)
            db.execute("BEGIN IMMEDIATE")
            if "contract_hash" not in {column[1] for column in db.execute("PRAGMA table_info(operation)")}:
                db.execute("ALTER TABLE operation ADD COLUMN contract_hash TEXT")

    def connect(self):
        return sqlite3.connect(self.filename, timeout=5)

    def count(self):
        with closing(self.connect()) as db:
            return db.execute("SELECT COALESCE(SUM(effect_count), 0) FROM operation").fetchone()[0]

    def handle(self, request, timestamp, now, supports_cancel, fault):
        provider, op = request["providerId"], request["op"]
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("DELETE FROM nonce WHERE expires < ?", (now,))
            accepted = db.execute(
                "INSERT OR IGNORE INTO nonce VALUES (?, ?, ?, ?)",
                (provider, request["keyId"], request["requestId"], timestamp + 300),
            )
            if accepted.rowcount != 1:
                return 409, None
            failures = {"redirect": 307, "unauthorized": 401, "forbidden": 403, "not_found": 404, "conflict": 409,
                        "rate_limit": 429, "server_error": 500, "bad_request": 400, "no_content": 204}
            if fault in failures:
                return failures[fault], None
            if op == "probe":
                return 200, {"supportsCancel": supports_cancel}
            if op == "cancel" and not supports_cancel:
                return 405, None
            operation = request["operationKey"]
            key = (provider, operation)
            existing = db.execute("SELECT result, contract_hash FROM operation WHERE provider = ? AND operation_key = ?", key).fetchone()
            prior = json.loads(existing[0]) if existing else None
            contract_hash = existing[1] if existing else None
            if op == "execute":
                contract = {name: request[name] for name in ("sku", "input", "deliveryKeys")}
                canonical_json = json.dumps(contract, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
                incoming_hash = sha256(canonical_json.encode("utf-8")).hexdigest()
                if existing and contract_hash != incoming_hash:
                    # A cancellation made before execute has no contract. A
                    # legacy delivery with no hash cannot be safely replayed.
                    if contract_hash is not None or prior["kind"] != "cancelled_before_effect":
                        return 409, None
                    db.execute("UPDATE operation SET contract_hash = ? WHERE provider = ? AND operation_key = ?", (incoming_hash, *key))
                contract_hash = incoming_hash

            if prior and (
                op == "query" or prior["kind"] not in {"processing", "unknown"}
                or (op == "execute" and prior["kind"] == "processing")
            ):
                return (202 if prior["kind"] == "processing" else 200), {"result": prior}

            evidence = {"reference": "fixture:" + operation}
            if op == "query":
                return 200, {"result": {"kind": "not_found"}}
            if op == "cancel":
                result, effects = {"kind": "cancelled_before_effect", "evidence": evidence}, 0
            elif fault in {"unknown", "unknown_config"}:
                code = "CONFIG_UNAVAILABLE" if fault == "unknown_config" else "TEMPORARILY_UNKNOWN"
                result, effects = {"kind": "unknown", "code": code}, 0
            elif fault == "failed_without_effect":
                result = {"kind": "failed_without_effect", "code": "SKU_REJECTED", "evidence": evidence}
                effects = 0
            elif fault == "defer":
                result, effects = {"kind": "processing", "retryAfterMs": 5000}, 0
            else:
                keys = request["deliveryKeys"]
                content = "已开通 · " + operation
                delivery = {"structuredContent": {"values": {key: content for key in keys}}} if keys else {"content": content}
                result, effects = {"kind": "succeeded", "delivery": delivery, "evidence": evidence}, 1
            # In this example, the effect is itself the SQLite row and commits
            # with the operation result. A real service must achieve the same
            # idempotency across its own irreversible external effects.
            db.execute("""
              INSERT INTO operation (provider, operation_key, result, effect_count, contract_hash) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT (provider, operation_key) DO UPDATE
              SET result = excluded.result, effect_count = excluded.effect_count, contract_hash = excluded.contract_hash
            """, (*key, json.dumps(result), effects, contract_hash))
            if fault == "processing" and op == "execute":
                return 202, {"result": {"kind": "processing", "retryAfterMs": 5000}}
            return (202 if result["kind"] == "processing" else 200), {"result": result}


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(12)
        super().setup()

    def log_message(self, *_):
        pass

    def reject(self, status):
        self.send_response(status)
        self.send_header("Content-Length", "0")
        if status == 307:
            self.send_header("Location", self.server.audience + "/v1/query")
        self.end_headers()

    def do_POST(self):
        server = self.server
        if not self.path.startswith(server.prefix + "/v1/"):
            return self.reject(404)
        op = self.path[len(server.prefix + "/v1/"):]
        if op not in OPERATIONS:
            return self.reject(404)
        signatures = self.headers.get_all("X-MoNexus-Signature", [])
        lengths = self.headers.get_all("Content-Length", [])
        types = self.headers.get_all("Content-Type", [])
        if len(signatures) != 1:
            return self.reject(401)
        if len(types) != 1 or not JSON_TYPE.fullmatch(types[0]):
            return self.reject(415)
        if len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,8}", lengths[0]) or "Transfer-Encoding" in self.headers:
            return self.reject(400)
        size = int(lengths[0])
        if size > 32 * 1024:
            return self.reject(413)
        try:
            raw = self.rfile.read(size)
            if len(raw) != size:
                return self.reject(400)
            request = decode(raw)
            if not valid_request(request, op):
                return self.reject(400)
        except (ValueError, UnicodeError, RecursionError, TimeoutError):
            return self.reject(400)
        secret = server.keys.get(request["keyId"])
        now = int(time.time())
        timestamp = verify(secret, raw, signatures[0], now) if secret else None
        if timestamp is None or request["providerId"] != server.provider_id or request["aud"] != server.audience:
            return self.reject(401)
        fault = server.read_fault()
        if op == "probe":
            fault = "normal"
        try:
            status, extra = server.storage.handle(request, timestamp, now, server.supports_cancel, fault)
        except sqlite3.Error:
            return self.reject(503)
        if extra is None:
            return self.reject(status)
        if fault == "commit_then_disconnect" and op == "execute":
            self.connection.shutdown(socket.SHUT_RDWR)
            return
        response = {key: request[key] for key in ENVELOPE}
        response.update(dir="response", httpStatus=status, **extra)
        if op != "probe":
            response["operationKey"] = request["operationKey"]
        if fault == "wrong_aud":
            response["aud"] = server.audience + "-wrong"
        raw = json.dumps(response, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        signature = sign(secret, raw, int(time.time()))
        if fault == "bad_signature":
            signature = sign(secret, raw + b" ", int(time.time()))
        if fault == "expired_signature":
            signature = sign(secret, raw, int(time.time()) - 301)
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("X-MoNexus-Signature", signature)
        if fault == "duplicate_signature":
            self.send_header("X-MoNexus-Signature", signature)
        self.end_headers()
        try:
            self.wfile.write(raw[:-1] if fault == "truncated" else raw)
        except (BrokenPipeError, ConnectionResetError):
            pass


class ProviderServer(ThreadingHTTPServer):
    def read_fault(self):
        if self.fault_file:
            try:
                value = self.fault_file.read_text(encoding="ascii").strip()
                return value if value in FAULTS else self.fault
            except (OSError, UnicodeError):
                pass
        return self.fault

    def handle_error(self, _, __):
        # Keep HTTP request/response material and credentials out of diagnostics.
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--provider-id")
    parser.add_argument("--aud")
    parser.add_argument("--mount-prefix", help="Internal route prefix, if stripped by a proxy")
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8090)
    parser.add_argument("--no-cancel", action="store_true")
    parser.add_argument("--fault", choices=sorted(FAULTS), default="normal")
    parser.add_argument("--fault-file", type=Path)
    parser.add_argument("--count-effects", action="store_true")
    args = parser.parse_args()
    if args.count_effects:
        print(Storage(args.database).count())
        return
    try:
        keys = decode(os.environ.get("MONEXUS_HTTP_KEYS_JSON", "").encode("utf-8"))
        if not isinstance(keys, dict) or not keys or any(not matches(KEY_ID, key) or not matches(SECRET, value) for key, value in keys.items()):
            raise ValueError()
    except (UnicodeError, ValueError):
        parser.error("Set MONEXUS_HTTP_KEYS_JSON to a valid key map")
    if not matches(PROVIDER, args.provider_id) or not args.aud:
        parser.error("Pass the configured --provider-id and canonical external --aud")
    prefix = urlsplit(args.aud).path if args.mount_prefix is None else args.mount_prefix
    if prefix and not re.fullmatch(r"(?:/[A-Za-z0-9._~-]+)+", prefix):
        parser.error("Invalid provider mount prefix")
    with ProviderServer((args.bind, args.port), Handler) as server:
        server.storage = Storage(args.database)
        server.keys, server.provider_id, server.audience = keys, args.provider_id, args.aud
        server.prefix, server.supports_cancel = prefix, not args.no_cancel
        server.fault, server.fault_file = args.fault, args.fault_file
        print("READY", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
