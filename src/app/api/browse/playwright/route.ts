import { NextRequest, NextResponse } from "next/server";
import type { BrowseTargetType } from "@/lib/browse-persist";
import { sniffUrlWithTvBroPlaywright } from "@/lib/scraper/tvbro-agent.server";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      url,
      timeoutMs = 15000,
      ua = "tv",
      targetType = "auto",
      requirePlaybackValidation = false,
    } = body || {};

    if (!url || typeof url !== "string") {
      return NextResponse.json({ error: "URL gerekli" }, { status: 400 });
    }

    const result = await sniffUrlWithTvBroPlaywright(url, {
      timeoutMs: Number(timeoutMs) || 15000,
      ua: String(ua || "tv"),
      targetType: (targetType as BrowseTargetType) || "auto",
      followAiLinks: true,
      requirePlaybackValidation: Boolean(requirePlaybackValidation),
      sourceLabel: "TV-Bro Web Motoru (Playwright)",
    });

    if (!result.success) {
      return NextResponse.json({ error: result.error || "Playwright tarama hatası" }, { status: 400 });
    }

    return NextResponse.json(result);
  } catch (err: any) {
    return NextResponse.json(
      { error: `Playwright Yakalama Hatası: ${err?.message || "bilinmeyen"}` },
      { status: 500 }
    );
  }
}
