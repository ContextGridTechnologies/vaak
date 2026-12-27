"""Render a local Vaak social card. Usage: python scripts/blog-preview.py blog/<slug>"""
from html import unescape, escape
from pathlib import Path
import re
import sys

from playwright.sync_api import sync_playwright


root = (Path(__file__).resolve().parents[1] / "apps" / "website")
with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    page = browser.new_page(viewport={"width": 1200, "height": 630}, offline=True)
    # The card uses only the existing site font, logo and landscape.
    page.goto((root / "index.html").as_uri())
    for directory in sys.argv[1:]:
        folder = (root / directory).resolve()
        if not folder.is_relative_to(root):
            raise ValueError(directory)
        source = (folder / "index.html").read_text(encoding="utf8")
        headline = re.search(r'<meta property="og:title" content="([^"]+)"', source)[1]
        hindi = '<html lang="hi">' in source
        title = escape(unescape(headline).removesuffix(" | Vaak").replace("-", "‑"))
        page.set_content(f"""<!doctype html><html lang="{'hi' if hindi else 'en'}">
          <link rel="stylesheet" href="styles.css">
          <style>
            body {{ height: 100vh; background: linear-gradient(#eaf6ff, #eaf6ffef 52%, #eaf6ff00 90%),
                   url(public/lake.webp) center bottom / cover no-repeat; padding: 62px 78px; }}
            header {{ display: flex; justify-content: space-between; align-items: center;
                      font-size: 27px; color: var(--muted); }}
            .brand {{ font-size: 43px; color: var(--ink); gap: 15px; }}
            h1 {{ font-size: 72px; margin: 42px 0 0; }}
            :lang(hi) h1 {{ font-size: 65px; line-height: 1.38; letter-spacing: 0; }}
          </style>
          <header><span class="brand"><img width="64" height="64" src="public/vaak.png">Vaak</span>
          {'vaak.dev/blog' if folder != root else 'vaak.dev'}</header>
          <h1>{title}</h1></html>""")
        page.evaluate("document.fonts.ready")
        if page.locator("h1").bounding_box()["height"] > 300:
            raise ValueError(f"Check the line breaks in {directory}")
        page.screenshot(path=folder / "preview.jpg", type="jpeg", quality=88)
    browser.close()
