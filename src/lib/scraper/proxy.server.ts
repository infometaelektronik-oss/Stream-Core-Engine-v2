// Proxy rotation / IP masking layer.
// The worker runtime cannot open raw HTTP(S) proxy sockets, so proxies are URL-rewriting
// gateways: a template containing {url} (encoded) or {rawUrl}, and optionally {country}.
//   https://gw.provider.com/v1?token=XYZ&country={country}&url={url}
// Rotation is weighted by success rate; poorly performing proxies are temporarily cooled down.
import { dbAdmin as supabaseAdmin } from "@/lib/db";

export type ProxyRow = {
  id: string;
  label: string;
  template: string;
  country: string | null;
  success_count: number;
  fail_count: number;
  ban_count: number;
  cooldown_until?: string | null;
};

let cache: { rows: ProxyRow[]; at: number } | null = null;
let loggedEmptyMode = false;

export function isSelfReferencingProxy(template: string): boolean {
  const raw = (template || "").trim().toLowerCase();
  if (!raw) return true;
  if (raw.startsWith("/")) return true;
  if (
    raw.includes("/api/public/v1/cors-proxy") ||
    raw.includes("/api/cors-proxy") ||
    raw.includes("/api/browse/proxy")
  ) {
    return true;
  }
  try {
    const u = new URL(raw.replace("{url}", "https://example.com").replace("{rawUrl}", "https://example.com").replace("{country}", "tr"));
    const h = u.hostname.toLowerCase();
    if (h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h === "::1" || h === "[::1]") {
      return true;
    }
    const appHost = process.env.APP_URL ? new URL(process.env.APP_URL).hostname.toLowerCase() : null;
    if (appHost && h === appHost) return true;
  } catch {
    return true;
  }
  return false;
}

export function invalidateProxyCache() {
  cache = null;
}

export async function loadProxies(): Promise<ProxyRow[]> {
  if (cache && Date.now() - cache.at < 30_000) return cache.rows;
  const { data } = await supabaseAdmin
    .from("proxies")
    .select("id,label,template,country,success_count,fail_count,ban_count,cooldown_until")
    .eq("active", true);
  const nowIso = new Date().toISOString();
  const validRows = ((data as ProxyRow[]) ?? []).filter(
    (p) => !isSelfReferencingProxy(p.template) && (!p.cooldown_until || p.cooldown_until <= nowIso)
  );
  if (validRows.length === 0 && !loggedEmptyMode) {
    loggedEmptyMode = true;
    console.info("[Proxy] Harici proxy havuzu boş veya soğumada — motor doğrudan (proxy'siz) modda çalışıyor.");
  }
  cache = { rows: validRows, at: Date.now() };
  return cache.rows;
}

function score(p: ProxyRow) {
  const total = p.success_count + p.fail_count + p.ban_count;
  if (total < 3) return 1;
  return Math.max(0.05, (p.success_count + 1) / (total + p.ban_count * 2 + 1));
}

/** Weighted pick, optionally constrained to a country (geo-targeted routing). */
export function pickProxy(rows: ProxyRow[], country?: string | null, exclude: string[] = []): ProxyRow | null {
  const nowIso = new Date().toISOString();
  let pool = rows.filter(
    (p) =>
      !exclude.includes(p.id) &&
      /^https?:\/\//i.test(p.template.trim()) &&
      !isSelfReferencingProxy(p.template) &&
      (!p.cooldown_until || p.cooldown_until <= nowIso)
  );
  if (country) {
    const geo = pool.filter((p) => p.country?.toUpperCase() === country.toUpperCase());
    pool = geo.length ? geo : pool.filter((p) => !p.country);
  }
  if (!pool.length) return null;
  const w = pool.map(score);
  let r = Math.random() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < pool.length; i++) {
    r -= w[i];
    if (r <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}

export function applyProxy(p: ProxyRow, url: string, country?: string | null): string {
  if (!/^https?:\/\//i.test(p.template.trim()) || isSelfReferencingProxy(p.template)) {
    return url;
  }
  return p.template
    .replace("{url}", encodeURIComponent(url))
    .replace("{rawUrl}", url)
    .replace("{country}", (country ?? p.country ?? "").toLowerCase());
}

export async function reportProxy(id: string, outcome: "success" | "fail" | "ban", reason?: string) {
  await supabaseAdmin.rpc("proxy_stat", { _id: id, _outcome: outcome, _reason: reason });
  invalidateProxyCache();
}
