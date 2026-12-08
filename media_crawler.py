#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
media_crawler.py — Core Stream Engine Yerli Dizi ve Film Kazıyıcı
Orijinal Kaynak: https://github.com/infometaelektronik-oss/Core-streamENG-NE/blob/main/media_crawler.py
"""

import sys
import re
import json
import urllib.request
import urllib.error

# Standart kütüphane veya harici paket desteği
try:
    from bs4 import BeautifulSoup
    HAS_BS4 = True
except ImportError:
    HAS_BS4 = False

try:
    from requests import get, exceptions
    HAS_REQUESTS = True
except ImportError:
    HAS_REQUESTS = False

try:
    from fake_useragent import UserAgent
    UA_CHROME = str(UserAgent().chrome)
except Exception:
    UA_CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"

def fetch_html(url, referer=None):
    """URL içeriğini çeker (DNS/403 hatalarına karşı yedekli ve tarayıcı başlıklarıyla)"""
    headers = {
        "User-Agent": UA_CHROME,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
        "Accept-Encoding": "identity",
        "Referer": referer or url,
        "Sec-Ch-Ua": '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
        "Sec-Ch-Ua-Mobile": "?0",
        "Sec-Ch-Ua-Platform": '"Windows"',
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "same-origin" if referer else "none",
        "Sec-Fetch-User": "?1",
        "Upgrade-Insecure-Requests": "1",
    }
    if HAS_REQUESTS:
        try:
            r = get(url, headers=headers, timeout=12)
            if r.status_code == 200:
                return r.text
            elif r.status_code == 403:
                # Retry with minimal headers
                r = get(url, headers={"User-Agent": UA_CHROME}, timeout=12)
                if r.status_code == 200:
                    return r.text
        except Exception as e:
            print(f"[Requests] Hata ({url}): {e}")
            return None
    else:
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=12) as response:
                return response.read().decode('utf-8', errors='ignore')
        except urllib.error.HTTPError as he:
            if he.code == 403:
                # 403 retry with stripped headers
                try:
                    req_simple = urllib.request.Request(url, headers={"User-Agent": UA_CHROME})
                    with urllib.request.urlopen(req_simple, timeout=12) as resp:
                        return resp.read().decode('utf-8', errors='ignore')
                except Exception:
                    pass
            print(f"[Urllib HTTP Hata] {he.code} ({url})")
            return None
        except Exception as e:
            print(f"[Urllib Hata] ({url}): {e}")
            return None

def is_short_or_trailer(title, link):
    """Kısa video, fragman, özet, kesit, tanıtım veya önizlemeleri kesinlikle eler.
    Kullanıcı sadece uzun metraj filmleri ve tam dizi bölümlerini istemektedir."""
    text = f"{title} {link}".lower()
    forbidden = [
        "fragman", "trailer", "teaser", "özet", "ozet", "kısa", "kisa",
        "kesit", "tanıtım", "tanitim", "önizleme", "onizleme", "preview",
        "short", "shorts", "klip", "promo", "manset", "manşet", "sahne",
        "kamera arkası", "tntkisa", "sample", "teaser", "video-preview"
    ]
    for word in forbidden:
        if word in text:
            return True
    if re.search(r'[_\-.](short|kisa|fragman|ozet|teaser|trailer|clip)[_\-.\d]', link, re.I):
        return True
    return False

def extract_items(html, platform_type):
    """HTML içeriğinden başlık ve linkleri ayrıştırır (Sadece Tam Metraj ve Tam Bölümler)"""
    results = []
    if not html:
        return results

    if HAS_BS4:
        soup = BeautifulSoup(html, 'html.parser')
        if platform_type == "filmcehennemi":
            items = soup.find_all('div', class_='film-box') or soup.find_all('article') or soup.find_all('div', class_=re.compile(r'poster|movie|film', re.I))
            for item in items:
                a_tag = item.find('a')
                if a_tag:
                    link = a_tag.get('href', '')
                    title = a_tag.get('title') or (item.find('h2') and item.find('h2').text) or (item.find('span') and item.find('span').text) or 'Film'
                    clean_t = title.strip()
                    if link and clean_t and not is_short_or_trailer(clean_t, link):
                        results.append({"type": "movie", "title": clean_t, "link": link})
        elif platform_type == "kanald":
            items = soup.find_all('div', class_='card-body') or soup.find_all('div', class_=re.compile(r'dizi|card|item', re.I))
            for item in items:
                a_tag = item.find('a')
                if a_tag:
                    href = a_tag.get('href', '')
                    link = href if href.startswith('http') else f"https://www.kanald.com.tr{href}"
                    title = a_tag.get_text().strip() or a_tag.get('title') or "Kanal D Dizi"
                    clean_t = title.strip()
                    if link and clean_t and len(clean_t) > 2 and not is_short_or_trailer(clean_t, link):
                        results.append({"type": "series", "title": clean_t, "link": link})
        else:
            for a in soup.find_all('a', href=True):
                href = a['href']
                if 'dizi' in href.lower() or 'film' in href.lower() or 'izle' in href.lower():
                    title = a.get('title') or a.get_text().strip()
                    clean_t = title.strip() if title else ""
                    if clean_t and len(clean_t) > 3 and not is_short_or_trailer(clean_t, href):
                        results.append({"type": "series" if "dizi" in href.lower() else "movie", "title": clean_t, "link": href})
    else:
        # Regex tabanlı ultra hızlı fallback
        pattern = re.compile(r'<a[^>]+href=["\']([^"\']+)["\'][^>]*>(.*?)</a>', re.IGNORECASE | re.DOTALL)
        for href, text in pattern.findall(html):
            clean_text = re.sub(r'<[^>]+>', '', text).strip()
            if ('dizi' in href.lower() or 'film' in href.lower() or 'izle' in href.lower()) and len(clean_text) > 3:
                full_link = href if href.startswith('http') else f"https://www.kanald.com.tr{href}" if platform_type == "kanald" else href
                if not is_short_or_trailer(clean_text, full_link):
                    results.append({"type": "series" if "dizi" in href.lower() else "movie", "title": clean_text, "link": full_link})

    return results

def get_data(url, to_update, platform_type):
    """Sayfayı çeker ve dosyaya/çıktıya yazar"""
    try:
        html = fetch_html(url)
        if not html:
            return []

        items = extract_items(html, platform_type)
        with open(to_update, 'ab') as f1:
            for it in items:
                input_string = f"[{platform_type.upper()}] Başlık: {it['title']}\nBağlantı: {it['link']}\nTür: {it['type']}\n\n".encode('utf-8')
                f1.write(input_string)
        return items
    except Exception as e:
        print(f"Hata oluştu: {e}")
        return []

def fetch_turkish_sources(page_count, output_file='yerli_arsiv.txt'):
    print(f"\nTürk Yerli Dizi ve Film Siteleri Taranıyor (Sayfa Sayısı: {page_count})...\n")

    with open(output_file, 'wb') as f0:
        pass

    targets = [
        {"url": "https://www.ddizi.tel/", "type": "ddizi"},
        {"url": "https://www.hdfilmcehennemi.net/page/", "type": "filmcehennemi"},
        {"url": "https://www.kanald.com.tr/diziler?page=", "type": "kanald"},
        {"url": "https://www.showtv.com.tr/diziler?page=", "type": "showtv"},
        {"url": "https://www.startv.com.tr/diziler?page=", "type": "startv"},
    ]

    total_scraped = 0
    scraped_items = []

    for target in targets:
        for i in range(1, page_count + 1):
            URL = f"{target['url']}{i}"
            print(f"Taranıyor [{target['type']}]: {URL}")
            items = get_data(URL, output_file, target['type'])
            scraped_items.extend(items)
            total_scraped += len(items)

    print(f"\nTarama Tamamlandı! Toplam {total_scraped} içerik '{output_file}' dosyasına işlendi.")
    return scraped_items

if __name__ == "__main__":
    mode = sys.argv[1].lower() if len(sys.argv) > 1 else "yerli"
    page_count = int(sys.argv[2]) if len(sys.argv) > 2 else 5

    if mode == "yerli":
        fetch_turkish_sources(page_count)
    elif mode == "json":
        items = fetch_turkish_sources(page_count)
        print(json.dumps({"ok": True, "count": len(items), "items": items}, ensure_ascii=False))
    else:
        print("Geçersiz argüman. Kullanım: python3 media_crawler.py yerli [sayfa_sayısı]")
