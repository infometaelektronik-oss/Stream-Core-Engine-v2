import { NextRequest, NextResponse } from "next/server";
import type { BrowseTargetType } from "@/lib/browse-persist";
import { sniffUrlWithTvBroUnified } from "@/lib/scraper/tvbro-agent.server";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      url,
      timeoutMs = 15000,
      ua = "tv",
      targetType = "auto",
      mode = "auto",
      requirePlaybackValidation = false,
    } = body || {};

    if (!url || typeof url !== "string") {
      return NextResponse.json({ error: "URL gerekli" }, { status: 400 });
    }

    const validMode =
      mode === "http" || mode === "playwright" || mode === "auto" ? mode : "auto";

    const result = await sniffUrlWithTvBroUnified(url, {
      mode: validMode,
      timeoutMs: Number(timeoutMs) || 15000,
      ua: String(ua || "tv"),
      targetType: (targetType as BrowseTargetType) || "auto",
      followAiLinks: true,
      requirePlaybackValidation: Boolean(requirePlaybackValidation),
      sourceLabel:
        validMode === "http"
          ? "TV-Bro HTTP İnsan Motoru"
          : "TV-Bro Hibrit Motor (HTTP + F12 CDP)",
    });

    if (!result.success) {
      return NextResponse.json({ error: result.error || "TV-Bro tarama hatası" }, { status: 400 });
    }

    return NextResponse.json(result);
  } catch (err: any) {
    return NextResponse.json(
      { error: `TV-Bro Yakalama Hatası: ${err?.message || "bilinmeyen"}` },
      { status: 500 }
    );
  }
}
