// XMLTV EPG ingestion + channel matching.
import zlib from "node:zlib";
import { dbAdmin as supabaseAdmin } from "@/lib/db";
import { smartFetch } from "./fetch.server";

export function normKey(name: string) {
  return name
    .toLowerCase()
    .replace(/&[a-z]+;/g, " ")
    .replace(/\b(hd|fhd|uhd|4k|sd|tv|canli|canlı|izle)\b/g, " ")
    .replace(/[^a-z0-9ğüşıöç]+/g, "")
    .trim();
}

function xmltvTime(v: string): string | null {
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*([+-]\d{4})?/);
  if (!m) return null;
  const tz = m[7] ? `${m[7].slice(0, 3)}:${m[7].slice(3)}` : "+00:00";
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${tz}`;
}

async function fetchXmltvText(url: string): Promise<string | null> {
  if (/\.gz(\?|$)/i.test(url)) {
    try {
      const resp = await fetch(url, {
        signal: AbortSignal.timeout(25000),
        headers: { "User-Agent": "Mozilla/5.0 (compatible; CoreStreamEngine/1.0)" },
      });
      if (!resp.ok) return null;
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
        return zlib.gunzipSync(buf).toString("utf-8");
      }
      return buf.toString("utf-8");
    } catch {
      return null;
    }
  }
  const res = await smartFetch(url, { timeoutMs: 20000, kind: "api", attempts: 2, useProxy: false });
  return res.text || null;
}

export async function syncEpg(limitPerSource = 4000) {
  const { data: sources } = await supabaseAdmin.from("epg_sources").select("id,url").eq("active", true);
  let total = 0;
  for (const s of sources ?? []) {
    const xmlText = await fetchXmltvText(s.url);
    if (!xmlText) continue;
    const names = new Map<string, string>();
    const chRx = /<channel[^>]+id="([^"]+)"[\s\S]*?<display-name[^>]*>([^<]+)<\/display-name>/gi;
    let c: RegExpExecArray | null;
    while ((c = chRx.exec(xmlText))) names.set(c[1], c[2].trim());

    const rows: Array<Record<string, string>> = [];
    const pRx = /<programme[^>]*start="([^"]+)"[^>]*stop="([^"]+)"[^>]*channel="([^"]+)"[^>]*>([\s\S]*?)<\/programme>/gi;
    let p: RegExpExecArray | null;
    while ((p = pRx.exec(xmlText)) && rows.length < limitPerSource) {
      const start = xmltvTime(p[1]);
      const stop = xmltvTime(p[2]);
      if (!start || !stop) continue;
      const title = p[4].match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim();
      if (!title) continue;
      const desc = p[4].match(/<desc[^>]*>([^<]+)<\/desc>/i)?.[1]?.trim() ?? "";
      const chName = names.get(p[3]) ?? p[3];
      rows.push({ channel_key: normKey(chName), channel_name: chName, title, description: desc, start_at: start, stop_at: stop });
    }

    const uniqueNames = Array.from(new Set(rows.map((r) => r.channel_name))).slice(0, 40);
    if (uniqueNames.length > 0) {
      try {
        const { runRoleStructuredTask } = await import("./ai-router.server");
        const epgAi = await runRoleStructuredTask<{
          mappings?: Array<{ sourceName: string; canonicalName: string; channelKey: string }>;
        }>(
          "epg_matcher",
          "Verilen XMLTV kanal adlarını Türkiye/uluslararası standart kanal anahtarlarına eşle.",
          `Kanallar: ${JSON.stringify(uniqueNames)}\nJSON: {"mappings": [{"sourceName": string, "canonicalName": string, "channelKey": string}]}`,
          () => ({
            mappings: uniqueNames.map((n) => ({
              sourceName: n,
              canonicalName: n,
              channelKey: normKey(n),
            })),
          })
        );
        const mapBySource = new Map<string, { canonicalName: string; channelKey: string }>();
        for (const m of epgAi.data?.mappings || []) {
          if (m?.sourceName && m?.channelKey) {
            mapBySource.set(m.sourceName, {
              canonicalName: m.canonicalName || m.sourceName,
              channelKey: normKey(m.channelKey) || normKey(m.sourceName),
            });
          }
        }
        for (const r of rows) {
          const hit = mapBySource.get(r.channel_name);
          if (hit && hit.channelKey.length >= 2) {
            r.channel_key = hit.channelKey;
            r.channel_name = hit.canonicalName;
          }
        }
      } catch {
        /* fallback to deterministic normKey */
      }
    }

    for (let i = 0; i < rows.length; i += 500) {
      await supabaseAdmin.from("epg_programs").upsert(rows.slice(i, i + 500) as never, { onConflict: "channel_key,start_at" });
    }
    await supabaseAdmin.from("epg_sources").update({ last_synced_at: new Date().toISOString(), program_count: rows.length }).eq("id", s.id);
    total += rows.length;
  }
  return { sources: sources?.length ?? 0, programs: total };
}
