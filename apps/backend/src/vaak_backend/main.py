"""ASGI entry point; disable access logs in uvicorn to protect OAuth codes."""

from .api.application import create_app

app = create_app()
