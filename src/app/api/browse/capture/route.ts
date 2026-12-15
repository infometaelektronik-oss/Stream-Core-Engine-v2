import { NextRequest, NextResponse } from "next/server";
import {
  persistCapturedStreamToDb,
  listTvBroDbStreams,
  deleteTvBroStreams,
  isNonMediaTrapUrl,
  type BrowseTargetType,
} from "@/lib/browse-persist";
import { validateStream, isAudioOnlyOrSubVariantUrl } from "@/lib/scraper/validate.server";
import { normalizeVodQualityFields } from "@/lib/scraper/vod-quality.server";

export interface CapturedStream {
  id: string;
  url: string;
  type: "hls" | "dash" | "mp4" | "other";
  title?: string;
  category?: string;
  persistedType?: "live_tv" | "movie" | "series" | "news";
  referer?: string;
  cookies?: string;
  userAgent?: string;
  mimeType?: string;
  timestamp: string;
  dbSynced?: boolean;
}

const globalCaptureStore = new Map<string, CapturedStream>();

export async function GET() {
  const dbRows = listTvBroDbStreams(60);
  const merged = new Map<string, CapturedStream>();

  for (const s of globalCaptureStore.values()) {
    merged.set(s.url, s);
  }
  for (const row of dbRows) {
    const existing = merged.get(row.url);
    merged.set(row.url, {
      id: row.id,
      url: row.url,
      type: (row.type as any) || "hls",
      title: row.title,
      category: row.category,
      referer: row.referer,
      cookies: row.cookies,
      userAgent: row.userAgent,
      timestamp: existing?.timestamp || row.timestamp,
      dbSynced: true,
    });
  }

  const streams = Array.from(merged.values()).sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );

  return NextResponse.json({
    streams,
    total: streams.length,
    dbCount: dbRows.length,
  });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      url,
      type,
      title,
      referer,
      cookies,
      userAgent,
      mimeType,
      targetType,
    } = body || {};

    if (!url || typeof url !== "string" || isNonMediaTrapUrl(url) || isAudioOnlyOrSubVariantUrl(url)) {
      return NextResponse.json(
        { error: "Geçersiz veya yakalamaya uygun olmayan medya URL'si" },
        { status: 400 }
      );
    }

    const lower = url.toLowerCase();
    const mimeLower = String(mimeType || "").toLowerCase();
    const detectedType: CapturedStream["type"] =
      type ||
      (lower.includes(".m3u8") ||
      mimeLower.includes("mpegurl") ||
      /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(lower)
        ? "hls"
        : lower.includes(".mpd") || mimeLower.includes("dash+xml")
        ? "dash"
        : lower.includes(".mp4") || lower.includes(".webm")
        ? "mp4"
        : "other");

    const val = await validateStream(url, referer).catch(() => null);
    if (val?.isAudioOnly) {
      return NextResponse.json(
        { error: "Ses-only alt parça yakalanmadı (Master oynatma listesi bekleniyor)" },
        { status: 400 }
      );
    }
    const q = val ? normalizeVodQualityFields(val) : null;

    const persisted = persistCapturedStreamToDb({
      url,
      title,
      referer,
      cookies,
      userAgent,
      mimeType,
      type: detectedType,
      targetType: (targetType as BrowseTargetType) || "auto",
      quality: q?.qualityTier,
      resolution: q?.resolution,
      bitrateKbps: val?.bitrateKbps ?? null,
      variants: val?.variants ?? [],
      responseMs: val?.responseMs ?? 180,
      source: "TV-Bro Web Motoru",
    });

    const stream: CapturedStream = {
      id: persisted?.id || Buffer.from(url).toString("base64").slice(0, 24),
      url,
      type: detectedType,
      title: persisted?.persistedTitle || title || "Yakalanan Akış",
      category: persisted?.persistedCategory,
      persistedType: persisted?.persistedType,
      referer,
      cookies,
      userAgent,
      mimeType,
      timestamp: new Date().toISOString(),
      dbSynced: Boolean(persisted),
    };

    globalCaptureStore.set(url, stream);

    return NextResponse.json({
      success: true,
      stream,
      dbSynced: Boolean(persisted),
      total: Math.max(globalCaptureStore.size, listTvBroDbStreams(60).length),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
}

export async function DELETE(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id");
  if (id) {
    for (const [key, val] of globalCaptureStore.entries()) {
      if (val.id === id) globalCaptureStore.delete(key);
    }
    deleteTvBroStreams(id);
  } else {
    globalCaptureStore.clear();
    deleteTvBroStreams();
  }
  return NextResponse.json({ success: true, total: 0 });
}
