/**
 * Shared URL, domain, and source blocklist for Core Stream Engine.
 * Enforces permanent exclusion of archive.org / Arşiv Sinema, placeholder media
 * (e.g. Tears of Steel), non-media GitHub repository navigation tabs, and
 * non-playable watch/embed traps.
 */

const GITHUB_NON_MEDIA_SUBPATHS = new Set([
  "security",
  "pulse",
  "forks",
  "projects",
  "issues",
  "pulls",
  "actions",
  "wiki",
  "commits",
  "graphs",
  "stargazers",
  "watchers",
  "releases",
  "tags",
  "activity",
  "discussions",
  "insights",
  "network",
  "community",
  "settings",
  "labels",
  "milestones",
  "branches",
  "packages",
  "deployments",
]);

const NON_PLAYABLE_EMBED_FRAGMENTS = [
  "youtube.com/watch",
  "youtu.be/",
  "youtube.com/embed/",
  "setplay.sbs/player",
  "setplay.sbs/embed",
  "setplay.skin/player",
  "setplay.skin/embed",
  "setfilmizle.nl/player",
  "ok.ru/videoembed",
  "vk.com/video_ext.php",
  "dailymotion.com/embed",
  "vimeo.com/video/",
];

const PLACEHOLDER_MEDIA_FRAGMENTS = [
  "tears_of_steel",
  "tears-of-steel",
  "big_buck_bunny",
  "sintel-trailer",
  "elephants_dream",
];

export function isArchiveOrPlaceholderSource(
  url?: string | null,
  source?: string | null,
  category?: string | null,
  id?: string | null
): boolean {
  const u = (url || "").trim().toLowerCase();
  const s = (source || "").trim().toLowerCase();
  const c = (category || "").trim().toLowerCase();
  const ident = (id || "").trim().toLowerCase();

  if (
    u.includes("archive.org") ||
    u.includes("web.archive.org") ||
    u.includes("ia60") ||
    u.includes("ia80") ||
    u.includes("ia90")
  ) {
    if (u.includes("archive.org")) return true;
  }

  for (const frag of PLACEHOLDER_MEDIA_FRAGMENTS) {
    if (u.includes(frag)) return true;
  }

  if (
    s.includes("arşiv sinema") ||
    s.includes("arsiv sinema") ||
    s.includes("archive.org") ||
    c.includes("arşiv sinema") ||
    c.includes("arsiv sinema") ||
    ident.startsWith("archive-")
  ) {
    return true;
  }

  return false;
}

export function isNonMediaGithubUrl(url: string): boolean {
  const raw = (url || "").trim();
  if (!raw) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") {
    return false;
  }
  const pathname = parsed.pathname.toLowerCase();
  // Allow raw/blob/tree direct files or m3u/json/txt lists
  if (
    pathname.includes("/raw/") ||
    pathname.endsWith(".m3u") ||
    pathname.endsWith(".m3u8") ||
    pathname.endsWith(".json") ||
    pathname.endsWith(".txt")
  ) {
    return false;
  }
  const parts = pathname.split("/").filter(Boolean);
  // /owner/repo/<tab>
  if (parts.length >= 3 && GITHUB_NON_MEDIA_SUBPATHS.has(parts[2])) {
    return true;
  }
  // Also reject deep /blob/ or /tree/ unless it points to media list extensions
  if (parts.length >= 3 && (parts[2] === "stargazers" || parts[2] === "network" || parts[2] === "forks")) {
    return true;
  }
  return false;
}

export function isNonPlayableEmbedUrl(url: string): boolean {
  const u = (url || "").trim().toLowerCase();
  if (!u) return true;
  for (const frag of NON_PLAYABLE_EMBED_FRAGMENTS) {
    if (u.includes(frag)) return true;
  }
  return false;
}

export function isBlockedMediaDomainOrUrl(
  url?: string | null,
  source?: string | null,
  category?: string | null,
  id?: string | null
): boolean {
  const u = (url || "").trim();
  if (isArchiveOrPlaceholderSource(u, source, category, id)) {
    return true;
  }
  if (u && isNonMediaGithubUrl(u)) {
    return true;
  }
  const lower = u.toLowerCase();
  if (
    lower.includes("accounts.google.com") ||
    lower.includes("facebook.com/login") ||
    lower.includes("twitter.com/intent") ||
    lower.includes("x.com/intent") ||
    lower.includes("t.me/share")
  ) {
    return true;
  }
  return false;
}

export function isPlayableDirectStreamUrl(url: string): boolean {
  const u = (url || "").trim().toLowerCase();
  if (!u || (!u.startsWith("http://") && !u.startsWith("https://"))) return false;
  if (isBlockedMediaDomainOrUrl(u)) return false;
  if (isNonPlayableEmbedUrl(u)) return false;

  if (
    u.includes(".m3u8") ||
    u.includes(".mpd") ||
    u.includes(".mp4") ||
    u.includes(".mkv") ||
    u.includes(".webm") ||
    u.includes(".ts") ||
    u.includes(".aac") ||
    u.includes(".mp3") ||
    u.includes("/live/") ||
    u.includes("/movie/") ||
    u.includes("/series/") ||
    u.includes("get.php?") ||
    u.includes("playlist.m3u") ||
    u.includes("manifest")
  ) {
    return true;
  }
  return false;
}
