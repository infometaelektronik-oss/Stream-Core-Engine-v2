---
roleId: nvidia_nim_guardrails
title: NVIDIA NIM Güvenlik, Smoke-Check & Token Verimliliği Kuralları
source: NVIDIA/skills (nim-smoke-check, nemotron-policy-generator, tao-token-efficient-execution)
endpoint: https://integrate.api.nvidia.com/v1
rateLimit: 40 RPM (safe cap 38 RPM, min spacing 1500ms)
---

# NVIDIA NIM Operasyonel Kurallar (Core Stream Engine)

## 1. Anahtar ve Güvenlik (`nim-smoke-check`)
- API anahtarı (`NVIDIA_API_KEY` / `NVIDIA_NIM_API_KEY`) yalnızca sunucu tarafındaki `process.env` üzerinden okunur; hiçbir zaman komut satırına, loglara, istemci koduna veya yanıtlara yazılmaz.
- Sağlık testleri (smoke check) dağıtımı veya ortamı değiştirmez; yalnızca salt okunur `/v1/models` ve tek bir hafif JSON sohbet isteği gönderir.
- Desteklenmeyen bir özellik (`response_format` vb.) model tarafından kabul edilmezse `not_applicable` / geri dönüş olarak işlenir; tüm model ailesine genellenmez.

## 2. Token ve Kota Verimliliği (`tao-token-efficient-execution`)
- Tekrarlayan görevlerde (kuyruk triyajı, başlık temizleme, bekleyen akış onayı) uzun sohbet geçmişi yerine kısa, tek aşamalı görev kartı (stage card) promptları kullanılır.
- `<think>...</think>` blokları JSON ayrıştırmasından önce temizlenir.
- 40 istek/dakika ücretsiz limit korunur: kayan pencere en fazla 38 istek/dk, ardışık çağrılar arası en az 1,5 saniye aralık.
- HTTP 429, 401 veya 403 durumunda soğutma (cooldown) devreye girer ve arka plan kuyrukları durmaması için yerel kural motoruyla devam eder.

## 3. Türkçe IPTV/VOD İçerik Politikası (`nemotron-policy-generator`)
- **Engellenenler:** `archive.org`, kırık/süresi dolmuş embed tuzakları, fragman/teaser/klip linkleri, haber bültenlerinin dizi/film kategorisine karışması.
- **Dönem Ayrımı:** 1950–1989 yerli filmler → `Yeşilçam`, 1990–2026 yerli filmler → `Güncel Türk Sineması`.
- **Dizi Bütünlüğü:** Diziler 1. bölümden son bölüme kadar tek pencerede gruplanır; kanıtlanamayan başlık veya poster uydurulmaz.

## 4. Nomos Sıfır-Silme Kalkanı (`NVIDIA/Nomos`)
- Otonom ajanlar, arka plan işçileri, konsorsiyum denetimi ve kalite yükseltme rutinleri **hiçbir `autonomous_streams` kaydını silemez**.
- Engelli, ölü, yinelenen veya fragman şüphesi taşıyan kayıtlar yalnızca `status = 'quarantined'` veya `status = 'inactive'` (`is_active = 0`) olarak işaretlenir ve gerekçesiyle korunur.
- Derin keşif görevi en güçlü canlı model olan **`nvidia/nemotron-3-ultra-550b-a55b`** (yedek: `moonshotai/kimi-k3.1-pro`, `qwen/qwen4-35b-a3b`) tarafından yürütülür.

## 5. Çalışan Link & 1080p/FHD Öncelikli Koruma Talimatı (ZORUNLU)
- **Çalışan, oynatılabilir hiçbir link — özellikle 1080p / FHD / 4K filmler ve diziler — tek seferlik veya geçici hatayla karantinaya/pasife atılamaz.**
- Aktif akışlarda minimum ardışık hata eşiği: **1080p/FHD/4K VOD ve imzalı token yenilenebilir kaynaklarda (`fastplay.mom`, `hdfilmcehennemi`, `?verify=`) en az 4 hata (pasif için 6)**, diğer aktif akışlarda en az **2–3 ardışık hata**.
- `fastplay.mom` / `hdfilmcehennemi` gibi kısa ömürlü `?verify=` token'ı kullanan filmlerde `HTTP 404` görüldüğünde doğrudan karantinaya atmak yerine önce kaynak sayfadan token yenilemesi denenir.
