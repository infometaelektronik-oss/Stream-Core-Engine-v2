import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCookieImportPayload,
  importCookiesToVault,
  getCookieVaultSummary,
  getCookieHeaderForUrl,
  getPlaywrightCookiesForUrl,
  deleteCookiesForDomain,
} from "./cookie-vault.server";

test("parseCookieImportPayload parses Netscape, #HttpOnly_, Cookie-Editor JSON, and truncated mixed pastes", () => {
  const sample = `# Netscape HTTP Cookie File
.puhutv.com\tTRUE\t/\tTRUE\t1899999999\t__gpi\tUID=test123
#HttpOnly_.ddizi.tel\tTRUE\t/\tTRUE\t1899999999\tPHPSESSID\tsess_abc_999
tvplus.com.tr\tFALSE\t/\tFALSE\t1899999999\tepgUrl\thttps://epg.tvplus.com.tr
#HttpOnly_.youtube.com\tTRUE\t/\tFALSE\t1899999999\tHSID\tAqjgd123[
[
  {
    "name": "token_tv",
    "value": "val_secret_777",
    "domain": ".tvplus.com.tr",
    "path": "/",
    "secure": true,
    "httpOnly": true,
    "sameSite": "no_restriction",
    "expirationDate": 1899999999
  },
  {
    "name": "truncated_partial",`;

  const parsed = parseCookieImportPayload(sample);
  assert.ok(parsed.some((c) => c.domain === ".puhutv.com" && c.name === "__gpi" && c.value === "UID=test123"));
  assert.ok(parsed.some((c) => c.domain === ".ddizi.tel" && c.name === "PHPSESSID" && c.httpOnly === true));
  assert.ok(parsed.some((c) => c.domain === ".tvplus.com.tr" && c.name === "token_tv" && c.sameSite === "None"));
  const hsid = parsed.find((c) => c.name === "HSID");
  assert.equal(hsid?.value, "Aqjgd123");
});

test("Cookie Vault stores, masks values in summary, matches URLs, converts to Playwright, and deletes cleanly", () => {
  const testDom = ".examplevodtest.com";
  deleteCookiesForDomain(testDom);

  const raw = `.examplevodtest.com\tTRUE\t/\tTRUE\t1899999999\tsession_tok\tsuper_secret_value_xyz
#HttpOnly_.examplevodtest.com\tTRUE\t/\tFALSE\t1899999999\tauth_id\t42`;

  const imported = importCookiesToVault(raw);
  assert.equal(imported.importedCount, 2);

  const summary = getCookieVaultSummary();
  const entry = summary.domains.find((d) => d.domain === "examplevodtest.com");
  assert.ok(entry);
  assert.equal(entry.cookieCount, 2);
  assert.ok(entry.cookieNames.includes("session_tok"));
  assert.equal(JSON.stringify(summary).includes("super_secret_value_xyz"), false);

  const header = getCookieHeaderForUrl("https://www.examplevodtest.com/dizi-izle");
  assert.ok(header?.includes("session_tok=super_secret_value_xyz"));
  assert.ok(header?.includes("auth_id=42"));

  const pwCookies = getPlaywrightCookiesForUrl("https://www.examplevodtest.com/dizi-izle");
  assert.equal(pwCookies.length, 2);
  assert.equal(pwCookies.find((c) => c.name === "auth_id")?.httpOnly, true);

  const removed = deleteCookiesForDomain("examplevodtest.com");
  assert.equal(removed, 2);
  assert.equal(getCookieHeaderForUrl("https://www.examplevodtest.com/"), null);
});
