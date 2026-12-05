"""Public pilot price and audio limits, shared by services and API contracts."""

PRICE = {"id": "usd_5_500m", "amountMinor": 500, "currency": "USD", "creditMs": 30_000_000}
MODEL = "managed-v1"
MAX_AUDIO_BYTES = 10 * 1024 * 1024
MAX_DURATION_MS = 300_000
