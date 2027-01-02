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
const FOREIGN_URL_BRAND_GUARD_RE =
  /(?:\.(?:in|pe|cl|ro|mk|es|ru|lk|pk|bd|id|gh|nl|hu|pl|gr|de|fr|it|br|mx|co|ec|cr|do|gt|ve|py|bo|nz|ar|au|ca|us|uk|cz|sk|at|ch|pt|bg|ua|vn|jp|kr|cn|tw|hk|th|my|ph|sg|za|ng|ke|eg|ma|tn|dz)(?:[/:?#]|$)|test_atv_(?:hungary|spirit|sk|cz|pl|hu)|hungary|postatv|mariatvcdn|amelbatv|streamhispanatv|sonarbanglatv|tangotv|ottlive|voxtvhd|al-zahratv|shockmedia|emisoras\.tv|tanitweb|lequipe|bucovinatv|alcarria|estrellatv|amritatv|darshanatv|harekrsnatv|kappatv|diyatv|dumatv|holatv|intermediatv|jalwatv|jayatv|karibenatv|margamarga|markatv|mastvgt|megatv|chadatv|atvijf|ghanatv|manatv|bild-und-ton|30a-tv|mjunoon|itworkscdn|tustreaming|egostreaming|innovatestream|nasatv\.com\.mk)/i;

export function resolveDirectChannelFromUrl(url: string, currentTitle: string): { title: string; category: string } | null {
  const u = url.toLowerCase();
  const isForeignUrl = FOREIGN_URL_BRAND_GUARD_RE.test(u);
  const hasBrandToken = (pattern: RegExp) => !isForeignUrl && pattern.test(u);

  // Known media CDN patterns (strict token boundaries prevent "...aTV" -> ATV HD hijacking)
  if (hasBrandToken(/(?:^|[/._-])trt[_-]?1(?:$|[/._-])/)) return { title: "TRT 1 HD", category: "Ulusal" };
  if (hasBrandToken(/(?:^|[/._-])trt[_-]?2(?:$|[/._-])/)) return { title: "TRT 2 HD", category: "Kültür & Sanat" };
  if (hasBrandToken(/trt[_-]?haber/)) return { title: "TRT Haber HD", category: "Haber" };
  if (hasBrandToken(/trt[_-]?spor[_-]?2/)) return { title: "TRT Spor Yıldız HD", category: "Spor" };
  if (hasBrandToken(/trt[_-]?spor/)) return { title: "TRT Spor HD", category: "Spor" };
  if (hasBrandToken(/trt[_-]?belgesel/)) return { title: "TRT Belgesel HD", category: "Belgesel" };
  if (hasBrandToken(/trt[_-]?cocuk/)) return { title: "TRT Çocuk HD", category: "Çocuk" };
  if (hasBrandToken(/trt[_-]?muzik/)) return { title: "TRT Müzik HD", category: "Müzik" };
  if (hasBrandToken(/trt[_-]?world/)) return { title: "TRT World HD", category: "Haber" };
  if (hasBrandToken(/(?:^|[/._-])kanal[_-]?d(?:$|[/._-])/)) return { title: "Kanal D HD", category: "Ulusal" };
  if (hasBrandToken(/(?:^|[/._-])euro[_-]?d(?:$|[/._-])/)) return { title: "Euro D HD", category: "Ulusal" };
  if (hasBrandToken(/(?:^|[/._-])teve[_-]?2(?:$|[/._-])/)) return { title: "teve2 HD", category: "Ulusal" };
  if (hasBrandToken(/(?:^|[/._-])atv(?:$|[/._-])/) && !u.includes("a2") && !u.includes("aspor") && !u.includes("ahaber") && !u.includes("apara")) {
    return { title: "ATV HD", category: "Ulusal" };
  }
  if (hasBrandToken(/(?:^|[/._-])a2[_-]?tv(?:$|[/._-])/)) return { title: "A2 HD", category: "Dizi" };
  if (hasBrandToken(/(?:^|[/._-])a[_-]?spor(?:$|[/._-])/)) return { title: "A Spor HD", category: "Spor" };
  if (hasBrandToken(/(?:^|[/._-])a[_-]?haber(?:$|[/._-])/)) return { title: "A Haber HD", category: "Haber" };
  if (hasBrandToken(/(?:^|[/._-])star[_-]?tv(?:$|[/._-])/)) return { title: "Star TV HD", category: "Ulusal" };
  if (hasBrandToken(/(?:^|[/._-])show[_-]?tv(?:$|[/._-])/)) return { title: "Show TV HD", category: "Ulusal" };
  if (hasBrandToken(/tv8[._-]?5|tv8bucuk/)) return { title: "TV8.5 HD", category: "Spor & Eğlence" };
  if (hasBrandToken(/(?:^|[/._-])tv[_-]?8(?:$|[/._-])/)) return { title: "TV8 HD", category: "Ulusal" };
  if (hasBrandToken(/(?:^|[/._-])now[_-]?tv(?:$|[/._-])|\/now\.m3u8/)) return { title: "NOW TV HD", category: "Ulusal" };
  if (hasBrandToken(/(?:^|[/._-])kanal[_-]?7(?:$|[/._-])/)) return { title: "Kanal 7 HD", category: "Ulusal" };
  if (hasBrandToken(/(?:^|[/._-])beyaz[_-]?tv(?:$|[/._-])/)) return { title: "Beyaz TV HD", category: "Ulusal" };
  if (hasBrandToken(/(?:^|[/._-])tv[_-]?24(?:$|[/._-])/)) return { title: "24 TV HD", category: "Haber" };
  if (hasBrandToken(/(?:^|[/._-])tv[_-]?100(?:$|[/._-])/)) return { title: "tv100 HD", category: "Haber" };
  if (hasBrandToken(/(?:^|[/._-])ntv(?:$|[/._-])/)) return { title: "NTV HD", category: "Haber" };
  if (hasBrandToken(/haberturk/)) return { title: "Habertürk TV HD", category: "Haber" };
  if (hasBrandToken(/cnnturk|cnn_turk/)) return { title: "CNN TÜRK HD", category: "Haber" };
  if (hasBrandToken(/haberglobal/)) return { title: "Haber Global HD", category: "Haber" };
  if (hasBrandToken(/sozcutv|szctv/)) return { title: "Sözcü TV HD", category: "Haber" };
  if (hasBrandToken(/halktv|halk_tv/)) return { title: "Halk TV HD", category: "Haber" };
  if (hasBrandToken(/(?:^|[/._-])tele[_-]?1(?:$|[/._-])/)) return { title: "Tele1 HD", category: "Haber" };
  if (hasBrandToken(/minikago/)) return { title: "Minika GO HD", category: "Çocuk" };
  if (hasBrandToken(/minikacocuk/)) return { title: "Minika Çocuk HD", category: "Çocuk" };
  if (hasBrandToken(/aksutv/)) return { title: "Aksu TV HD", category: "Yerel" };
  if (hasBrandToken(/finansturk/)) return { title: "Finans Türk HD", category: "Haber" };
  if (hasBrandToken(/slowkaradeniz/)) return { title: "Slow Karadeniz TV HD", category: "Müzik" };
  if (hasBrandToken(/tivibuspor|tivibu_spor/)) return { title: "Tivibu Spor HD", category: "Spor" };
  if (hasBrandToken(/beinsportshaber|bein_sports_haber/)) return { title: "beIN SPORTS Haber HD", category: "Spor" };
  if (hasBrandToken(/(?:^|[/._-])dmax(?:$|[/._-])/)) return { title: "DMAX HD", category: "Belgesel" };
  if (hasBrandToken(/(?:^|[/._-])tlc(?:$|[/._-])/)) return { title: "TLC HD", category: "Belgesel" };
  return null;
}
