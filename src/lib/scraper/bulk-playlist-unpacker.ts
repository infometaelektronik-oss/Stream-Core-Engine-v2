import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import { getRawDb, withTransaction } from "../db";

interface ExtInfItem {
  title: string;
  url: string;
  groupTitle?: string;
  logo?: string;
  tvgId?: string;
}

/**
 * Parses raw M3U/M3U8 text into discrete channel entries
 */
export function parseM3uText(content: string): ExtInfItem[] {
  const items: ExtInfItem[] = [];
  const lines = content.split(/\r?\n/);
  let currentItem: Partial<ExtInfItem> | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith("#EXTINF:")) {
      currentItem = {};

      // Extract group-title
      const groupMatch = line.match(/group-title="([^"]+)"/i);
      if (groupMatch) currentItem.groupTitle = groupMatch[1].trim();

      // Extract tvg-logo
      const logoMatch = line.match(/tvg-logo="([^"]+)"/i);
      if (logoMatch) currentItem.logo = logoMatch[1].trim();

      // Extract tvg-id
      const idMatch = line.match(/tvg-id="([^"]+)"/i);
      if (idMatch) currentItem.tvgId = idMatch[1].trim();

      // Extract display title (everything after last comma)
      const commaIdx = line.lastIndexOf(",");
      if (commaIdx !== -1) {
        currentItem.title = line.substring(commaIdx + 1).trim();
      } else {
        const nameMatch = line.match(/tvg-name="([^"]+)"/i);
        currentItem.title = nameMatch ? nameMatch[1].trim() : "Bilinmeyen Kanal";
      }
    } else if (line.startsWith("http://") || line.startsWith("https://")) {
      if (currentItem && currentItem.title) {
        // Exclude nested bulk playlists
        if (!line.includes(".m3u?") && !line.endsWith(".m3u") && !line.includes("github.com/")) {
          items.push({
            title: cleanChannelName(currentItem.title),
            url: line,
            groupTitle: currentItem.groupTitle,
            logo: currentItem.logo,
            tvgId: currentItem.tvgId,
          });
        }
      }
      currentItem = null;
    }
  }

  return items;
}

/**
 * Standardizes Turkish channel names and strips spam symbols
 */
export function cleanChannelName(raw: string): string {
  let name = raw
    .replace(/[ⒼⒽⓈⓇⓅ]/g, "")
    .replace(/\[.*?\]/g, "")
    .replace(/\(.*?\)/g, (match) => {
      if (match.toLowerCase().includes("hd") || match.toLowerCase().includes("fhd")) return "";
      return match;
    })
    .replace(/fhd/gi, "HD")
    .replace(/\s+/g, " ")
    .trim();

  // Normalize common variations
  const lower = name.toLowerCase();
  if (lower.startsWith("trt 1") || lower === "trt1") return "TRT 1 HD";
  if (lower.startsWith("trt 2") || lower === "trt2") return "TRT 2 HD";
  if (lower.startsWith("trt haber") || lower === "trthaber") return "TRT Haber HD";
  if (lower.startsWith("trt spor 2") || lower === "trtspor2") return "TRT Spor Yıldız HD";
  if (lower.startsWith("trt spor") || lower === "trtspor") return "TRT Spor HD";
  if (lower.startsWith("trt belgesel")) return "TRT Belgesel HD";
  if (lower.startsWith("trt çocuk") || lower.startsWith("trt cocuk")) return "TRT Çocuk HD";
  if (lower.startsWith("trt müzik") || lower.startsWith("trt muzik")) return "TRT Müzik HD";
  if (lower.startsWith("trt world")) return "TRT World HD";
  if (lower.startsWith("atv") && !lower.includes("avrupa")) return "ATV HD";
  if (lower.startsWith("kanal d") || lower === "kanald") return "Kanal D HD";
  if (lower.startsWith("star tv") || lower === "star") return "Star TV HD";
  if (lower.startsWith("show tv") || lower === "show") return "Show TV HD";
  if (lower.startsWith("tv8.5") || lower.startsWith("tv 8.5")) return "TV8.5 HD";
  if (lower.startsWith("tv8") || lower === "tv 8") return "TV8 HD";
  if (lower.startsWith("now tv") || lower === "now" || lower === "fox") return "NOW TV HD";
  if (lower.startsWith("habertürk") || lower.startsWith("haberturk")) return "Habertürk TV HD";
  if (lower.startsWith("ntv")) return "NTV HD";
  if (lower.startsWith("cnn türk") || lower.startsWith("cnn turk")) return "CNN TÜRK HD";
  if (lower.startsWith("halk tv")) return "Halk TV HD";
  if (lower.startsWith("sözcü") || lower.startsWith("sozcu")) return "Sözcü TV HD";
  if (lower.startsWith("tele1") || lower.startsWith("tele 1")) return "Tele1 HD";
  if (lower.startsWith("haber global")) return "Haber Global HD";
  if (lower.startsWith("tv100")) return "tv100 HD";
  if (lower.startsWith("24 tv") || lower === "tv 24" || lower === "kanal 24") return "24 TV HD";
  if (lower.startsWith("a haber")) return "A Haber HD";
  if (lower.startsWith("a spor")) return "A Spor HD";
  if (lower.startsWith("teve2") || lower === "teve 2") return "teve2 HD";
  if (lower.startsWith("kanal 7")) return "Kanal 7 HD";
  if (lower.startsWith("beyaz tv")) return "Beyaz TV HD";
  if (lower.startsWith("dmax")) return "DMAX HD";
  if (lower.startsWith("tlc")) return "TLC HD";
  if (lower.startsWith("beın sports haber") || lower.startsWith("bein sports haber")) return "beIN SPORTS Haber HD";
  if (lower.startsWith("tivibu spor")) return "Tivibu Spor HD";
  if (lower.startsWith("sports tv")) return "Sports TV HD";
  if (lower.startsWith("fb tv")) return "FB TV HD";
  if (lower.startsWith("bjk tv")) return "BJK TV HD";
  if (lower.startsWith("minika go") || lower.startsWith("minikago")) return "Minika GO HD";
  if (lower.startsWith("minika çocuk") || lower.startsWith("minikacocuk")) return "Minika Çocuk HD";
  if (lower.startsWith("cartoon network")) return "Cartoon Network HD";

  if (!name.toUpperCase().includes("HD") && !name.toUpperCase().includes("FHD") && !name.toUpperCase().includes("4K")) {
    name = `${name} HD`;
  }

  return name;
}

/**
 * Assigns proper Turkish IPTV categories based on channel title or group
 */
export function categorizeChannel(title: string, group?: string): string {
  const t = title.toLowerCase();
  const g = (group || "").toLowerCase();

  if (g.includes("haber") || t.includes("haber") || t.includes("news") || t.includes("ntv") || t.includes("cnn") || t.includes("24 tv") || t.includes("tv100") || t.includes("tele1") || t.includes("halk tv") || t.includes("sözcü") || t.includes("sozcu")) {
    return "Haber";
  }
  if (g.includes("spor") || t.includes("spor") || t.includes("sport") || t.includes("tivibu") || t.includes("bein") || t.includes("europort")) {
    return "Spor";
  }
  if (g.includes("sinema") || g.includes("film") || g.includes("movie") || t.includes("sinema") || t.includes("film") || t.includes("movie") || t.includes("cinema") || t.includes("filmbox") || t.includes("hbo")) {
    return "Sinema Kanalları";
  }
  if (g.includes("çocuk") || g.includes("cocuk") || g.includes("kids") || g.includes("animation") || t.includes("çocuk") || t.includes("cocuk") || t.includes("minika") || t.includes("cartoon") || t.includes("disney") || t.includes("nickelodeon")) {
    return "Çocuk";
  }
  if (g.includes("belgesel") || g.includes("doc") || t.includes("belgesel") || t.includes("nat geo") || t.includes("discovery") || t.includes("history") || t.includes("dmax") || t.includes("tlc")) {
    return "Belgesel";
  }
  if (g.includes("müzik") || g.includes("muzik") || g.includes("music") || t.includes("müzik") || t.includes("muzik") || t.includes("kral") || t.includes("powerturk") || t.includes("number1")) {
    return "Müzik";
  }
  if (g.includes("yerel") || t.includes("aksu") || t.includes("bursa") || t.includes("ege") || t.includes("karadeniz") || t.includes("konya")) {
    return "Yerel";
  }
  if (g.includes("dini") || t.includes("diyanet") || t.includes("vav") || t.includes("semerkand") || t.includes("hilal")) {
    return "Dini";
  }

  return "Ulusal";
}

/**
 * Direct channel resolver for streams that already have a direct stream URL
 * but had cryptic, GitHub, or 'Bilinmeyen' titles
 */
export function resolveDirectChannelFromUrl(url: string, currentTitle: string): { title: string; category: string } | null {
  const u = url.toLowerCase();

  // Known media CDN patterns
  if (u.includes("trt1") || u.includes("trt_1")) return { title: "TRT 1 HD", category: "Ulusal" };
  if (u.includes("trt2") || u.includes("trt_2")) return { title: "TRT 2 HD", category: "Kültür & Sanat" };
  if (u.includes("trthaber")) return { title: "TRT Haber HD", category: "Haber" };
  if (u.includes("trtspor2") || u.includes("trt_spor_2")) return { title: "TRT Spor Yıldız HD", category: "Spor" };
  if (u.includes("trtspor") || u.includes("trt_spor")) return { title: "TRT Spor HD", category: "Spor" };
  if (u.includes("trtbelgesel")) return { title: "TRT Belgesel HD", category: "Belgesel" };
  if (u.includes("trtcocuk")) return { title: "TRT Çocuk HD", category: "Çocuk" };
  if (u.includes("trtmuzik")) return { title: "TRT Müzik HD", category: "Müzik" };
  if (u.includes("trtworld")) return { title: "TRT World HD", category: "Haber" };

  if (u.includes("kanald") || u.includes("kanal_d")) return { title: "Kanal D HD", category: "Ulusal" };
  if (u.includes("eurod")) return { title: "Euro D HD", category: "Ulusal" };
  if (u.includes("teve2")) return { title: "teve2 HD", category: "Ulusal" };
  if (u.includes("atv") && !u.includes("a2") && !u.includes("aspor")) return { title: "ATV HD", category: "Ulusal" };
  if (u.includes("a2tv") || u.includes("a2_tv")) return { title: "A2 HD", category: "Dizi" };
  if (u.includes("aspor")) return { title: "A Spor HD", category: "Spor" };
  if (u.includes("ahaber")) return { title: "A Haber HD", category: "Haber" };
  if (u.includes("startv") || u.includes("star_tv")) return { title: "Star TV HD", category: "Ulusal" };
  if (u.includes("showtv") || u.includes("show_tv")) return { title: "Show TV HD", category: "Ulusal" };
  if (u.includes("tv8_5") || u.includes("tv8-5") || u.includes("tv8bucuk")) return { title: "TV8.5 HD", category: "Spor & Eğlence" };
  if (u.includes("tv8") || u.includes("tv_8")) return { title: "TV8 HD", category: "Ulusal" };
  if (u.includes("nowtv") || u.includes("now_tv") || u.includes("/now.m3u8")) return { title: "NOW TV HD", category: "Ulusal" };
  if (u.includes("kanal7") || u.includes("kanal_7")) return { title: "Kanal 7 HD", category: "Ulusal" };
  if (u.includes("beyaztv")) return { title: "Beyaz TV HD", category: "Ulusal" };
  if (u.includes("tv24") || u.includes("/tv24/")) return { title: "24 TV HD", category: "Haber" };
  if (u.includes("tv100") || u.includes("/tv100/")) return { title: "tv100 HD", category: "Haber" };
  if (u.includes("ntv") || u.includes("/ntv/")) return { title: "NTV HD", category: "Haber" };
  if (u.includes("haberturk")) return { title: "Habertürk TV HD", category: "Haber" };
  if (u.includes("cnnturk")) return { title: "CNN TÜRK HD", category: "Haber" };
  if (u.includes("haberglobal")) return { title: "Haber Global HD", category: "Haber" };
  if (u.includes("sozcutv") || u.includes("szctv")) return { title: "Sözcü TV HD", category: "Haber" };
  if (u.includes("halktv")) return { title: "Halk TV HD", category: "Haber" };
  if (u.includes("tele1")) return { title: "Tele1 HD", category: "Haber" };
  if (u.includes("minikago")) return { title: "Minika GO HD", category: "Çocuk" };
  if (u.includes("minikacocuk")) return { title: "Minika Çocuk HD", category: "Çocuk" };
  if (u.includes("aksutv")) return { title: "Aksu TV HD", category: "Yerel" };
  if (u.includes("finansturk")) return { title: "Finans Türk HD", category: "Haber" };
  if (u.includes("slowkaradeniz")) return { title: "Slow Karadeniz TV HD", category: "Müzik" };
  if (u.includes("tivibuspor") || u.includes("tivibu_spor")) return { title: "Tivibu Spor HD", category: "Spor" };
  if (u.includes("beinsportshaber") || u.includes("bein_sports_haber")) return { title: "beIN SPORTS Haber HD", category: "Spor" };
  if (u.includes("dmax")) return { title: "DMAX HD", category: "Belgesel" };
  if (u.includes("tlc")) return { title: "TLC HD", category: "Belgesel" };

  return null;
}
