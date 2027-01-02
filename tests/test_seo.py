import json
import re
from pathlib import Path

from app.seo import PUBLIC_SEO_ROUTES, render_seo_html

TEMPLATE = Path("web/index.html").read_text(encoding="utf-8")


def _extract_json_ld(html_text: str) -> list[dict]:
    blocks = re.findall(
        r'<script type="application/ld\+json">(.*?)</script>',
        html_text,
        flags=re.DOTALL,
    )
    return [json.loads(b) for b in blocks]


def test_homepage_renders_canonical_og_and_structured_data():
    rendered = render_seo_html(TEMPLATE, "")
    assert "AI Audio Enhancement, Podcast Noise Reduction" in rendered
    assert '<link rel="canonical" href="https://parecut.com/" />' in rendered
    assert '<meta name="robots" content="index, follow" />' in rendered
    assert '<meta property="og:image" content="https://parecut.com/brand/cover.webp" />' in rendered
    assert "<noscript><main><h1>" in rendered

    ld = _extract_json_ld(rendered)
    types = {item["@type"] for item in ld}
    assert {"Organization", "WebSite", "SoftwareApplication", "FAQPage"}.issubset(types)


def test_all_public_seo_routes_have_unique_titles_and_canonicals():
    seen_titles: set[str] = set()
    for path, meta in PUBLIC_SEO_ROUTES.items():
        rendered = render_seo_html(TEMPLATE, path.lstrip("/"))
        assert f'<link rel="canonical" href="https://parecut.com{meta.canonical_path}" />' in rendered
        assert '<meta name="robots" content="index, follow" />' in rendered
        assert meta.title not in seen_titles
        seen_titles.add(meta.title)


def test_duplicate_and_private_routes_are_noindex():
    landing_alias = render_seo_html(TEMPLATE, "landing")
    assert '<meta name="robots" content="noindex, follow" />' in landing_alias
    assert '<link rel="canonical" href="https://parecut.com/" />' in landing_alias

    for private_path in ("login", "register", "settings", "billing", "jobs/abc-123"):
        rendered = render_seo_html(TEMPLATE, private_path)
        assert '<meta name="robots" content="noindex, nofollow" />' in rendered
        assert _extract_json_ld(rendered) == []
