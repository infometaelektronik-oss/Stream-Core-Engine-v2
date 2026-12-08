import type { Request, Response } from "express";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export function toNextRequest(req: Request): Request & any {
  const protocol = req.protocol || "http";
  const host = req.get("host") || "localhost:3000";
  const url = new URL(req.originalUrl || req.url, `${protocol}://${host}`);

  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (k.toLowerCase() === "content-length") continue;
    if (Array.isArray(v)) {
      v.forEach((val) => headers.append(k, val));
    } else if (v !== undefined) {
      headers.set(k, v);
    }
  }

  let body: string | undefined = undefined;
  if (req.method !== "GET" && req.method !== "HEAD" && req.body !== undefined) {
    const ct = String(req.headers["content-type"] || "").toLowerCase();
    if (typeof req.body === "string") {
      body = req.body;
    } else if (ct.includes("application/x-www-form-urlencoded") && typeof req.body === "object" && req.body !== null) {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(req.body as Record<string, any>)) {
        if (Array.isArray(v)) {
          v.forEach((item) => sp.append(k, String(item ?? "")));
        } else {
          sp.append(k, String(v ?? ""));
        }
      }
      body = sp.toString();
    } else {
      body = JSON.stringify(req.body);
    }
  }

  const webReq = new globalThis.Request(url.toString(), {
    method: req.method,
    headers,
    body,
  });

  return Object.assign(webReq, { nextUrl: url });
}

export async function sendNextResponse(webRes: globalThis.Response, res: Response) {
  res.status(webRes.status);
  webRes.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    // Skip hop-by-hop and decompressed encoding headers so Express does not double-decode or hang
    if (
      lower === "transfer-encoding" ||
      lower === "content-encoding" ||
      lower === "content-length" ||
      lower === "connection"
    ) {
      return;
    }
    res.setHeader(key, value);
  });

  if (webRes.status === 204 || webRes.status === 304 || !webRes.body) {
    res.end();
    return;
  }

  try {
    const nodeStream = Readable.fromWeb(webRes.body as any);
    await pipeline(nodeStream, res);
  } catch (err: any) {
    if (!res.headersSent) {
      const buf = Buffer.from(await webRes.arrayBuffer());
      res.send(buf);
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}

export function adaptRoute(handler: (req: any) => Promise<globalThis.Response>) {
  return async (req: Request, res: Response) => {
    try {
      const webReq = toNextRequest(req);
      const webRes = await handler(webReq);
      await sendNextResponse(webRes, res);
    } catch (err: any) {
      if (!res.headersSent) {
        res.status(500).json({ error: err?.message || "Adapter Error" });
      }
    }
  };
}
