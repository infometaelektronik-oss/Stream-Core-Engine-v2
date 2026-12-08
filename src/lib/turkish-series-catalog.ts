export interface SeriesEpisodeItem {
  id: string;
  title: string;
  stream_url: string;
  category: string;
  type: "series";
  resolution: string;
  quality_tier: string;
  poster_image_url: string;
  source: string;
  source_website: string;
  priority: number;
  status?: string;
  quarantine_reason?: string;
}

export const TURKISH_SERIES_EPISODES: SeriesEpisodeItem[] = [
  // --- DDİZİ SAF HLS (.m3u8) GÜNCEL YERLİ DİZİ BÖLÜMLERİ (CANLI DOĞRULANMIŞ) ---
  {
    id: "ddizi-mehmed-fetihler-92",
    title: "Mehmed: Fetihler Sultanı 92. Bölüm (Full HD)",
    stream_url: "https://eu1.tabii.com/apigateway/pbr/v1/media/711826/711824.m3u8",
    category: "Yerli Dizi / Tarih & Aksiyon",
    type: "series",
    resolution: "1920x1080",
    quality_tier: "1080P",
    poster_image_url: "https://www.ddizi.tel/diziresimleri/mehmetfetihlerkapak-min.jpg",
    source: "DDizi (Saf HLS)",
    source_website: "https://www.ddizi.tel/",
    priority: 99,
    status: "active",
  },
  {
    id: "ddizi-tuzlu-kahve-11",
    title: "Tuzlu Kahve 11. Bölüm (Tek Parça HD)",
    stream_url: "https://video.twimg.com/amplify_video/2122798324575072256/pl/MbVEaJW5oIRAl6d0.m3u8?tag=29",
    category: "Yerli Dizi / Dram",
    type: "series",
    resolution: "1920x1080",
    quality_tier: "1080P",
    poster_image_url: "https://www.ddizi.tel/diziresimleri/tuzlukahvekapakmin.jpg",
    source: "DDizi (Saf HLS)",
    source_website: "https://www.ddizi.tel/",
    priority: 98,
    status: "active",
  },
  {
    id: "ddizi-anne-yarisi-08",
    title: "Anne Yarısı 8. Bölüm (Tek Parça HD)",
    stream_url: "https://video.twimg.com/amplify_video/2122794388996644864/pl/r0XAE7hcxtlAfA-E.m3u8?tag=29",
    category: "Yerli Dizi / Dram",
    type: "series",
    resolution: "1920x1080",
    quality_tier: "1080P",
    poster_image_url: "https://www.ddizi.tel/diziresimleri/anneyarisikapak.jpg",
    source: "DDizi (Saf HLS)",
    source_website: "https://www.ddizi.tel/",
    priority: 98,
    status: "active",
  },
  {
    id: "ddizi-haysiyet-10",
    title: "Haysiyet 10. Bölüm (Tek Parça HD)",
    stream_url: "https://video.twimg.com/amplify_video/2122798109075845120/pl/m4oSw5a1AIcV0ckz.m3u8?tag=29",
    category: "Yerli Dizi / Dram",
    type: "series",
    resolution: "1920x1080",
    quality_tier: "1080P",
    poster_image_url: "https://www.ddizi.tel/diziresimleri/haysiyetkapakmin.jpg",
    source: "DDizi (Saf HLS)",
    source_website: "https://www.ddizi.tel/",
    priority: 97,
    status: "active",
  },
  {
    id: "ddizi-masterchef-151",
    title: "MasterChef Türkiye 2026 151. Bölüm (Tek Parça HD)",
    stream_url: "https://video.twimg.com/amplify_video/2122763680987168769/pl/o5QMP-uvZ3LCAplw.m3u8?tag=29",
    category: "Yerli Program / Yarışma",
    type: "series",
    resolution: "1920x1080",
    quality_tier: "1080P",
    poster_image_url: "https://www.ddizi.tel/diziresimleri/masterchefturkiye.jpg",
    source: "DDizi (Saf HLS)",
    source_website: "https://www.ddizi.tel/",
    priority: 96,
    status: "active",
  },

  // --- KIZILCIK ŞERBETİ - SHOW TV (VERIFIED REAL 1080P CINER CDN STREAM) ---
  {
    id: "series-kizilcik-serbeti-145",
    title: "Kızılcık Şerbeti 145. Bölüm (Tek Parça Full HD)",
    stream_url: "https://vmcdn.ciner.com.tr/ht/2026/11/06/493A3AB6AF676625EF88892A99422B6F.m3u8",
    category: "Yerli Dizi / Dram",
    type: "series",
    resolution: "1920x1080",
    quality_tier: "1080P",
    poster_image_url: "https://mo.ciner.com.tr/video/2026/11/06/ver1793999694/493A3AB6AF676625EF88892A99422B6F_630x314.jpg",
    source: "Show TV / Gold Film",
    source_website: "https://www.showtv.com.tr/dizi/tum_bolumler/kizilcik-serbeti-sezon-5-bolum-145-izle/135935",
    priority: 98,
    status: "active",
  },
  {
    id: "series-kizilcik-serbeti-144",
    title: "Kızılcık Şerbeti 144. Bölüm (Tek Parça Full HD)",
    stream_url: "https://vmcdn.ciner.com.tr/ht/2026/10/23/D89AC53F64E17DA9D61A1A39B6B44437.m3u8",
    category: "Yerli Dizi / Dram",
    type: "series",
    resolution: "1920x1080",
    quality_tier: "1080P",
    poster_image_url: "https://mo.ciner.com.tr/video/2026/10/23/ver1793130659/D89AC53F64E17DA9D61A1A39B6B44437_1200x720.jpg",
    source: "Show TV / Gold Film",
    source_website: "https://www.showtv.com.tr/dizi/tum_bolumler/kizilcik-serbeti-sezon-5-bolum-144-izle/135617",
    priority: 97,
    status: "active",
  },

  // --- SEVDAN BİR ATEŞ - SHOW TV (VERIFIED REAL 1080P CINER CDN STREAM) ---
  {
    id: "series-sevdan-bir-ates-08",
    title: "Sevdan Bir Ateş 8. Bölüm (Tek Parça Full HD)",
    stream_url: "https://vmcdn.ciner.com.tr/ht/2026/10/28/01418A5689B618D9BA980AE927ECD0EC.m3u8",
    category: "Yerli Dizi / Dram",
    type: "series",
    resolution: "1920x1080",
    quality_tier: "1080P",
    poster_image_url: "https://mo.ciner.com.tr/video/2026/10/28/ver1793375543/01418A5689B618D9BA980AE927ECD0EC_1200x720.jpg",
    source: "Show TV / Dizi Arşivi",
    source_website: "https://www.showtv.com.tr/dizi/tum_bolumler/sevdan-bir-ates-sezon-1-bolum-8-izle/135714",
    priority: 96,
    status: "active",
  },

  // --- MUHTEMEL AŞK - SHOW TV (VERIFIED REAL 1080P CINER CDN STREAM) ---
  {
    id: "series-muhtemel-ask-19",
    title: "Muhtemel Aşk 19. Bölüm (Tek Parça Full HD)",
    stream_url: "https://vmcdn.ciner.com.tr/ht/2026/10/22/E3D94217D61051225BD8BDFAB969FE40.m3u8",
    category: "Yerli Dizi / Romantik Komedi",
    type: "series",
    resolution: "1920x1080",
    quality_tier: "1080P",
    poster_image_url: "https://mo.ciner.com.tr/video/2026/10/22/ver1792929711/E3D94217D61051225BD8BDFAB969FE40_1200x720.jpg",
    source: "Show TV / Dizi Arşivi",
    source_website: "https://www.showtv.com.tr/dizi/tum_bolumler/muhtemel-ask-sezon-1-bolum-19-izle/135580",
    priority: 95,
    status: "active",
  },

  // --- TATLI İNTİKAM - KANAL D ---
  {
    id: "series-tatli-intikam-ep01",
    title: "Tatlı İntikam 1. Bölüm (Full HD)",
    stream_url: "https://demiroren.daioncdn.net/wdaa1icvrx6m7uadvqs0dw/tatli_intikam_dizi/playlist.m3u8?app=kanald_web&ce=3",
    category: "Yerli Dizi / Romantik",
    type: "series",
    resolution: "1920x1080",
    quality_tier: "1080P",
    poster_image_url: "https://upload.wikimedia.org/wikipedia/commons/thumb/d/d4/Kanal_D_logo_2023.svg/320px-Kanal_D_logo_2023.svg.png",
    source: "Kanal D / Dizi Arşivi",
    source_website: "https://www.kanald.com.tr",
    priority: 92,
    status: "active",
  },

  // --- YERALTI / BEHZAT Ç. / EZEL / KURTLAR VADİSİ (HTML SAYFALARI KARANTİNADA — DOĞRUDAN M3U8 TARAMASI BEKLİYOR) ---
  {
    id: "series-yeralti-ep20",
    title: "Yeraltı 20. Bölüm (Tek Parça Full HD)",
    stream_url: "https://www.kanald.com.tr/diziler/yeralti/20-bolum",
    category: "Yerli Dizi / Aksiyon",
    type: "series",
    resolution: "1920x1080",
    quality_tier: "1080P",
    poster_image_url: "https://upload.wikimedia.org/wikipedia/commons/thumb/d/d4/Kanal_D_logo_2023.svg/320px-Kanal_D_logo_2023.svg.png",
    source: "Kanal D / Dizi Arşivi",
    source_website: "https://www.kanald.com.tr",
    priority: 40,
    status: "quarantined",
    quarantine_reason: "Sayfa URL'si doğrudan HLS akışı içermiyor; TV-Bro ile .m3u8 ayıklama bekleniyor",
  },
  {
    id: "series-behzatc-ep01",
    title: "Behzat Ç. 1. Bölüm (Full HD)",
    stream_url: "https://www.startv.com.tr/dizi/behzat-c-bir-ankara-polisiyesi/bolumler/1-bolum",
    category: "Yerli Dizi / Polisiye",
    type: "series",
    resolution: "1920x1080",
    quality_tier: "1080P",
    poster_image_url: "https://upload.wikimedia.org/wikipedia/commons/thumb/8/87/Star_TV_logo_2012.svg/320px-Star_TV_logo_2012.svg.png",
    source: "Star TV / Adam Film",
    source_website: "https://www.startv.com.tr",
    priority: 40,
    status: "quarantined",
    quarantine_reason: "Sayfa URL'si doğrudan HLS akışı içermiyor (Karantinada)",
  },
  {
    id: "series-ezel-ep01",
    title: "Ezel 1. Bölüm (Full HD Tek Parça)",
    stream_url: "https://www.showtv.com.tr/dizi/tanitim/ezel/1-bolum",
    category: "Yerli Dizi / Dram",
    type: "series",
    resolution: "1920x1080",
    quality_tier: "1080P",
    poster_image_url: "https://upload.wikimedia.org/wikipedia/commons/thumb/e/ee/Show_TV_logo_2021.svg/320px-Show_TV_logo_2021.svg.png",
    source: "Show TV / Ay Yapım",
    source_website: "https://www.showtv.com.tr",
    priority: 40,
    status: "quarantined",
    quarantine_reason: "Sayfa URL'si doğrudan HLS akışı içermiyor (Karantinada)",
  },
];
