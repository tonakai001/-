import React, { useState } from 'react';
import { Columns2, Contrast, Download, FlipHorizontal2, Trash2 } from 'lucide-react';
import type { PinnedBoardItem, ReferenceImage } from '../types/reference';
import { exportBoardAsHtml } from '../utils/colorPalette';

interface ReferenceBoardViewProps {
  items: PinnedBoardItem[];
  onOpenImage: (image: ReferenceImage) => void;
  onRemoveItem: (id: string) => void;
  onUpdateNote: (id: string, note: string) => void;
  onClearBoard: () => void;
  onGoSearch: () => void;
}

export const ReferenceBoardView: React.FC<ReferenceBoardViewProps> = ({
  items,
  onOpenImage,
  onRemoveItem,
  onUpdateNote,
  onClearBoard,
  onGoSearch,
}) => {
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareActive, setCompareActive] = useState(false);
  const [compareGrayscale, setCompareGrayscale] = useState(false);
  const [compareFlipH, setCompareFlipH] = useState(false);

  const toggleCompareId = (id: string) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= 4) return [...prev.slice(1), id];
      return [...prev, id];
    });
  };

  const comparedItems = items.filter((item) => compareIds.includes(item.id));

  if (items.length === 0) {
    return (
      <section className="max-w-2xl mx-auto py-20 text-center">
        <h2 className="font-display text-2xl font-semibold text-zinc-900 dark:text-zinc-100">
          参考ボードはまだ空です
        </h2>
        <p className="mt-2.5 text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
          資料検索で見つかった画像のブックマークアイコンを押すと、ここに保存されます。
          保存した資料は最大4枚の並列比較や、HTML資料シートとしての書き出しが可能です。
        </p>
        <button
          type="button"
          onClick={onGoSearch}
          className="mt-6 px-5 py-2.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium transition-colors cursor-pointer"
        >
          資料検索へ戻る
        </button>
      </section>
    );
  }

  return (
    <section className="py-6 space-y-6">
      {/* Board Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-zinc-200 dark:border-zinc-800">
        <div>
          <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
            保存済み参考ボード
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400 font-mono tabular-nums">
            {items.length} 点の資料を保持（ブラウザに自動保存）
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setCompareActive((v) => !v)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              compareActive
                ? 'bg-blue-600 text-white'
                : 'border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            <Columns2 className="w-3.5 h-3.5" />
            <span>並列比較 ({compareIds.length}/4)</span>
          </button>

          <button
            type="button"
            onClick={() => exportBoardAsHtml(items)}
            className="px-3 py-1.5 rounded-md text-xs font-medium border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>HTMLシート書き出し</span>
          </button>

          <button
            type="button"
            onClick={onClearBoard}
            className="px-3 py-1.5 rounded-md text-xs font-medium border border-zinc-300 dark:border-zinc-700 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>すべてクリア</span>
          </button>
        </div>
      </div>

      {/* Side-by-Side Comparison Stage */}
      {compareActive && (
        <div className="py-4 border-b border-zinc-200 dark:border-zinc-800 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              最大4枚を選択してプロポーションや明度を比較できます。
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCompareGrayscale((v) => !v)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1 cursor-pointer transition-colors ${
                  compareGrayscale
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800'
                }`}
              >
                <Contrast className="w-3.5 h-3.5" />
                <span>一括グレースケール</span>
              </button>
              <button
                type="button"
                onClick={() => setCompareFlipH((v) => !v)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1 cursor-pointer transition-colors ${
                  compareFlipH
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800'
                }`}
              >
                <FlipHorizontal2 className="w-3.5 h-3.5" />
                <span>一括左右反転</span>
              </button>
            </div>
          </div>

          {comparedItems.length > 0 ? (
            <div
              className={`grid gap-3 ${
                comparedItems.length === 1
                  ? 'grid-cols-1 max-w-xl'
                  : comparedItems.length === 2
                    ? 'grid-cols-1 md:grid-cols-2'
                    : comparedItems.length === 3
                      ? 'grid-cols-1 md:grid-cols-3'
                      : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'
              }`}
            >
              {comparedItems.map((item) => (
                <div
                  key={item.id}
                  className="rounded-md overflow-hidden bg-black/95 flex flex-col"
                >
                  <div className="h-[320px] flex items-center justify-center p-2">
                    <img
                      src={item.thumbUrl}
                      alt={item.title}
                      referrerPolicy="no-referrer"
                      style={{ transform: compareFlipH ? 'scaleX(-1)' : undefined }}
                      className={`max-w-full max-h-full object-contain ${
                        compareGrayscale ? 'grayscale contrast-115' : ''
                      }`}
                    />
                  </div>
                  <div className="px-3 py-2 flex items-center justify-between gap-2 text-xs text-zinc-300">
                    <span className="truncate">{item.title}</span>
                    <button
                      type="button"
                      onClick={() => toggleCompareId(item.id)}
                      className="text-zinc-400 hover:text-white shrink-0 cursor-pointer"
                    >
                      外す
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-zinc-500 py-4 text-center">
              比較したい資料の「比較に選ぶ」を押してください。
            </p>
          )}
        </div>
      )}

      {/* Board Grid with Artist Notes */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-5">
        {items.map((item) => {
          const isSelected = compareIds.includes(item.id);
          return (
            <article key={item.id} className="flex flex-col">
              <button
                type="button"
                onClick={() => onOpenImage(item)}
                className={`relative aspect-[4/3] w-full overflow-hidden rounded-md bg-zinc-200/70 dark:bg-zinc-900 cursor-pointer ${
                  isSelected ? 'ring-2 ring-blue-500' : ''
                }`}
              >
                <img
                  src={item.thumbUrl}
                  alt={item.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover hover:scale-[1.02] transition-transform duration-150"
                />
              </button>

              <div className="pt-2.5 flex-1 flex flex-col gap-1.5">
                <div>
                  <h3 className="text-xs font-medium text-zinc-900 dark:text-zinc-100 line-clamp-1">
                    {item.title}
                  </h3>
                  <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">
                    {item.sourceName} · {item.facetLabel}
                  </p>
                </div>

                <input
                  type="text"
                  value={item.note || ''}
                  onChange={(e) => onUpdateNote(item.id, e.target.value)}
                  placeholder="メモを追加…"
                  className="w-full py-1 text-xs bg-transparent border-b border-zinc-200 dark:border-zinc-800 text-zinc-800 dark:text-zinc-200 placeholder:text-zinc-400 dark:placeholder:text-zinc-600 focus:outline-none focus:border-zinc-500 dark:focus:border-zinc-400"
                />

                <div className="mt-auto pt-1 flex items-center justify-between gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      if (!compareActive) setCompareActive(true);
                      toggleCompareId(item.id);
                    }}
                    className={`cursor-pointer transition-colors ${
                      isSelected
                        ? 'text-blue-500 font-medium'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                    }`}
                  >
                    {isSelected ? '比較中' : '比較に選ぶ'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveItem(item.id)}
                    className="text-zinc-400 hover:text-rose-500 cursor-pointer transition-colors"
                  >
                    削除
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
};
