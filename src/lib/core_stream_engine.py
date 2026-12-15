#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
CossTMEngine (src/lib/core_stream_engine.py)
D-Smart Go, Digiturk / TOD, Turkcell TV+, Gain, BluTV, Netflix ve açık platform aynalarını
Cookie Vault çerezleri + Playwright CDP ağ yakalaması ile tarar.
"""

import json
import os
import random
import sqlite3
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import requests

try:
    from playwright.sync_api import sync_playwright
    HAS_PLAYWRIGHT = True
except ImportError:
    HAS_PLAYWRIGHT = False


def load_vault_cookies(db_path="data/streams.db"):
    """domain_cookies tablosundan platform çerezlerini Playwright formatında yükler."""
    cookies = []
    if not os.path.exists(db_path):
        return cookies
    try:
        conn = sqlite3.connect(db_path)
        cur = conn.cursor()
        cur.execute("SELECT domain, name, value, path, secure, http_only FROM domain_cookies")
        for domain, name, value, path, secure, http_only in cur.fetchall():
            if not domain or not name:
                continue
            cookies.append({
                "name": str(name),
                "value": str(value or ""),
                "domain": str(domain),
                "path": str(path or "/"),
                "secure": bool(secure),
                "httpOnly": bool(http_only),
            })
        conn.close()
    except Exception:
        pass
    return cookies


def verify_stream_health(url):
    """Yakalanan akışın veya manifestin HTTP erişilebilirliğini test eder."""
    try:
        response = requests.get(
            url,
            timeout=5,
            headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/133.0.0.0 Safari/537.36"},
            allow_redirects=True,
        )
        if 200 <= response.status_code < 400:
            return True
    except Exception:
        pass
    return False


def get_target_platforms():
    """Hem resmi platform hedefleri hem de açık ayna URL'leri (D-Smart, Digiturk/TOD, TV+, Netflix, Gain, BluTV)"""
    return [
        {
            "name": "D-Smart Go",
            "brand": "D-Smart Go",
            "url": "https://www.dsmartgo.com.tr/",
            "mirrors": ["https://filmakinesi.biz/diziler", "https://www.hdfilmcehennemi.land/dizi/"],
            "category": "Platform Dizileri",
        },
        {
            "name": "Digiturk / beIN / TOD",
            "brand": "TOD / beIN",
            "url": "https://filmakinesi.biz/platform/tod",
            "mirrors": ["https://beinsports.com.tr/"],
            "category": "Platform & Spor",
        },
        {
            "name": "Turkcell TV+",
            "brand": "Turkcell TV+",
            "url": "https://filmakinesi.biz/platform/tv-plus",
            "mirrors": ["https://tvplus.com.tr/dizi-izle", "https://tvplus.com.tr/film-izle"],
            "category": "Platform Dizileri",
        },
        {
            "name": "Netflix",
            "brand": "Netflix",
            "url": "https://filmakinesi.biz/platform/netflix",
            "mirrors": ["https://www.hdfilmcehennemi.land/turkce-dublaj-diziler-izle-1/"],
            "category": "Yabancı Dizi",
        },
        {
            "name": "Gain",
            "brand": "Gain",
            "url": "https://filmakinesi.biz/platform/gain",
            "mirrors": ["https://www.gain.tv/"],
            "category": "Platform Dizileri",
        },
        {
            "name": "BluTV / Max",
            "brand": "BluTV",
            "url": "https://filmakinesi.biz/platform/blutv",
            "mirrors": ["https://filmakinesi.biz/platform/hbo-max", "https://www.blutv.com/"],
            "category": "Platform Dizileri",
        },
    ]


def crawl_platform(platform, vault_cookies=None):
    captured_streams = []
    if not HAS_PLAYWRIGHT:
        return captured_streams

    urls_to_visit = [platform["url"]] + list(platform.get("mirrors") or [])
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=["--no-sandbox", "--disable-setuid-sandbox", "--disable-blink-features=AutomationControlled"],
            )
            context = browser.new_context(
                user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
                viewport={"width": 1280, "height": 800},
                locale="tr-TR",
            )
            if vault_cookies:
                for ck in vault_cookies:
                    try:
                        context.add_cookies([ck])
                    except Exception:
                        pass

            page = context.new_page()

            def handle_response(response):
                u = response.url
                if any(ext in u.lower() for ext in [".m3u8", ".mpd", "/manifests/", "chunklist", ".mp4"]):
                    if u not in captured_streams and verify_stream_health(u):
                        captured_streams.append(u)

            page.on("response", handle_response)

            for target_url in urls_to_visit[:2]:
                try:
                    page.goto(target_url, wait_until="domcontentloaded", timeout=18000)
                    page.wait_for_timeout(2500)
                    page.mouse.wheel(0, 900)
                    page.wait_for_timeout(1500)
                except Exception:
                    continue

            browser.close()
    except Exception as e:
        print(f"[!] {platform['name']} tarama hatası: {e}", file=sys.stderr)

    return captured_streams


def run_once():
    cookies = load_vault_cookies()
    platforms = get_target_platforms()
    results = []
    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = {executor.submit(crawl_platform, plat, cookies): plat for plat in platforms}
        for fut, plat in futures.items():
            try:
                streams = fut.result(timeout=35)
            except Exception:
                streams = []
            results.append({
                "platform": plat["name"],
                "brand": plat["brand"],
                "url": plat["url"],
                "captured": len(streams),
                "streams": streams,
            })
    return results


def master_stream_engine():
    while True:
        print("\n================ COSS TM ENGINE: PLATFORM TARAMA DÖNGÜSÜ ================")
        summary = run_once()
        total = sum(r["captured"] for r in summary)
        print(f"[✓] Bu turda doğrulanan toplam platform akışı: {total}")
        time.sleep(random.randint(30, 60))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1].lower() == "once":
        out = run_once()
        print(json.dumps({"ok": True, "results": out}, ensure_ascii=False))
    else:
        master_stream_engine()
