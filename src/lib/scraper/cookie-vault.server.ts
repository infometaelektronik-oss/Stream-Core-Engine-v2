import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { getRawDb, withTransaction } from "../db";

export interface ParsedCookie {
  domain: string;
  name: string;
  value: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: "Strict" | "Lax" | "None" | null;
  expiresAt: number | null;
  source: "netscape" | "json";
}

export interface CookieDomainSummary {
  domain: string;
  cookieCount: number;
  cookieNames: string[];
  updatedAt: string;
}

function normalizeSameSite(raw?: string | null): "Strict" | "Lax" | "None" | null {
  if (!raw) return null;
  const s = String(raw).trim().toLowerCase();
  if (s === "strict") return "Strict";
  if (s === "lax") return "Lax";
  if (s === "no_restriction" || s === "none") return "None";
  return null;
}

function normalizeDomain(raw: string): string {
  return raw
    .trim()
    .replace(/^#HttpOnly_/i, "")
    .toLowerCase();
}

function isDomainMatch(cookieDomain: string, hostname: string): boolean {
  const cDom = normalizeDomain(cookieDomain);
  const host = hostname.trim().toLowerCase();
  if (!cDom || !host) return false;
  const cleanCookieDom = cDom.startsWith(".") ? cDom.slice(1) : cDom;
  if (cDom.startsWith(".")) {
    return host === cleanCookieDom || host.endsWith(`.${cleanCookieDom}`);
  }
  return host === cleanCookieDom || host.endsWith(`.${cleanCookieDom}`);
}

/**
 * Parses Netscape HTTP Cookie File lines, Cookie-Editor JSON arrays (including
 * partially truncated pastes), or mixed dumps combining both formats.
 */
export function parseCookieImportPayload(rawInput: string): ParsedCookie[] {
  const out = new Map<string, ParsedCookie>();
  const text = (rawInput || "").trim();
  if (!text) return [];

  const upsertParsed = (c: ParsedCookie) => {
    if (!c.domain || !c.name || c.name.length > 256 || c.value.length > 16384) return;
    if (/[\r\n\0]/.test(c.name) || /[\r\n\0]/.test(c.value)) return;
    const key = `${c.domain}|${c.path}|${c.name}`;
    out.set(key, c);
  };

  // 1. Extract complete JSON objects from Cookie-Editor JSON array (even if truncated at the end or concatenated to Netscape)
  const jsonStartMatch = text.match(/\[\s*\{/);
  const jsonStart = jsonStartMatch?.index ?? -1;
  if (jsonStart >= 0) {
    const jsonSlice = text.slice(jsonStart);
    try {
      const parsed = JSON.parse(jsonSlice);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === "object" && item.domain && item.name && typeof item.value === "string") {
            const exp = typeof item.expirationDate === "number" ? Math.round(item.expirationDate) : null;
            upsertParsed({
              domain: normalizeDomain(String(item.domain)),
              name: String(item.name).trim(),
              value: item.value,
              path: String(item.path || "/").trim() || "/",
              secure: Boolean(item.secure),
              httpOnly: Boolean(item.httpOnly),
              sameSite: normalizeSameSite(item.sameSite),
              expiresAt: exp && exp > 0 ? exp : null,
              source: "json",
            });
          }
        }
      }
    } catch {
      // Tolerant object-by-object fallback for truncated JSON arrays
      const objMatches = jsonSlice.matchAll(/\{[^{}]*"name"\s*:\s*"[^"]+"[^{}]*\}/g);
      for (const m of objMatches) {
        try {
          const item = JSON.parse(m[0]);
          if (item && item.domain && item.name && typeof item.value === "string") {
            const exp = typeof item.expirationDate === "number" ? Math.round(item.expirationDate) : null;
            upsertParsed({
              domain: normalizeDomain(String(item.domain)),
              name: String(item.name).trim(),
              value: item.value,
              path: String(item.path || "/").trim() || "/",
              secure: Boolean(item.secure),
              httpOnly: Boolean(item.httpOnly),
              sameSite: normalizeSameSite(item.sameSite),
              expiresAt: exp && exp > 0 ? exp : null,
              source: "json",
            });
          }
        } catch {
          /* ignore malformed partial object */
        }
      }
    }
  }

  // 2. Parse Netscape HTTP Cookie File lines (tab-separated)
  const netscapeSection =
    jsonStart > 0 ? text.slice(0, jsonStart).replace(/\[+\s*$/, "") : text;
  const lines = netscapeSection.split(/\r?\n/);
  for (let line of lines) {
    line = line.trim();
    if (!line) continue;

    let httpOnly = false;
    if (line.startsWith("#HttpOnly_")) {
      httpOnly = true;
      line = line.slice("#HttpOnly_".length);
    } else if (line.startsWith("#")) {
      continue;
    }

    // Handle cases where a line had JSON bracket glued right onto the value
    const bracketGlue = line.indexOf("[{");
    if (bracketGlue > 0) {
      line = line.slice(0, bracketGlue).trim();
    }

    const parts = line.split("\t");
    if (parts.length < 7) continue;

    const [rawDomain, _flag, rawPath, rawSecure, rawExpires, rawName, ...restVal] = parts;
    const domain = normalizeDomain(rawDomain);
    const name = rawName.trim();
    const value = restVal.join("\t");
    if (!domain || !name) continue;

    const expNum = Number(rawExpires);
    upsertParsed({
      domain,
      name,
      value,
      path: rawPath?.trim() || "/",
      secure: rawSecure.trim().toUpperCase() === "TRUE",
      httpOnly,
      sameSite: null,
      expiresAt: Number.isFinite(expNum) && expNum > 0 ? Math.round(expNum) : null,
      source: "netscape",
    });
  }

  return Array.from(out.values());
}

export function importCookiesToVault(rawInput: string): {
  importedCount: number;
  domains: string[];
} {
  const cookies = parseCookieImportPayload(rawInput);
  if (cookies.length === 0) {
    return { importedCount: 0, domains: [] };
  }

  const db = getRawDb();
  const nowIso = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO domain_cookies (
      id, domain, name, value, path, secure, http_only, same_site, expires_at, source, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(domain, name, path) DO UPDATE SET
      value = excluded.value,
      secure = excluded.secure,
      http_only = excluded.http_only,
      same_site = COALESCE(excluded.same_site, domain_cookies.same_site),
      expires_at = excluded.expires_at,
      source = excluded.source,
      updated_at = excluded.updated_at
  `);

  const domainSet = new Set<string>();
  withTransaction(db, () => {
    for (const c of cookies) {
      const id = `ck_${crypto
        .createHash("sha256")
        .update(`${c.domain}|${c.path}|${c.name}`)
        .digest("base64url")
        .slice(0, 16)}`;
      stmt.run(
        id,
        c.domain,
        c.name,
        c.value,
        c.path,
        c.secure ? 1 : 0,
        c.httpOnly ? 1 : 0,
        c.sameSite,
        c.expiresAt,
        c.source,
        nowIso
      );
      domainSet.add(c.domain.replace(/^\./, ""));
    }
  });

  const domains = Array.from(domainSet).sort();
  db.prepare(
    `INSERT INTO scraper_logs (level, phase, message, created_at)
     VALUES ('ok', 'cookie_vault', ?, ?)`
  ).run(
    `Çerez Kasası güncellendi: ${domains.length} alan adı için ${cookies.length} oturum çerezi güvenli şekilde kaydedildi.`,
    nowIso
  );

  return { importedCount: cookies.length, domains };
}

/**
 * Returns masked per-domain summary without exposing sensitive session values.
 */
export function getCookieVaultSummary(): {
  totalCookies: number;
  domains: CookieDomainSummary[];
} {
  const db = getRawDb();
  const rows = db
    .prepare(
      `SELECT domain, name, updated_at
       FROM domain_cookies
       ORDER BY domain ASC, name ASC`
    )
    .all() as Array<{ domain: string; name: string; updated_at: string }>;

  const grouped = new Map<string, { names: Set<string>; count: number; updatedAt: string }>();
  for (const r of rows) {
    const cleanDom = r.domain.replace(/^\./, "");
    const existing = grouped.get(cleanDom) || { names: new Set<string>(), count: 0, updatedAt: r.updated_at };
    existing.count++;
    existing.names.add(r.name);
    if (r.updated_at > existing.updatedAt) existing.updatedAt = r.updated_at;
    grouped.set(cleanDom, existing);
  }

  const domains: CookieDomainSummary[] = Array.from(grouped.entries()).map(([domain, info]) => ({
    domain,
    cookieCount: info.count,
    cookieNames: Array.from(info.names).slice(0, 12),
    updatedAt: info.updatedAt,
  }));

  return {
    totalCookies: rows.length,
    domains,
  };
}

export function deleteCookiesForDomain(domain?: string): number {
  const db = getRawDb();
  if (!domain || domain === "all") {
    const res = db.prepare(`DELETE FROM domain_cookies`).run();
    return Number(res.changes || 0);
  }
  const clean = normalizeDomain(domain).replace(/^\./, "");
  const res = db
    .prepare(`DELETE FROM domain_cookies WHERE domain = ? OR domain = ?`)
    .run(clean, `.${clean}`);
  return Number(res.changes || 0);
}

let externalCookieCache: { key: string; expiresAtMs: number; cookies: ParsedCookie[] } | null = null;

/**
 * Reads optional user-prepared cookie files (`COOKIES_FILE_PATH`, `./cookies.json`,
 * `./cookies.txt`, `./data/cookies.json`, `./data/cookies.txt`) without logging cookie values.
 */
export function readExternalCookieFiles(): ParsedCookie[] {
  const candidates = [
    process.env.COOKIES_FILE_PATH,
    path.resolve(process.cwd(), "cookies.json"),
    path.resolve(process.cwd(), "cookies.txt"),
    path.resolve(process.cwd(), "data", "cookies.json"),
    path.resolve(process.cwd(), "data", "cookies.txt"),
  ].filter((p): p is string => Boolean(p));

  const cacheKeyParts: string[] = [];
  const existingFiles: string[] = [];
  for (const fp of candidates) {
    try {
      const st = fs.statSync(fp);
      if (st.isFile()) {
        existingFiles.push(fp);
        cacheKeyParts.push(`${fp}:${st.mtimeMs}`);
      }
    } catch {
      /* file optional */
    }
  }

  const cacheKey = cacheKeyParts.join("|");
  if (!cacheKey) return [];
  if (externalCookieCache && externalCookieCache.key === cacheKey && externalCookieCache.expiresAtMs > Date.now()) {
    return externalCookieCache.cookies;
  }

  const merged = new Map<string, ParsedCookie>();
  for (const fp of existingFiles) {
    try {
      const raw = fs.readFileSync(fp, "utf8");
      for (const ck of parseCookieImportPayload(raw)) {
        merged.set(`${ck.domain}|${ck.path}|${ck.name}`, ck);
      }
    } catch {
      /* ignore unreadable optional cookie file */
    }
  }

  const list = Array.from(merged.values());
  externalCookieCache = { key: cacheKey, expiresAtMs: Date.now() + 30_000, cookies: list };
  return list;
}

/**
 * Builds an RFC-compliant `Cookie` request header for matching stored domain cookies
 * and optional user-prepared cookie files. Never logs cookie values.
 */
export function getCookieHeaderForUrl(targetUrl: string): string | null {
  let hostname = "";
  let isHttps = true;
  try {
    const u = new URL(targetUrl);
    hostname = u.hostname.toLowerCase();
    isHttps = u.protocol === "https:";
  } catch {
    return null;
  }

  try {
    const db = getRawDb();
    const nowSec = Math.floor(Date.now() / 1000);
    const rows = db
      .prepare(
        `SELECT domain, name, value, secure, expires_at
         FROM domain_cookies`
      )
      .all() as Array<{
      domain: string;
      name: string;
      value: string;
      secure: number;
      expires_at: number | null;
    }>;

    const pairs: string[] = [];
    const seen = new Set<string>();

    // Prefer user-prepared cookie file first if present, then SQLite vault
    for (const r of readExternalCookieFiles()) {
      if (!isDomainMatch(r.domain, hostname)) continue;
      if (r.secure && !isHttps) continue;
      if (r.expiresAt && r.expiresAt > 0 && r.expiresAt < nowSec) continue;
      if (seen.has(r.name)) continue;
      seen.add(r.name);
      pairs.push(`${r.name}=${r.value}`);
    }

    for (const r of rows) {
      if (!isDomainMatch(r.domain, hostname)) continue;
      if (r.secure && !isHttps) continue;
      if (r.expires_at && r.expires_at > 0 && r.expires_at < nowSec) continue;
      if (seen.has(r.name)) continue;
      seen.add(r.name);
      pairs.push(`${r.name}=${r.value}`);
    }

    return pairs.length > 0 ? pairs.join("; ") : null;
  } catch {
    return null;
  }
}

/**
 * Returns Playwright `context.addCookies()` compatible cookie objects.
 */
export function getPlaywrightCookiesForUrl(targetUrl?: string): Array<{
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: "Strict" | "Lax" | "None";
  expires?: number;
}> {
  let hostname = "";
  if (targetUrl) {
    try {
      hostname = new URL(targetUrl).hostname.toLowerCase();
    } catch {
      hostname = "";
    }
  }

  try {
    const db = getRawDb();
    const nowSec = Math.floor(Date.now() / 1000);
    const rows = db
      .prepare(
        `SELECT domain, name, value, path, secure, http_only, same_site, expires_at
         FROM domain_cookies`
      )
      .all() as Array<{
      domain: string;
      name: string;
      value: string;
      path: string;
      secure: number;
      http_only: number;
      same_site: string | null;
      expires_at: number | null;
    }>;

    const result: Array<{
      name: string;
      value: string;
      domain: string;
      path: string;
      secure: boolean;
      httpOnly: boolean;
      sameSite?: "Strict" | "Lax" | "None";
      expires?: number;
    }> = [];

    const seenKeys = new Set<string>();
    for (const r of readExternalCookieFiles()) {
      if (hostname && !isDomainMatch(r.domain, hostname)) continue;
      if (r.expiresAt && r.expiresAt > 0 && r.expiresAt < nowSec) continue;
      const key = `${r.domain}|${r.path}|${r.name}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const item: {
        name: string;
        value: string;
        domain: string;
        path: string;
        secure: boolean;
        httpOnly: boolean;
        sameSite?: "Strict" | "Lax" | "None";
        expires?: number;
      } = {
        name: r.name,
        value: r.value,
        domain: r.domain,
        path: r.path || "/",
        secure: r.sameSite === "None" ? true : Boolean(r.secure),
        httpOnly: Boolean(r.httpOnly),
      };
      if (r.sameSite) item.sameSite = r.sameSite;
      if (r.expiresAt && r.expiresAt > 0) item.expires = r.expiresAt;
      result.push(item);
    }

    for (const r of rows) {
      if (hostname && !isDomainMatch(r.domain, hostname)) continue;
      if (r.expires_at && r.expires_at > 0 && r.expires_at < nowSec) continue;
      const key = `${r.domain}|${r.path || "/"}|${r.name}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const sameSite = normalizeSameSite(r.same_site);
      const item: {
        name: string;
        value: string;
        domain: string;
        path: string;
        secure: boolean;
        httpOnly: boolean;
        sameSite?: "Strict" | "Lax" | "None";
        expires?: number;
      } = {
        name: r.name,
        value: r.value,
        domain: r.domain,
        path: r.path || "/",
        secure: sameSite === "None" ? true : Boolean(r.secure),
        httpOnly: Boolean(r.http_only),
      };
      if (sameSite) item.sameSite = sameSite;
      if (r.expires_at && r.expires_at > 0) item.expires = r.expires_at;
      result.push(item);
    }

    return result;
  } catch {
    return [];
  }
}
