"""MOEX TLS trust: iss.moex.com is signed by the Russian Trusted Root CA (Ministry of Digital
Development), which the standard trust stores lack. Only MOEX requests add it; no network here."""

import hashlib
import ssl
from pathlib import Path
from typing import Any

import certifi
import httpx
import pytest

from app.providers import moex
from app.providers.moex import MoexProvider, moex_client, moex_ssl_context

CERT = Path(moex.__file__).with_name("certs") / "russian_trusted_root_ca.pem"
# SHA-256 of the DER certificate published at gu-st.ru, checked against the root iss.moex.com
# serves (2026-11-23). A changed file must fail here, not silently widen what MOEX calls trust.
PINNED_SHA256 = "d26d2d0231b7c39f92cc738512ba54103519e4405d68b5bd703e9788ca8ecf31"


def test_bundled_root_is_the_pinned_certificate() -> None:
    der = ssl.PEM_cert_to_DER_cert(CERT.read_text(encoding="ascii"))
    assert hashlib.sha256(der).hexdigest() == PINNED_SHA256


def test_moex_context_trusts_the_russian_root_and_the_standard_roots() -> None:
    context = moex_ssl_context()
    subjects = [dict(field[0] for field in ca["subject"]) for ca in context.get_ca_certs()]
    names = {s.get("commonName") for s in subjects}
    assert "Russian Trusted Root CA" in names
    assert len(subjects) > 50  # certifi's roots are still there
    assert context.verify_mode == ssl.CERT_REQUIRED and context.check_hostname


def test_standard_roots_do_not_include_the_russian_root() -> None:
    """The extra root stays scoped to MOEX: the default store used by other clients lacks it."""
    names = {
        dict(field[0] for field in ca["subject"]).get("commonName")
        for ca in ssl.create_default_context(cafile=certifi.where()).get_ca_certs()
    }
    assert "Russian Trusted Root CA" not in names


def test_moex_client_uses_the_moex_context(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, Any] = {}
    real = httpx.Client

    def spy(**kwargs: Any) -> httpx.Client:
        seen.update(kwargs)
        return real(**kwargs)

    monkeypatch.setattr(moex.httpx, "Client", spy)
    with moex_client() as client:
        assert isinstance(client, real)
    assert seen["verify"] is moex_ssl_context()


def test_provider_without_client_verifies_with_the_moex_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: dict[str, Any] = {}

    def fake_get(url: str, **kwargs: Any) -> httpx.Response:
        seen.update(kwargs)
        return httpx.Response(200, json={"ok": []}, request=httpx.Request("GET", url))

    monkeypatch.setattr(moex.httpx, "get", fake_get)
    MoexProvider()._get("/securities.json", {"q": "X"})
    assert seen["verify"] is moex_ssl_context()
