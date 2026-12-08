import { NextRequest, NextResponse } from "next/server";
import { getCookieHeaderForUrl } from "@/lib/scraper/cookie-vault.server";
import { fetchViaDoH } from "@/lib/scraper/fetch.server";

const USER_AGENTS: Record<string, string> = {
  tv: "Mozilla/5.0 (Linux; Android 11; SHIELD Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  desktop: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  mobile: "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
};

const SKIP_PROXY_DOMAINS = [
  "doubleclick.net",
  "googlesyndication.com",
  "google-analytics.com",
  "googletagmanager.com",
  "scorecardresearch.com",
  "mc.yandex.ru",
  "yandex.ru",
  "yandex.net",
  "connect.facebook.net",
  "adservice.google.",
  "pagead2.",
  "adskeeper.com",
  "mgid.com",
  "acscdn.com",
  "dtscout.com",
  "popads.net",
  "exoclick",
  "juicyads",
  "taboola.com",
  "outbrain.com",
  "tsyndicate",
  "realsrv",
];

function shouldBypassProxy(url: string): boolean {
  const lower = url.toLowerCase();
  return SKIP_PROXY_DOMAINS.some((d) => lower.includes(d));
}

function makeProxiedUrl(targetUrl: string, uaMode: string): string {
  const encoded = encodeURIComponent(targetUrl).replace(/%2F/gi, "/");
  return `/api/browse/proxy?url=${encoded}&ua=${encodeURIComponent(uaMode)}`;
}

function injectIntoHtml(html: string, targetUrl: string, uaMode: string): string {
  let baseUrl = targetUrl;
  let baseOrigin = "";
  try {
    const parsed = new URL(targetUrl);
    baseUrl = parsed.href;
    baseOrigin = parsed.origin;
  } catch {}

  // Keep navigations inside the TV-Bro iframe, strip CSP/SRI blockers, and preserve Referer query params
  html = html.replace(/<meta[^>]+name=["']referrer["'][^>]*>/gi, "");
  html = html.replace(/<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/gi, "");
  html = html.replace(/\s(?:integrity|nonce)=["'][^"']*["']/gi, "");
  html = html.replace(/\scrossorigin(?:=["'][^"']*["'])?/gi, "");
  html = html.replace(/\starget=["']_(top|parent|blank)["']/gi, ' target="_self"');

  // Rewrite links, scripts, media and forms to stay inside TV-Bro proxy with UA preserved
  html = html.replace(/(href|src|action)=["'](https?:\/\/[^"']+)["']/gi, (match, attr, url) => {
    if (url.includes("/api/browse/") || url.includes("capture.js")) return match;
    if (shouldBypassProxy(url)) {
      if (attr.toLowerCase() === "src") {
        if (/\.(png|jpe?g|gif|webp|ico|svg)(\?|$)/i.test(url)) {
          return `${attr}="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"`;
        }
        return `${attr}="data:text/javascript,//"`;
      }
      return match;
    }
    return `${attr}="${makeProxiedUrl(url, uaMode)}"`;
  });

  // Resolve protocol-relative URLs (//cdn.example.com/...)
  html = html.replace(/(href|src|action)=["'](\/\/[^"']+)["']/gi, (match, attr, protoRel) => {
    const absUrl = `https:${protoRel}`;
    if (shouldBypassProxy(absUrl)) return match;
    return `${attr}="${makeProxiedUrl(absUrl, uaMode)}"`;
  });

  // Resolve root-relative paths against targetUrl origin
  if (baseOrigin) {
    html = html.replace(/(href|src|action)=["'](\/[^/"'][^"']*)["']/gi, (match, attr, relPath) => {
      if (relPath.startsWith("/api/browse/") || relPath === "/capture.js") return match;
      const absUrl = `${baseOrigin}${relPath}`;
      return `${attr}="${makeProxiedUrl(absUrl, uaMode)}"`;
    });
  }

  // Resolve plain relative paths (e.g. "search", "diziresimleri/x.jpg") against baseUrl
  html = html.replace(/(href|src|action)=["']([^"':/?#][^"']*)["']/gi, (match, attr, relPath) => {
    if (/^(data:|blob:|javascript:|mailto:|tel:|#)/i.test(relPath)) return match;
    try {
      const absUrl = new URL(relPath, baseUrl).href;
      return `${attr}="${makeProxiedUrl(absUrl, uaMode)}"`;
    } catch {
      return match;
    }
  });

  // Ensure GET forms preserve ?url= and ?ua= when submitted natively by the browser
  html = html.replace(/<form\b([^>]*)>/gi, (formTag, attrs) => {
    if (/\bmethod=["']?post["']?/i.test(attrs)) return formTag;
    let actionTarget = baseUrl;
    const actionMatch = attrs.match(/\baction=["']([^"']*)["']/i);
    if (actionMatch && actionMatch[1]) {
      const rawAction = actionMatch[1];
      if (rawAction.includes("/api/browse/proxy?url=")) {
        try {
          const parsedAction = new URL(rawAction, "http://localhost");
          actionTarget = parsedAction.searchParams.get("url") || baseUrl;
        } catch {}
      } else {
        try {
          actionTarget = new URL(rawAction, baseUrl).href;
        } catch {}
      }
    }
    const safeAction = actionTarget.replace(/"/g, "&quot;");
    const safeUa = uaMode.replace(/"/g, "&quot;");
    return `${formTag}<input type="hidden" name="url" value="${safeAction}" /><input type="hidden" name="ua" value="${safeUa}" />`;
  });

  // Inject TV-Bro hook without <base href> so /capture.js and /api/browse/proxy always resolve to our server
  const injection = `
    <script>
      window.__TV_BRO_TARGET_URL = ${JSON.stringify(targetUrl)};
      window.__TV_BRO_PROXY_UA = ${JSON.stringify(uaMode)};
    </script>
    <script src="/capture.js"></script>
  `;

  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head[^>]*>/i, (m) => `${m}\n${injection}`);
  } else {
    html = `${injection}\n${html}`;
  }

  return html;
}

export async function GET(request: NextRequest) {
  let targetUrl = request.nextUrl.searchParams.get("url");
  const uaMode = (request.nextUrl.searchParams.get("ua") || "tv").toLowerCase();

  // Collect extra query parameters (e.g. Google search ?q=film+izle from GET form submits)
  const extraParams: Array<[string, string]> = [];
  request.nextUrl.searchParams.forEach((value, key) => {
    if (key !== "url" && key !== "ua" && key !== "r") {
      extraParams.push([key, value]);
    }
  });

  // Fallback: recover target origin/URL from Referer or tv_bro_last_url cookie when a GET form/JS strips ?url=
  if (!targetUrl) {
    const rawCookieHdr = request.headers.get("cookie") || "";
    const ckMatch = rawCookieHdr.match(/(?:^|;\s*)tv_bro_last_url=([^;]+)/);
    const cookieLastTarget = ckMatch ? ckMatch[1] : null;
    const referer = request.headers.get("referer");
    let candidateTarget: string | null = null;
    if (referer) {
      try {
        candidateTarget = new URL(referer).searchParams.get("url");
      } catch {}
    }
    if (!candidateTarget && cookieLastTarget) {
      try {
        candidateTarget = decodeURIComponent(cookieLastTarget);
      } catch {
        candidateTarget = cookieLastTarget;
      }
    }
    if (candidateTarget) {
      try {
        const refBase = new URL(candidateTarget);
        if (extraParams.some(([k]) => k === "q") && refBase.hostname.includes("google.")) {
          targetUrl = `${refBase.origin}/search`;
        } else {
          targetUrl = refBase.href;
        }
      } catch {}
    }
  }

  if (!targetUrl) {
    return NextResponse.json({ error: "Missing url parameter" }, { status: 400 });
  }

  if (shouldBypassProxy(targetUrl)) {
    if (/\.(png|jpe?g|gif|webp|ico|svg)(\?|$)/i.test(targetUrl)) {
      return new NextResponse(null, {
        status: 204,
        headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=3600" },
      });
    }
    return new NextResponse("// blocked by TV-Bro ad filter", {
      status: 200,
      headers: {
        "Content-Type": "application/javascript; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=3600",
      },
    });
  }

  try {
    const parsedUrl = new URL(targetUrl);
    if (!["http:", "https:"].includes(parsedUrl.protocol)) {
      return NextResponse.json({ error: "Invalid protocol" }, { status: 400 });
    }
    for (const [k, v] of extraParams) {
      parsedUrl.searchParams.set(k, v);
    }
    targetUrl = parsedUrl.toString();

    const ua = USER_AGENTS[uaMode] || USER_AGENTS.tv;
    const isMediaRequest = /\.(m3u8|ts|m4s|mp4|mpd|webm|aac|mp3|vtt)(\?|$)/i.test(targetUrl);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), isMediaRequest ? 12000 : 8000);

    let derivedReferer = parsedUrl.origin + "/";
    let derivedOrigin = parsedUrl.origin;
    const rawRefParam = request.nextUrl.searchParams.get("ref");
    const browserReferer = request.headers.get("referer");
    let parentTargetUrl = rawRefParam || "";
    if (!parentTargetUrl && browserReferer) {
      try {
        parentTargetUrl = new URL(browserReferer).searchParams.get("url") || "";
      } catch {}
    }
    if (parentTargetUrl) {
      try {
        const parentParsed = new URL(parentTargetUrl);
        if (parentParsed.origin === parsedUrl.origin) {
          derivedReferer = parentParsed.href;
        } else {
          derivedReferer = parentParsed.origin + "/";
          derivedOrigin = parentParsed.origin;
        }
      } catch {}
    }

    const reqMethod = (request.method || "GET").toUpperCase();
    const fetchHeaders: Record<string, string> = {
      "User-Agent": ua,
      Accept: isMediaRequest
        ? "*/*"
        : "text/html,application/xhtml+xml,application/xml;q=0.9,application/json,image/webp,*/*;q=0.8",
      "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
      Referer: derivedReferer,
      "Upgrade-Insecure-Requests": "1",
    };

    if (reqMethod !== "GET" && reqMethod !== "HEAD") {
      fetchHeaders.Origin = derivedOrigin;
    }

    const vaultCookie = getCookieHeaderForUrl(targetUrl);
    if (parsedUrl.hostname.includes("google.")) {
      const googleBase =
        "SOCS=CAISNQgDEitib3FfaWRlbnRpdHlmcm9udGVuZHVpc2VydmVyXzIwMjQwNzE0LjA1X3AwGgJ0ciACGgYIgM6etgY; CONSENT=YES+cb.20210720-07-p0.tr+FX+410";
      fetchHeaders.Cookie = vaultCookie ? `${googleBase}; ${vaultCookie}` : googleBase;
    } else if (vaultCookie) {
      fetchHeaders.Cookie = vaultCookie;
    }

    const xRequestedWith = request.headers.get("x-requested-with");
    if (xRequestedWith) {
      fetchHeaders["X-Requested-With"] = xRequestedWith;
    }

    let reqBody: string | undefined = undefined;
    if (reqMethod !== "GET" && reqMethod !== "HEAD") {
      reqBody = await request.text();
      const incomingCt = request.headers.get("content-type");
      if (incomingCt) {
        fetchHeaders["Content-Type"] = incomingCt;
      }
    }

    const rangeHeader = request.headers.get("range");
    if (rangeHeader) {
      fetchHeaders.Range = rangeHeader;
    }

    let resStatus = 200;
    let finalUrl = targetUrl;
    let contentType = "application/octet-stream";
    let acceptRanges: string | null = null;
    let contentRange: string | null = null;
    let resTextOverride: string | null = null;
    let resBodyStream: ReadableStream<Uint8Array> | null = null;
    let resArrayBuffer: ArrayBuffer | null = null;

    try {
      const res = await fetch(targetUrl, {
        method: reqMethod,
        headers: fetchHeaders,
        ...(reqBody !== undefined ? { body: reqBody } : {}),
        redirect: "follow",
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      resStatus = res.status;
      finalUrl = res.url || targetUrl;
      contentType = res.headers.get("content-type") || "application/octet-stream";
      acceptRanges = res.headers.get("accept-ranges");
      contentRange = res.headers.get("content-range");
      if (
        contentType.toLowerCase().includes("text/html") ||
        contentType.toLowerCase().includes("mpegurl") ||
        contentType.toLowerCase().includes("text/plain") ||
        /\.m3u8(\?|$)/i.test(finalUrl) ||
        /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(finalUrl) ||
        /hotstream\.club\/(?:list|m3u)\//i.test(finalUrl)
      ) {
        resTextOverride = await res.text();
      } else if (res.body) {
        resBodyStream = res.body;
      } else {
        resArrayBuffer = await res.arrayBuffer();
      }
    } catch (fetchErr: any) {
      clearTimeout(timeoutId);
      if (fetchErr?.name === "AbortError" || (reqMethod !== "GET" && reqMethod !== "HEAD")) {
        throw fetchErr;
      }
      const dohRes = await fetchViaDoH(targetUrl, {
        method: reqMethod === "HEAD" ? "HEAD" : "GET",
        timeoutMs: isMediaRequest ? 12000 : 8500,
        referer: derivedReferer,
        kind: isMediaRequest ? "media" : "document",
        extraHeaders: fetchHeaders,
      });
      if (!dohRes.status || dohRes.errorKind === "network") {
        throw fetchErr;
      }
      resStatus = dohRes.status;
      finalUrl = dohRes.finalUrl || targetUrl;
      contentType = dohRes.headers?.get("content-type") || "text/html; charset=utf-8";
      resTextOverride = dohRes.text ?? "";
    }

    const trimmedPayload = (resTextOverride || "").trimStart();
    const bodyIsExtM3u = trimmedPayload.startsWith("#EXTM3U") || /^#EXTINF:/m.test(trimmedPayload);
    const isM3u8 =
      bodyIsExtM3u ||
      contentType.toLowerCase().includes("mpegurl") ||
      finalUrl.toLowerCase().includes(".m3u8") ||
      /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(finalUrl) ||
      /hotstream\.club\/(?:list|m3u)\//i.test(finalUrl);
    const isHtml = !bodyIsExtM3u && contentType.toLowerCase().includes("text/html");

    const isStaticAsset =
      /\.(css|js|woff2?|ttf|eot|png|jpe?g|gif|webp|svg|ico|map)(\?|$)/i.test(targetUrl) ||
      /\.(css|js|woff2?|ttf|eot|png|jpe?g|gif|webp|svg|ico|map)(\?|$)/i.test(finalUrl);
    const cacheHeader = reqMethod !== "GET"
      ? "no-store"
      : isStaticAsset
      ? "public, max-age=600, stale-while-revalidate=120"
      : isMediaRequest || isM3u8
      ? "public, max-age=30"
      : isHtml
      ? "public, max-age=30, stale-while-revalidate=90"
      : "public, max-age=60";

    const responseHeaders = new Headers();
    responseHeaders.set("Access-Control-Allow-Origin", "*");
    responseHeaders.set("Access-Control-Allow-Methods", "GET, POST, HEAD, OPTIONS");
    responseHeaders.set("Access-Control-Allow-Headers", "Range, Content-Type, X-Requested-With");
    responseHeaders.set("Content-Type", isM3u8 ? "application/vnd.apple.mpegurl; charset=utf-8" : contentType);
    responseHeaders.set("X-Final-Url", finalUrl);
    responseHeaders.set("Cache-Control", cacheHeader);

    const isScriptRequest =
      request.headers.get("sec-fetch-dest") === "script" ||
      /\.js(\?|$)/i.test(targetUrl) ||
      /\.js(\?|$)/i.test(finalUrl);

    if (isM3u8 && resTextOverride !== null) {
      const m3u8Text = resTextOverride;
      const baseDir = finalUrl.substring(0, finalUrl.lastIndexOf("/") + 1);
      const rewritten = m3u8Text
        .split("\n")
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return line;
          if (trimmed.startsWith("#")) {
            return trimmed.replace(/URI="([^"]+)"/g, (_m, uri) => {
              const abs = uri.startsWith("http")
                ? uri
                : uri.startsWith("/")
                ? new URL(finalUrl).origin + uri
                : baseDir + uri;
              return `URI="${makeProxiedUrl(abs, uaMode)}"`;
            });
          }
          const abs = trimmed.startsWith("http")
            ? trimmed
            : trimmed.startsWith("/")
            ? new URL(finalUrl).origin + trimmed
            : baseDir + trimmed;
          return makeProxiedUrl(abs, uaMode);
        })
        .join("\n");

      return new NextResponse(rewritten, {
        status: resStatus,
        headers: responseHeaders,
      });
    }

    if (isHtml) {
      if (isScriptRequest) {
        return new NextResponse("// upstream returned HTML for script request", {
          status: 200,
          headers: {
            "Content-Type": "application/javascript; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store",
          },
        });
      }
      const rawText = resTextOverride ?? "";
      const trimmedText = rawText.trim();
      const looksLikeAjaxOrJson =
        trimmedText === "0" ||
        trimmedText === "-1" ||
        trimmedText.startsWith("{") ||
        trimmedText.startsWith("[");
      const looksLikeHtmlDoc = /<(?:!doctype|html|head|body|div|script|iframe)\b/i.test(trimmedText);
      if (looksLikeAjaxOrJson || !looksLikeHtmlDoc) {
        return new NextResponse(rawText, {
          status: resStatus,
          headers: responseHeaders,
        });
      }
      let effectiveHtml = rawText;
      let effectiveFinalUrl = finalUrl;
      if (
        parsedUrl.hostname.includes("google.") &&
        (finalUrl.includes("/sorry/") ||
          (parsedUrl.pathname.startsWith("/search") &&
            (/unusual traffic|sıra dışı|sg_ss/i.test(rawText) && !/<h3\b/i.test(rawText))))
      ) {
        let searchQuery = parsedUrl.searchParams.get("q") || "";
        if (!searchQuery && finalUrl.includes("continue=")) {
          try {
            const cont = new URL(finalUrl).searchParams.get("continue");
            if (cont) searchQuery = new URL(cont).searchParams.get("q") || "";
          } catch {}
        }
        if (searchQuery) {
          const fallbackUrl = `https://www.bing.com/search?q=${encodeURIComponent(searchQuery)}&setlang=tr`;
          try {
            const fbRes = await fetch(fallbackUrl, {
              headers: {
                "User-Agent": USER_AGENTS.desktop,
                "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
              },
              redirect: "follow",
            });
            if (fbRes.ok) {
              effectiveHtml = await fbRes.text();
              effectiveFinalUrl = fbRes.url || fallbackUrl;
              responseHeaders.set("X-Final-Url", effectiveFinalUrl);
            }
          } catch {}
        }
      }

      const html = injectIntoHtml(effectiveHtml, effectiveFinalUrl, uaMode);
      responseHeaders.set("Content-Type", "text/html; charset=utf-8");
      responseHeaders.append(
        "Set-Cookie",
        `tv_bro_last_url=${encodeURIComponent(effectiveFinalUrl)}; Path=/api/browse/proxy; SameSite=Lax; Max-Age=3600`
      );
      return new NextResponse(html, {
        status: resStatus,
        headers: responseHeaders,
      });
    }

    if (resTextOverride !== null) {
      return new NextResponse(resTextOverride, {
        status: resStatus,
        headers: responseHeaders,
      });
    }

    // Stream binary assets cleanly without corrupting buffers
    if (acceptRanges) responseHeaders.set("Accept-Ranges", acceptRanges);
    if (contentRange) responseHeaders.set("Content-Range", contentRange);

    if (resBodyStream) {
      return new NextResponse(resBodyStream, {
        status: resStatus,
        headers: responseHeaders,
      });
    }

    return new NextResponse(resArrayBuffer ?? new ArrayBuffer(0), {
      status: resStatus,
      headers: responseHeaders,
    });
  } catch (err: any) {
    const isTimeout = err?.name === "AbortError";
    const errHtml = `
      <!DOCTYPE html>
      <html lang="tr">
        <body style="background:#0a0e1a;color:#f1f5f9;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;padding:24px;text-align:center;">
          <div style="max-width:520px;background:#111827;border:1px solid #1e293b;border-radius:16px;padding:28px;">
            <div style="font-size:12px;font-weight:700;letter-spacing:0.12em;color:#f59e0b;text-transform:uppercase;margin-bottom:8px;">
              ${isTimeout ? "Zaman Aşımı (8sn)" : "Sayfa Proxy Hatası"}
            </div>
            <h2 style="font-size:18px;margin:0 0 10px 0;">Hedef site doğrudan açılamadı</h2>
            <p style="font-size:13px;color:#94a3b8;line-height:1.5;margin:0 0 16px 0;">
              ${err?.message || "Bağlantı reddedildi veya Cloudflare koruması algılandı."}
            </p>
            <div style="font-size:12px;color:#38bdf8;background:#0f172a;border:1px solid #1e3a5f;border-radius:10px;padding:10px 14px;">
              Üst çubuktaki <strong>Playwright Deep</strong> butonunu kullanarak gerçek Chromium motoru ile akışı yakalayabilirsiniz.
            </div>
          </div>
        </body>
      </html>
    `;
    return new NextResponse(errHtml, {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
}

export async function POST(request: NextRequest) {
  return GET(request);
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Range, Content-Type",
    },
  });
}
