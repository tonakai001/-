import React from 'react';
import { Check, RotateCcw } from 'lucide-react';
import {
  DEFAULT_SEARCH_OPTIONS,
  LANGUAGE_LABELS,
  type MediaFocus,
  type SearchDepth,
  type SearchLanguage,
  type SearchOptions,
  type SourceCategory,
} from '../types/reference';

interface SearchOptionsPanelProps {
  options: SearchOptions;
  onChange: (next: SearchOptions) => void;
  onApplyAndSearch?: () => void;
  hasActiveQuery: boolean;
}

const ALL_LANGUAGES: SearchLanguage[] = ['ja', 'en', 'zh', 'fr', 'de', 'es', 'ko'];

const ARCHIVE_CATEGORIES: Array<{ id: SourceCategory; label: string }> = [
  { id: 'museum', label: '美術館・古資料' },
  { id: 'encyclopedia', label: '百科・図解' },
  { id: 'photo', label: '写真・スナップ' },
  { id: 'nature', label: '生物・自然' },
  { id: 'space', label: '宇宙・空' },
];

export const SearchOptionsPanel: React.FC<SearchOptionsPanelProps> = ({
  options,
  onChange,
  onApplyAndSearch,
  hasActiveQuery,
}) => {
  const toggleLanguage = (lang: SearchLanguage) => {
    const exists = options.languages.includes(lang);
    if (exists && options.languages.length === 1) return;
    const nextLangs = exists
      ? options.languages.filter((l) => l !== lang)
      : [...options.languages, lang];
    onChange({ ...options, languages: nextLangs });
  };

  const applyLanguagePreset = (preset: 'ja-only' | 'ja-en' | 'all') => {
    if (preset === 'ja-only') {
      onChange({ ...options, languages: ['ja'] });
    } else if (preset === 'ja-en') {
      onChange({ ...options, languages: ['ja', 'en'] });
    } else {
      onChange({ ...options, languages: [...ALL_LANGUAGES] });
    }
  };

  const toggleCategory = (cat: SourceCategory) => {
    const exists = options.categories.includes(cat);
    if (exists && options.categories.length === 1) return;
    const nextCats = exists
      ? options.categories.filter((c) => c !== cat)
      : [...options.categories, cat];
    onChange({ ...options, categories: nextCats });
  };

  return (
    <div className="mt-4 pt-4 border-t border-zinc-200/80 dark:border-zinc-800/80 space-y-5 text-xs">
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="font-medium text-zinc-800 dark:text-zinc-200">
          検索条件のカスタマイズ
        </span>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => onChange(DEFAULT_SEARCH_OPTIONS)}
            className="text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 flex items-center gap-1 cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3 h-3" />
            <span>標準に戻す</span>
          </button>
          {hasActiveQuery && onApplyAndSearch && (
            <button
              type="button"
              onClick={onApplyAndSearch}
              className="px-3 py-1 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 font-medium cursor-pointer transition-opacity whitespace-nowrap shrink-0"
            >
              この条件で再検索
            </button>
          )}
        </div>
      </div>

      {/* Languages */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-zinc-500 dark:text-zinc-400">検索言語</span>
          <div className="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
            <button
              type="button"
              onClick={() => applyLanguagePreset('ja-only')}
              className="hover:text-zinc-900 dark:hover:text-zinc-100 hover:underline cursor-pointer"
            >
              日本語のみ
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => applyLanguagePreset('ja-en')}
              className="hover:text-zinc-900 dark:hover:text-zinc-100 hover:underline cursor-pointer"
            >
              日＋英
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => applyLanguagePreset('all')}
              className="hover:text-zinc-900 dark:hover:text-zinc-100 hover:underline cursor-pointer"
            >
              全7言語
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {ALL_LANGUAGES.map((lang) => {
            const active = options.languages.includes(lang);
            return (
              <button
                key={lang}
                type="button"
                onClick={() => toggleLanguage(lang)}
                className={`px-2.5 py-1 rounded-md text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-medium'
                    : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70'
                }`}
              >
                {LANGUAGE_LABELS[lang]}
              </button>
            );
          })}
        </div>
      </div>

      {/* Media Focus & Search Depth */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-zinc-200/60 dark:border-zinc-800/60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-zinc-500 dark:text-zinc-400">資料タイプ</span>
          <div className="inline-flex rounded-md bg-zinc-200/60 dark:bg-zinc-900 p-0.5">
            {(
              [
                ['all', 'すべて'],
                ['photo', '実写・写真'],
                ['artwork', '図版・絵画'],
              ] as Array<[MediaFocus, string]>
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => onChange({ ...options, mediaFocus: val })}
                className={`px-2.5 py-1 rounded text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  options.mediaFocus === val
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white font-medium'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-zinc-500 dark:text-zinc-400">検索深度</span>
          <div className="inline-flex rounded-md bg-zinc-200/60 dark:bg-zinc-900 p-0.5">
            {(
              [
                ['standard', '標準'],
                ['exhaustive', '超網羅'],
              ] as Array<[SearchDepth, string]>
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => onChange({ ...options, depth: val })}
                className={`px-2.5 py-1 rounded text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  options.depth === val
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white font-medium'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Archive Categories & Deep Extraction */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-4 border-t border-zinc-200/60 dark:border-zinc-800/60">
        <div className="space-y-2">
          <span className="block text-zinc-500 dark:text-zinc-400">対象アーカイブ</span>
          <div className="flex flex-wrap gap-1.5">
            {ARCHIVE_CATEGORIES.map((cat) => {
              const active = options.categories.includes(cat.id);
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => toggleCategory(cat.id)}
                  className={`px-2.5 py-1 rounded-md text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-medium'
                      : 'text-zinc-500 dark:text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70'
                  }`}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <span className="block text-zinc-500 dark:text-zinc-400">深掘り抽出オプション</span>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {(
              [
                ['extractWikiArticleImages', 'Wikipedia記事内図版'],
                ['crawlWikimediaCategories', 'Wikimediaカテゴリ展開'],
                ['expandJapanSearchAngles', 'ジャパンサーチ複数角度'],
              ] as const
            ).map(([key, label]) => {
              const checked = options[key];
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onChange({ ...options, [key]: !checked })}
                  className="inline-flex items-center gap-1.5 text-xs text-zinc-700 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white cursor-pointer"
                >
                  <span
                    className={`w-3.5 h-3.5 rounded-xs flex items-center justify-center border transition-colors ${
                      checked
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'border-zinc-400 dark:border-zinc-600'
                    }`}
                  >
                    {checked && <Check className="w-2.5 h-2.5" />}
                  </span>
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Include & Exclude terms */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-zinc-200/60 dark:border-zinc-800/60">
        <label className="block space-y-1">
          <span className="text-zinc-500 dark:text-zinc-400">追加キーワード</span>
          <input
            type="text"
            value={options.includeTerms}
            onChange={(e) => onChange({ ...options, includeTerms: e.target.value })}
            placeholder="例：三面図、構造、逆光"
            className="w-full px-3 py-1.5 rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#121318] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-600 focus:outline-none focus:border-zinc-500 dark:focus:border-zinc-400"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-zinc-500 dark:text-zinc-400">除外キーワード</span>
          <input
            type="text"
            value={options.excludeTerms}
            onChange={(e) => onChange({ ...options, excludeTerms: e.target.value })}
            placeholder="例：ロゴ 地図"
            className="w-full px-3 py-1.5 rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#121318] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-600 focus:outline-none focus:border-zinc-500 dark:focus:border-zinc-400"
          />
        </label>
      </div>
    </div>
  );
};
