#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
media_crawler.py — Core Stream Engine Bağımsız Yerli / Yeşilçam / Platform Medya Kazıyıcısı
"""

import os
import re
import sys
import json
import urllib.request
import urllib.error
from urllib.parse import urljoin, urlparse

try:
    from bs4 import BeautifulSoup
    HAS_BS4 = True
except ImportError:
    HAS_BS4 = False

try:
    from requests import get as req_get
    HAS_REQUESTS = True
except ImportError:
    HAS_REQUESTS = False

try:
    from fake_useragent import UserAgent
    UA_CHROME = str(UserAgent().chrome)
except Exception:
    UA_CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36"


def fetch_html(url, referer=None, quiet=False):
    """URL içeriğini tarayıcı başlıklarıyla çeker"""
    headers = {
        "User-Agent": UA_CHROME,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
        "Accept-Encoding": "identity",
        "Referer": referer or url,
        "Upgrade-Insecure-Requests": "1",
    }
    if HAS_REQUESTS:
        try:
            r = req_get(url, headers=headers, timeout=9)
            if r.status_code == 200:
                return r.text
            if r.status_code == 403:
                r = req_get(url, headers={"User-Agent": UA_CHROME}, timeout=9)
                if r.status_code == 200:
                    return r.text
        except Exception as e:
            if not quiet:
                print(f"[Requests] Hata ({url}): {e}", file=sys.stderr)
            return None
    else:
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=9) as response:
                return response.read().decode("utf-8", errors="ignore")
        except Exception as e:
            if not quiet:
                print(f"[Urllib Hata] ({url}): {e}", file=sys.stderr)
            return None
    return None


def is_short_or_trailer(title, link):
    """Fragman, kısa video, navigasyon ve login linklerini eler."""
    text = f"{title} {link}".lower()
    forbidden = [
        "fragman", "trailer", "teaser", "özet", "ozet", "kısa", "kisa",
        "kesit", "tanıtım", "tanitim", "önizleme", "onizleme", "preview",
        "short", "shorts", "klip", "promo", "manset", "manşet", "sahne",
        "kamera arkası", "tntkisa", "sample", "video-preview",
        "giris", "uye-ol", "kayit-ol", "login", "register", "hesabim",
        "iletisim", "dmca", "kvkk", "gizlilik", "hakkimizda", "wp-json",
        "wp-content", "feed", "comments", "izleyici-temsilcisi", "arama",
    ]
    for word in forbidden:
        if word in text:
            return True
    if re.search(r"[_\-.](short|kisa|fragman|ozet|teaser|trailer|clip)[_\-.\d]", link, re.I):
        return True
    if re.search(r"\.(css|js|png|jpe?g|webp|gif|svg|ico|woff2?|xml|json)(\?|$)", link, re.I):
        return True
    return False


def is_valid_media_path(link, base_url):
    try:
        u = urlparse(link)
        b = urlparse(base_url)
        path = u.path.rstrip("/")
        if not path or path == b.path.rstrip("/"):
            return False
        if re.match(
            r"^/?(tr|diziler|dizi|film|filmler|yesilcam-filmleri|yerli-turk-filmleri|yerli-turk-dizileri|turkce-dublaj-[a-z0-9-]+|turkce-altyazili-[a-z0-9-]+|yerli-film-izle-\d+|yerli-dizi-izle-\d+|son-bolum-hd-izle-\d+|film-izle-\d+)$",
            path,
            re.I,
        ):
            return False
        if re.search(r"/(tur|kategori|category|etiket|tag|yonetmen|oyuncu|ulke|yil|sayfa|page|locale)/", path + "/", re.I):
            return False
        return bool(
            re.search(r"/(film|dizi|bolum|tum_bolumler|izle|tanitim)/", path, re.I)
            or re.search(r"-(izle|bolum|detay)(?:-\d+)?/?$", path, re.I)
            or re.search(r"/[a-z0-9-]{5,}-izle/?$", path, re.I)
        )
    except Exception:
        return False


def detect_audio_lang(title, link):
    hay = f"{title} {link}".lower()
    if "dublaj" in hay:
        return "dublaj"
    if "altyaz" in hay:
        return "altyazili"
    if any(k in hay for k in ["yerli", "yesilcam", "yeşilçam", "yesilcamtv", "kanald", "showtv", "atv", "trt1", "ddizi", "nowtv", "tv8"]):
        return "yerli"
    return "orijinal"


def extract_items(html, base_url, target_meta):
    """HTML içeriğinden doğrulanabilir film, dizi ve haber öğelerini ayrıştırır."""
    results = []
    seen = set()
    if not html:
        return results

    anchors = []
    if HAS_BS4:
        soup = BeautifulSoup(html, "html.parser")
        for a in soup.find_all("a", href=True):
            href = a.get("href", "").strip()
            title = (a.get("title") or a.get_text(" ", strip=True) or "").strip()
            anchors.append((href, title))
    else:
        pattern = re.compile(r'<a[^>]+href=["\']([^"\']+)["\'][^>]*>(.*?)</a>', re.IGNORECASE | re.DOTALL)
        for href, text in pattern.findall(html):
            clean_text = re.sub(r"<[^>]+>", " ", text)
            clean_text = re.sub(r"\s+", " ", clean_text).strip()
            anchors.append((href.strip(), clean_text))

    base_host = urlparse(base_url).netloc.replace("www.", "")
    for href, raw_title in anchors:
        if not href or href.startswith("#") or href.startswith("javascript:") or href.startswith("mailto:"):
            continue
        full_link = urljoin(base_url, href)
        parsed = urlparse(full_link)
        if parsed.netloc.replace("www.", "") != base_host:
            continue
        if not is_valid_media_path(full_link, base_url):
            continue
        title = re.sub(r"\s+", " ", raw_title).strip()
        if len(title) < 3:
            slug = parsed.path.strip("/").split("/")[-1]
            title = slug.replace("-", " ").title()
        if not title or is_short_or_trailer(title, full_link):
            continue
        if full_link in seen:
            continue
        seen.add(full_link)

        media_type = target_meta["type"]
        if any(k in f"{title} {full_link}".lower() for k in ["ana haber", "hafta sonu", "kahvalti haber", "gun ortasi"]):
            media_type = "news"

        results.append({
            "type": media_type,
            "category": target_meta["category"],
            "platform": target_meta["platform"],
            "audio_lang": detect_audio_lang(title, full_link),
            "title": title[:140],
            "link": full_link,
        })

    return results


def fetch_turkish_sources(page_count=2, output_file="yerli_arsiv.txt", quiet=False):
    if not quiet:
        print(f"\nBağımsız media_crawler.py çalışıyor (Sayfa Limiti: {page_count})...\n", file=sys.stderr)

    targets = [
        {"url": "https://yesilcamtv.com.tr/", "paged": "https://yesilcamtv.com.tr/page/{p}/", "type": "movie", "category": "Yeşilçam", "platform": "Yeşilçam TV"},
        {"url": "https://fullhdfilmizlesene.us/yesilcam-filmleri", "paged": "https://fullhdfilmizlesene.us/yesilcam-filmleri/page/{p}", "type": "movie", "category": "Yeşilçam", "platform": "FullHD Yeşilçam"},
        {"url": "https://www.hdfilmcehennemi.land/yerli-film-izle-3/", "paged": "https://www.hdfilmcehennemi.land/yerli-film-izle-3/page/{p}/", "type": "movie", "category": "Türk Sineması", "platform": "HD Film Cehennemi Yerli"},
        {"url": "https://filmakinesi.biz/yerli-turk-filmleri", "paged": "https://filmakinesi.biz/yerli-turk-filmleri?page={p}", "type": "movie", "category": "Türk Sineması", "platform": "FilmMakinesi Yerli"},
        {"url": "https://filmakinesi.biz/platform/netflix", "paged": None, "type": "series", "category": "Yabancı Dizi", "platform": "Netflix (Açık Ayna)"},
        {"url": "https://filmakinesi.biz/platform/tod", "paged": None, "type": "series", "category": "Platform Dizileri", "platform": "TOD / beIN (Açık Ayna)"},
        {"url": "https://www.ddizi.tel/", "paged": "https://www.ddizi.tel/yeni-eklenenler10", "type": "series", "category": "Yerli Dizi", "platform": "DDizi"},
        {"url": "https://www.kanald.com.tr/diziler?page={p}", "paged": "https://www.kanald.com.tr/diziler?page={p}", "type": "series", "category": "Yerli Dizi", "platform": "Kanal D"},
        {"url": "https://www.showtv.com.tr/diziler?page={p}", "paged": "https://www.showtv.com.tr/diziler?page={p}", "type": "series", "category": "Yerli Dizi", "platform": "Show TV"},
        {"url": "https://www.trt1.com.tr/diziler", "paged": None, "type": "series", "category": "Yerli Dizi", "platform": "TRT 1"},
        {"url": "https://www.atv.com.tr/diziler", "paged": None, "type": "series", "category": "Yerli Dizi", "platform": "ATV"},
    ]

    scraped_items = []
    seen_links = set()

    for target in targets:
        max_p = page_count if target.get("paged") else 1
        for p in range(1, max_p + 1):
            url = target["url"] if p == 1 and "{p}" not in target["url"] else (target["paged"] or target["url"]).format(p=p)
            if not quiet:
                print(f"Taranıyor [{target['platform']}]: {url}", file=sys.stderr)
            html = fetch_html(url, quiet=quiet)
            if not html:
                break
            items = extract_items(html, url, target)
            for it in items:
                if it["link"] not in seen_links:
                    seen_links.add(it["link"])
                    scraped_items.append(it)

    tmp_file = f"{output_file}.tmp"
    with open(tmp_file, "wb") as f0:
        for it in scraped_items:
            line = (
                f"[{it['platform']}] ({it['category']} / {it['audio_lang']}) "
                f"Başlık: {it['title']}\nBağlantı: {it['link']}\nTür: {it['type']}\n\n"
            ).encode("utf-8")
            f0.write(line)
    os.replace(tmp_file, output_file)

    if not quiet:
        print(f"\nTarama Tamamlandı! Toplam {len(scraped_items)} içerik '{output_file}' dosyasına yazıldı.", file=sys.stderr)
    return scraped_items


if __name__ == "__main__":
    mode = sys.argv[1].lower() if len(sys.argv) > 1 else "yerli"
    page_count = int(sys.argv[2]) if len(sys.argv) > 2 else 2

    if mode == "yerli":
        items = fetch_turkish_sources(page_count, quiet=False)
        print(f"Tamamlandı: {len(items)} içerik 'yerli_arsiv.txt' dosyasına kaydedildi.")
    elif mode == "json":
        items = fetch_turkish_sources(page_count, quiet=True)
        print(json.dumps({"ok": True, "count": len(items), "items": items}, ensure_ascii=False))
    else:
        print("Kullanım: python3 media_crawler.py [yerli|json] [sayfa_sayısı]")
