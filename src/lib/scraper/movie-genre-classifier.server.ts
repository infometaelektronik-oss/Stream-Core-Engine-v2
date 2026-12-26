/**
 * Movie genre classifier backed by existing Cinemeta catalog + NVIDIA NIM.
 * Persists standardized Turkish movie genres into autonomous_streams.genres.
 */
import { getRawDb } from "../db";
import { nvidiaNimChatJson, isNvidiaConfigured } from "./nvidia-nim.server";

export const STANDARD_MOVIE_GENRES = [
  "Aksiyon",
  "Bilim Kurgu",
  "Dram",
  "Komedi",
  "Korku",
  "Gerilim",
  "Macera",
  "Animasyon",
  "Fantastik",
  "Romantik",
  "Suç",
  "Gizem",
  "Aile",
  "Savaş",
  "Tarih",
  "Biyografi",
  "Belgesel",
  "Müzikal",
  "Western",
  "Spor",
] as const;

export type StandardMovieGenre = (typeof STANDARD_MOVIE_GENRES)[number];

const CANONICAL_GENRE_SET = new Set<string>(STANDARD_MOVIE_GENRES);

const EN_TO_TR_GENRE: Record<string, StandardMovieGenre> = {
  action: "Aksiyon",
  "sci-fi": "Bilim Kurgu",
  "science fiction": "Bilim Kurgu",
  "bilim-kurgu": "Bilim Kurgu",
  bilimkurgu: "Bilim Kurgu",
  drama: "Dram",
  dram: "Dram",
  comedy: "Komedi",
  komedi: "Komedi",
  horror: "Korku",
  korku: "Korku",
  thriller: "Gerilim",
  gerilim: "Gerilim",
  adventure: "Macera",
  macera: "Macera",
  animation: "Animasyon",
  animasyon: "Animasyon",
  fantasy: "Fantastik",
  fantastik: "Fantastik",
  romance: "Romantik",
  romantik: "Romantik",
  crime: "Suç",
  "suc": "Suç",
  "suç": "Suç",
  mystery: "Gizem",
  gizem: "Gizem",
  family: "Aile",
  aile: "Aile",
  war: "Savaş",
  "savas": "Savaş",
  "savaş": "Savaş",
  history: "Tarih",
  tarih: "Tarih",
  biography: "Biyografi",
  biyografi: "Biyografi",
  documentary: "Belgesel",
  belgesel: "Belgesel",
  music: "Müzikal",
  musical: "Müzikal",
  "müzikal": "Müzikal",
  "muzikal": "Müzikal",
  western: "Western",
  sport: "Spor",
  spor: "Spor",
};

export function normalizeGenreList(input: string | string[] | null | undefined): string[] {
  const parts = Array.isArray(input)
    ? input
    : String(input || "")
        .split(/[,;/|]+/)
        .map((s) => s.trim());

  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of parts) {
    const clean = raw.trim();
    if (!clean) continue;
    const mapped =
      (CANONICAL_GENRE_SET.has(clean) ? (clean as StandardMovieGenre) : undefined) ||
      EN_TO_TR_GENRE[clean.toLowerCase()];
    if (mapped && !seen.has(mapped)) {
      seen.add(mapped);
      out.push(mapped);
    }
  }
  return out.slice(0, 3);
}

function normalizeTitleKey(title: string): string {
  return (title || "")
    .toLowerCase()
    .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, "")
    .replace(/\b(?:19|20)\d{2}\b/g, "")
    .replace(/\b(?:full hd|1080p|720p|türkçe dublaj|türkçe altyazılı|izle|tek parça)\b/gi, "")
    .replace(/[^a-z0-9çğıöşü]+/g, "");
}

function inferGenresHeuristic(title: string, sourceWebsite?: string | null): string[] {
  const text = `${title} ${sourceWebsite || ""}`.toLowerCase();
  const hits: StandardMovieGenre[] = [];
  const add = (g: StandardMovieGenre) => {
    if (!hits.includes(g)) hits.push(g);
  };

  if (/(sci-fi|bilim\s*kurgu|uzay|star wars|dune|matrix|avatar|terminator|alien|cyber|robot|galaxy|galaksi|interstellar|mars|zaman makinesi|kronik|gelecek|koloni|colony|açlık oyunları|hunger games|blade runner|inception|tenet|predator|jurassic)/i.test(text)) add("Bilim Kurgu");
  if (/(harry potter|yüzüklerin efendisi|lord of the rings|fantastik|fantastic|büyü|sihir|ejderha|magic|dragon|witch|cadı|narnia|kahraman|batman|spider|örümcek|avengers|joker|x-men|wicked|frozen|aladdin|superman|thor|hulk|iron man|wonder woman|shazam|fantastic four)/i.test(text)) add("Fantastik");
  if (/(korku|horror|ruh|lanet|şeytan|demon|iblis|zombie|zombi|vampir|resident evil|scream|çığlık|conjuring|exorcist|kabus|karanlık|hayalet|ghost|evil|blood|kanlı|kan\b|saw|testere|telefon|black phone|salmokji|clayface|cadı|backrooms|hokum|it\b|annabelle)/i.test(text)) add("Korku");
  if (/(gerilim|thriller|suikast|tuzak|kaçış|escape|kayıp|missing|sır|secret|hesaplaşma|reckoning|komplo|intikam|revenge|dead|ölüm|avcı|hunter|takip|yalancı|liars|mentirosos|ikiz|twin|koruma|guarding)/i.test(text)) add("Gerilim");
  if (/(aksiyon|action|savaş|war|asker|operasyon|görev|mission|john wick|fast|hızlı|öfkeli|furious|patlama|kurşun|boks|fury|dövüş|fight|komando|keskin nişancı|sniper|tren|train|raid|kavga|kabadayı|kartalı|die hard|mad max|rambo|matrix|örümcek|spider|avengers|x-men)/i.test(text)) add("Aksiyon");
  if (/(komedi|comedy|çılgın|komik|kahkaha|güler|düğün|şaka|tatil|noel|christmas|elf|pancake|double trouble|ailece|recep|ivedik|gibi|eyvah|hababam|damat|komşu|eşşek|salak|şaban|inek)/i.test(text)) add("Komedi");
  if (/(animasyon|animation|çizgi|pixar|disney|shrek|toy story|oyuncak|minion|panda|ejderhanı|buzz|cars|arabalar|ratatouille|coco|moana|zootopia|sonic|mario|buz devri|ice age|kung fu|encanto|soul|up\b|wall-e)/i.test(text)) add("Animasyon");
  if (/(aşk|love|romantik|romance|sevgili|kalp|evlilik|hypothesis|gelin|damat|tutku|veda|ayrılık|kiss|öpücük|gönlüm|kadın isterse|karlar düşerken|snow|sugar mama|yaz evi)/i.test(text)) add("Romantik");
  if (/(suç|crime|mafya|gangster|kartel|soygun|heist|polis|detektif|dedektif|cinayet|katil|murder|killer|godfather|scarface|baba|adalet|hapishane|prison|kumarbaz|rio soygunu|wick|grey)/i.test(text)) add("Suç");
  if (/(belgesel|documentary|belgeseli|gerçek hikaye|yaşam öyküsü|doğa|tarihçe|portreler)/i.test(text)) add("Belgesel");
  if (/(savaş|war|ordu|cephesi|cephe|asker|battle|kupası|pearl harbor|dunkirk|1917|muharebe|mosquito bowl)/i.test(text)) add("Savaş");
  if (/(tarih|history|osmanlı|imparator|kral|kraliçe|hanedan|antik|roma|gladyatör|ortaçağ)/i.test(text)) add("Tarih");
  if (/(biyografi|biography|hayatı|şöhret|fame|portre|einstein|oppenheimer|elvis|bohemian|prestij|michael\b|cem karaca|tyson fury|anthony joshua)/i.test(text)) add("Biyografi");
  if (/(kovboy|western|vahşi batı|şerif|duvarın ötesi)/i.test(text)) add("Western");
  if (/(macera|adventure|yolculuk|ada|hazine|orman|keşif|dağ|okyanus|balina|whale|açlık oyunları|hunger games|harry potter|yüzüklerin)/i.test(text)) add("Macera");
  if (/(aile|family|çocuk|noel|köpek|kedi|noel baba|yılbaşı|ayşecik|anne|oğlum|yuva|evlatları|fatos|fatoş|meleği)/i.test(text)) add("Aile");
  if (/(müzikal|musical|konser|şarkı|dans|symphony|rock|cem karaca)/i.test(text)) add("Müzikal");
  if (/(spor|sport|futbol|basketbol|boks|box|f1|yarış|maraton|rocky|creed|tyson fury|joshua|kupa|bowl)/i.test(text)) add("Spor");
  if (/(gizem|mystery|ikiz|twin|kaybolan|lanet|şifre|bulmaca|dedektif|sırlar|secrets)/i.test(text)) add("Gizem");

  return hits.slice(0, 3);
}

export async function classifyMovieGenres(opts?: {
  limit?: number;
  forceAll?: boolean;
  useAi?: boolean;
}): Promise<{
  totalChecked: number;
  cinemetaMatched: number;
  aiClassified: number;
  heuristicFallback: number;
  updatedRows: number;
}> {
  const db = getRawDb();
  const limit = Math.max(1, Math.min(800, Number(opts?.limit) || 500));
  const whereMissing = opts?.forceAll ? "" : "AND (genres IS NULL OR TRIM(genres) = '')";

  const movies = db
    .prepare(
      `SELECT id, title, source_website, release_year
       FROM autonomous_streams
       WHERE type = 'movie' AND status = 'active' ${whereMissing}
       ORDER BY updated_at DESC
       LIMIT ?`
    )
    .all(limit) as Array<{
    id: string;
    title: string;
    source_website: string | null;
    release_year: number | null;
  }>;

  if (movies.length === 0) {
    return { totalChecked: 0, cinemetaMatched: 0, aiClassified: 0, heuristicFallback: 0, updatedRows: 0 };
  }

  // Load Cinemeta catalog lookup map
  const cmRows = db
    .prepare(`SELECT title, genres FROM cinemeta_catalog WHERE media_type = 'movie' AND genres IS NOT NULL`)
    .all() as Array<{ title: string; genres: string }>;

  const cmMap = new Map<string, string[]>();
  for (const r of cmRows) {
    const key = normalizeTitleKey(r.title);
    if (!key) continue;
    const norm = normalizeGenreList(r.genres);
    if (norm.length > 0 && !cmMap.has(key)) cmMap.set(key, norm);
  }

  const updateStmt = db.prepare(`UPDATE autonomous_streams SET genres = ? WHERE id = ?`);

  let cinemetaMatched = 0;
  let aiClassified = 0;
  let heuristicFallback = 0;
  let updatedRows = 0;

  const remaining: typeof movies = [];
  for (const m of movies) {
    const key = normalizeTitleKey(m.title);
    const cmGenres = key ? cmMap.get(key) : undefined;
    if (cmGenres && cmGenres.length > 0) {
      updateStmt.run(cmGenres.join(", "), m.id);
      cinemetaMatched++;
      updatedRows++;
    } else {
      remaining.push(m);
    }
  }

  // Deduplicate remaining titles before AI classification so we minimize API calls
  const uniqueByKey = new Map<string, { title: string; release_year: number | null; rows: typeof remaining }>();
  for (const m of remaining) {
    const k = normalizeTitleKey(m.title) || m.id;
    const entry = uniqueByKey.get(k);
    if (entry) entry.rows.push(m);
    else uniqueByKey.set(k, { title: m.title, release_year: m.release_year, rows: [m] });
  }
  const uniqueList = Array.from(uniqueByKey.values());

  // Opt-in single bounded AI pass (default false so API returns immediately)
  const aiResults = new Map<string, string[]>();
  const useAi = opts?.useAi === true;
  if (useAi && isNvidiaConfigured() && uniqueList.length > 0) {
    const batch = uniqueList.slice(0, 50);
    const listText = batch
      .map((m, idx) => `${idx + 1}. ${m.title}${m.release_year ? ` (${m.release_year})` : ""}`)
      .join("\n");

    const systemPrompt = `Film türü sınıflandırıcısısın. YALNIZCA şu listeden her film için 1-3 tür seç: ${STANDARD_MOVIE_GENRES.join(", ")}. Yanıt sadece JSON: {"items":[{"i":1,"g":["Bilim Kurgu","Aksiyon"]}]}`;

    const res = await nvidiaNimChatJson<{ items?: Array<{ i: number; g: string[] }> }>({
      systemPrompt,
      userPrompt: listText,
      timeoutMs: 14_000,
      maxTokens: 1600,
      maxRateWaitMs: 2500,
      fallbackModels: ["nvidia/nemotron-3.5-lightning-30b-a3b"],
    });

    const items = res?.data?.items;
    if (Array.isArray(items)) {
      for (const item of items) {
        const idx = Number(item?.i) - 1;
        const entry = batch[idx];
        if (!entry || !Array.isArray(item?.g)) continue;
        const norm = normalizeGenreList(item.g);
        if (norm.length > 0) {
          for (const row of entry.rows) {
            aiResults.set(row.id, norm);
          }
        }
      }
    }
  }

  for (const m of remaining) {
    const fromAi = aiResults.get(m.id);
    if (fromAi && fromAi.length > 0) {
      updateStmt.run(fromAi.join(", "), m.id);
      aiClassified++;
      updatedRows++;
      continue;
    }
    const heur = inferGenresHeuristic(m.title, m.source_website);
    if (heur.length > 0) {
      updateStmt.run(heur.join(", "), m.id);
      heuristicFallback++;
      updatedRows++;
    } else {
      updateStmt.run("Dram", m.id);
      heuristicFallback++;
      updatedRows++;
    }
  }

  return {
    totalChecked: movies.length,
    cinemetaMatched,
    aiClassified,
    heuristicFallback,
    updatedRows,
  };
}

export function getMovieGenreCounts(whereConditionSql: string): Array<{ name: string; count: number }> {
  const db = getRawDb();
  const rows = db
    .prepare(
      `SELECT genres FROM autonomous_streams WHERE ${whereConditionSql} AND type = 'movie' AND genres IS NOT NULL AND TRIM(genres) != ''`
    )
    .all() as Array<{ genres: string }>;

  const counts = new Map<string, number>();
  for (const r of rows) {
    const seen = new Set<string>();
    for (const part of String(r.genres || "").split(",")) {
      const g = part.trim();
      if (g && CANONICAL_GENRE_SET.has(g) && !seen.has(g)) {
        seen.add(g);
        counts.set(g, (counts.get(g) || 0) + 1);
      }
    }
  }

  return Array.from(counts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "tr"));
}
