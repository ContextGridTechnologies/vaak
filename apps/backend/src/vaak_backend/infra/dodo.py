"""Hosted checkout. Only the sandbox origin is reachable from this adapter."""

import re

import httpx

from vaak_backend.domain.errors import DomainError

ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
BASE = "https://test.dodopayments.com"


class Dodo:
    def __init__(self, settings, http):
        self.settings = settings
        self.http = http

    async def request(self, path, body=None, key=None):
        headers = {"Authorization": "Bearer " + self.settings.dodo_api_key.get_secret_value()}
        if key:
            headers["Idempotency-Key"] = str(key)
        try:
            response = await self.http.request(
                "POST" if body else "GET",
                BASE + path,
                json=body,
                headers=headers,
                follow_redirects=False,
                timeout=10,
            )
            if response.is_success:
                payload = response.json()
                if isinstance(payload, dict):
                    return payload
        except (httpx.HTTPError, ValueError):
            pass
        raise DomainError(
            503, "billing_unavailable", "Cannot verify payment yet. Please retry.", True, 10
        )

    async def checkout(self, order):
        origin = self.settings.public_base_url
        session = await self.request(
            "/checkouts",
            {
                "product_cart": [{"product_id": order["product"], "quantity": 1}],
                "metadata": {"vaak_order": str(order["id"])},
                "billing_address": {"country": order["country"]},
                "billing_currency": "USD",
                "feature_flags": {
                    "allow_currency_selection": False,
                    "allow_discount_code": False,
                    # Test brands may lack legal links. The debug app collects consent.
                    "require_terms_acceptance": False,
                },
                "return_url": origin + "/v1/billing/return",
                "cancel_url": origin + "/v1/billing/return",
            },
            order["id"],
        )
        sid = session.get("session_id")
        url = session.get("checkout_url")
        if not (
            isinstance(sid, str)
            and ID.fullmatch(sid)
            and sid.startswith("cks_")
            and url == f"https://test.checkout.dodopayments.com/session/{sid}"
        ):
            raise DomainError(502, "invalid_checkout", "Unexpected payment link")
        return sid, url

    async def payment(self, payment_id):
        if not ID.fullmatch(payment_id):
            raise ValueError("Invalid payment reference")
        data = await self.request("/payments/" + payment_id)
        if (
            data.get("payment_id") != payment_id
            or data.get("business_id") != self.settings.dodo_business_id
        ):
            raise ValueError("Payment identity mismatch")
        return data


def verified_totals(order, data):
    """Reject ambiguous accounting. Only tax-free partial refunds are auto-allocated."""
    gross = data.get("total_amount")
    tax = data.get("tax")
    if tax is None:
        tax = 0
    cart = data.get("product_cart")
    if (
        data.get("checkout_session_id") != order["session_id"]
        or data.get("metadata", {}).get("vaak_order") != str(order["id"])
        or data.get("billing", {}).get("country") != order["country"]
        or data.get("currency") != order["currency"]
        or type(gross) is not int
        or type(tax) is not int
        or tax < 0
        or gross - tax != order["price"]
        or not isinstance(cart, list)
        or len(cart) != 1
        or cart[0].get("product_id") != order["product"]
        or type(cart[0].get("quantity")) is not int
        or cart[0].get("quantity") != 1
        or cart[0].get("addons") not in (None, [])
        or data.get("subscription_id")
        or data.get("discount_id")
    ):
        raise ValueError("Unexpected order details")
    refunds = data["refunds"]
    disputes = data["disputes"]
    if not isinstance(refunds, list) or not isinstance(disputes, list):
        raise ValueError("Missing financial history")
    if any(d.get("dispute_status") not in ("dispute_won", "dispute_cancelled") for d in disputes):
        raise ValueError("Dispute requires review")
    refunded = 0
    seen = set()
    for item in refunds:
        if item.get("status") == "failed":
            continue
        amount = item.get("amount")
        rid = item.get("refund_id")
        if (
            item.get("status") != "succeeded"
            or type(amount) is not int
            or amount <= 0
            or item.get("currency") != order["currency"]
            or item.get("payment_id") != data["payment_id"]
            or not rid
            or rid in seen
        ):
            raise ValueError("Unresolved refund")
        seen.add(rid)
        refunded += amount
    if refunded > gross or (tax and 0 < refunded < gross):
        raise ValueError("Unclear refund principal")
    return gross, tax, order["price"] if refunded == gross else refunded
