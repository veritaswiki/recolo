#!/usr/bin/env python3
"""Exercise the production card scripts with local fonts. Does not run AppKit."""
import argparse
import base64
import json
from pathlib import Path
import re

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
MAC = (ROOT / 'pkg/platform_mac/mac/surface_mac.m').read_text(encoding='utf8')
MATH = ROOT / 'assets/katex'


def extract(name):
    function = MAC.split('static NSString *recolo_' + name + '(void) {', 1)[1].split('\n}', 1)[0]
    parts = re.findall(r'@("(?:[^"\\]|\\.)*")', function)
    assert parts, name
    return ''.join(json.loads(line) for line in parts)


def font_url(match):
    font = MATH / match.group(1)
    if font.suffix != '.woff2':
        return 'url(data:,)'
    return 'url(data:font/woff2;base64,' + base64.b64encode(font.read_bytes()).decode('ascii') + ')'


def run(browser, out):
    # Inline the same local resources as the scheme handler. Abort accidental
    # network requests, including fonts. No network fallback for missing TeX.
    page = browser.new_page(offline=True)
    failures = []
    page.on('pageerror', lambda error: failures.append(str(error)))
    page.on('request', lambda req: failures.append(req.resource_type)
            if not req.url.startswith('data:') else None)
    page.route('**/*', lambda route: route.abort())
    math_css = re.sub(r'url\((fonts/[^)]+)\)', font_url, (MATH / 'katex.min.css').read_text())
    math_js = (MATH / 'katex.min.js').read_text()
    question = '<p>月球的逃逸速度是多少？</p>'
    answer = (question + '<hr><p>约 2.38 千米/秒。</p>'
              r'<span class="recolo-math-display" data-latex="v=\sqrt{\frac{2GM}{R}}"></span>')
    flip = '({previous,identity,markup})=>{' + extract('flip_script') + '}'
    total = 0
    for theme, bg in [('light', 'rgb(255, 255, 255)'), ('dark', 'rgb(39, 39, 37)')]:
        page.set_content(
            f"<!DOCTYPE html><html lang='zh-Hans' data-theme='{theme}' data-card-document='1'>"
            "<meta charset='utf-8'><meta http-equiv='Content-Security-Policy' "
            "content=\"default-src 'none'; style-src 'unsafe-inline'; font-src data:; script-src 'nonce-local'\">"
            f"<style>{math_css}\n{extract('bundle_css')}</style><body><main class='recolo-card'>{question}</main>"
            f"<script nonce='local'>{math_js}</script><script nonce='local'>{extract('bundle_math_js')}</script>"
            "</body></html>")
        assert page.evaluate('getComputedStyle(document.body).backgroundColor') == bg
        assert page.locator('main').inner_html() == question
        identity = '1'
        for width, height in [(460, 180), (780, 380), (1100, 630)]:
            page.set_viewport_size({'width': width, 'height': height})
            for i in range(20):
                next_id = str(int(identity) + 1)
                page.evaluate("getSelection().selectAllChildren(document.querySelector('main'))")
                assert page.evaluate(flip, dict(previous=identity, identity=next_id,
                                                markup=answer if i % 2 == 0 else question))
                assert not page.evaluate(flip, dict(previous=identity, identity='stale', markup='stale'))
                assert page.evaluate('getSelection().isCollapsed')
                assert page.locator('html').get_attribute('data-card-document') == next_id
                assert page.locator('main .katex').count() == (1 if i % 2 == 0 else 0)
                if i % 2 == 1:
                    assert page.locator('main').inner_html() == question
                if i == 0:
                    page.evaluate('document.fonts.ready')
                    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                    assert page.evaluate('document.documentElement.scrollHeight <= innerHeight')
                    assert page.evaluate("Array.from(document.fonts).some(f => f.family.startsWith('KaTeX') && f.status === 'loaded')")
                    if out:
                        page.screenshot(path=out / f'{theme}-{width}.png', full_page=True)
                total += 1
                identity = next_id
        assert not failures, failures
    page.close()
    print(f'PASS {total} flips and {total} stale rejections, selection, local TeX and fonts, 2 themes, 3 viewports')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser', choices=['webkit', 'chromium'], default='webkit')
    parser.add_argument('--executable', help='Use an installed browser instead of a Playwright binary')
    parser.add_argument('--out', type=Path, help='Fresh directory for synthetic card screenshots')
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=False)
    with sync_playwright() as engine:
        browser = getattr(engine, args.browser).launch(executable_path=args.executable)
        print(args.browser, browser.version)
        try:
            run(browser, args.out)
        finally:
            browser.close()
