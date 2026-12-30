#!/usr/bin/env python3
"""Validate deployed-page contracts and local links without a network."""
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit, unquote
import re

ROOT=Path(__file__).parent/"public"
class Page(HTMLParser):
    def __init__(self):
        super().__init__(); self.urls=[]; self.ids=set(); self.lang=None; self.stack=[]
    def handle_starttag(self, tag, attrs):
        d=dict(attrs)
        if tag=="html": self.lang=d.get("lang")
        if "id" in d: self.ids.add(d["id"])
        for k in ("href","src"):
            if k in d: self.urls.append(d[k])
        if tag not in {"meta","link","img","input","br","hr","area","base","col","wbr","source","track","embed","param"}: self.stack.append(tag)
    def handle_endtag(self, tag):
        assert self.stack and self.stack[-1]==tag,(tag,self.stack[-4:])
        self.stack.pop()

pages={}
for p in ROOT.rglob("*.html"):
    parser=Page(); parser.feed(p.read_text()); assert not parser.stack,p
    assert parser.lang==("zh-CN" if "zh" in p.relative_to(ROOT).parts else "en"), p
    pages[p]=parser
for p,page in pages.items():
    for ref in page.urls:
        u=urlsplit(ref)
        if u.scheme or u.netloc: continue
        target=ROOT/u.path.lstrip("/") if u.path.startswith("/") else (p.parent/u.path if u.path else p)
        if target.is_dir(): target/= "index.html"
        assert target.is_file(),(p,ref)
        if u.fragment and target in pages: assert unquote(u.fragment) in pages[target].ids,(p,ref)
for folder in ("","zh"):
    root=ROOT/folder
    s=(root/"index.html").read_text()
    assert "data-demo" in s and "v0.5.3" in s
    assert "Fetch locked Blood packages" not in s and "f936349" not in s
    assert s.index("id=\"learn\"")<s.index("id=\"install\"")<s.index("id=\"workspace\"")
    assert "v0.5.3" in (root/"guide/index.html").read_text()
    assert "52715371681" in (root/"developers/index.html").read_text()
    assert "127.0.0.1:4173" not in s
assert len(pages)==6
assert 'lang="en"' in (ROOT/"index.html").read_text()
print(f"PASS: {len(pages)} HTML pages, language routes, balanced tags, local links, first-use information architecture, status separation.")
