"""Signing helpers for both the Host and provider."""
import hashlib
import hmac
import re

SIGNATURE = re.compile(r"t=(0|[1-9][0-9]{0,15}),v1=([0-9a-f]{64})")


def sign(secret, raw_body, timestamp):
    message = str(timestamp).encode("ascii") + b"." + raw_body
    digest = hmac.new(secret.encode("ascii"), message, hashlib.sha256).hexdigest()
    return f"t={timestamp},v1={digest}"


def verify(secret, raw_body, header, now):
    """Return the verified timestamp (for nonce expiry), or None."""
    match = SIGNATURE.fullmatch(header)
    if match is None:
        return None
    timestamp = int(match[1])
    if abs(now - timestamp) > 300:
        return None
    return timestamp if hmac.compare_digest(sign(secret, raw_body, timestamp), header) else None
