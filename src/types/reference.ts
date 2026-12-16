export type SourceId =
  | 'jpsearch'
  | 'cobas'
  | 'ndl'
  | 'wikimedia'
  | 'openverse'
  | 'cleveland'
  | 'vam'
  | 'met'
  | 'wellcome'
  | 'europeana'
  | 'harvard'
  | 'wikipedia'
  | 'inaturalist'
  | 'gbif'
  | 'nasa'
  | 'internetarchive'
  | 'pixabay'
  | 'pexels'
  | 'unsplash'
  | 'smithsonian';

export type SourceCategory =
  | 'photo'
  | 'museum'
  | 'encyclopedia'
  | 'nature'
  | 'space';

export type SearchLanguage = 'ja' | 'en' | 'zh' | 'fr' | 'de' | 'es' | 'ko';

export type MediaFocus = 'all' | 'photo' | 'artwork';

export type SearchDepth = 'standard' | 'exhaustive';

export interface SearchOptions {
  languages: SearchLanguage[];
  categories: SourceCategory[];
  mediaFocus: MediaFocus;
  depth: SearchDepth;
  includeTerms: string;
  excludeTerms: string;
  extractWikiArticleImages: boolean;
  crawlWikimediaCategories: boolean;
  expandJapanSearchAngles: boolean;
}

export const DEFAULT_SEARCH_OPTIONS: SearchOptions = {
  languages: ['ja'],
  categories: ['photo', 'museum', 'encyclopedia', 'nature', 'space'],
  mediaFocus: 'all',
  depth: 'exhaustive',
  includeTerms: '',
  excludeTerms: '',
  extractWikiArticleImages: true,
  crawlWikimediaCategories: true,
  expandJapanSearchAngles: true,
};

export const LANGUAGE_LABELS: Record<SearchLanguage, string> = {
  ja: '日本語',
  en: '英語',
  zh: '中国語',
  fr: 'フランス語',
  de: 'ドイツ語',
  es: 'スペイン語',
  ko: '韓国語',
};

export interface SearchFacet {
  id: string;
  labelJa: string;
  queryJa: string;
  queryEn: string;
  foreignQueries?: Partial<Record<SearchLanguage, string>>;
}

export interface ReferenceImage {
  id: string;
  title: string;
  thumbUrl: string;
  fullUrl: string;
  fallbackUrl?: string;
  sourceUrl: string;
  sourceId: SourceId;
  sourceName: string;
  sourceCategory: SourceCategory;
  language?: SearchLanguage;
  facetId: string;
  facetLabel: string;
  matchedQuery: string;
  width?: number;
  height?: number;
  author?: string;
  license?: string;
  date?: string;
  medium?: string;
  description?: string;
  categories?: string[];
  relevanceScore?: number;
}

export type OrientationFilter = 'all' | 'portrait' | 'landscape' | 'square';
export type ResolutionFilter = 'all' | 'hd';

export interface ExpansionResult {
  originalQuery: string;
  primaryJapanese: string;
  primaryEnglish: string;
  japaneseTerms: string[];
  foreignPrimaryTerms: Partial<Record<SearchLanguage, string>>;
  selectedLanguages: SearchLanguage[];
  facets: SearchFacet[];
  drawingNotes: string[];
  relevantSpecialSources: Array<'inaturalist' | 'nasa'>;
  negativeTerms?: string[];
  aiExpanded: boolean;
  aiWarning?: string;
}

export interface SearchResponse {
  expansion: ExpansionResult;
  images: ReferenceImage[];
  sourceCounts: Record<SourceId, number>;
  page: number;
  hasMore: boolean;
  elapsedMs: number;
}

export type StreamSearchEvent =
  | { type: 'expansion'; expansion: ExpansionResult }
  | { type: 'batch'; sourceId: SourceId; images: ReferenceImage[] }
  | {
      type: 'done';
      totalCount: number;
      hasMore: boolean;
      elapsedMs: number;
      sourceCounts: Record<SourceId, number>;
    }
  | { type: 'error'; error: string };

export interface PinnedBoardItem extends ReferenceImage {
  pinnedAt: number;
  note?: string;
}

export interface SearchHistoryEntry {
  query: string;
  primaryEnglish: string;
  languages?: SearchLanguage[];
  totalFound: number;
  searchedAt: number;
  facetsCount: number;
}
