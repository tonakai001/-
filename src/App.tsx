import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Columns2,
  Contrast,
  Grid,
  LayoutGrid,
  Loader2,
  Moon,
  Plus,
  Search,
  Shuffle,
  SlidersHorizontal,
  Square,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { ReferenceBoardView } from './components/ReferenceBoardView';
import { ReferenceCard } from './components/ReferenceCard';
import { ReferenceLightbox } from './components/ReferenceLightbox';
import { SearchOptionsPanel } from './components/SearchOptionsPanel';
import { TopBar, type ActiveTab } from './components/TopBar';
import {
  DEFAULT_SEARCH_OPTIONS,
  LANGUAGE_LABELS,
  type ExpansionResult,
  type OrientationFilter,
  type PinnedBoardItem,
  type ReferenceImage,
  type ResolutionFilter,
  type SearchHistoryEntry,
  type SearchLanguage,
  type SearchOptions,
  type SourceCategory,
  type StreamSearchEvent,
} from './types/reference';
import { API_BASE } from './utils/apiBase';
import { exportBoardAsHtml } from './utils/colorPalette';
import { safeStorageGet, safeStorageSet } from './utils/storage';

const BOARD_STORAGE_KEY = 'refatlas.board.v1';
const HISTORY_STORAGE_KEY = 'refatlas.history.v1';
const THEME_STORAGE_KEY = 'refatlas.theme.v1';
const OPTIONS_STORAGE_KEY = 'refatlas.options.v1';
const QUICK_FOREIGN_LANGUAGES: SearchLanguage[] = ['en', 'zh', 'fr', 'de', 'es', 'ko'];

const STARTER_KEYWORDS = [
  '騎士の鎧',
  '和服の帯とシワ',
  'ゴシック建築',
  '鷲の翼',
  '日本刀',
  '古い路地裏',
  '手の解剖学',
  '積乱雲',
];

const SOURCE_CATEGORY_TABS: Array<{ id: 'all' | SourceCategory; label: string }> = [
  { id: 'all', label: '全アーカイブ' },
  { id: 'photo', label: '写真・スナップ' },
  { id: 'museum', label: '美術館・工芸' },
  { id: 'encyclopedia', label: '図解・百科' },
  { id: 'nature', label: '生物・自然' },
  { id: 'space', label: '宇宙・空' },
];

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 同じ検索結果でも、シードを変えると毎回違う順序で並べ直す。
 * スコアの高さは緩やかに優先しつつ、ランダム要素で入れ替える。
 */
function reshuffleReferenceImages(
  items: ReferenceImage[],
  seed: number,
  freshIds?: Set<string>,
): ReferenceImage[] {
  if (items.length < 2) return items;
  const rand = mulberry32(Math.imul(seed, 0x9e3779b1) ^ 0x85ebca6b);
  const maxScore = items.reduce((max, img) => Math.max(max, img.relevanceScore ?? 0), 1);
  return items
    .map((img, index) => {
      const scoreWeight = Math.max(0, img.relevanceScore ?? 0) / maxScore;
      // 再検索で新しく取れた画像は優先的に手前へ出し、一覧が大きく入れ替わって見えるようにする
      const freshBonus = freshIds?.has(img.id) ? 1.5 : 0;
      return { img, index, key: freshBonus + scoreWeight * 0.5 + rand() * 0.95 };
    })
    .sort((a, b) => b.key - a.key || a.index - b.index)
    .map((entry) => entry.img);
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('search');
  const [darkTheme, setDarkTheme] = useState<boolean>(() => {
    const saved = safeStorageGet(THEME_STORAGE_KEY);
    return saved ? saved === 'dark' : true;
  });

  const [queryInput, setQueryInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [expansion, setExpansion] = useState<ExpansionResult | null>(null);
  const [images, setImages] = useState<ReferenceImage[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [resultOrderSeed, setResultOrderSeed] = useState(0);
  const [researchRound, setResearchRound] = useState(0);
  const [researchNotice, setResearchNotice] = useState<number | null>(null);
  const [freshIds, setFreshIds] = useState<string[]>([]);

  // Search customization options (default: Japanese primary)
  const [searchOptions, setSearchOptions] = useState<SearchOptions>(() => {
    try {
      const raw = safeStorageGet(OPTIONS_STORAGE_KEY);
      return raw ? { ...DEFAULT_SEARCH_OPTIONS, ...(JSON.parse(raw) as Partial<SearchOptions>) } : DEFAULT_SEARCH_OPTIONS;
    } catch {
      return DEFAULT_SEARCH_OPTIONS;
    }
  });
  const [showOptionsPanel, setShowOptionsPanel] = useState(false);

  // Client-side filters over the exhaustive batch
  const [selectedFacet, setSelectedFacet] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<'all' | SourceCategory>('all');
  const [selectedLanguageFilter, setSelectedLanguageFilter] = useState<'all' | SearchLanguage>('all');
  const [orientationFilter, setOrientationFilter] = useState<OrientationFilter>('all');
  const [resolutionFilter, setResolutionFilter] = useState<ResolutionFilter>('all');
  const [showNotesPanel, setShowNotesPanel] = useState(false);

  // Wall display preferences
  const [columns, setColumns] = useState<number>(5);
  const [layoutMode, setLayoutMode] = useState<'masonry' | 'grid'>('masonry');
  const [globalGrayscale, setGlobalGrayscale] = useState(false);

  // Quick compare right from search wall
  const [compareMode, setCompareMode] = useState(false);
  const [compareSelection, setCompareSelection] = useState<ReferenceImage[]>([]);
  const [compareModalOpen, setCompareModalOpen] = useState(false);

  // Lightbox
  const [lightboxImage, setLightboxImage] = useState<ReferenceImage | null>(null);

  // Persistent board & search history
  const [boardItems, setBoardItems] = useState<PinnedBoardItem[]>(() => {
    try {
      const raw = safeStorageGet(BOARD_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as PinnedBoardItem[]) : [];
    } catch {
      return [];
    }
  });

  const [history, setHistory] = useState<SearchHistoryEntry[]>(() => {
    try {
      const raw = safeStorageGet(HISTORY_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as SearchHistoryEntry[]) : [];
    } catch {
      return [];
    }
  });

  const searchInputRef = useRef<HTMLInputElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (darkTheme) {
      root.classList.add('dark');
      safeStorageSet(THEME_STORAGE_KEY, 'dark');
    } else {
      root.classList.remove('dark');
      safeStorageSet(THEME_STORAGE_KEY, 'light');
    }
  }, [darkTheme]);

  useEffect(() => {
    safeStorageSet(BOARD_STORAGE_KEY, JSON.stringify(boardItems));
  }, [boardItems]);

  useEffect(() => {
    safeStorageSet(HISTORY_STORAGE_KEY, JSON.stringify(history));
  }, [history]);

  useEffect(() => {
    safeStorageSet(OPTIONS_STORAGE_KEY, JSON.stringify(searchOptions));
  }, [searchOptions]);

  useEffect(() => {
    if (researchNotice === null) return;
    const timer = window.setTimeout(() => setResearchNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [researchNotice]);

  const pinnedIds = useMemo(() => new Set(boardItems.map((b) => b.id)), [boardItems]);

  const stopSearch = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setLoading(false);
    setStreaming(false);
    setLoadingMore(false);
  };

  const runSearch = async (
    rawTerm: string,
    page = 1,
    overrideOptions?: SearchOptions,
    variant = 0,
  ) => {
    const term = rawTerm.trim();
    if (!term) return;
    const activeOpts = overrideOptions || searchOptions;
    const isResearch = variant > 0;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setActiveTab('search');
    setQueryInput(term);
    setErrorMsg(null);
    setStreaming(true);
    setResearchNotice(null);

    // 再検索時は既存の結果に新規分だけ足すため、開始時点のIDを控えておく
    const knownIds = isResearch ? new Set(images.map((img) => img.id)) : null;
    const addedIds: string[] = [];
    let addedCount = 0;

    if (page === 1 && !isResearch) {
      setLoading(true);
      setImages([]);
      setExpansion(null);
      setHasMore(false);
      setElapsedMs(null);
      setResultOrderSeed(0);
      setResearchRound(0);
      setFreshIds([]);
      setSelectedFacet('all');
      setSelectedCategory('all');
      setSelectedLanguageFilter('all');
      setOrientationFilter('all');
      setResolutionFilter('all');
      setCompareSelection([]);
    } else if (page > 1) {
      setLoadingMore(true);
    }

    try {
      const canReuseExpansion =
        (page > 1 || isResearch) &&
        expansion &&
        expansion.originalQuery === term &&
        expansion.selectedLanguages.join(',') === activeOpts.languages.join(',');

      const res = await fetch(`${API_BASE}/api/search-stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          query: term,
          page,
          variant,
          options: activeOpts,
          expansion: canReuseExpansion ? expansion : undefined,
        }),
      });

      if (!res.ok) {
        const rawText = await res.text();
        let errMessage = `検索に失敗しました (HTTP ${res.status})`;
        try {
          const errJson = JSON.parse(rawText) as { error?: string };
          if (errJson.error) errMessage = errJson.error;
        } catch {
          errMessage = `サーバー応答の解析に失敗しました (HTTP ${res.status})。時間をおいて再度お試しください。`;
        }
        throw new Error(errMessage);
      }

      if (!res.body) {
        throw new Error('ストリーミング応答を受信できませんでした。');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let latestExpansion: ExpansionResult | null = canReuseExpansion ? expansion : null;

      const handleStreamEvent = (event: StreamSearchEvent) => {
        if (controller.signal.aborted) return;

        if (event.type === 'expansion') {
          latestExpansion = event.expansion;
          setExpansion(event.expansion);
        } else if (event.type === 'batch') {
          if (event.images.length > 0) {
            setLoading(false);
            if (knownIds) {
              for (const item of event.images) {
                if (!knownIds.has(item.id)) {
                  knownIds.add(item.id);
                  addedIds.push(item.id);
                  addedCount += 1;
                }
              }
            }
            setImages((prev) => {
              const seen = new Set(prev.map((i) => i.id));
              const merged = [...prev];
              for (const item of event.images) {
                if (!seen.has(item.id)) {
                  merged.push(item);
                  seen.add(item.id);
                }
              }
              if (typeof window !== 'undefined' && window.scrollY < 160) {
                merged.sort((a, b) => (b.relevanceScore ?? 0) - (a.relevanceScore ?? 0));
              }
              return merged;
            });
          }
        } else if (event.type === 'done') {
          setLoading(false);
          setStreaming(false);
          setLoadingMore(false);

          if (isResearch) {
            setResearchRound(variant);
            setResultOrderSeed(variant);
            setResearchNotice(addedCount);
            setFreshIds(addedIds);
          } else {
            setCurrentPage(page);
            setHasMore(event.hasMore);
            setElapsedMs(event.elapsedMs);
          }

          if (!isResearch && page === 1 && latestExpansion) {
            const finalExpansion = latestExpansion;
            setHistory((prev) => {
              const filtered = prev.filter((h) => h.query !== term);
              return [
                {
                  query: term,
                  primaryEnglish: finalExpansion.primaryEnglish,
                  languages: activeOpts.languages,
                  totalFound: event.totalCount,
                  searchedAt: Date.now(),
                  facetsCount: finalExpansion.facets.length,
                },
                ...filtered,
              ].slice(0, 30);
            });
          }
        } else if (event.type === 'error') {
          throw new Error(event.error);
        }
      };

      const processLineChunks = (chunkText: string) => {
        buffer += chunkText.replace(/\r\n/g, '\n');
        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary).trim();
          buffer = buffer.slice(boundary + 2);
          if (frame) {
            for (const line of frame.split('\n')) {
              if (line.startsWith('data:')) {
                const payload = line.slice(5).trim();
                if (!payload) continue;
                try {
                  const parsed = JSON.parse(payload) as StreamSearchEvent;
                  handleStreamEvent(parsed);
                } catch (parseErr) {
                  if (parseErr instanceof Error && !parseErr.message.includes('JSON')) {
                    throw parseErr;
                  }
                }
              }
            }
          }
          boundary = buffer.indexOf('\n\n');
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        processLineChunks(decoder.decode(value, { stream: true }));
      }
      const remaining = decoder.decode();
      if (remaining) processLineChunks(remaining + '\n\n');
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setErrorMsg(err instanceof Error ? err.message : '通信エラーが発生しました');
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setLoading(false);
        setStreaming(false);
        setLoadingMore(false);
      }
    }
  };

  const handleResearch = () => {
    const term = (expansion?.originalQuery || queryInput).trim();
    if (!term) return;
    const nextRound = researchRound + 1;
    runSearch(term, 1, searchOptions, nextRound);
  };

  const handleFindSimilar = async (image: ReferenceImage) => {
    setActiveTab('search');
    setErrorMsg(null);
    setLoading(true);
    setImages([]);

    const fallback = image.categories?.[0] || image.matchedQuery || image.title;
    let nextQuery = fallback;
    try {
      const res = await fetch(`${API_BASE}/api/similar-query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: image.title,
          categories: image.categories,
          matchedQuery: image.matchedQuery,
          description: image.description,
          medium: image.medium,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { query?: string };
        if (data.query && data.query.trim()) {
          nextQuery = data.query.trim();
        }
      }
    } catch {
      // Fallback query is already prepared
    }
    await runSearch(nextQuery, 1);
  };

  const handleDimensionsResolved = (id: string, width: number, height: number) => {
    setImages((prev) =>
      prev.map((img) =>
        img.id === id && (!img.width || !img.height) ? { ...img, width, height } : img,
      ),
    );
  };

  const togglePin = (image: ReferenceImage) => {
    setBoardItems((prev) => {
      if (prev.some((b) => b.id === image.id)) {
        return prev.filter((b) => b.id !== image.id);
      }
      return [{ ...image, pinnedAt: Date.now() }, ...prev];
    });
  };

  const toggleCompareItem = (image: ReferenceImage) => {
    setCompareSelection((prev) => {
      if (prev.some((i) => i.id === image.id)) {
        return prev.filter((i) => i.id !== image.id);
      }
      if (prev.length >= 4) {
        return [...prev.slice(1), image];
      }
      return [...prev, image];
    });
  };

  const displayImages = useMemo(() => {
    if (resultOrderSeed === 0) return images;
    return reshuffleReferenceImages(images, resultOrderSeed, new Set(freshIds));
  }, [images, resultOrderSeed, freshIds]);

  const filteredImages = useMemo(() => {
    return displayImages.filter((img) => {
      if (selectedFacet !== 'all' && img.facetId !== selectedFacet) return false;
      if (selectedCategory !== 'all' && img.sourceCategory !== selectedCategory) return false;
      if (selectedLanguageFilter !== 'all' && img.language !== selectedLanguageFilter) return false;

      if (orientationFilter !== 'all') {
        if (!img.width || !img.height) return false;
        const ratio = img.width / img.height;
        if (orientationFilter === 'portrait' && ratio >= 0.92) return false;
        if (orientationFilter === 'landscape' && ratio <= 1.08) return false;
        if (orientationFilter === 'square' && (ratio < 0.92 || ratio > 1.08)) return false;
      }

      if (resolutionFilter === 'hd') {
        if (Math.max(img.width || 0, img.height || 0) < 1000) return false;
      }

      return true;
    });
  }, [
    displayImages,
    selectedFacet,
    selectedCategory,
    selectedLanguageFilter,
    orientationFilter,
    resolutionFilter,
  ]);

  const facetCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const img of images) {
      if (selectedCategory !== 'all' && img.sourceCategory !== selectedCategory) continue;
      counts[img.facetId] = (counts[img.facetId] || 0) + 1;
    }
    return counts;
  }, [images, selectedCategory]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: 0 };
    for (const img of images) {
      if (selectedFacet !== 'all' && img.facetId !== selectedFacet) continue;
      counts.all += 1;
      counts[img.sourceCategory] = (counts[img.sourceCategory] || 0) + 1;
    }
    return counts;
  }, [images, selectedFacet]);

  const lightboxIndex = lightboxImage
    ? filteredImages.findIndex((i) => i.id === lightboxImage.id)
    : -1;

  const masonryColumnClass: Record<number, string> = {
    2: 'columns-1 sm:columns-2',
    3: 'columns-2 md:columns-3',
    4: 'columns-2 md:columns-3 lg:columns-4',
    5: 'columns-2 md:columns-3 lg:columns-5',
    6: 'columns-2 sm:columns-3 md:columns-4 xl:columns-6',
    7: 'columns-2 sm:columns-4 md:columns-5 xl:columns-7',
  };

  const gridColumnClass: Record<number, string> = {
    2: 'grid-cols-1 sm:grid-cols-2',
    3: 'grid-cols-2 md:grid-cols-3',
    4: 'grid-cols-2 md:grid-cols-3 lg:grid-cols-4',
    5: 'grid-cols-2 md:grid-cols-3 lg:grid-cols-5',
    6: 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6',
    7: 'grid-cols-2 sm:grid-cols-4 md:grid-cols-5 xl:grid-cols-7',
  };

  const handlePrimaryAction = () => {
    if (boardItems.length > 0 && activeTab !== 'board') {
      setActiveTab('board');
    } else if (boardItems.length > 0 && activeTab === 'board') {
      exportBoardAsHtml(boardItems);
    } else {
      setActiveTab('search');
      setTimeout(() => searchInputRef.current?.focus(), 50);
    }
  };

  const primaryActionLabel =
    activeTab === 'board' && boardItems.length > 0
      ? 'HTML書き出し'
      : boardItems.length > 0
        ? `ボードを開く (${boardItems.length})`
        : '検索を開始';

  return (
    <div className="min-h-screen flex flex-col bg-[#F8F8F6] text-[#141518] dark:bg-[#0A0B0D] dark:text-[#F1F2F4]">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        boardCount={boardItems.length}
        onPrimaryAction={handlePrimaryAction}
        primaryActionLabel={primaryActionLabel}
      />

      <main className="flex-1 w-full max-w-[1600px] mx-auto px-4 md:px-8 pb-16">
        {activeTab === 'search' && (
          <>
            {/* Search Anchor Area */}
            <section
              className={`${
                images.length === 0 && !loading ? 'pt-20 pb-10' : 'pt-5 pb-3'
              } transition-all`}
            >
              <div className={images.length === 0 && !loading ? 'max-w-2xl mx-auto' : 'w-full'}>
                {images.length === 0 && !loading && (
                  <div className="mb-7">
                    <h1 className="font-display text-3xl md:text-4xl font-semibold tracking-tight text-zinc-900 dark:text-white [text-wrap:balance]">
                      ワードひとつで、描くための資料を一挙収集。
                    </h1>
                    <p className="mt-2.5 text-sm text-zinc-500 dark:text-zinc-400 leading-relaxed max-w-2xl [text-wrap:pretty]">
                      キーワードを多角的に展開し、世界の美術館・百科図版・写真アーカイブを一画面に集めます。
                    </p>
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    runSearch(queryInput, 1);
                  }}
                  className="flex flex-col sm:flex-row gap-2"
                >
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={searchInputRef}
                      type="search"
                      value={queryInput}
                      onChange={(e) => setQueryInput(e.target.value)}
                      placeholder="描きたいモチーフを入力（例：騎士の鎧）"
                      className="w-full h-11 pl-10 pr-4 rounded-md border border-zinc-300/90 dark:border-zinc-800 bg-white dark:bg-[#121318] text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-500 dark:focus:border-zinc-500"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowOptionsPanel((v) => !v)}
                    aria-expanded={showOptionsPanel}
                    className={`h-11 px-3.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center justify-center gap-1.5 ${
                      showOptionsPanel
                        ? 'border-zinc-900 dark:border-zinc-200 bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                        : 'border-zinc-300/90 dark:border-zinc-800 bg-white dark:bg-[#121318] text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span>詳細設定</span>
                  </button>

                  <button
                    type="submit"
                    disabled={loading}
                    className="h-11 px-6 rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-70 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center justify-center gap-2"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>収集中...</span>
                      </>
                    ) : (
                      <span>資料を検索</span>
                    )}
                  </button>
                </form>

                {/* Unboxed Minimal Language Toggles + Starter Terms */}
                <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-zinc-400 dark:text-zinc-500">
                  <span className="shrink-0 text-zinc-500 dark:text-zinc-400">言語:</span>
                  <button
                    type="button"
                    onClick={() => {
                      const hasJa = searchOptions.languages.includes('ja');
                      if (hasJa && searchOptions.languages.length === 1) return;
                      const nextLangs = hasJa
                        ? searchOptions.languages.filter((l) => l !== 'ja')
                        : (['ja', ...searchOptions.languages] as SearchLanguage[]);
                      setSearchOptions({ ...searchOptions, languages: nextLangs });
                    }}
                    className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      searchOptions.languages.includes('ja')
                        ? 'text-zinc-900 dark:text-zinc-100 font-medium underline underline-offset-4 decoration-blue-500'
                        : 'hover:text-zinc-800 dark:hover:text-zinc-300'
                    }`}
                  >
                    日本語
                  </button>

                  {QUICK_FOREIGN_LANGUAGES.map((lang) => {
                    const active = searchOptions.languages.includes(lang);
                    return (
                      <React.Fragment key={lang}>
                        <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-700">
                          ·
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const exists = searchOptions.languages.includes(lang);
                            if (exists && searchOptions.languages.length === 1) return;
                            const nextLangs = exists
                              ? searchOptions.languages.filter((l) => l !== lang)
                              : [...searchOptions.languages, lang];
                            setSearchOptions({ ...searchOptions, languages: nextLangs });
                          }}
                          className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active
                              ? 'text-zinc-900 dark:text-zinc-100 font-medium underline underline-offset-4 decoration-blue-500'
                              : 'hover:text-zinc-800 dark:hover:text-zinc-300'
                          }`}
                        >
                          +{LANGUAGE_LABELS[lang]}
                        </button>
                      </React.Fragment>
                    );
                  })}
                </div>

                {/* Collapsible Detailed Search Customization Panel */}
                {showOptionsPanel && (
                  <SearchOptionsPanel
                    options={searchOptions}
                    onChange={setSearchOptions}
                    hasActiveQuery={Boolean(queryInput.trim())}
                    onApplyAndSearch={() => runSearch(queryInput, 1, searchOptions)}
                  />
                )}

                {/* Quick starter terms as unboxed clean text links */}
                {images.length === 0 && !loading && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-zinc-400 dark:text-zinc-500">
                    <span className="shrink-0 text-zinc-500 dark:text-zinc-400">例:</span>
                    {STARTER_KEYWORDS.map((kw, i) => (
                      <React.Fragment key={kw}>
                        {i > 0 && (
                          <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-700">
                            ·
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => runSearch(kw, 1)}
                          className="hover:text-zinc-900 dark:hover:text-zinc-200 transition-colors cursor-pointer"
                        >
                          {kw}
                        </button>
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </div>

              {/* Quiet Empty State Overview */}
              {images.length === 0 && !loading && !errorMsg && (
                <div className="max-w-2xl mx-auto mt-16 pt-6 border-t border-zinc-200/70 dark:border-zinc-800/70 grid grid-cols-1 sm:grid-cols-3 gap-6 text-xs text-zinc-500 dark:text-zinc-400">
                  <div>
                    <h2 className="font-medium text-zinc-800 dark:text-zinc-200">
                      01. 日本語＋多言語横断
                    </h2>
                    <p className="mt-1 leading-relaxed">
                      日本語を軸に、英語や欧州・アジア言語までワンクリックで同時検索。
                    </p>
                  </div>
                  <div>
                    <h2 className="font-medium text-zinc-800 dark:text-zinc-200">
                      02. 美術館・図版を一括収集
                    </h2>
                    <p className="mt-1 leading-relaxed">
                      ジャパンサーチ・国会図書館・Wikipedia図版・欧米美術館を逐次展開。
                    </p>
                  </div>
                  <div>
                    <h2 className="font-medium text-zinc-800 dark:text-zinc-200">
                      03. 作画特化の観察ビュー
                    </h2>
                    <p className="mt-1 leading-relaxed">
                      明度確認・左右反転・補助線・配色抽出・4枚並列比較を標準搭載。
                    </p>
                  </div>
                </div>
              )}
            </section>

            {/* Error Banner */}
            {errorMsg && (
              <div className="mb-5 p-4 rounded-lg border border-rose-500/40 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300 flex items-center justify-between gap-4">
                <span>{errorMsg}</span>
                <button
                  type="button"
                  onClick={() => setErrorMsg(null)}
                  className="text-xs underline shrink-0 cursor-pointer"
                >
                  閉じる
                </button>
              </div>
            )}

            {/* AI Warning (non-blocking) */}
            {expansion?.aiWarning && !loading && (
              <div className="mb-4 px-4 py-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200">
                {expansion.aiWarning}
              </div>
            )}

            {/* AI Expansion Summary & Collapsible Observation Landmarks (Unboxed) */}
            {expansion && images.length > 0 && (
              <section className="mb-3 text-xs">
                <div className="py-1.5 flex flex-wrap items-center justify-between gap-3 text-zinc-500 dark:text-zinc-400">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium text-zinc-900 dark:text-zinc-100">
                      {expansion.originalQuery}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {expansion.selectedLanguages.map((l) => LANGUAGE_LABELS[l]).join(' · ')}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {images.length}件{elapsedMs ? ` (${(elapsedMs / 1000).toFixed(1)}s)` : ''}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={handleResearch}
                      disabled={streaming || loading}
                      title="別の切り口で検索し直し、新しい資料を追加したうえで並べ替えます"
                      aria-label="別の切り口で検索し直す"
                      className="text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1 cursor-pointer transition-colors"
                    >
                      <Shuffle className="w-3.5 h-3.5" />
                      <span className="whitespace-nowrap">
                        再検索{researchRound > 0 ? ` #${researchRound}` : ''}
                      </span>
                    </button>

                    {researchNotice !== null && (
                      <span
                        className={`font-mono tabular-nums whitespace-nowrap ${
                          researchNotice > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-zinc-400 dark:text-zinc-500'
                        }`}
                      >
                        {researchNotice > 0 ? `+${researchNotice}件` : '新着なし'}
                      </span>
                    )}

                    <span aria-hidden="true" className="h-3.5 w-px bg-zinc-200 dark:bg-zinc-800" />

                    <button
                      type="button"
                      onClick={() => setShowNotesPanel((v) => !v)}
                      className="text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 flex items-center gap-1 cursor-pointer transition-colors"
                    >
                      <span>{showNotesPanel ? '観察ポイントを隠す' : '観察ポイント・関連語'}</span>
                      {showNotesPanel ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {showNotesPanel && (
                  <div className="py-3 border-t border-zinc-200/70 dark:border-zinc-800/70 grid grid-cols-1 lg:grid-cols-12 gap-4">
                    <div className="lg:col-span-5">
                      <p className="text-zinc-500 dark:text-zinc-400 mb-1">関連キーワード</p>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-zinc-700 dark:text-zinc-200">
                        {expansion.japaneseTerms.map((term, i) => (
                          <React.Fragment key={term}>
                            {i > 0 && (
                              <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-700">
                                ·
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => runSearch(term, 1)}
                              className="hover:text-blue-600 dark:hover:text-blue-400 hover:underline cursor-pointer"
                            >
                              {term}
                            </button>
                          </React.Fragment>
                        ))}
                      </div>
                    </div>

                    {expansion.drawingNotes.length > 0 && (
                      <div className="lg:col-span-7">
                        <p className="text-zinc-500 dark:text-zinc-400 mb-1">作画の観察ポイント</p>
                        <p className="text-zinc-700 dark:text-zinc-300 leading-relaxed">
                          {expansion.drawingNotes.join('　/　')}
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}

            {/* Facet & Archive Filters + Wall Density Toolbar */}
            {(images.length > 0 || loading) && (
              <section className="mb-4 space-y-2">
                {/* Row 1: AI Facet Tabs (clean hairline underline tabs) */}
                {expansion && (
                  <div className="flex items-center gap-4 overflow-x-auto border-b border-zinc-200/70 dark:border-zinc-800/70">
                    <button
                      type="button"
                      onClick={() => setSelectedFacet('all')}
                      className={`pb-2 text-xs border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        selectedFacet === 'all'
                          ? 'border-blue-500 text-zinc-950 dark:text-white font-medium'
                          : 'border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                      }`}
                    >
                      <span className="tabular-nums">すべて ({images.length})</span>
                    </button>

                    {expansion.facets.map((facet) => {
                      const count = facetCounts[facet.id] || 0;
                      const active = selectedFacet === facet.id;
                      return (
                        <button
                          key={facet.id}
                          type="button"
                          onClick={() => setSelectedFacet(facet.id)}
                          title={`検索語: ${facet.queryJa} / ${facet.queryEn}`}
                          className={`pb-2 text-xs border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active
                              ? 'border-blue-500 text-zinc-950 dark:text-white font-medium'
                              : 'border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                          }`}
                        >
                          <span className="tabular-nums">
                            {facet.labelJa} ({count})
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Row 2: Archive Source Filter + Quiet Wall Controls */}
                <div className="flex flex-wrap items-center justify-between gap-3 py-1.5 border-b border-zinc-200/70 dark:border-zinc-800/70">
                  {/* Source Category Links */}
                  <div className="flex items-center gap-3 overflow-x-auto text-xs">
                    {SOURCE_CATEGORY_TABS.map((tab) => {
                      const count = categoryCounts[tab.id] || 0;
                      if (tab.id !== 'all' && count === 0) return null;
                      const active = selectedCategory === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setSelectedCategory(tab.id)}
                          className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active
                              ? 'text-zinc-950 dark:text-white font-medium'
                              : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                          }`}
                        >
                          <span className="tabular-nums">
                            {tab.label} ({count})
                          </span>
                        </button>
                      );
                    })}

                    {expansion && expansion.selectedLanguages.length > 1 && (
                      <>
                        <span className="h-3.5 w-px bg-zinc-200 dark:bg-zinc-800 shrink-0" />
                        <select
                          value={selectedLanguageFilter}
                          onChange={(e) =>
                            setSelectedLanguageFilter(e.target.value as 'all' | SearchLanguage)
                          }
                          aria-label="言語で絞り込み"
                          className="py-1 bg-transparent text-xs text-zinc-600 dark:text-zinc-300 focus:outline-none cursor-pointer shrink-0"
                        >
                          <option value="all" className="dark:bg-[#13151A]">
                            全言語
                          </option>
                          {expansion.selectedLanguages.map((lang) => (
                            <option key={lang} value={lang} className="dark:bg-[#13151A]">
                              {LANGUAGE_LABELS[lang]}のみ
                            </option>
                          ))}
                        </select>
                      </>
                    )}
                  </div>

                  {/* Wall View Controls (borderless unified toolbar) */}
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <select
                      value={orientationFilter}
                      onChange={(e) => setOrientationFilter(e.target.value as OrientationFilter)}
                      aria-label="画像の向きで絞り込み"
                      className={`px-2 py-1 rounded-md text-xs bg-transparent focus:outline-none cursor-pointer shrink-0 transition-colors ${
                        orientationFilter !== 'all'
                          ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-medium'
                          : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                      }`}
                    >
                      <option value="all" className="dark:bg-[#13151A]">
                        向き: すべて
                      </option>
                      <option value="portrait" className="dark:bg-[#13151A]">
                        縦長のみ
                      </option>
                      <option value="landscape" className="dark:bg-[#13151A]">
                        横長のみ
                      </option>
                      <option value="square" className="dark:bg-[#13151A]">
                        正方形のみ
                      </option>
                    </select>

                    <button
                      type="button"
                      onClick={() => setResolutionFilter((r) => (r === 'all' ? 'hd' : 'all'))}
                      title="長辺1000px以上の高解像度資料のみ表示"
                      className={`px-2 py-1 rounded-md text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        resolutionFilter === 'hd'
                          ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-medium'
                          : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70'
                      }`}
                    >
                      1000px+
                    </button>

                    <span className="hidden md:inline-block h-3.5 w-px bg-zinc-200 dark:bg-zinc-800 mx-0.5" />

                    <label className="hidden md:flex items-center gap-1.5 text-zinc-500 dark:text-zinc-400 px-1">
                      <span className="whitespace-nowrap font-mono tabular-nums">{columns}列</span>
                      <input
                        type="range"
                        min={2}
                        max={7}
                        value={columns}
                        onChange={(e) => setColumns(Number(e.target.value))}
                        aria-label="表示列数"
                        className="w-16 accent-zinc-700 dark:accent-zinc-300 cursor-pointer"
                      />
                    </label>

                    <div className="flex items-center rounded-md bg-zinc-200/60 dark:bg-zinc-900 p-0.5">
                      <button
                        type="button"
                        onClick={() => setLayoutMode('masonry')}
                        title="原寸比率マソンリー"
                        className={`px-2 py-1 rounded flex items-center gap-1 cursor-pointer transition-colors ${
                          layoutMode === 'masonry'
                            ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white font-medium'
                            : 'text-zinc-500 dark:text-zinc-400'
                        }`}
                      >
                        <LayoutGrid className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">原寸</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setLayoutMode('grid')}
                        title="均一スクエアグリッド"
                        className={`px-2 py-1 rounded flex items-center gap-1 cursor-pointer transition-colors ${
                          layoutMode === 'grid'
                            ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white font-medium'
                            : 'text-zinc-500 dark:text-zinc-400'
                        }`}
                      >
                        <Grid className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">均一</span>
                      </button>
                    </div>

                    <span className="h-3.5 w-px bg-zinc-200 dark:bg-zinc-800 mx-0.5" />

                    <button
                      type="button"
                      onClick={() => setGlobalGrayscale((v) => !v)}
                      title="一覧全体をグレースケールで明度確認"
                      className={`px-2 py-1 rounded-md text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        globalGrayscale
                          ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-medium'
                          : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70'
                      }`}
                    >
                      <Contrast className="w-3.5 h-3.5" />
                      <span>明度</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (compareMode && compareSelection.length >= 2) {
                          setCompareModalOpen(true);
                        } else {
                          setCompareMode((v) => !v);
                        }
                      }}
                      className={`px-2 py-1 rounded-md text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        compareMode
                          ? 'bg-blue-600 text-white font-medium'
                          : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70'
                      }`}
                    >
                      <Columns2 className="w-3.5 h-3.5" />
                      <span className="tabular-nums">
                        {compareMode
                          ? compareSelection.length >= 2
                            ? `${compareSelection.length}枚を比較`
                            : `比較 (${compareSelection.length}/4)`
                          : '比較'}
                      </span>
                    </button>

                    {compareMode && (
                      <button
                        type="button"
                        onClick={() => {
                          setCompareMode(false);
                          setCompareSelection([]);
                        }}
                        className="px-1.5 py-1 text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
                      >
                        解除
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setDarkTheme((d) => !d)}
                      title={darkTheme ? 'ライトテーマに切替' : 'ダークテーマに切替'}
                      aria-label="背景テーマ切替"
                      className="p-1.5 rounded-md text-zinc-500 dark:text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer transition-colors"
                    >
                      {darkTheme ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              </section>
            )}

            {/* Quiet Live Streaming Bar */}
            {streaming && (
              <div className="mb-3 py-1 flex items-center justify-between gap-3 text-xs text-zinc-500 dark:text-zinc-400">
                <div className="flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500 shrink-0" />
                  <span className="font-mono tabular-nums">
                    収集中… {images.length}件取得済み
                  </span>
                </div>
                <button
                  type="button"
                  onClick={stopSearch}
                  className="text-zinc-500 hover:text-rose-500 flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  <span>停止</span>
                </button>
              </div>
            )}

            {/* Loading Skeleton Grid (only before first batch arrives) */}
            {loading && images.length === 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 pt-2">
                {Array.from({ length: 15 }).map((_, i) => (
                  <div
                    key={i}
                    className={`rounded-lg bg-zinc-200 dark:bg-[#171920] animate-pulse ${
                      i % 3 === 0 ? 'h-64' : i % 2 === 0 ? 'h-48' : 'h-56'
                    }`}
                  />
                ))}
              </div>
            )}

            {/* Exhaustive Reference Wall */}
            {filteredImages.length > 0 && (
              <>
                {layoutMode === 'masonry' ? (
                  <div className={`${masonryColumnClass[columns]} gap-3`}>
                    {filteredImages.map((img) => (
                      <ReferenceCard
                        key={img.id}
                        image={img}
                        layoutMode="masonry"
                        globalGrayscale={globalGrayscale}
                        isPinned={pinnedIds.has(img.id)}
                        compareMode={compareMode}
                        isCompareSelected={compareSelection.some((c) => c.id === img.id)}
                        onOpen={setLightboxImage}
                        onTogglePin={togglePin}
                        onToggleCompare={toggleCompareItem}
                        onFindSimilar={handleFindSimilar}
                        onDimensionsResolved={handleDimensionsResolved}
                      />
                    ))}
                  </div>
                ) : (
                  <div className={`grid ${gridColumnClass[columns]} gap-3`}>
                    {filteredImages.map((img) => (
                      <ReferenceCard
                        key={img.id}
                        image={img}
                        layoutMode="grid"
                        globalGrayscale={globalGrayscale}
                        isPinned={pinnedIds.has(img.id)}
                        compareMode={compareMode}
                        isCompareSelected={compareSelection.some((c) => c.id === img.id)}
                        onOpen={setLightboxImage}
                        onTogglePin={togglePin}
                        onToggleCompare={toggleCompareItem}
                        onFindSimilar={handleFindSimilar}
                        onDimensionsResolved={handleDimensionsResolved}
                      />
                    ))}
                  </div>
                )}

                {/* Load More Deep Search */}
                {hasMore && !streaming && (
                  <div className="mt-8 flex justify-center">
                    <button
                      type="button"
                      onClick={() => runSearch(expansion?.originalQuery || queryInput, currentPage + 1)}
                      disabled={loadingMore}
                      className="px-6 py-2.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-[#14171D] hover:border-blue-500 text-sm font-medium text-zinc-900 dark:text-zinc-100 flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {loadingMore ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>次ページの資料を取得中...</span>
                        </>
                      ) : (
                        <>
                          <Plus className="w-4 h-4" />
                          <span>さらに深掘りして資料を追加取得</span>
                        </>
                      )}
                    </button>
                  </div>
                )}
              </>
            )}

            {/* Empty filtered state */}
            {!loading && images.length > 0 && filteredImages.length === 0 && (
              <div className="py-16 text-center">
                <p className="text-sm text-zinc-500 dark:text-zinc-400">
                  この絞り込み条件に該当する資料はありません。
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedFacet('all');
                    setSelectedCategory('all');
                    setSelectedLanguageFilter('all');
                    setOrientationFilter('all');
                    setResolutionFilter('all');
                  }}
                  className="mt-3 text-xs text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  フィルターをすべて解除
                </button>
              </div>
            )}

            {/* No results after search */}
            {!loading && !streaming && expansion && images.length === 0 && !errorMsg && (
              <div className="py-16 text-center">
                <p className="text-sm text-zinc-600 dark:text-zinc-400">
                  「{expansion.originalQuery}」に一致する公開資料が見つかりませんでした。別の表現やより広い名詞で試してください。
                </p>
              </div>
            )}
          </>
        )}

        {activeTab === 'board' && (
          <ReferenceBoardView
            items={boardItems}
            onOpenImage={setLightboxImage}
            onRemoveItem={(id) => setBoardItems((prev) => prev.filter((item) => item.id !== id))}
            onUpdateNote={(id, note) =>
              setBoardItems((prev) =>
                prev.map((item) => (item.id === id ? { ...item, note } : item)),
              )
            }
            onClearBoard={() => setBoardItems([])}
            onGoSearch={() => setActiveTab('search')}
          />
        )}

        {activeTab === 'history' && (
          <section className="max-w-2xl mx-auto py-10 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-zinc-200/80 dark:border-zinc-800/80">
              <h2 className="font-display text-lg font-semibold">検索履歴</h2>
              {history.length > 0 && (
                <button
                  type="button"
                  onClick={() => setHistory([])}
                  className="text-xs text-zinc-500 hover:text-rose-500 flex items-center gap-1 cursor-pointer transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>履歴をクリア</span>
                </button>
              )}
            </div>

            {history.length === 0 ? (
              <p className="py-12 text-center text-sm text-zinc-500">
                まだ検索履歴がありません。
              </p>
            ) : (
              <div className="divide-y divide-zinc-200/70 dark:divide-zinc-800/70">
                {history.map((entry) => (
                  <button
                    key={entry.query}
                    type="button"
                    onClick={() => runSearch(entry.query, 1)}
                    className="w-full py-3 flex items-center justify-between gap-4 text-left hover:opacity-75 transition-opacity cursor-pointer"
                  >
                    <div>
                      <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {entry.query}
                      </div>
                      <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400 font-mono tabular-nums">
                        {entry.primaryEnglish} · {entry.facetsCount}ファセット · {entry.totalFound}件
                      </div>
                    </div>
                    <span className="text-xs text-zinc-400 font-mono tabular-nums shrink-0">
                      {new Date(entry.searchedAt).toLocaleDateString('ja-JP')}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {activeTab === 'guide' && (
          <section className="max-w-2xl mx-auto py-10 space-y-8">
            <div className="pb-3 border-b border-zinc-200/80 dark:border-zinc-800/80">
              <h2 className="font-display text-lg font-semibold">作画活用ガイド</h2>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                資料収集と拡大ビューワーの基本操作
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
              <div>
                <h3 className="font-medium text-zinc-900 dark:text-zinc-100">
                  01. 多角的な一括収集と芋づる検索
                </h3>
                <p className="mt-1.5 text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  日本語キーワードから複数の英語・多言語クエリへ展開して各アーカイブを横断収集します。気になる画像右上の虫眼鏡やカテゴリから似た資料を続けて辿れます。
                </p>
              </div>

              <div>
                <h3 className="font-medium text-zinc-900 dark:text-zinc-100">
                  02. 明度確認・並列比較
                </h3>
                <p className="mt-1.5 text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  一覧の「明度」ボタンで全体のグレースケールを確認できます。「比較」または参考ボードからは最大4枚を並べて比較できます。
                </p>
              </div>
            </div>

            <div className="pt-4 border-t border-zinc-200/80 dark:border-zinc-800/80">
              <div className="pb-2 text-xs font-medium text-zinc-800 dark:text-zinc-200">
                拡大ビューワーのショートカット
              </div>
              <dl className="divide-y divide-zinc-200/60 dark:divide-zinc-800/60 text-xs">
                {[
                  ['← / →', '前後の資料へ移動'],
                  ['G', 'グレースケール切替'],
                  ['H / V', '左右反転 / 上下反転'],
                  ['C', '陰影コントラスト強調'],
                  ['X', '構図補助線（3分割 / 対角線）'],
                  ['P', '参考ボードに保存 / 解除'],
                  ['0 / Esc', 'リセット / 閉じる'],
                ].map(([key, desc]) => (
                  <div key={key} className="py-2 flex items-center justify-between gap-4">
                    <dt className="font-mono font-medium text-zinc-900 dark:text-zinc-100">{key}</dt>
                    <dd className="text-zinc-500 dark:text-zinc-400 text-right">{desc}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>
        )}
      </main>

      {/* Quick Inline Compare Modal (from Search Wall) */}
      {compareModalOpen && compareSelection.length >= 2 && (
        <div
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm p-4 md:p-8 flex flex-col"
          role="dialog"
          aria-modal="true"
          aria-label="複数資料の並列比較"
        >
          <div className="flex items-center justify-between pb-3 border-b border-zinc-800 text-white">
            <h2 className="font-display text-base font-semibold">
              並列比較（{compareSelection.length}枚）
            </h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setGlobalGrayscale((v) => !v)}
                className={`px-3 py-1.5 rounded text-xs font-medium cursor-pointer ${
                  globalGrayscale ? 'bg-blue-600 text-white' : 'bg-zinc-800 text-zinc-200'
                }`}
              >
                グレースケール
              </button>
              <button
                type="button"
                onClick={() => setCompareModalOpen(false)}
                className="w-8 h-8 rounded bg-zinc-800 hover:bg-zinc-700 flex items-center justify-center cursor-pointer"
                aria-label="比較を閉じる"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div
            className={`flex-1 grid gap-4 pt-4 min-h-0 ${
              compareSelection.length === 2
                ? 'grid-cols-1 md:grid-cols-2'
                : compareSelection.length === 3
                  ? 'grid-cols-1 md:grid-cols-3'
                  : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'
            }`}
          >
            {compareSelection.map((item) => (
              <div
                key={item.id}
                className="rounded-lg border border-zinc-800 bg-[#121419] flex flex-col overflow-hidden min-h-0"
              >
                <div className="flex-1 flex items-center justify-center p-2 min-h-0">
                  <img
                    src={item.fullUrl || item.thumbUrl}
                    alt={item.title}
                    referrerPolicy="no-referrer"
                    className={`max-w-full max-h-full object-contain ${
                      globalGrayscale ? 'grayscale contrast-115' : ''
                    }`}
                  />
                </div>
                <div className="px-3 py-2 border-t border-zinc-800 text-xs text-zinc-300 flex items-center justify-between gap-2">
                  <span className="truncate">{item.title}</span>
                  <button
                    type="button"
                    onClick={() => togglePin(item)}
                    className="text-blue-400 hover:underline shrink-0 cursor-pointer"
                  >
                    {pinnedIds.has(item.id) ? '保存済み' : 'ボードへ保存'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Lightbox Study Modal */}
      {lightboxImage && (
        <ReferenceLightbox
          image={lightboxImage}
          hasPrev={lightboxIndex > 0}
          hasNext={lightboxIndex >= 0 && lightboxIndex < filteredImages.length - 1}
          isPinned={pinnedIds.has(lightboxImage.id)}
          onClose={() => setLightboxImage(null)}
          onPrev={() => {
            if (lightboxIndex > 0) setLightboxImage(filteredImages[lightboxIndex - 1]);
          }}
          onNext={() => {
            if (lightboxIndex >= 0 && lightboxIndex < filteredImages.length - 1) {
              setLightboxImage(filteredImages[lightboxIndex + 1]);
            }
          }}
          onTogglePin={togglePin}
          onSearchRelated={(term) => runSearch(term, 1)}
          onFindSimilar={handleFindSimilar}
        />
      )}
    </div>
  );
}
