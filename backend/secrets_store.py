import base64
import ctypes
import ctypes.wintypes
import hashlib
import hmac
import os
import secrets
from pathlib import Path
from typing import Optional

_LOCAL_KEY_DIR = Path.home() / ".config" / "qureo_ai_agent"
_LOCAL_KEY_FILE = _LOCAL_KEY_DIR / "master.key"


def get_storage_backend_name() -> str:
    if os.name == "nt":
        return "windows_dpapi"
    return "authenticated_local_store"


# ---------------------------------------------------------------------------
# Windows DPAPI implementation via ctypes (zero external dependencies)
# ---------------------------------------------------------------------------
if os.name == "nt":
    class _DATA_BLOB(ctypes.Structure):
        _fields_ = [
            ("cbData", ctypes.wintypes.DWORD),
            ("pbData", ctypes.POINTER(ctypes.c_byte)),
        ]

    _crypt32 = ctypes.windll.crypt32
    _kernel32 = ctypes.windll.kernel32
    _CRYPTPROTECT_UI_FORBIDDEN = 0x01

    def _dpapi_protect(raw: bytes) -> bytes:
        blob_in = _DATA_BLOB(
            len(raw),
            ctypes.cast(ctypes.create_string_buffer(raw, len(raw)), ctypes.POINTER(ctypes.c_byte)),
        )
        blob_out = _DATA_BLOB()
        ok = _crypt32.CryptProtectData(
            ctypes.byref(blob_in),
            "QUREO_AI_AGENT_SECRET",
            None,
            None,
            None,
            _CRYPTPROTECT_UI_FORBIDDEN,
            ctypes.byref(blob_out),
        )
        if not ok:
            raise OSError("Windows DPAPI CryptProtectData failed")
        try:
            return ctypes.string_at(blob_out.pbData, blob_out.cbData)
        finally:
            _kernel32.LocalFree(blob_out.pbData)

    def _dpapi_unprotect(cipher: bytes) -> bytes:
        blob_in = _DATA_BLOB(
            len(cipher),
            ctypes.cast(ctypes.create_string_buffer(cipher, len(cipher)), ctypes.POINTER(ctypes.c_byte)),
        )
        blob_out = _DATA_BLOB()
        ok = _crypt32.CryptUnprotectData(
            ctypes.byref(blob_in),
            None,
            None,
            None,
            None,
            _CRYPTPROTECT_UI_FORBIDDEN,
            ctypes.byref(blob_out),
        )
        if not ok:
            raise OSError("Windows DPAPI CryptUnprotectData failed")
        try:
            return ctypes.string_at(blob_out.pbData, blob_out.cbData)
        finally:
            _kernel32.LocalFree(blob_out.pbData)


# ---------------------------------------------------------------------------
# POSIX fallback: Encrypt-then-MAC (HMAC-SHA256-CTR + HMAC-SHA256 tag)
# Stored with 0o600 user key in ~/.config/qureo_ai_agent/master.key
# ---------------------------------------------------------------------------
def _get_or_create_master_key() -> bytes:
    env_key = os.environ.get("QUREO_MASTER_KEY")
    if env_key:
        return hashlib.sha256(env_key.encode("utf-8")).digest()

    _LOCAL_KEY_DIR.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(_LOCAL_KEY_DIR, 0o700)
    except OSError:
        pass

    if not _LOCAL_KEY_FILE.exists():
        _LOCAL_KEY_FILE.write_bytes(secrets.token_bytes(32))
        try:
            os.chmod(_LOCAL_KEY_FILE, 0o600)
        except OSError:
            pass
    return hashlib.sha256(_LOCAL_KEY_FILE.read_bytes()).digest()


def _derive_stream(enc_key: bytes, nonce: bytes, length: int) -> bytes:
    blocks = []
    counter = 0
    while sum(len(b) for b in blocks) < length:
        blocks.append(
            hmac.new(enc_key, nonce + counter.to_bytes(4, "big"), hashlib.sha256).digest()
        )
        counter += 1
    return b"".join(blocks)[:length]


def _aead_protect(plaintext: str) -> str:
    master = _get_or_create_master_key()
    enc_key = hmac.new(master, b"enc", hashlib.sha256).digest()
    mac_key = hmac.new(master, b"mac", hashlib.sha256).digest()

    nonce = secrets.token_bytes(16)
    raw = plaintext.encode("utf-8")
    stream = _derive_stream(enc_key, nonce, len(raw))
    ciphertext = bytes(a ^ b for a, b in zip(raw, stream))
    tag = hmac.new(mac_key, nonce + ciphertext, hashlib.sha256).digest()
    token = base64.urlsafe_b64encode(nonce + tag + ciphertext).decode("ascii")
    return f"auth:{token}"


def _aead_unprotect(stored: str) -> str:
    master = _get_or_create_master_key()
    enc_key = hmac.new(master, b"enc", hashlib.sha256).digest()
    mac_key = hmac.new(master, b"mac", hashlib.sha256).digest()

    blob = base64.urlsafe_b64decode(stored[5:].encode("ascii"))
    if len(blob) < 48:
        raise ValueError("Invalid encrypted secret payload")
    nonce = blob[:16]
    tag = blob[16:48]
    ciphertext = blob[48:]

    expected_tag = hmac.new(mac_key, nonce + ciphertext, hashlib.sha256).digest()
    if not hmac.compare_digest(tag, expected_tag):
        raise ValueError("Secret integrity check failed")

    stream = _derive_stream(enc_key, nonce, len(ciphertext))
    raw = bytes(a ^ b for a, b in zip(ciphertext, stream))
    return raw.decode("utf-8")


def protect_secret(plaintext: str) -> str:
    if not plaintext:
        return ""
    if os.name == "nt":
        protected = _dpapi_protect(plaintext.encode("utf-8"))
        return "dpapi:" + base64.b64encode(protected).decode("ascii")
    return _aead_protect(plaintext)


def unprotect_secret(stored: Optional[str]) -> str:
    env_override = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if env_override:
        return env_override
    if not stored:
        return ""
    if stored.startswith("dpapi:"):
        if os.name != "nt":
            raise OSError("DPAPI-protected secret can only be decrypted on Windows")
        raw = _dpapi_unprotect(base64.b64decode(stored[6:].encode("ascii")))
        return raw.decode("utf-8")
    if stored.startswith("auth:"):
        return _aead_unprotect(stored)
    # Reject legacy weak enc: or plaintext formats safely
    return ""


def mask_api_key(plaintext: str) -> str:
    if not plaintext:
        return ""
    if len(plaintext) <= 10:
        return "*" * len(plaintext)
    return f"{plaintext[:6]}...{plaintext[-4:]}"


def get_gemini_api_key() -> str:
    env_val = os.environ.get("GEMINI_API_KEY", "").strip()
    if env_val and env_val != "MY_GEMINI_API_KEY":
        return env_val

    env_file = Path(__file__).resolve().parent.parent / ".env"
    if not env_file.is_file():
        return ""

    try:
        for raw_line in env_file.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            if key.strip() == "GEMINI_API_KEY":
                cleaned = val.strip().strip('"').strip("'").strip()
                if cleaned and cleaned != "MY_GEMINI_API_KEY":
                    return cleaned
    except OSError:
        return ""
    return ""
