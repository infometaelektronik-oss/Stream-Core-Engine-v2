// Alerting: Discord / Telegram / WhatsApp / generic webhook notifications with SSRF protection.
import { dbAdmin as supabaseAdmin } from "@/lib/db";

export type AlertEvent = "stream_down" | "new_source" | "run_failed" | "run_done" | "consortium_report";

/**
 * Validates user-supplied webhook / notification URLs against SSRF.
 * Allows public http:/https: hosts and rejects localhost, loopback, link-local metadata, and private RFC1918 networks.
 */
export function isSafeOutboundWebhookUrl(rawUrl: string): { valid: boolean; reason?: string } {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return { valid: false, reason: "Bildirim bağlantısı boş olamaz." };

  let parsed: URL;
  try {
    // Strip template placeholders like {text} or {message} before URL host validation
    const probe = trimmed.replace(/\{(text|message)\}/gi, "test");
    parsed = new URL(probe);
  } catch {
    return { valid: false, reason: "Geçerli bir http:// veya https:// bağlantısı girin." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { valid: false, reason: "Yalnızca http:// ve https:// protokolleri desteklenir." };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return { valid: false, reason: "Yerel ağ veya iç sunucu adreslerine (localhost/.local) izin verilmez." };
  }

  // IPv4 literal checks (loopback, link-local, RFC1918 private)
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (
      a === 127 ||
      a === 10 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return { valid: false, reason: "Özel ağ veya metadata IP adreslerine (127.x, 10.x, 169.254.x, 192.168.x) izin verilmez." };
    }
  }

  // IPv6 private/link-local
  if (host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("::ffff:127.")) {
    return { valid: false, reason: "Özel IPv6 adreslerine izin verilmez." };
  }

  return { valid: true };
}

export async function notify(
  event: AlertEvent,
  title: string,
  body: string,
  opts: { forceTest?: boolean; onlyKind?: "whatsapp" | "discord" | "telegram" | "generic" } = {}
): Promise<{ sent: number; failed: number }> {
  // Only send automatic notifications when new content is added (unless explicitly triggered)
  if (!opts.forceTest && event !== "new_source" && event !== "consortium_report") {
    return { sent: 0, failed: 0 };
  }

  let hooks: any[] | null = null;
  try {
    const res = await supabaseAdmin
      .from("webhooks")
      .select("id,kind,url,telegram_chat_id,events")
      .eq("active", true);
    hooks = res.data;
  } catch {
    return { sent: 0, failed: 0 };
  }

  if (!hooks?.length) return { sent: 0, failed: 0 };

  let sent = 0;
  let failed = 0;

  for (const h of hooks) {
    if (opts.onlyKind && h.kind !== opts.onlyKind) continue;
    const rawUrl = String(h.url || "").trim();
    if (!rawUrl) continue;
    if (h.kind === "telegram" && !String(h.telegram_chat_id || "").trim()) continue;
    if (h.kind !== "telegram") {
      const check = isSafeOutboundWebhookUrl(rawUrl);
      if (!check.valid) continue;
    }
    if (!opts.forceTest && h.events?.length && !h.events.includes(event) && event !== "consortium_report") continue;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5500);
    try {
      let res: Response;
      if (h.kind === "discord") {
        res = await fetch(rawUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            embeds: [{ title, description: body.slice(0, 1800), color: event === "stream_down" ? 15158332 : 3066993 }],
          }),
          signal: ctrl.signal,
        });
      } else if (h.kind === "telegram") {
        const url = rawUrl.includes("api.telegram.org")
          ? rawUrl
          : `https://api.telegram.org/bot${rawUrl}/sendMessage`;
        if (!isSafeOutboundWebhookUrl(url).valid) {
          failed++;
          continue;
        }
        res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: h.telegram_chat_id,
            text: `*${title}*\n${body}`.slice(0, 3500),
            parse_mode: "Markdown",
          }),
          signal: ctrl.signal,
        });
      } else if (h.kind === "whatsapp") {
        const fullText = `*${title}*\n${body}`.slice(0, 3200);
        const encoded = encodeURIComponent(fullText);
        if (/\{(text|message)\}/i.test(rawUrl)) {
          const targetUrl = rawUrl.replace(/\{(text|message)\}/gi, encoded);
          res = await fetch(targetUrl, { method: "GET", signal: ctrl.signal });
        } else if (/callmebot\.com|text=/i.test(rawUrl)) {
          const parsedWa = new URL(rawUrl);
          parsedWa.searchParams.set("text", fullText);
          res = await fetch(parsedWa.toString(), { method: "GET", signal: ctrl.signal });
        } else {
          res = await fetch(rawUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              channel: "whatsapp",
              event,
              title,
              message: body,
              text: fullText,
              at: new Date().toISOString(),
            }),
            signal: ctrl.signal,
          });
        }
      } else {
        res = await fetch(rawUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ event, title, body, at: new Date().toISOString() }),
          signal: ctrl.signal,
        });
      }
      await supabaseAdmin.from("webhooks").update({ last_status: res.status }).eq("id", h.id);
      if (res.ok) sent++;
      else failed++;
    } catch {
      await supabaseAdmin.from("webhooks").update({ last_status: 0 }).eq("id", h.id);
      failed++;
    } finally {
      clearTimeout(timer);
    }
  }

  return { sent, failed };
}

