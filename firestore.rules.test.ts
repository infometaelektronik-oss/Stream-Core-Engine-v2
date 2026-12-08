import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const blueprint = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "firebase-blueprint.json"), "utf-8"));
const rulesText = fs.readFileSync(path.resolve(process.cwd(), "firestore.rules"), "utf-8");

const ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function validateAgainstBlueprint(entityName: string, docId: string, payload: Record<string, unknown>): boolean {
  if (!ID_RE.test(docId)) return false;
  const def = blueprint.entities[entityName];
  if (!def) return false;
  const required: string[] = def.required || [];
  const allowed = Object.keys(def.properties || {});
  for (const r of required) {
    if (!(r in payload)) return false;
  }
  for (const k of Object.keys(payload)) {
    if (!allowed.includes(k)) return false;
    const prop = def.properties[k];
    const val = payload[k];
    if (prop.type === "string") {
      if (typeof val !== "string") return false;
      if (typeof prop.minLength === "number" && val.length < prop.minLength) return false;
      if (typeof prop.maxLength === "number" && val.length > prop.maxLength) return false;
      if (prop.pattern && !new RegExp(prop.pattern).test(val)) return false;
      if (prop.enum && !prop.enum.includes(val)) return false;
    } else if (prop.type === "number") {
      if (typeof val !== "number" || !Number.isFinite(val) || val < 0) return false;
    }
  }
  return true;
}

describe("firestore.rules Dirty Dozen & Blueprint Invariants", () => {
  it("contains default-deny catch-all and enforces verified email + all blueprint collections", () => {
    assert.ok(rulesText.includes("rules_version = '2';"));
    assert.ok(rulesText.includes("allow read, write: if false;"));
    assert.ok(rulesText.includes("request.auth.token.email_verified == true"));
    for (const collectionPath of Object.keys(blueprint.firestore)) {
      const segment = collectionPath.split("/").filter(Boolean)[0];
      assert.ok(rulesText.includes(`match /${segment}/`), `Missing match block for ${collectionPath}`);
    }
  });

  it("rejects Dirty Dozen adversarial payloads via blueprint & rule invariants", () => {
    // 1. Self-role escalation check in rules
    assert.ok(rulesText.includes("(incoming().role == 'user' || isAdmin())"));
    // 2. Ghost / shadow field rejection
    assert.equal(
      validateAgainstBlueprint("UserFavoriteStream", "fav_1", {
        ownerId: "user_1",
        streamId: "trt_1",
        title: "TRT 1 HD",
        mediaType: "live_tv",
        category: "Ulusal",
        qualityTier: "1080P",
        streamUrl: "https://tv-trt1.medya.trt.com.tr/master.m3u8",
        createdAt: "2026-12-06T00:00:00Z",
        isVerified: true,
      }),
      false
    );
    // 3. Unbounded string rejection (Denial of Wallet)
    assert.equal(
      validateAgainstBlueprint("UserPlaylistPreset", "preset_1", {
        ownerId: "user_1",
        name: "A".repeat(250),
        filterType: "live_tv",
        qualityFilter: "1080P",
        createdAt: "2026-12-06T00:00:00Z",
        updatedAt: "2026-12-06T00:00:00Z",
      }),
      false
    );
    // 4. ID poisoning rejection
    assert.equal(
      validateAgainstBlueprint("UserFavoriteStream", "bad..id/slash", {
        ownerId: "user_1",
        streamId: "trt_1",
        title: "TRT 1 HD",
        mediaType: "live_tv",
        category: "Ulusal",
        qualityTier: "1080P",
        streamUrl: "https://tv-trt1.medya.trt.com.tr/master.m3u8",
        createdAt: "2026-12-06T00:00:00Z",
      }),
      false
    );
    // 5. Invalid streamUrl scheme (javascript: / ftp:) rejection
    assert.equal(
      validateAgainstBlueprint("UserFavoriteStream", "fav_2", {
        ownerId: "user_1",
        streamId: "trt_1",
        title: "TRT 1 HD",
        mediaType: "live_tv",
        category: "Ulusal",
        qualityTier: "1080P",
        streamUrl: "javascript:alert(1)",
        createdAt: "2026-12-06T00:00:00Z",
      }),
      false
    );
    // 6. Valid payload succeeds
    assert.equal(
      validateAgainstBlueprint("UserFavoriteStream", "fav_ok_1", {
        ownerId: "user_1",
        streamId: "trt_1",
        title: "TRT 1 HD",
        mediaType: "live_tv",
        category: "Ulusal",
        qualityTier: "1080P",
        streamUrl: "https://tv-trt1.medya.trt.com.tr/master.m3u8",
        createdAt: "2026-12-06T00:00:00Z",
      }),
      true
    );
  });
});
