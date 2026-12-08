export type StreamType = 'hls' | 'dash' | 'mp4' | 'unknown';

export function isPrivateOrLoopback(urlString: string): boolean {
  try {
    const url = new URL(urlString);
    const hostname = url.hostname.toLowerCase();
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '0.0.0.0') return true;
    if (hostname === '169.254.169.254' || hostname === 'metadata.google.internal') return true;
    const ipv4Regex = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
    const match = hostname.match(ipv4Regex);
    if (match) {
      const octet1 = parseInt(match[1], 10);
      const octet2 = parseInt(match[2], 10);
      if (octet1 === 10 || octet1 === 127) return true;
      if (octet1 === 192 && octet2 === 168) return true;
      if (octet1 === 172 && octet2 >= 16 && octet2 <= 31) return true;
      if (octet1 === 169 && octet2 === 254) return true;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
    return false;
  } catch {
    return true;
  }
}

export function detectStreamType(url: string, contentType = ''): StreamType {
  const cleanUrl = url.toLowerCase().split('?')[0];
  const cType = contentType.toLowerCase();
  if (
    cleanUrl.endsWith('.ts') ||
    cleanUrl.endsWith('.m4s') ||
    cleanUrl.endsWith('.aac') ||
    cleanUrl.endsWith('.js') ||
    cleanUrl.endsWith('.css') ||
    cType.includes('video/mp2t')
  ) {
    return 'unknown';
  }
  if (
    cleanUrl.endsWith('.m3u8') ||
    url.toLowerCase().includes('.m3u8?') ||
    cType.includes('application/vnd.apple.mpegurl') ||
    cType.includes('application/x-mpegurl') ||
    cType.includes('audio/mpegurl')
  ) {
    return 'hls';
  }
  if (
    cleanUrl.endsWith('.mpd') ||
    url.toLowerCase().includes('.mpd?') ||
    cType.includes('application/dash+xml')
  ) {
    return 'dash';
  }
  if (
    cleanUrl.endsWith('.mp4') ||
    cleanUrl.endsWith('.m4v') ||
    cleanUrl.endsWith('.webm') ||
    cleanUrl.endsWith('.mkv') ||
    cType.includes('video/mp4') ||
    cType.includes('video/webm')
  ) {
    return 'mp4';
  }
  return 'unknown';
}
