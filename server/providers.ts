import {
  DEFAULT_SEARCH_OPTIONS,
  LANGUAGE_LABELS,
  type ExpansionResult,
  type MediaFocus,
  type ReferenceImage,
  type SearchFacet,
  type SearchLanguage,
  type SearchOptions,
  type SourceId,
} from '../src/types/reference.ts';

const USER_AGENT = 'RefAtlasArtistReferenceTool/1.0 (https://refatlas.local)';

const WIKI_ICON_EXCLUSION_RE =
  /(commons-logo|ambox|flag_of_|symbol_|question_book|edit-|nuvola_|folder_hexagonal|loudspeaker|wiki_letter|crystal_clear|gnome-|disambig|padlock|wikimedia-logo|wikisource|wikiquote|wiktionary|portal-puzzle|increase|decrease|steady|star_full|star_empty|red_pog|blue_pog|coat_of_arms|blason|wappen|escudo|map_of_|locator_map|blank_map|distribution_map|range_map|location_map|world_map|wordmark|autograph|signature|auction|banknote|timeline|pictogram|emoji|\.svg$|\.djvu$|\.pdf$|\.tiff?$)/i;

const NDL_TEXT_JUNK_RE =
  /(彙報|年報|月報|報告書|統計|目録|名簿|要覧|議事録|精粋|公報|官報|規約|決算|予算|条約|議会|規則|職員録|案内記|便覧|調査書|紀要|会報|号外|研究|物語|に就て|について|大観|講座|講義|概説|入門|必携|全書|叢書|随筆|小説|文庫|新書|伝記|評伝)/;

const LOW_VALUE_BOOK_RE = /(大全集|全集|漫画集|第\d+[巻冊号編]|Vol\.\s*\d+)/i;

const STOPWORDS_EN = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'view',
  'full',
  'image',
  'photo',
  'file',
  'jpg',
  'jpeg',
  'png',
  'webp',
  'picture',
  'art',
  'object',
  'detail',
  'historical',
  'texture',
  'front',
  'back',
  'side',
  'close',
]);

function stripHtml(input?: string): string | undefined {
  if (!input) return undefined;
  const cleaned = input.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > 240 ? `${cleaned.slice(0, 237)}...` : cleaned || undefined;
}

function extractTokens(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/['"`「」『』（）()［］\[\]、。.,/\\:;|!?]+/g, ' ')
    .trim();
  if (!cleaned) return [];

  const tokens = new Set<string>();
  for (const part of cleaned.split(/\s+/)) {
    if (!part) continue;
    // Split Japanese particles between kanji/kana chunks
    const subParts = part.split(/[のとをにがでへや]+/).filter(Boolean);
    for (const sub of subParts.length > 0 ? subParts : [part]) {
      const isAscii = /^[a-z0-9-]+$/.test(sub);
      if (isAscii) {
        if (sub.length >= 3 && !STOPWORDS_EN.has(sub)) {
          tokens.add(sub);
          if (sub === 'armor') tokens.add('armour');
          if (sub === 'armour') tokens.add('armor');
          if (sub === 'color') tokens.add('colour');
          if (sub === 'colour') tokens.add('color');
          if (sub.endsWith('s') && sub.length > 4) tokens.add(sub.slice(0, -1));
        }
      } else if (sub.length >= 1) {
        // Keep single kanji (猫, 鎧, 雲, 刀) and multi-char Japanese words, skip 1-char hiragana
        if (sub.length === 1 && /^[\u3040-\u309f]$/.test(sub)) continue;
        tokens.add(sub);
      }
    }
  }
  return Array.from(tokens);
}

// Concurrency limiter for Wikimedia / Wikipedia API calls to avoid 429/empty responses
let wikiInFlight = 0;
const wikiWaitQueue: Array<() => void> = [];

async function runWithWikiLimit<T>(fn: () => Promise<T>): Promise<T> {
  if (wikiInFlight >= 4) {
    await new Promise<void>((resolve) => {
      wikiWaitQueue.push(resolve);
    });
  }
  wikiInFlight += 1;
  try {
    return await fn();
  } finally {
    wikiInFlight -= 1;
    const next = wikiWaitQueue.shift();
    if (next) next();
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs = 5500,
  extraHeaders?: Record<string, string>,
): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
          ...extraHeaders,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if ((res.status === 429 || res.status === 503) && attempt === 0) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    }
  }
  return null;
}

interface CandidateImage extends ReferenceImage {
  _trustedArticle?: boolean;
}

export interface RelevanceContext {
  originalQuery: string;
  primaryJapanese: string;
  primaryEnglish: string;
  coreJaTokens: string[];
  coreEnTokens: string[];
  allPositiveTokens: string[];
  negativeTerms: string[];
}

const asciiRegexCache = new Map<string, RegExp>();

function haystackMatchesTerm(haystack: string, term: string): boolean {
  if (!haystack || !term) return false;
  if (/^[a-z0-9-]+$/.test(term)) {
    let re = asciiRegexCache.get(term);
    if (!re) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:s|es)?(?:$|[^a-z0-9])`, 'i');
      asciiRegexCache.set(term, re);
    }
    return re.test(haystack);
  }
  return haystack.includes(term);
}

export function buildRelevanceContext(
  rawQuery: string,
  expansion?: ExpansionResult | null,
  excludeTerms = '',
): RelevanceContext {
  const userExcludes = excludeTerms
    .split(/[\s,、]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const originalQuery = rawQuery.trim();
  const primaryJapanese = expansion?.primaryJapanese?.trim() || originalQuery;
  const primaryEnglish = expansion?.primaryEnglish?.trim() || originalQuery;

  const rawCoreJaTokens = [
    ...extractTokens(originalQuery),
    ...extractTokens(primaryJapanese),
    ...(expansion?.japaneseTerms || []).flatMap((t) => extractTokens(t)),
  ];
  const multiCharJa = rawCoreJaTokens.filter((t) => t.length >= 2);
  // Only retain 1-character Japanese tokens (e.g. 猫) if the user typed a 1-char query
  // or if no multi-character Japanese tokens exist; prevents "帯" matching "携帯"/"熱帯魚".
  const filteredCoreJa =
    originalQuery.length <= 1 || multiCharJa.length === 0 ? rawCoreJaTokens : multiCharJa;
  const coreJaSet = new Set<string>(filteredCoreJa);

  const coreEnSet = new Set<string>([
    ...extractTokens(primaryEnglish),
    ...(expansion?.facets.slice(0, 3) || []).flatMap((f) => extractTokens(f.queryEn)),
  ]);

  const allSet = new Set<string>([
    ...coreJaSet,
    ...coreEnSet,
    ...(expansion?.facets || []).flatMap((f) => [
      ...extractTokens(f.queryJa).filter((t) => originalQuery.length <= 1 || t.length >= 2),
      ...extractTokens(f.queryEn),
    ]),
  ]);

  const birdQuery =
    ['鷲', '鷹', '鳥', '翼', '羽', 'eagle', 'hawk', 'owl', 'bird', 'raptor', 'feather'].some((t) =>
      originalQuery.toLowerCase().includes(t) || primaryEnglish.toLowerCase().includes(t),
    ) &&
    !['機', '飛行機', '戦闘機', 'aircraft', 'airplane', 'fighter', 'jet'].some((t) =>
      originalQuery.toLowerCase().includes(t),
    );

  const birdAircraftExcludes = birdQuery
    ? [
        'f-14',
        'f-15',
        'f-16',
        'f-22',
        'f-35',
        'b-26',
        'agm-28',
        'tomcat',
        'corsair',
        'aircraft',
        'airplane',
        'airliner',
        'fighter',
        'air force',
        'squadron',
        'discovery center',
        'clipper ship',
        'sailing card',
        'wings of eagles',
      ]
    : [];

  const negativeTerms = Array.from(
    new Set([...(expansion?.negativeTerms || []), ...userExcludes, ...birdAircraftExcludes]),
  );

  return {
    originalQuery,
    primaryJapanese,
    primaryEnglish,
    coreJaTokens: Array.from(coreJaSet),
    coreEnTokens: Array.from(coreEnSet),
    allPositiveTokens: Array.from(allSet),
    negativeTerms,
  };
}

function countTokenHits(haystack: string, tokens: string[]): number {
  if (!haystack || tokens.length === 0) return 0;
  let hits = 0;
  for (const tok of tokens) {
    if (haystackMatchesTerm(haystack, tok)) hits += 1;
  }
  return hits;
}

interface JapanSearchResponse {
  list?: Array<{
    id: string;
    common?: {
      title?: string;
      description?: string;
      provider?: string;
      database?: string;
      linkUrl?: string;
      contentsRightsType?: string;
      thumbnailUrl?: string[];
      contentsUrl?: string[];
    };
  }>;
}

async function searchJapanSearch(
  query: string,
  facet: SearchFacet,
  expandAngles: boolean,
  page: number,
  limit = 14,
  dbFilter?: 'dignl' | 'cobas' | 'arc_nishikie',
  coreTokens: string[] = [],
): Promise<CandidateImage[]> {
  const from = (page - 1) * limit;
  const params = new URLSearchParams({
    keyword: query,
    'f-contents': 'thumb',
    size: String(limit),
    from: String(from),
  });
  if (dbFilter) {
    params.set('f-db', dbFilter);
  }

  const data = await fetchJsonWithTimeout<JapanSearchResponse>(
    `https://jpsearch.go.jp/api/item/search/jps-cross?${params.toString()}`,
    5500,
  );
  if (!data?.list) return [];

  const tokensToCheck = coreTokens.length > 0 ? coreTokens : extractTokens(query);
  const results: CandidateImage[] = [];

  for (const item of data.list) {
    const c = item.common;
    if (!c) continue;

    const baseTitle = c.title?.trim() || query;
    const desc = stripHtml(c.description);
    if (NDL_TEXT_JUNK_RE.test(baseTitle)) continue;

    const fullCandidates = (c.contentsUrl || []).filter((u) => u.startsWith('https://'));
    const thumbCandidates = (c.thumbnailUrl || []).filter((u) => u.startsWith('https://'));
    const urls = fullCandidates.length > 0 ? fullCandidates : thumbCandidates;
    if (urls.length === 0) continue;

    const titleMatchesCore = countTokenHits(baseTitle.toLowerCase(), tokensToCheck) > 0;
    const descMatchesCore = desc
      ? countTokenHits(desc.toLowerCase(), tokensToCheck) > 0
      : false;
    if (!titleMatchesCore && !descMatchesCore) continue;

    const isNdl = dbFilter === 'dignl' || c.database === 'dignl';
    const isCobas = dbFilter === 'cobas' || c.database === 'cobas';
    const sourceId: SourceId = isNdl ? 'ndl' : isCobas ? 'cobas' : 'jpsearch';
    const baseSourceName = isNdl
      ? '国立国会図書館デジタルコレクション'
      : isCobas
        ? c.provider
          ? `ColBase (${c.provider})`
          : '国立文化財機構 ColBase'
        : c.provider
          ? `ジャパンサーチ (${c.provider})`
          : 'ジャパンサーチ';

    // Only expand multiple angles (up to 3) when the item title itself matches core subject
    const maxAngles = expandAngles && titleMatchesCore ? Math.min(urls.length, 3) : 1;
    for (let idx = 0; idx < maxAngles; idx += 1) {
      const fullUrl = urls[idx];
      const thumbUrl = thumbCandidates[idx] || fullUrl;
      const title = maxAngles > 1 ? `${baseTitle} (${idx + 1}/${maxAngles})` : baseTitle;

      results.push({
        id: `${sourceId}-${item.id}-${idx}`,
        title,
        thumbUrl,
        fullUrl,
        fallbackUrl: thumbCandidates[0] || thumbUrl,
        sourceUrl:
          c.linkUrl || `https://jpsearch.go.jp/item/${encodeURIComponent(item.id)}`,
        sourceId,
        sourceName: baseSourceName,
        sourceCategory: 'museum',
        language: 'ja',
        facetId: facet.id,
        facetLabel: facet.labelJa,
        matchedQuery: query,
        author: c.provider,
        license: c.contentsRightsType?.toUpperCase(),
        description: desc,
      });
    }
  }
  return results;
}

interface WikimediaPagesResponse {
  query?: {
    pages?: Record<
      string,
      {
        pageid?: number;
        title: string;
        imageinfo?: Array<{
          url: string;
          thumburl?: string;
          descriptionurl?: string;
          width?: number;
          height?: number;
          mime?: string;
          extmetadata?: {
            Artist?: { value?: string };
            LicenseShortName?: { value?: string };
            ImageDescription?: { value?: string };
            ObjectName?: { value?: string };
            DateTimeOriginal?: { value?: string };
            Categories?: { value?: string };
          };
        }>;
      }
    >;
  };
}

const ADMIN_CATEGORY_RE =
  /^(cc-|gfdl|pd-|self-published|pages |files |media |commons |images |photographs |taken |uploaded |artworks |all |articles |use |wikipedia|license|free |featured |quality |valued |check |items )/i;

function parseWikimediaCategories(raw?: string): string[] | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .split('|')
    .map((c) => c.trim())
    .filter((c) => c.length >= 2 && c.length <= 48 && !ADMIN_CATEGORY_RE.test(c));
  return cleaned.length > 0 ? cleaned.slice(0, 5) : undefined;
}

function parseWikimediaPages(
  pages: NonNullable<WikimediaPagesResponse['query']>['pages'] | undefined,
  opts: {
    idPrefix: string;
    sourceId: SourceId;
    sourceName: string;
    lang: SearchLanguage;
    facet: SearchFacet;
    matchedQuery: string;
    trustedArticle?: boolean;
  },
): CandidateImage[] {
  if (!pages) return [];
  const results: CandidateImage[] = [];

  for (const p of Object.values(pages)) {
    const info = p.imageinfo?.[0];
    if (!info) continue;
    const mime = (info.mime || '').toLowerCase();
    if (
      mime.includes('pdf') ||
      mime.includes('djvu') ||
      mime.includes('video') ||
      mime.includes('audio') ||
      mime.includes('tiff') ||
      mime.includes('svg')
    ) {
      continue;
    }
    if ((info.width && info.width < 280) || (info.height && info.height < 220)) {
      continue;
    }
    if (WIKI_ICON_EXCLUSION_RE.test(p.title)) continue;

    const thumb = info.thumburl || info.url;
    if (!thumb || !thumb.startsWith('http')) continue;

    const meta = info.extmetadata;
    const rawTitle =
      stripHtml(meta?.ObjectName?.value) ||
      p.title.replace(/^File:/i, '').replace(/\.[^.]+$/, '').replace(/_/g, ' ');

    results.push({
      id: `${opts.idPrefix}-${p.pageid ?? encodeURIComponent(p.title)}`,
      title: rawTitle,
      thumbUrl: thumb,
      fullUrl: info.url || thumb,
      fallbackUrl: thumb,
      sourceUrl:
        info.descriptionurl ||
        `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title)}`,
      sourceId: opts.sourceId,
      sourceName: opts.sourceName,
      sourceCategory: 'encyclopedia',
      language: opts.lang,
      facetId: opts.facet.id,
      facetLabel: opts.facet.labelJa,
      matchedQuery: opts.matchedQuery,
      width: info.width,
      height: info.height,
      author: stripHtml(meta?.Artist?.value),
      license: stripHtml(meta?.LicenseShortName?.value),
      date: stripHtml(meta?.DateTimeOriginal?.value),
      description: stripHtml(meta?.ImageDescription?.value),
      categories: parseWikimediaCategories(meta?.Categories?.value),
      _trustedArticle: opts.trustedArticle,
    });
  }
  return results;
}

async function searchWikimedia(
  query: string,
  facet: SearchFacet,
  lang: SearchLanguage,
  mediaFocus: MediaFocus,
  page: number,
  limit = 14,
): Promise<CandidateImage[]> {
  const offset = (page - 1) * limit;
  const typeClause =
    mediaFocus === 'photo'
      ? 'filetype:bitmap'
      : mediaFocus === 'artwork'
        ? 'filetype:drawing|bitmap'
        : 'filetype:bitmap|drawing';

  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrnamespace: '6',
    gsrsearch: `${query} ${typeClause}`,
    gsrlimit: String(limit),
    gsroffset: String(offset),
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: '720',
    format: 'json',
  });

  const data = await runWithWikiLimit(() =>
    fetchJsonWithTimeout<WikimediaPagesResponse>(
      `https://commons.wikimedia.org/w/api.php?${params.toString()}`,
      5500,
    ),
  );

  return parseWikimediaPages(data?.query?.pages, {
    idPrefix: 'wm',
    sourceId: 'wikimedia',
    sourceName:
      lang === 'ja' ? 'Wikimedia Commons' : `Wikimedia (${LANGUAGE_LABELS[lang]})`,
    lang,
    facet,
    matchedQuery: query,
  });
}

interface WikimediaCategorySearchResponse {
  query?: {
    search?: Array<{
      title: string;
    }>;
  };
}

async function searchWikimediaCategories(
  query: string,
  facet: SearchFacet,
  lang: SearchLanguage,
  page: number,
  coreTokens: string[],
  maxCategories = 4,
): Promise<CandidateImage[]> {
  const catOffset = (page - 1) * maxCategories;
  const searchParams = new URLSearchParams({
    action: 'query',
    list: 'search',
    srnamespace: '14',
    srsearch: `intitle:"${query}" OR ${query}`,
    srlimit: String(maxCategories + 4),
    sroffset: String(catOffset),
    format: 'json',
  });

  const catSearch = await runWithWikiLimit(() =>
    fetchJsonWithTimeout<WikimediaCategorySearchResponse>(
      `https://commons.wikimedia.org/w/api.php?${searchParams.toString()}`,
      4500,
    ),
  );
  const tokensToCheck = coreTokens.length > 0 ? coreTokens : extractTokens(query);
  const categories = (catSearch?.query?.search || [])
    .filter((c) => {
      const catName = c.title.replace(/^Category:/i, '').toLowerCase();
      if (/^(wikipedia|pages|files|redirects|disambiguation|commons|user|articles)/i.test(catName)) {
        return false;
      }
      return countTokenHits(catName, tokensToCheck) > 0;
    })
    .slice(0, maxCategories);

  if (categories.length === 0) return [];

  const memberBatches = await Promise.allSettled(
    categories.map(async (cat) => {
      const memParams = new URLSearchParams({
        action: 'query',
        generator: 'categorymembers',
        gcmtitle: cat.title,
        gcmtype: 'file',
        gcmlimit: '16',
        prop: 'imageinfo',
        iiprop: 'url|size|mime|extmetadata',
        iiurlwidth: '720',
        format: 'json',
      });
      const data = await runWithWikiLimit(() =>
        fetchJsonWithTimeout<WikimediaPagesResponse>(
          `https://commons.wikimedia.org/w/api.php?${memParams.toString()}`,
          5000,
        ),
      );
      const shortCat = cat.title.replace(/^Category:/i, '');
      return parseWikimediaPages(data?.query?.pages, {
        idPrefix: 'wmcat',
        sourceId: 'wikimedia',
        sourceName: `Wikimediaカテゴリ (${shortCat})`,
        lang,
        facet,
        matchedQuery: query,
        trustedArticle: true,
      });
    }),
  );

  const collected: CandidateImage[] = [];
  for (const batch of memberBatches) {
    if (batch.status === 'fulfilled') {
      collected.push(...batch.value);
    }
  }
  return collected;
}

interface WikipediaResponse {
  query?: {
    pages?: Record<
      string,
      {
        pageid: number;
        title: string;
        fullurl?: string;
        thumbnail?: { source: string; width: number; height: number };
        original?: { source: string; width: number; height: number };
        images?: Array<{ title: string }>;
      }
    >;
  };
}

async function searchWikipedia(
  lang: SearchLanguage,
  query: string,
  facet: SearchFacet,
  page: number,
  coreTokens: string[],
  negativeTerms: string[] = [],
  limit = 10,
): Promise<CandidateImage[]> {
  const offset = (page - 1) * limit;
  // Prefer intitle matching to eliminate body-text false positives (e.g. "ヘリコプター", "ブレーキ")
  const tokens = extractTokens(query);
  const searchExpr =
    tokens.length <= 1
      ? `intitle:${query}`
      : `intitle:"${query}" OR (${tokens.map((t) => `intitle:${t}`).join(' ')})`;

  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: searchExpr,
    gsrlimit: String(limit),
    gsroffset: String(offset),
    prop: 'pageimages|info',
    inprop: 'url',
    piprop: 'thumbnail|original',
    pithumbsize: '720',
    format: 'json',
  });

  const data = await runWithWikiLimit(() =>
    fetchJsonWithTimeout<WikipediaResponse>(
      `https://${lang}.wikipedia.org/w/api.php?${params.toString()}`,
      4500,
    ),
  );
  const pages = data?.query?.pages;
  if (!pages) return [];

  const verifyTokens = coreTokens.length > 0 ? coreTokens : tokens;
  const results: CandidateImage[] = [];
  for (const p of Object.values(pages)) {
    const pageTitleLower = p.title.toLowerCase();
    const exactTokenTitle = tokens.some((t) => pageTitleLower === t);
    // Strictly require article title to overlap core tokens (or exact sub-token match like "鎧")
    // and avoid negative topics (e.g. novels/band names)
    if (!exactTokenTitle && countTokenHits(pageTitleLower, verifyTokens) === 0) continue;
    if (negativeTerms.some((neg) => haystackMatchesTerm(pageTitleLower, neg))) continue;

    const thumb = p.thumbnail?.source;
    if (!thumb) continue;
    const w = p.original?.width || p.thumbnail?.width;
    const h = p.original?.height || p.thumbnail?.height;
    if (p.thumbnail && (p.thumbnail.width < 220 || p.thumbnail.height < 180)) continue;
    if (thumb.toLowerCase().endsWith('.svg')) continue;

    results.push({
      id: `wiki-${lang}-${p.pageid}`,
      title: p.title,
      thumbUrl: thumb,
      fullUrl: p.original?.source || thumb,
      fallbackUrl: thumb,
      sourceUrl: p.fullurl || `https://${lang}.wikipedia.org/?curid=${p.pageid}`,
      sourceId: 'wikipedia',
      sourceName: `Wikipedia (${LANGUAGE_LABELS[lang]})`,
      sourceCategory: 'encyclopedia',
      language: lang,
      facetId: facet.id,
      facetLabel: facet.labelJa,
      matchedQuery: query,
      width: w,
      height: h,
      _trustedArticle: true,
    });
  }
  return results;
}

async function searchWikipediaArticleGallery(
  lang: SearchLanguage,
  query: string,
  facet: SearchFacet,
  page: number,
  coreTokens: string[],
  negativeTerms: string[] = [],
  articleCount = 3,
): Promise<CandidateImage[]> {
  const offset = (page - 1) * articleCount;
  const tokens = extractTokens(query);
  const searchExpr =
    tokens.length <= 1
      ? `intitle:${query}`
      : `intitle:"${query}" OR (${tokens.map((t) => `intitle:${t}`).join(' ')})`;

  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: searchExpr,
    gsrlimit: String(articleCount + 3),
    gsroffset: String(offset),
    prop: 'images',
    imlimit: '25',
    format: 'json',
  });

  const data = await runWithWikiLimit(() =>
    fetchJsonWithTimeout<WikipediaResponse>(
      `https://${lang}.wikipedia.org/w/api.php?${params.toString()}`,
      4500,
    ),
  );
  const pages = data?.query?.pages;
  if (!pages) return [];

  const verifyTokens = coreTokens.length > 0 ? coreTokens : tokens;
  const matchedPages = Object.values(pages)
    .filter((p) => {
      const t = p.title.toLowerCase();
      const exactTokenTitle = tokens.some((tok) => t === tok);
      if (!exactTokenTitle && countTokenHits(t, verifyTokens) === 0) return false;
      if (negativeTerms.some((neg) => haystackMatchesTerm(t, neg))) return false;
      return true;
    })
    .slice(0, articleCount);

  if (matchedPages.length === 0) return [];

  const fileTitles = new Set<string>();
  for (const p of matchedPages) {
    for (const img of p.images || []) {
      if (!img.title) continue;
      if (WIKI_ICON_EXCLUSION_RE.test(img.title)) continue;
      const normalized = img.title.replace(/^[^:]+:/, 'File:');
      fileTitles.add(normalized);
      if (fileTitles.size >= 36) break;
    }
    if (fileTitles.size >= 36) break;
  }

  if (fileTitles.size === 0) return [];

  const batchList = Array.from(fileTitles).slice(0, 36);
  const infoParams = new URLSearchParams({
    action: 'query',
    titles: batchList.join('|'),
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: '720',
    format: 'json',
  });

  const commonsData = await runWithWikiLimit(() =>
    fetchJsonWithTimeout<WikimediaPagesResponse>(
      `https://commons.wikimedia.org/w/api.php?${infoParams.toString()}`,
      5500,
    ),
  );

  return parseWikimediaPages(commonsData?.query?.pages, {
    idPrefix: `wikigal-${lang}`,
    sourceId: 'wikipedia',
    sourceName: `Wikipedia記事内図版 (${LANGUAGE_LABELS[lang]})`,
    lang,
    facet,
    matchedQuery: query,
    trustedArticle: true,
  });
}

interface OpenverseResponse {
  results?: Array<{
    id: string;
    title?: string;
    url: string;
    thumbnail?: string;
    width?: number;
    height?: number;
    creator?: string;
    license?: string;
    foreign_landing_url?: string;
    source?: string;
  }>;
}

async function searchOpenverse(
  query: string,
  facet: SearchFacet,
  lang: SearchLanguage,
  mediaFocus: MediaFocus,
  page: number,
  limit = 14,
): Promise<CandidateImage[]> {
  const params = new URLSearchParams({
    q: query,
    page: String(page),
    page_size: String(limit),
  });
  if (mediaFocus === 'photo') {
    params.set('category', 'photograph');
  } else if (mediaFocus === 'artwork') {
    params.set('category', 'illustration,digitized_artwork');
  }

  const data = await fetchJsonWithTimeout<OpenverseResponse>(
    `https://api.openverse.org/v1/images/?${params.toString()}`,
    4500,
  );
  if (!data?.results) return [];

  return data.results
    .filter((item) => item.url && (item.thumbnail || item.url.startsWith('https://')))
    .map((item) => {
      const thumb = item.thumbnail || item.url;
      return {
        id: `ov-${item.id}`,
        title: item.title?.trim() || query,
        thumbUrl: thumb,
        fullUrl: item.url || thumb,
        fallbackUrl: thumb,
        sourceUrl: item.foreign_landing_url || item.url,
        sourceId: 'openverse' as const,
        sourceName: item.source ? `Openverse (${item.source})` : 'Openverse',
        sourceCategory: 'photo' as const,
        language: lang,
        facetId: facet.id,
        facetLabel: facet.labelJa,
        matchedQuery: query,
        width: item.width,
        height: item.height,
        author: item.creator?.trim(),
        license: item.license?.toUpperCase(),
      };
    });
}

interface ClevelandResponse {
  data?: Array<{
    id: number;
    title?: string;
    creation_date?: string;
    technique?: string;
    department?: string;
    culture?: string[];
    creators?: Array<{ description?: string }>;
    url?: string;
    images?: {
      web?: { url?: string; width?: string | number; height?: string | number };
      print?: { url?: string };
    };
  }>;
}

async function searchCleveland(
  query: string,
  facet: SearchFacet,
  page: number,
  lang: SearchLanguage = 'en',
  limit = 14,
): Promise<CandidateImage[]> {
  const skip = (page - 1) * limit;
  const params = new URLSearchParams({
    q: query,
    has_image: '1',
    limit: String(limit),
    skip: String(skip),
  });

  const data = await fetchJsonWithTimeout<ClevelandResponse>(
    `https://openaccess-api.clevelandart.org/api/artworks/?${params.toString()}`,
    5000,
  );
  if (!data?.data) return [];

  const results: CandidateImage[] = [];
  for (const item of data.data) {
    const webImg = item.images?.web;
    if (!webImg?.url) continue;
    results.push({
      id: `clev-${item.id}`,
      title: item.title?.trim() || query,
      thumbUrl: webImg.url,
      fullUrl: item.images?.print?.url || webImg.url,
      fallbackUrl: webImg.url,
      sourceUrl: item.url || `https://www.clevelandart.org/art/${item.id}`,
      sourceId: 'cleveland',
      sourceName: 'Cleveland Museum of Art',
      sourceCategory: 'museum',
      language: lang,
      facetId: facet.id,
      facetLabel: facet.labelJa,
      matchedQuery: query,
      width: webImg.width ? Number(webImg.width) : undefined,
      height: webImg.height ? Number(webImg.height) : undefined,
      author: item.creators?.[0]?.description,
      license: 'CC0 Public Domain',
      date: item.creation_date,
      medium: item.technique,
      description:
        [item.department, ...(item.culture || [])].filter(Boolean).join(' · ') ||
        undefined,
    });
  }
  return results;
}

interface VamResponse {
  records?: Array<{
    systemNumber: string;
    _primaryTitle?: string;
    _primaryMaker?: { name?: string };
    _primaryDate?: string;
    _primaryPlace?: string;
    _primaryImageId?: string;
    objectType?: string;
    _images?: {
      _iiif_image_base_url?: string;
    };
  }>;
}

async function searchVam(
  query: string,
  facet: SearchFacet,
  page: number,
  lang: SearchLanguage = 'en',
  limit = 14,
): Promise<CandidateImage[]> {
  const params = new URLSearchParams({
    q: query,
    images_exist: '1',
    page: String(page),
    page_size: String(limit),
  });

  const data = await fetchJsonWithTimeout<VamResponse>(
    `https://api.vam.ac.uk/v2/objects/search?${params.toString()}`,
    5000,
  );
  if (!data?.records) return [];

  const results: CandidateImage[] = [];
  for (const rec of data.records) {
    const base =
      rec._images?._iiif_image_base_url ||
      (rec._primaryImageId
        ? `https://framemark.vam.ac.uk/collections/${rec._primaryImageId}/`
        : null);
    if (!base) continue;

    const thumbUrl = `${base}full/!700,700/0/default.jpg`;
    const fullUrl = `${base}full/!1600,1600/0/default.jpg`;
    results.push({
      id: `vam-${rec.systemNumber}`,
      title: rec._primaryTitle?.trim() || rec.objectType?.trim() || query,
      thumbUrl,
      fullUrl,
      fallbackUrl: thumbUrl,
      sourceUrl: `https://collections.vam.ac.uk/item/${rec.systemNumber}`,
      sourceId: 'vam',
      sourceName: 'V&A Museum London',
      sourceCategory: 'museum',
      language: lang,
      facetId: facet.id,
      facetLabel: facet.labelJa,
      matchedQuery: query,
      author: rec._primaryMaker?.name,
      date: rec._primaryDate,
      medium: rec.objectType,
      description: [rec.objectType, rec._primaryPlace].filter(Boolean).join(' · ') || undefined,
      license: 'V&A Archive',
    });
  }
  return results;
}

interface MetSearchResponse {
  total?: number;
  objectIDs?: number[];
}

interface MetObjectResponse {
  objectID: number;
  title?: string;
  department?: string;
  culture?: string;
  medium?: string;
  classification?: string;
  objectDate?: string;
  artistDisplayName?: string;
  primaryImageSmall?: string;
  primaryImage?: string;
  objectURL?: string;
  isPublicDomain?: boolean;
}

async function searchMetMuseum(
  query: string,
  facet: SearchFacet,
  page: number,
  lang: SearchLanguage = 'en',
  limit = 10,
): Promise<CandidateImage[]> {
  const params = new URLSearchParams({
    hasImages: 'true',
    q: query,
  });
  const searchData = await fetchJsonWithTimeout<MetSearchResponse>(
    `https://collectionapi.metmuseum.org/public/collection/v1.1/search?${params.toString()}`,
    4500,
  );
  const ids = searchData?.objectIDs;
  if (!ids || ids.length === 0) return [];

  const start = (page - 1) * limit;
  const sliceIds = ids.slice(start, start + limit);
  if (sliceIds.length === 0) return [];

  const objects = await Promise.allSettled(
    sliceIds.map((id) =>
      fetchJsonWithTimeout<MetObjectResponse>(
        `https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`,
        4500,
      ),
    ),
  );

  const results: CandidateImage[] = [];
  for (const res of objects) {
    if (res.status !== 'fulfilled' || !res.value) continue;
    const d = res.value;
    const thumb = d.primaryImageSmall || d.primaryImage;
    if (!thumb || !thumb.startsWith('https://')) continue;

    results.push({
      id: `met-${d.objectID}`,
      title: d.title?.trim() || query,
      thumbUrl: thumb,
      fullUrl: d.primaryImage || thumb,
      fallbackUrl: thumb,
      sourceUrl: d.objectURL || `https://www.metmuseum.org/art/collection/search/${d.objectID}`,
      sourceId: 'met',
      sourceName: 'The Met Museum',
      sourceCategory: 'museum',
      language: lang,
      facetId: facet.id,
      facetLabel: facet.labelJa,
      matchedQuery: query,
      author: d.artistDisplayName || undefined,
      date: d.objectDate || undefined,
      medium: d.medium || d.classification || undefined,
      description:
        [d.department, d.culture, d.classification].filter(Boolean).join(' · ') || undefined,
      license: d.isPublicDomain ? 'CC0 Public Domain' : 'Met Open Access',
    });
  }
  return results;
}

interface InternetArchiveResponse {
  response?: {
    docs?: Array<{
      identifier: string;
      title?: string;
      creator?: string | string[];
      date?: string;
      description?: string | string[];
    }>;
  };
}

async function searchInternetArchive(
  query: string,
  facet: SearchFacet,
  lang: SearchLanguage,
  page: number,
  rows = 10,
): Promise<CandidateImage[]> {
  const params = new URLSearchParams({
    q: `title:(${query}) AND mediatype:image`,
    rows: String(rows),
    page: String(page),
    output: 'json',
  });
  params.append('fl[]', 'identifier');
  params.append('fl[]', 'title');
  params.append('fl[]', 'creator');
  params.append('fl[]', 'date');
  params.append('fl[]', 'description');

  const data = await fetchJsonWithTimeout<InternetArchiveResponse>(
    `https://archive.org/advancedsearch.php?${params.toString()}`,
    5000,
  );
  const docs = data?.response?.docs;
  if (!docs) return [];

  return docs
    .filter((doc) => {
      const t = doc.title?.trim() || '';
      return t.length > 0 && !LOW_VALUE_BOOK_RE.test(t) && !NDL_TEXT_JUNK_RE.test(t);
    })
    .map((doc) => {
      const imgUrl = `https://archive.org/services/img/${encodeURIComponent(doc.identifier)}`;
      const creator = Array.isArray(doc.creator) ? doc.creator[0] : doc.creator;
      const desc = Array.isArray(doc.description) ? doc.description[0] : doc.description;
      return {
        id: `ia-${doc.identifier}`,
        title: doc.title?.trim() || query,
        thumbUrl: imgUrl,
        fullUrl: imgUrl,
        fallbackUrl: imgUrl,
        sourceUrl: `https://archive.org/details/${encodeURIComponent(doc.identifier)}`,
        sourceId: 'internetarchive' as const,
        sourceName: 'Internet Archive',
        sourceCategory: 'museum' as const,
        language: lang,
        facetId: facet.id,
        facetLabel: facet.labelJa,
        matchedQuery: query,
        author: creator,
        date: doc.date?.slice(0, 10),
        license: 'Internet Archive',
        description: stripHtml(desc),
      };
    });
}

interface INaturalistResponse {
  results?: Array<{
    id: number;
    species_guess?: string;
    taxon?: {
      name?: string;
      preferred_common_name?: string;
    };
    uri?: string;
    observed_on_string?: string;
    user?: { login?: string; name?: string };
    photos?: Array<{
      id: number;
      url?: string;
      license_code?: string;
      original_dimensions?: { width?: number; height?: number };
    }>;
  }>;
}

interface INaturalistTaxaResponse {
  results?: Array<{
    id: number;
    name?: string;
    preferred_common_name?: string;
    english_common_name?: string;
    matched_term?: string;
  }>;
}

const TAXON_NOISE_TOKENS = new Set([
  'wing',
  'wings',
  'feather',
  'feathers',
  'plumage',
  'flying',
  'flight',
  'tail',
  'claw',
  'claws',
  'beak',
  'paw',
  'paws',
  'fur',
  'horn',
  'horns',
  'scale',
  'scales',
  'skeleton',
  'bone',
  'bones',
  'anatomy',
  'texture',
  'pose',
  '翼',
  '羽',
  '羽毛',
  '風切羽',
  '初列風切羽',
  '雨覆羽',
  '尾',
  '爪',
  '嘴',
  'くちばし',
  '牙',
  '角',
  '毛皮',
  '毛並み',
  '肉球',
  '骨格',
  '解剖',
  '構造',
  '質感',
]);

async function resolveTaxonViaINat(
  query: string,
  lang: SearchLanguage,
): Promise<{ taxonId: number; scientificName: string; commonName?: string } | null> {
  const candidateTokens = extractTokens(query).filter((t) => !TAXON_NOISE_TOKENS.has(t));
  const lookupTerms = Array.from(
    new Set(
      [query, ...candidateTokens].filter((s): s is string => {
        if (!s) return false;
        const isAscii = /^[a-z0-9-]+$/i.test(s);
        return isAscii ? s.length >= 3 : s.length >= 1;
      }),
    ),
  );

  for (const term of lookupTerms) {
    const taxaParams = new URLSearchParams({
      q: term,
      rank: 'species,genus,family',
      per_page: '5',
      locale: lang,
    });
    const taxaData = await fetchJsonWithTimeout<INaturalistTaxaResponse>(
      `https://api.inaturalist.org/v1/taxa?${taxaParams.toString()}`,
      3500,
    );
    const termLower = term.toLowerCase();
    const hit = taxaData?.results?.find((cand) => {
      if (!cand.id || !cand.name) return false;
      const hitFields = [
        cand.matched_term,
        cand.preferred_common_name,
        cand.english_common_name,
        cand.name,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystackMatchesTerm(hitFields, termLower);
    });
    if (hit?.id && hit.name) {
      return {
        taxonId: hit.id,
        scientificName: hit.name,
        commonName: hit.preferred_common_name || undefined,
      };
    }
  }
  return null;
}

async function searchINaturalist(
  query: string,
  facet: SearchFacet,
  lang: SearchLanguage,
  page: number,
  limit = 16,
): Promise<CandidateImage[]> {
  const resolved = await resolveTaxonViaINat(query, lang);
  // Never fall back to free-text `q=` observation comments, which match unrelated plants/species
  if (!resolved) return [];
  const taxonId = resolved.taxonId;
  const taxonMatched = true;

  const params = new URLSearchParams({
    locale: lang,
    photos: 'true',
    quality_grade: 'research',
    per_page: String(limit),
    page: String(page),
    order_by: 'votes',
    taxon_id: String(taxonId),
  });

  const data = await fetchJsonWithTimeout<INaturalistResponse>(
    `https://api.inaturalist.org/v1/observations?${params.toString()}`,
    5000,
  );
  if (!data?.results) return [];

  const results: CandidateImage[] = [];
  for (const obs of data.results) {
    const photo = obs.photos?.[0];
    if (!photo?.url) continue;
    const thumbUrl = photo.url.replace('/square.', '/medium.');
    const fullUrl = photo.url.replace('/square.', '/large.');
    const commonName = obs.taxon?.preferred_common_name || obs.species_guess || obs.taxon?.name || query;
    const title =
      obs.species_guess && obs.species_guess !== commonName
        ? `${commonName} (${obs.species_guess})`
        : commonName;

    results.push({
      id: `inat-${obs.id}-${photo.id}`,
      title,
      thumbUrl,
      fullUrl,
      fallbackUrl: thumbUrl,
      sourceUrl: obs.uri || `https://www.inaturalist.org/observations/${obs.id}`,
      sourceId: 'inaturalist',
      sourceName: 'iNaturalist',
      sourceCategory: 'nature',
      language: lang,
      facetId: facet.id,
      facetLabel: facet.labelJa,
      matchedQuery: query,
      width: photo.original_dimensions?.width,
      height: photo.original_dimensions?.height,
      author: obs.user?.name || obs.user?.login,
      license: photo.license_code?.toUpperCase(),
      date: obs.observed_on_string,
      description: obs.taxon?.name ? `学名: ${obs.taxon.name}` : undefined,
      _trustedArticle: taxonMatched,
    });
  }
  return results;
}

interface NasaResponse {
  collection?: {
    items?: Array<{
      data?: Array<{
        nasa_id: string;
        title?: string;
        description?: string;
        date_created?: string;
        photographer?: string;
      }>;
      links?: Array<{
        href: string;
        render?: string;
        width?: number;
        height?: number;
      }>;
    }>;
  };
}

async function searchNasa(
  query: string,
  facet: SearchFacet,
  page: number,
  limit = 14,
): Promise<CandidateImage[]> {
  const params = new URLSearchParams({
    q: query,
    media_type: 'image',
    page_size: String(limit),
    page: String(page),
  });

  const data = await fetchJsonWithTimeout<NasaResponse>(
    `https://images-api.nasa.gov/search?${params.toString()}`,
    5000,
  );
  const items = data?.collection?.items;
  if (!items) return [];

  const results: CandidateImage[] = [];
  for (const item of items) {
    const meta = item.data?.[0];
    const link = item.links?.find((l) => l.render === 'image' || l.href);
    if (!meta || !link?.href) continue;

    const thumbUrl = link.href.replace('http://', 'https://');
    const fullUrl = thumbUrl.replace('~thumb.', '~large.').replace('~medium.', '~large.');

    results.push({
      id: `nasa-${meta.nasa_id}`,
      title: meta.title?.trim() || query,
      thumbUrl,
      fullUrl,
      fallbackUrl: thumbUrl,
      sourceUrl: `https://images.nasa.gov/details/${encodeURIComponent(meta.nasa_id)}`,
      sourceId: 'nasa',
      sourceName: 'NASA Image Library',
      sourceCategory: 'space',
      language: 'en',
      facetId: facet.id,
      facetLabel: facet.labelJa,
      matchedQuery: query,
      width: link.width,
      height: link.height,
      author: meta.photographer,
      date: meta.date_created?.slice(0, 10),
      license: 'NASA Public Domain',
      description: stripHtml(meta.description),
    });
  }
  return results;
}

// Optional keyed providers (automatically active when configured via Secrets)
interface PixabayResponse {
  hits?: Array<{
    id: number;
    pageURL: string;
    tags: string;
    webformatURL: string;
    largeImageURL: string;
    imageWidth: number;
    imageHeight: number;
    user: string;
  }>;
}

async function searchPixabay(
  query: string,
  facet: SearchFacet,
  lang: SearchLanguage,
  mediaFocus: MediaFocus,
  page: number,
): Promise<CandidateImage[]> {
  const key = process.env.PIXABAY_API_KEY?.trim();
  if (!key) return [];
  const params = new URLSearchParams({
    key,
    q: query,
    lang: lang === 'zh' ? 'zh' : lang,
    image_type: mediaFocus === 'photo' ? 'photo' : mediaFocus === 'artwork' ? 'illustration' : 'all',
    per_page: '20',
    page: String(page),
  });
  const data = await fetchJsonWithTimeout<PixabayResponse>(
    `https://pixabay.com/api/?${params.toString()}`,
    4500,
  );
  if (!data?.hits) return [];
  return data.hits.map((h) => ({
    id: `pix-${h.id}`,
    title: h.tags || query,
    thumbUrl: h.webformatURL,
    fullUrl: h.largeImageURL || h.webformatURL,
    fallbackUrl: h.webformatURL,
    sourceUrl: h.pageURL,
    sourceId: 'pixabay' as const,
    sourceName: 'Pixabay',
    sourceCategory: 'photo' as const,
    language: lang,
    facetId: facet.id,
    facetLabel: facet.labelJa,
    matchedQuery: query,
    width: h.imageWidth,
    height: h.imageHeight,
    author: h.user,
    license: 'Pixabay License',
    _trustedArticle: true,
  }));
}

interface PexelsResponse {
  photos?: Array<{
    id: number;
    width: number;
    height: number;
    url: string;
    photographer: string;
    alt: string;
    src: { large: string; large2x: string; original: string };
  }>;
}

async function searchPexels(
  query: string,
  facet: SearchFacet,
  lang: SearchLanguage,
  page: number,
): Promise<CandidateImage[]> {
  const key = process.env.PEXELS_API_KEY?.trim();
  if (!key) return [];
  const params = new URLSearchParams({
    query,
    per_page: '20',
    page: String(page),
  });
  const data = await fetchJsonWithTimeout<PexelsResponse>(
    `https://api.pexels.com/v1/search?${params.toString()}`,
    4500,
    { Authorization: key },
  );
  if (!data?.photos) return [];
  return data.photos.map((p) => ({
    id: `pex-${p.id}`,
    title: p.alt || query,
    thumbUrl: p.src.large,
    fullUrl: p.src.large2x || p.src.original || p.src.large,
    fallbackUrl: p.src.large,
    sourceUrl: p.url,
    sourceId: 'pexels' as const,
    sourceName: 'Pexels',
    sourceCategory: 'photo' as const,
    language: lang,
    facetId: facet.id,
    facetLabel: facet.labelJa,
    matchedQuery: query,
    width: p.width,
    height: p.height,
    author: p.photographer,
    license: 'Pexels License',
    _trustedArticle: true,
  }));
}

interface SmithsonianResponse {
  response?: {
    rows?: Array<{
      id: string;
      title?: string;
      url?: string;
      content?: {
        descriptiveNonRepeating?: {
          record_link?: string;
          data_source?: string;
          online_media?: {
            media?: Array<{
              thumbnail?: string;
              content?: string;
            }>;
          };
        };
      };
    }>;
  };
}

async function searchSmithsonian(
  query: string,
  facet: SearchFacet,
  page: number,
): Promise<CandidateImage[]> {
  const key = process.env.SMITHSONIAN_API_KEY?.trim();
  if (!key) return [];
  const start = (page - 1) * 15;
  const params = new URLSearchParams({
    api_key: key,
    q: `${query} AND online_media_type:Images`,
    rows: '15',
    start: String(start),
  });
  const data = await fetchJsonWithTimeout<SmithsonianResponse>(
    `https://api.si.edu/openaccess/api/v1.0/search?${params.toString()}`,
    5000,
  );
  const rows = data?.response?.rows;
  if (!rows) return [];

  const results: CandidateImage[] = [];
  for (const r of rows) {
    const media = r.content?.descriptiveNonRepeating?.online_media?.media?.[0];
    const thumb = media?.thumbnail || media?.content;
    if (!thumb || !thumb.startsWith('https://')) continue;
    results.push({
      id: `si-${r.id}`,
      title: r.title || query,
      thumbUrl: thumb,
      fullUrl: media?.content || thumb,
      fallbackUrl: thumb,
      sourceUrl: r.content?.descriptiveNonRepeating?.record_link || `https://www.si.edu/object/${r.id}`,
      sourceId: 'smithsonian',
      sourceName: r.content?.descriptiveNonRepeating?.data_source || 'Smithsonian Open Access',
      sourceCategory: 'museum',
      language: 'en',
      facetId: facet.id,
      facetLabel: facet.labelJa,
      matchedQuery: query,
      license: 'CC0 Smithsonian',
    });
  }
  return results;
}

// Wellcome Collection (No API key required — historical anatomical, botanical, artistic prints)
interface WellcomeImagesResponse {
  results?: Array<{
    id: string;
    aspectRatio?: number;
    locations?: Array<{
      url?: string;
      license?: { label?: string };
      accessConditions?: Array<{ status?: { id?: string } }>;
    }>;
    thumbnail?: {
      url?: string;
    };
    source?: {
      id?: string;
      title?: string;
    };
  }>;
}

async function searchWellcomeCollection(
  query: string,
  facet: SearchFacet,
  page: number,
  lang: SearchLanguage = 'en',
  limit = 14,
): Promise<CandidateImage[]> {
  const params = new URLSearchParams({
    query,
    page: String(page),
    pageSize: String(limit),
  });
  const data = await fetchJsonWithTimeout<WellcomeImagesResponse>(
    `https://api.wellcomecollection.org/catalogue/v2/images?${params.toString()}`,
    5000,
  );
  if (!data?.results) return [];

  const results: CandidateImage[] = [];
  for (const item of data.results) {
    const loc = item.locations?.[0];
    const infoUrl = loc?.url || item.thumbnail?.url;
    if (!infoUrl || !infoUrl.includes('/info.json')) continue;
    const isOpen = loc?.accessConditions?.some((c) => c.status?.id === 'open');
    if (loc?.accessConditions && !isOpen) continue;

    const thumbUrl = infoUrl.replace(/\/info\.json$/, '/full/700,/0/default.jpg');
    const fullUrl = infoUrl.replace(/\/info\.json$/, '/full/1600,/0/default.jpg');
    const title = item.source?.title?.trim() || query;
    const width = 700;
    const height =
      item.aspectRatio && item.aspectRatio > 0 ? Math.round(700 / item.aspectRatio) : undefined;

    results.push({
      id: `wel-${item.id}`,
      title,
      thumbUrl,
      fullUrl,
      fallbackUrl: thumbUrl,
      sourceUrl: item.source?.id
        ? `https://wellcomecollection.org/works/${item.source.id}`
        : 'https://wellcomecollection.org/collections',
      sourceId: 'wellcome',
      sourceName: 'Wellcome Collection',
      sourceCategory: 'museum',
      language: lang,
      facetId: facet.id,
      facetLabel: facet.labelJa,
      matchedQuery: query,
      width,
      height,
      license: loc?.license?.label || 'Wellcome Open Access',
    });
  }
  return results;
}

// GBIF (Global Biodiversity Information Facility — No API key required)
interface GbifSpeciesMatchResponse {
  usageKey?: number;
  canonicalName?: string;
  matchType?: string;
}

interface GbifOccurrenceResponse {
  results?: Array<{
    key: number;
    species?: string;
    scientificName?: string;
    vernacularName?: string;
    license?: string;
    media?: Array<{
      type?: string;
      format?: string;
      identifier?: string;
      creator?: string;
      publisher?: string;
    }>;
  }>;
}

async function searchGBIF(
  query: string,
  facet: SearchFacet,
  lang: SearchLanguage,
  page: number,
  limit = 14,
): Promise<CandidateImage[]> {
  let taxonKey: number | undefined;
  let resolvedCommonName: string | undefined;

  // Resolve scientific name cleanly via iNaturalist first to prevent noisy GBIF vernacular substring hits (e.g. "eagle" -> clam)
  const iNatTaxon = await resolveTaxonViaINat(query, lang);
  if (iNatTaxon?.scientificName) {
    resolvedCommonName = iNatTaxon.commonName;
    const matchParams = new URLSearchParams({
      name: iNatTaxon.scientificName,
      strict: 'true',
    });
    const matchData = await fetchJsonWithTimeout<GbifSpeciesMatchResponse>(
      `https://api.gbif.org/v1/species/match?${matchParams.toString()}`,
      3500,
    );
    if (matchData?.usageKey) {
      taxonKey = matchData.usageKey;
    }
  }

  if (!taxonKey) return [];

  const offset = (page - 1) * limit;
  const occParams = new URLSearchParams({
    mediaType: 'StillImage',
    taxonKey: String(taxonKey),
    limit: String(limit),
    offset: String(offset),
  });
  const data = await fetchJsonWithTimeout<GbifOccurrenceResponse>(
    `https://api.gbif.org/v1/occurrence/search?${occParams.toString()}`,
    5000,
  );
  if (!data?.results) return [];

  const results: CandidateImage[] = [];
  for (const occ of data.results) {
    const media = occ.media?.find(
      (m) =>
        m.type === 'StillImage' &&
        m.identifier?.startsWith('https://') &&
        !/\.(pdf|tif|tiff|svg)$/i.test(m.identifier),
    );
    if (!media?.identifier) continue;

    // Speed up loading when GBIF points to raw multi-MB iNaturalist S3 originals
    const rawUrl = media.identifier;
    const isINatOriginal =
      /(?:inaturalist-open-data\.s3\.amazonaws\.com|static\.inaturalist\.org)\/photos\/\d+\/original\./i.test(
        rawUrl,
      );
    const thumbUrl = isINatOriginal ? rawUrl.replace(/\/original\./i, '/medium.') : rawUrl;
    const fullUrl = isINatOriginal ? rawUrl.replace(/\/original\./i, '/large.') : rawUrl;

    const baseName = occ.vernacularName || resolvedCommonName || occ.species || occ.scientificName || query;
    const title =
      occ.species && occ.species !== baseName ? `${occ.species} · ${baseName}` : baseName;
    results.push({
      id: `gbif-${occ.key}`,
      title,
      thumbUrl,
      fullUrl,
      fallbackUrl: rawUrl,
      sourceUrl: `https://www.gbif.org/occurrence/${occ.key}`,
      sourceId: 'gbif',
      sourceName: media.publisher ? `GBIF (${media.publisher})` : 'GBIF',
      sourceCategory: 'nature',
      language: lang,
      facetId: facet.id,
      facetLabel: facet.labelJa,
      matchedQuery: query,
      author: media.creator,
      license: occ.license?.includes('cc') ? 'CC License' : 'GBIF Open Data',
      description: occ.scientificName ? `学名: ${occ.scientificName}` : undefined,
      _trustedArticle: true,
    });
  }
  return results;
}

// Optional keyed providers: Unsplash, Europeana, Harvard Art Museums
interface UnsplashResponse {
  results?: Array<{
    id: string;
    width: number;
    height: number;
    alt_description?: string;
    description?: string;
    urls: { regular: string; full: string; small: string };
    links: { html: string };
    user: { name?: string };
  }>;
}

async function searchUnsplash(
  query: string,
  facet: SearchFacet,
  lang: SearchLanguage,
  page: number,
): Promise<CandidateImage[]> {
  const key = process.env.UNSPLASH_ACCESS_KEY?.trim();
  if (!key) return [];
  const params = new URLSearchParams({
    query,
    per_page: '20',
    page: String(page),
  });
  const data = await fetchJsonWithTimeout<UnsplashResponse>(
    `https://api.unsplash.com/search/photos?${params.toString()}`,
    4500,
    { Authorization: `Client-ID ${key}` },
  );
  if (!data?.results) return [];
  return data.results.map((u) => ({
    id: `uns-${u.id}`,
    title: u.alt_description || u.description || query,
    thumbUrl: u.urls.regular || u.urls.small,
    fullUrl: u.urls.full || u.urls.regular,
    fallbackUrl: u.urls.small,
    sourceUrl: u.links.html,
    sourceId: 'unsplash' as const,
    sourceName: 'Unsplash',
    sourceCategory: 'photo' as const,
    language: lang,
    facetId: facet.id,
    facetLabel: facet.labelJa,
    matchedQuery: query,
    width: u.width,
    height: u.height,
    author: u.user?.name,
    license: 'Unsplash License',
    _trustedArticle: true,
  }));
}

interface EuropeanaResponse {
  items?: Array<{
    id: string;
    title?: string[];
    edmPreview?: string[];
    edmIsShownBy?: string[];
    dcCreator?: string[];
    dataProvider?: string[];
    guid?: string;
    rights?: string[];
  }>;
}

async function searchEuropeana(
  query: string,
  facet: SearchFacet,
  lang: SearchLanguage,
  page: number,
): Promise<CandidateImage[]> {
  const key = process.env.EUROPEANA_API_KEY?.trim();
  if (!key) return [];
  const start = (page - 1) * 16 + 1;
  const params = new URLSearchParams({
    wskey: key,
    query,
    qf: 'TYPE:IMAGE',
    media: 'true',
    rows: '16',
    start: String(start),
  });
  const data = await fetchJsonWithTimeout<EuropeanaResponse>(
    `https://api.europeana.eu/record/v2/search.json?${params.toString()}`,
    5000,
  );
  if (!data?.items) return [];

  const results: CandidateImage[] = [];
  for (const item of data.items) {
    const thumb = item.edmPreview?.[0] || item.edmIsShownBy?.[0];
    if (!thumb || !thumb.startsWith('https://')) continue;
    const full = item.edmIsShownBy?.[0]?.startsWith('https://') ? item.edmIsShownBy[0] : thumb;
    results.push({
      id: `eur-${item.id}`,
      title: item.title?.[0]?.trim() || query,
      thumbUrl: thumb,
      fullUrl: full,
      fallbackUrl: thumb,
      sourceUrl: item.guid || `https://www.europeana.eu/item${item.id}`,
      sourceId: 'europeana',
      sourceName: item.dataProvider?.[0] ? `Europeana (${item.dataProvider[0]})` : 'Europeana',
      sourceCategory: 'museum',
      language: lang,
      facetId: facet.id,
      facetLabel: facet.labelJa,
      matchedQuery: query,
      author: item.dcCreator?.[0],
      license: item.rights?.[0]?.includes('publicdomain') ? 'Public Domain' : 'Europeana',
    });
  }
  return results;
}

interface HarvardResponse {
  records?: Array<{
    id: number;
    title?: string;
    dated?: string;
    medium?: string;
    classification?: string;
    primaryimageurl?: string;
    url?: string;
    people?: Array<{ name?: string }>;
    culture?: string;
  }>;
}

async function searchHarvardArtMuseums(
  query: string,
  facet: SearchFacet,
  lang: SearchLanguage,
  page: number,
): Promise<CandidateImage[]> {
  const key = process.env.HARVARD_ART_MUSEUMS_API_KEY?.trim();
  if (!key) return [];
  const params = new URLSearchParams({
    apikey: key,
    q: query,
    hasimage: '1',
    size: '16',
    page: String(page),
  });
  const data = await fetchJsonWithTimeout<HarvardResponse>(
    `https://api.harvardartmuseums.org/object?${params.toString()}`,
    5000,
  );
  if (!data?.records) return [];

  const results: CandidateImage[] = [];
  for (const rec of data.records) {
    if (!rec.primaryimageurl?.startsWith('https://')) continue;
    results.push({
      id: `harv-${rec.id}`,
      title: rec.title?.trim() || query,
      thumbUrl: rec.primaryimageurl,
      fullUrl: rec.primaryimageurl,
      fallbackUrl: rec.primaryimageurl,
      sourceUrl: rec.url || `https://harvardartmuseums.org/collections/object/${rec.id}`,
      sourceId: 'harvard',
      sourceName: 'Harvard Art Museums',
      sourceCategory: 'museum',
      language: lang,
      facetId: facet.id,
      facetLabel: facet.labelJa,
      matchedQuery: query,
      author: rec.people?.[0]?.name,
      date: rec.dated,
      medium: rec.medium || rec.classification,
      description: [rec.classification, rec.culture].filter(Boolean).join(' · ') || undefined,
      license: 'Harvard Art Museums',
    });
  }
  return results;
}

function normalizeOptions(rawOptions?: Partial<SearchOptions>): SearchOptions {
  return {
    ...DEFAULT_SEARCH_OPTIONS,
    ...rawOptions,
    languages:
      rawOptions?.languages && rawOptions.languages.length > 0
        ? rawOptions.languages
        : ['ja'],
    categories:
      rawOptions?.categories && rawOptions.categories.length > 0
        ? rawOptions.categories
        : DEFAULT_SEARCH_OPTIONS.categories,
  };
}

// 再検索ごとに検索の切り口を変えるための修飾語。押すたびに別の資料群に当たる。
const RESEARCH_JA_MODIFIERS = ['写真', '図解', '細部', '構造', '歴史資料', '絵画'];
const RESEARCH_EN_MODIFIERS = [
  'photograph',
  'diagram',
  'detail',
  'structure',
  'historical',
  'painting',
];

function hashStringToSeed(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function rotateArray<T>(items: T[], offset: number): T[] {
  if (items.length < 2) return items;
  const shift = ((offset % items.length) + items.length) % items.length;
  if (shift === 0) return items;
  return [...items.slice(shift), ...items.slice(0, shift)];
}

/**
 * 再検索（variant >= 1）用に、AI展開の副次ファセットと副次キーワードの
 * 使う順番を入れ替えた検索プランを作る。主検索語は固定したまま、
 * 別角度の語で検索し直すことで新しい資料に当たる。
 */
function createVariantExpansion(expansion: ExpansionResult, variant: number): ExpansionResult {
  if (variant <= 0) return expansion;

  const seed = hashStringToSeed(`${expansion.originalQuery}#${variant}`);
  const terms = expansion.japaneseTerms;
  const facets = expansion.facets;

  const rotatedTerms =
    terms.length > 1
      ? [terms[0], ...rotateArray(terms.slice(1), 1 + (variant + (seed % 3)))]
      : terms;
  const rotatedFacets =
    facets.length > 1
      ? [facets[0], ...rotateArray(facets.slice(1), 1 + (variant + (seed % 2)))]
      : facets;

  return {
    ...expansion,
    japaneseTerms: rotatedTerms,
    facets: rotatedFacets,
  };
}

export interface StreamDedupState {
  seenUrls: Set<string>;
  seenIds: Set<string>;
  titleCounts: Map<string, number>;
  excludes: string[];
  context: RelevanceContext | null;
  sourceCounts: Record<SourceId, number>;
  totalCount: number;
}

export function createStreamDedupState(excludeTerms = ''): StreamDedupState {
  return {
    seenUrls: new Set<string>(),
    seenIds: new Set<string>(),
    titleCounts: new Map<string, number>(),
    excludes: excludeTerms
      .split(/[\s,、]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    context: null,
    sourceCounts: {
      jpsearch: 0,
      cobas: 0,
      ndl: 0,
      wikimedia: 0,
      openverse: 0,
      cleveland: 0,
      vam: 0,
      met: 0,
      wellcome: 0,
      europeana: 0,
      harvard: 0,
      wikipedia: 0,
      inaturalist: 0,
      gbif: 0,
      nasa: 0,
      internetarchive: 0,
      pixabay: 0,
      pexels: 0,
      unsplash: 0,
      smithsonian: 0,
    },
    totalCount: 0,
  };
}

function scoreCandidate(img: CandidateImage, ctx: RelevanceContext, userExcludes: string[]): number {
  const titleLower = img.title.toLowerCase();
  const catText = (img.categories || []).join(' ').toLowerCase();
  const descLower = (img.description || '').toLowerCase();
  const fullHaystack = `${titleLower} ${catText} ${descLower} ${(img.medium || '').toLowerCase()}`;

  // 1. Hard visual & format exclusions
  if (WIKI_ICON_EXCLUSION_RE.test(img.title) || WIKI_ICON_EXCLUSION_RE.test(img.fullUrl)) {
    return -1;
  }
  if (NDL_TEXT_JUNK_RE.test(img.title)) {
    return -1;
  }
  if ((img.width && img.width < 280) || (img.height && img.height < 220)) {
    return -1;
  }
  if (img.width && img.height) {
    const ratio = img.width / img.height;
    if (ratio > 4.2 || ratio < 0.24) return -1;
  }

  // 2. Explicit user excludes & AI negative terms (always enforced, even when title contains query)
  if (userExcludes.some((ex) => haystackMatchesTerm(fullHaystack, ex))) {
    return -1;
  }
  if (ctx.negativeTerms.some((neg) => haystackMatchesTerm(fullHaystack, neg))) {
    return -1;
  }

  // 3. Token overlap scoring
  const coreTokens = Array.from(new Set([...ctx.coreJaTokens, ...ctx.coreEnTokens]));
  const titleHits = countTokenHits(titleLower, coreTokens);
  const catHits = countTokenHits(catText, coreTokens);
  const descHits = countTokenHits(descLower, coreTokens);
  const facetTokenHits = countTokenHits(fullHaystack, ctx.allPositiveTokens);

  const isMuseumArchive =
    img.sourceId === 'met' ||
    img.sourceId === 'cleveland' ||
    img.sourceId === 'vam' ||
    img.sourceId === 'harvard' ||
    img.sourceId === 'europeana' ||
    img.sourceId === 'wellcome';

  // Strict relevance gate: drop off-topic results before they ever reach the wall.
  if (!img._trustedArticle) {
    if (isMuseumArchive) {
      if (titleHits === 0 && catHits === 0 && descHits === 0) return -1;
    } else {
      if (titleHits === 0 && catHits === 0) return -1;
    }
  } else {
    if (
      img.sourceId !== 'wikipedia' &&
      img.sourceId !== 'inaturalist' &&
      img.sourceId !== 'gbif' &&
      img.sourceId !== 'pixabay' &&
      img.sourceId !== 'pexels' &&
      img.sourceId !== 'unsplash' &&
      titleHits === 0 &&
      catHits === 0 &&
      descHits === 0 &&
      facetTokenHits === 0
    ) {
      return -1;
    }
  }

  const exactCoreTitle =
    haystackMatchesTerm(titleLower, ctx.originalQuery.toLowerCase()) ||
    haystackMatchesTerm(titleLower, ctx.primaryJapanese.toLowerCase());

  let score = 0;
  if (exactCoreTitle || haystackMatchesTerm(titleLower, ctx.primaryEnglish.toLowerCase())) {
    score += 55;
  }
  score += Math.min(titleHits * 25, 50);
  score += Math.min(catHits * 15, 30);
  score += Math.min(descHits * 8, 16);
  if (isMuseumArchive && titleHits === 0 && descHits > 0) {
    score += 12;
  }
  if (img._trustedArticle) score += 22;

  const maxDim = Math.max(img.width || 0, img.height || 0);
  if (maxDim >= 1000) score += 14;
  else if (maxDim >= 600) score += 7;

  if (
    img.sourceId === 'wikimedia' ||
    img.sourceId === 'met' ||
    img.sourceId === 'cleveland' ||
    img.sourceId === 'vam' ||
    img.sourceId === 'wellcome' ||
    img.sourceId === 'harvard' ||
    img.sourceId === 'europeana' ||
    img.sourceId === 'cobas' ||
    img.sourceId === 'inaturalist' ||
    img.sourceId === 'gbif' ||
    img.sourceId === 'nasa' ||
    img.sourceId === 'pixabay' ||
    img.sourceId === 'pexels' ||
    img.sourceId === 'unsplash'
  ) {
    score += 12;
  } else if (img.sourceId === 'openverse') {
    score += 8;
  } else if (img.sourceId === 'jpsearch') {
    score += 6;
  } else if (img.sourceId === 'ndl') {
    score -= 10;
  } else if (img.sourceId === 'internetarchive') {
    score -= 10;
  }

  const threshold =
    img.sourceId === 'ndl' || img.sourceId === 'internetarchive'
      ? 36
      : isMuseumArchive && titleHits === 0
        ? 30
        : 26;
  return score >= threshold ? score : -1;
}

function normalizeTitleForDedup(title: string): string {
  return title
    .replace(/\([^)]*\)/g, '')
    .replace(/[（【［][^）】］]*[）】］]/g, '')
    .replace(/\d+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function filterAndRecordBatch(
  batch: CandidateImage[],
  state: StreamDedupState,
  fallbackQuery: string,
  minScore = 26,
): ReferenceImage[] {
  const ctx = state.context || buildRelevanceContext(fallbackQuery, null);
  const scored: Array<{ img: ReferenceImage; score: number }> = [];

  for (const rawImg of batch) {
    const score = scoreCandidate(rawImg, ctx, state.excludes);
    if (score < minScore) continue;

    const normThumb = rawImg.thumbUrl.replace(/^https?:\/\//, '').split('?')[0];
    if (state.seenIds.has(rawImg.id) || state.seenUrls.has(normThumb)) continue;

    const baseTitle = normalizeTitleForDedup(rawImg.title);
    const titleKey =
      rawImg.sourceId === 'gbif' || rawImg.sourceId === 'inaturalist'
        ? `${rawImg.sourceId}:${baseTitle}`
        : baseTitle;
    const titleCap =
      rawImg.sourceId === 'gbif' || rawImg.sourceId === 'inaturalist'
        ? 4
        : rawImg.sourceId === 'jpsearch' || rawImg.sourceId === 'cobas'
          ? 3
          : 2;
    const prevCount = state.titleCounts.get(titleKey) || 0;
    if (baseTitle.length >= 2 && prevCount >= titleCap) continue;

    state.seenIds.add(rawImg.id);
    state.seenUrls.add(normThumb);
    if (baseTitle.length >= 2) {
      state.titleCounts.set(titleKey, prevCount + 1);
    }

    const { _trustedArticle: _unused, ...cleanImg } = rawImg;
    cleanImg.relevanceScore = score;
    scored.push({ img: cleanImg, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const accepted = scored.map((s) => s.img);

  for (const img of accepted) {
    state.sourceCounts[img.sourceId] += 1;
    state.totalCount += 1;
  }
  return accepted;
}

export async function runImmediateQuickSearch(
  rawQuery: string,
  rawOptions: Partial<SearchOptions> | undefined,
  page: number,
  state: StreamDedupState,
  onBatch: (images: ReferenceImage[]) => void,
): Promise<void> {
  const options = normalizeOptions(rawOptions);
  const enabledCats = new Set(options.categories);
  const langs = new Set(options.languages);
  const cleanQuery = rawQuery.trim();
  const extraTerm = options.includeTerms.trim();
  const q = extraTerm ? `${cleanQuery} ${extraTerm}` : cleanQuery;

  if (!state.context) {
    state.context = buildRelevanceContext(cleanQuery, null, options.excludeTerms);
  }
  const coreTokens = extractTokens(cleanQuery);

  const directFacet: SearchFacet = {
    id: 'core',
    labelJa: '直接・基本',
    queryJa: cleanQuery,
    queryEn: cleanQuery,
  };

  const quickTasks: Array<Promise<CandidateImage[]>> = [];
  if (langs.has('ja')) {
    if (enabledCats.has('encyclopedia')) {
      quickTasks.push(searchWikimedia(q, directFacet, 'ja', options.mediaFocus, page, 12));
      quickTasks.push(searchWikipedia('ja', q, directFacet, page, coreTokens, state.excludes, 8));
    }
    if (enabledCats.has('museum')) {
      quickTasks.push(
        searchJapanSearch(q, directFacet, options.expandJapanSearchAngles, page, 10, undefined, coreTokens),
      );
    }
    if (enabledCats.has('photo')) {
      quickTasks.push(searchOpenverse(q, directFacet, 'ja', options.mediaFocus, page, 10));
    }
  } else if (langs.has('en')) {
    if (enabledCats.has('encyclopedia')) {
      quickTasks.push(searchWikimedia(q, directFacet, 'en', options.mediaFocus, page, 12));
      quickTasks.push(searchWikipedia('en', q, directFacet, page, coreTokens, state.excludes, 8));
    }
    if (enabledCats.has('photo')) {
      quickTasks.push(searchOpenverse(q, directFacet, 'en', options.mediaFocus, page, 10));
    }
  }

  await Promise.allSettled(
    quickTasks.map(async (p) => {
      const items = await p;
      // Only show strong high-confidence hits immediately so top row stays sharp
      const accepted = filterAndRecordBatch(items, state, cleanQuery, 45);
      if (accepted.length > 0) {
        onBatch(accepted);
      }
    }),
  );
}

function buildExpandedTasks(
  expansion: ExpansionResult,
  options: SearchOptions,
  page: number,
  ctx: RelevanceContext,
  variant = 0,
): Array<Promise<CandidateImage[]>> {
  const facets = expansion.facets;
  const primaryFacet: SearchFacet = facets[0] || {
    id: 'core',
    labelJa: '基本資料',
    queryJa: expansion.primaryJapanese,
    queryEn: expansion.primaryEnglish,
  };

  const enabledCats = new Set(options.categories);
  const langs = new Set(options.languages);
  const isExhaustive = options.depth === 'exhaustive';
  const extraTerm = options.includeTerms.trim();
  const withExtra = (q: string) => (extraTerm ? `${q} ${extraTerm}` : q);

  const jaCoreTokens = ctx.coreJaTokens;
  const enCoreTokens = ctx.coreEnTokens;
  const allCoreTokens = Array.from(new Set([...jaCoreTokens, ...enCoreTokens]));

  const tasks: Array<Promise<CandidateImage[]>> = [];

  // 1. Japanese search (Default primary language)
  if (langs.has('ja')) {
    const jaFacetSlice = facets.slice(0, isExhaustive ? 4 : 2);

    if (enabledCats.has('museum')) {
      const seenJps = new Set<string>();
      const jpsQueries: Array<{ q: string; facet: SearchFacet; limit: number }> = [
        { q: withExtra(expansion.primaryJapanese), facet: primaryFacet, limit: isExhaustive ? 14 : 10 },
        ...expansion.japaneseTerms.slice(1, isExhaustive ? 3 : 2).map((term, idx) => ({
          q: withExtra(term),
          facet: facets[idx + 1] || primaryFacet,
          limit: 10,
        })),
        ...jaFacetSlice.slice(0, isExhaustive ? 2 : 1).map((f) => ({
          q: withExtra(f.queryJa),
          facet: f,
          limit: 10,
        })),
      ];
      for (const item of jpsQueries) {
        if (!item.q || seenJps.has(item.q)) continue;
        seenJps.add(item.q);
        tasks.push(
          searchJapanSearch(
            item.q,
            item.facet,
            options.expandJapanSearchAngles,
            page,
            item.limit,
            undefined,
            jaCoreTokens,
          ),
        );
      }
      tasks.push(
        searchJapanSearch(
          withExtra(expansion.primaryJapanese),
          primaryFacet,
          options.expandJapanSearchAngles,
          page,
          10,
          'dignl',
          jaCoreTokens,
        ),
      );
      tasks.push(
        searchJapanSearch(
          withExtra(expansion.primaryJapanese),
          primaryFacet,
          options.expandJapanSearchAngles,
          page,
          12,
          'cobas',
          jaCoreTokens,
        ),
      );
      const cobasAltTerm = expansion.japaneseTerms[1] || facets[1]?.queryJa;
      if (isExhaustive && cobasAltTerm && cobasAltTerm !== expansion.primaryJapanese) {
        tasks.push(
          searchJapanSearch(
            withExtra(cobasAltTerm),
            facets[1] || primaryFacet,
            options.expandJapanSearchAngles,
            page,
            10,
            'cobas',
            jaCoreTokens,
          ),
        );
      }
      if (isExhaustive) {
        tasks.push(
          searchJapanSearch(
            withExtra(expansion.primaryJapanese),
            facets[4] || primaryFacet,
            options.expandJapanSearchAngles,
            page,
            8,
            'arc_nishikie',
            jaCoreTokens,
          ),
        );
        tasks.push(
          searchInternetArchive(withExtra(expansion.primaryJapanese), primaryFacet, 'ja', page, 8),
        );
      }

      // World-class visual museums (Met, Cleveland, V&A, Wellcome, plus keyed Smithsonian/Europeana/Harvard)
      // are language-independent visual references; query via primaryEnglish even in Japanese-base mode
      if (!langs.has('en')) {
        const museumEnQ = withExtra(expansion.primaryEnglish);
        tasks.push(searchMetMuseum(museumEnQ, primaryFacet, page, 'ja', isExhaustive ? 12 : 8));
        tasks.push(searchCleveland(museumEnQ, primaryFacet, page, 'ja', isExhaustive ? 12 : 8));
        tasks.push(searchVam(museumEnQ, primaryFacet, page, 'ja', isExhaustive ? 12 : 8));
        tasks.push(
          searchWellcomeCollection(museumEnQ, primaryFacet, page, 'ja', isExhaustive ? 14 : 8),
        );
        tasks.push(searchEuropeana(museumEnQ, primaryFacet, 'ja', page));
        tasks.push(searchHarvardArtMuseums(museumEnQ, primaryFacet, 'ja', page));
        tasks.push(
          searchSmithsonian(museumEnQ, primaryFacet, page).then((items) =>
            items.map((i) => ({ ...i, language: 'ja' as const })),
          ),
        );
        if (isExhaustive && facets[1]?.queryEn && facets[1].queryEn !== expansion.primaryEnglish) {
          tasks.push(searchMetMuseum(withExtra(facets[1].queryEn), facets[1], page, 'ja', 8));
          tasks.push(
            searchWellcomeCollection(withExtra(facets[1].queryEn), facets[1], page, 'ja', 10),
          );
        }
      }
    }

    if (enabledCats.has('encyclopedia')) {
      tasks.push(
        searchWikimedia(
          withExtra(expansion.primaryJapanese),
          primaryFacet,
          'ja',
          options.mediaFocus,
          page,
          16,
        ),
      );
      jaFacetSlice.forEach((f) => {
        if (f.queryJa === expansion.primaryJapanese) return;
        tasks.push(
          searchWikimedia(
            withExtra(f.queryJa),
            f,
            'ja',
            options.mediaFocus,
            page,
            isExhaustive ? 14 : 10,
          ),
        );
      });

      // Wikimedia Commons is a language-neutral global visual repository; querying English facets
      // dramatically increases high-res photo/reference coverage even in Japanese base mode
      if (!langs.has('en')) {
        const seenWikiEn = new Set<string>();
        const enWikiFacets = [primaryFacet, ...facets.slice(0, isExhaustive ? 4 : 2)];
        for (const f of enWikiFacets) {
          const eq = f.queryEn || expansion.primaryEnglish;
          if (seenWikiEn.has(eq)) continue;
          seenWikiEn.add(eq);
          tasks.push(
            searchWikimedia(
              withExtra(eq),
              f,
              'ja',
              options.mediaFocus,
              page,
              isExhaustive ? 16 : 10,
            ),
          );
        }
      }

      expansion.japaneseTerms.slice(0, isExhaustive ? 3 : 2).forEach((term, idx) => {
        tasks.push(
          searchWikipedia(
            'ja',
            withExtra(term),
            facets[idx] || primaryFacet,
            page,
            jaCoreTokens,
            ctx.negativeTerms,
            10,
          ),
        );
      });

      if (!langs.has('en')) {
        tasks.push(
          searchWikipedia(
            'en',
            withExtra(expansion.primaryEnglish),
            primaryFacet,
            page,
            enCoreTokens,
            ctx.negativeTerms,
            10,
          ).then((items) => items.map((i) => ({ ...i, language: 'ja' as const }))),
        );
      }

      if (options.extractWikiArticleImages) {
        tasks.push(
          searchWikipediaArticleGallery(
            'ja',
            withExtra(expansion.primaryJapanese),
            primaryFacet,
            page,
            jaCoreTokens,
            ctx.negativeTerms,
            isExhaustive ? 3 : 2,
          ),
        );
        if (!langs.has('en')) {
          tasks.push(
            searchWikipediaArticleGallery(
              'en',
              withExtra(expansion.primaryEnglish),
              primaryFacet,
              page,
              enCoreTokens,
              ctx.negativeTerms,
              isExhaustive ? 3 : 2,
            ).then((items) => items.map((i) => ({ ...i, language: 'ja' as const }))),
          );
        }
      }

      if (options.crawlWikimediaCategories) {
        tasks.push(
          searchWikimediaCategories(
            expansion.primaryJapanese,
            primaryFacet,
            'ja',
            page,
            allCoreTokens,
            3,
          ),
        );
        if (!langs.has('en')) {
          tasks.push(
            searchWikimediaCategories(
              expansion.primaryEnglish,
              facets[1] || primaryFacet,
              'ja',
              page,
              allCoreTokens,
              4,
            ),
          );
        }
      }
    }

    if (enabledCats.has('photo')) {
      tasks.push(
        searchOpenverse(
          withExtra(expansion.primaryJapanese),
          primaryFacet,
          'ja',
          options.mediaFocus,
          page,
          16,
        ),
      );
      if (!langs.has('en')) {
        tasks.push(
          searchOpenverse(
            withExtra(expansion.primaryEnglish),
            primaryFacet,
            'ja',
            options.mediaFocus,
            page,
            20,
          ),
        );
      }
      tasks.push(
        searchPixabay(
          withExtra(expansion.primaryJapanese),
          primaryFacet,
          'ja',
          options.mediaFocus,
          page,
        ),
      );
      tasks.push(searchPexels(withExtra(expansion.primaryJapanese), primaryFacet, 'ja', page));
      tasks.push(searchUnsplash(withExtra(expansion.primaryEnglish), primaryFacet, 'ja', page));
    }

    if (
      enabledCats.has('nature') &&
      expansion.relevantSpecialSources.includes('inaturalist')
    ) {
      tasks.push(
        searchINaturalist(withExtra(expansion.primaryJapanese), primaryFacet, 'ja', page, 16),
      );
      if (isExhaustive && expansion.japaneseTerms[1]) {
        tasks.push(
          searchINaturalist(
            withExtra(expansion.japaneseTerms[1]),
            facets[1] || primaryFacet,
            'ja',
            page,
            12,
          ),
        );
      }
      if (!langs.has('en')) {
        tasks.push(
          searchINaturalist(withExtra(expansion.primaryEnglish), primaryFacet, 'ja', page, 16),
        );
        tasks.push(searchGBIF(withExtra(expansion.primaryEnglish), primaryFacet, 'ja', page, 14));
      }
    }
  }

  // 2. English search (Selectable foreign language)
  if (langs.has('en')) {
    const enFacetSlice = facets.slice(0, isExhaustive ? 4 : 2);

    if (enabledCats.has('encyclopedia')) {
      enFacetSlice.forEach((f) => {
        tasks.push(
          searchWikimedia(
            withExtra(f.queryEn),
            f,
            'en',
            options.mediaFocus,
            page,
            isExhaustive ? 14 : 10,
          ),
        );
      });
      tasks.push(
        searchWikipedia(
          'en',
          withExtra(expansion.primaryEnglish),
          primaryFacet,
          page,
          enCoreTokens,
          ctx.negativeTerms,
          10,
        ),
      );
      if (isExhaustive && facets[1]) {
        tasks.push(
          searchWikipedia(
            'en',
            withExtra(facets[1].queryEn),
            facets[1],
            page,
            enCoreTokens,
            ctx.negativeTerms,
            8,
          ),
        );
      }
      if (options.extractWikiArticleImages) {
        tasks.push(
          searchWikipediaArticleGallery(
            'en',
            withExtra(expansion.primaryEnglish),
            primaryFacet,
            page,
            enCoreTokens,
            ctx.negativeTerms,
            isExhaustive ? 3 : 2,
          ),
        );
      }
      if (options.crawlWikimediaCategories) {
        tasks.push(
          searchWikimediaCategories(
            expansion.primaryEnglish,
            primaryFacet,
            'en',
            page,
            allCoreTokens,
            4,
          ),
        );
      }
    }

    if (enabledCats.has('photo')) {
      enFacetSlice.slice(0, isExhaustive ? 3 : 2).forEach((f) => {
        tasks.push(
          searchOpenverse(
            withExtra(f.queryEn),
            f,
            'en',
            options.mediaFocus,
            page,
            isExhaustive ? 14 : 10,
          ),
        );
      });
      tasks.push(
        searchPixabay(
          withExtra(expansion.primaryEnglish),
          primaryFacet,
          'en',
          options.mediaFocus,
          page,
        ),
      );
      tasks.push(searchPexels(withExtra(expansion.primaryEnglish), primaryFacet, 'en', page));
      tasks.push(searchUnsplash(withExtra(expansion.primaryEnglish), primaryFacet, 'en', page));
    }

    if (enabledCats.has('museum')) {
      const museumFacets = isExhaustive
        ? [facets[0], facets[3] || facets[1]].filter(Boolean)
        : [facets[0]].filter(Boolean);
      const seenMuseumQ = new Set<string>();
      for (const f of museumFacets) {
        if (seenMuseumQ.has(f.queryEn)) continue;
        seenMuseumQ.add(f.queryEn);
        tasks.push(searchMetMuseum(withExtra(f.queryEn), f, page, 'en', 12));
        tasks.push(searchCleveland(withExtra(f.queryEn), f, page, 'en', 12));
        tasks.push(searchVam(withExtra(f.queryEn), f, page, 'en', 12));
        tasks.push(searchWellcomeCollection(withExtra(f.queryEn), f, page, 'en', 12));
      }
      tasks.push(searchEuropeana(withExtra(expansion.primaryEnglish), primaryFacet, 'en', page));
      tasks.push(
        searchHarvardArtMuseums(withExtra(expansion.primaryEnglish), primaryFacet, 'en', page),
      );
      tasks.push(searchSmithsonian(withExtra(expansion.primaryEnglish), primaryFacet, page));
      tasks.push(searchInternetArchive(withExtra(expansion.primaryEnglish), primaryFacet, 'en', page, 10));
    }

    if (
      enabledCats.has('nature') &&
      expansion.relevantSpecialSources.includes('inaturalist')
    ) {
      tasks.push(
        searchINaturalist(withExtra(expansion.primaryEnglish), primaryFacet, 'en', page, 14),
      );
      tasks.push(searchGBIF(withExtra(expansion.primaryEnglish), primaryFacet, 'en', page, 14));
    }

    if (enabledCats.has('space') && expansion.relevantSpecialSources.includes('nasa')) {
      tasks.push(searchNasa(withExtra(expansion.primaryEnglish), primaryFacet, page, 16));
      if (isExhaustive && facets[3]) {
        tasks.push(searchNasa(withExtra(facets[3].queryEn), facets[3], page, 10));
      }
    }
  } else if (
    enabledCats.has('space') &&
    expansion.relevantSpecialSources.includes('nasa')
  ) {
    tasks.push(searchNasa(expansion.primaryEnglish, primaryFacet, page, 14));
  }

  // 3. Other selectable foreign languages (zh, fr, de, es, ko)
  const otherForeignLangs: SearchLanguage[] = ['zh', 'fr', 'de', 'es', 'ko'];
  for (const lang of otherForeignLangs) {
    if (!langs.has(lang)) continue;
    const primaryForeign =
      expansion.foreignPrimaryTerms[lang] ||
      facets[0]?.foreignQueries?.[lang] ||
      expansion.primaryEnglish;
    const foreignTokens = [...extractTokens(primaryForeign), ...allCoreTokens];

    if (enabledCats.has('encyclopedia')) {
      tasks.push(
        searchWikipedia(
          lang,
          withExtra(primaryForeign),
          primaryFacet,
          page,
          foreignTokens,
          ctx.negativeTerms,
          10,
        ),
      );
      tasks.push(
        searchWikimedia(
          withExtra(primaryForeign),
          primaryFacet,
          lang,
          options.mediaFocus,
          page,
          12,
        ),
      );
      if (options.extractWikiArticleImages) {
        tasks.push(
          searchWikipediaArticleGallery(
            lang,
            withExtra(primaryForeign),
            primaryFacet,
            page,
            foreignTokens,
            ctx.negativeTerms,
            2,
          ),
        );
      }

      if (isExhaustive) {
        facets.slice(1, 3).forEach((f) => {
          const fq = f.foreignQueries?.[lang];
          if (fq) {
            tasks.push(
              searchWikipedia(lang, withExtra(fq), f, page, foreignTokens, ctx.negativeTerms, 8),
            );
            tasks.push(
              searchWikimedia(withExtra(fq), f, lang, options.mediaFocus, page, 10),
            );
          }
        });
      }
    }

    if (enabledCats.has('photo')) {
      tasks.push(
        searchOpenverse(
          withExtra(primaryForeign),
          primaryFacet,
          lang,
          options.mediaFocus,
          page,
          10,
        ),
      );
    }
  }

  // 4. Re-search angle shift: every press searches the topic through a different lens
  // (写真 / 図解 / 細部 / 構造 …) so the wall changes wholesale instead of growing slowly.
  if (variant > 0) {
    const jaModifier = RESEARCH_JA_MODIFIERS[(variant - 1) % RESEARCH_JA_MODIFIERS.length];
    const enModifier = RESEARCH_EN_MODIFIERS[(variant - 1) % RESEARCH_EN_MODIFIERS.length];
    const sameScriptEn = expansion.primaryEnglish.trim() === expansion.primaryJapanese.trim();
    const jaQuery = withExtra(`${expansion.primaryJapanese} ${jaModifier}`);
    const enQuery = withExtra(
      `${expansion.primaryEnglish} ${sameScriptEn ? jaModifier : enModifier}`,
    );

    if (enabledCats.has('encyclopedia')) {
      tasks.push(searchWikimedia(jaQuery, primaryFacet, 'ja', options.mediaFocus, page, 18));
      if (!langs.has('en')) {
        tasks.push(searchWikimedia(enQuery, primaryFacet, 'ja', options.mediaFocus, page, 18));
      }
      tasks.push(
        searchWikipedia('ja', jaQuery, primaryFacet, page, jaCoreTokens, ctx.negativeTerms, 10),
      );
    }

    if (enabledCats.has('photo')) {
      tasks.push(searchOpenverse(jaQuery, primaryFacet, 'ja', options.mediaFocus, page, 20));
      if (!langs.has('en')) {
        tasks.push(searchOpenverse(enQuery, primaryFacet, 'ja', options.mediaFocus, page, 20));
      }
    }

    if (enabledCats.has('museum')) {
      tasks.push(
        searchJapanSearch(
          jaQuery,
          primaryFacet,
          options.expandJapanSearchAngles,
          page,
          14,
          undefined,
          jaCoreTokens,
        ),
      );
      if (!langs.has('en')) {
        tasks.push(searchMetMuseum(enQuery, primaryFacet, page, 'ja', 12));
        tasks.push(searchCleveland(enQuery, primaryFacet, page, 'ja', 12));
      }
    }
  }

  return tasks;
}

export async function streamExhaustiveSearch(
  expansion: ExpansionResult,
  rawOptions: Partial<SearchOptions> | undefined,
  page: number,
  state: StreamDedupState,
  onBatch: (images: ReferenceImage[]) => void,
  variant = 0,
): Promise<void> {
  const options = normalizeOptions(rawOptions);
  const ctx = buildRelevanceContext(expansion.originalQuery, expansion, options.excludeTerms);
  state.context = ctx;

  const variedExpansion = createVariantExpansion(expansion, variant);
  // 再検索では全ソースを1ページずつ深く探索し、既出とは別の資料群を引き出す
  const pageShift = variant > 0 ? (variant <= 3 ? variant : 1 + (variant % 3)) : 0;
  const tasks = buildExpandedTasks(variedExpansion, options, page + pageShift, ctx, variant);

  await Promise.allSettled(
    tasks.map(async (p) => {
      const items = await p;
      const accepted = filterAndRecordBatch(items, state, expansion.originalQuery);
      if (accepted.length > 0) {
        onBatch(accepted);
      }
    }),
  );
}

export async function runExhaustiveSearch(
  expansion: ExpansionResult,
  rawOptions: Partial<SearchOptions> | undefined,
  page: number,
  variant = 0,
): Promise<{
  images: ReferenceImage[];
  sourceCounts: Record<SourceId, number>;
  hasMore: boolean;
}> {
  const options = normalizeOptions(rawOptions);
  const state = createStreamDedupState(options.excludeTerms);
  const deduped: ReferenceImage[] = [];

  await streamExhaustiveSearch(expansion, options, page, state, (batch) => {
    deduped.push(...batch);
  }, variant);

  deduped.sort((a, b) => (b.relevanceScore ?? 0) - (a.relevanceScore ?? 0));

  return {
    images: deduped,
    sourceCounts: state.sourceCounts,
    hasMore: deduped.length >= 16 && page < 5,
  };
}
