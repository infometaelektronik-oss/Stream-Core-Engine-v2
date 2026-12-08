export interface StreamItem {
  id: string;
  title: string;
  stream_url: string;
  proxied_url?: string;
  type: 'hls' | 'dash' | 'mp4' | 'unknown' | string;
  mime_type?: string;
  referer?: string;
  cookies?: string;
  source_page_url?: string;
  captured_at?: number;
  is_verified?: boolean;
  status?: string;
  quarantine_reason?: string | null;
  category?: string | null;
  resolution?: string | null;
  quality_tier?: string | null;
  bitrate_kbps?: number | null;
  response_ms?: number | null;
  source?: string | null;
  priority?: number;
  geo_country?: string | null;
  channel_type?: string | null;
  [key: string]: any;
}
