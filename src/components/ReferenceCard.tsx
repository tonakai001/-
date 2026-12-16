import React, { useState } from 'react';
import { Bookmark, Check, ImageOff, Maximize2, Search } from 'lucide-react';
import type { ReferenceImage } from '../types/reference';

interface ReferenceCardProps {
  image: ReferenceImage;
  layoutMode: 'masonry' | 'grid';
  globalGrayscale: boolean;
  isPinned: boolean;
  isCompareSelected?: boolean;
  compareMode?: boolean;
  onOpen: (image: ReferenceImage) => void;
  onTogglePin: (image: ReferenceImage) => void;
  onToggleCompare?: (image: ReferenceImage) => void;
  onFindSimilar?: (image: ReferenceImage) => void;
  onDimensionsResolved?: (id: string, width: number, height: number) => void;
}

export const ReferenceCard: React.FC<ReferenceCardProps> = ({
  image,
  layoutMode,
  globalGrayscale,
  isPinned,
  isCompareSelected = false,
  compareMode = false,
  onOpen,
  onTogglePin,
  onToggleCompare,
  onFindSimilar,
  onDimensionsResolved,
}) => {
  const [src, setSrc] = useState(image.thumbUrl);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  const handleError = () => {
    if (src !== image.fallbackUrl && image.fallbackUrl) {
      setSrc(image.fallbackUrl);
      return;
    }
    if (src !== image.fullUrl && image.fullUrl) {
      setSrc(image.fullUrl);
      return;
    }
    setFailed(true);
  };

  const aspectStyle =
    layoutMode === 'masonry' && image.width && image.height
      ? { aspectRatio: `${image.width} / ${image.height}` }
      : undefined;

  return (
    <article
      className={`group relative overflow-hidden rounded-md transition-all duration-150 bg-zinc-200/60 dark:bg-[#14161B] ${
        isCompareSelected ? 'ring-2 ring-blue-500' : ''
      } ${layoutMode === 'masonry' ? 'mb-3 break-inside-avoid' : ''}`}
    >
      <button
        type="button"
        onClick={() => (compareMode && onToggleCompare ? onToggleCompare(image) : onOpen(image))}
        className={`relative block w-full text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
          layoutMode === 'grid' ? 'aspect-square' : ''
        }`}
        style={layoutMode === 'masonry' ? aspectStyle : undefined}
        aria-label={`${image.title} を拡大表示`}
      >
        {!failed ? (
          <img
            src={src}
            alt={image.title}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={(e) => {
              setLoaded(true);
              if (
                onDimensionsResolved &&
                (!image.width || !image.height) &&
                e.currentTarget.naturalWidth > 0 &&
                e.currentTarget.naturalHeight > 0
              ) {
                onDimensionsResolved(
                  image.id,
                  e.currentTarget.naturalWidth,
                  e.currentTarget.naturalHeight,
                );
              }
            }}
            onError={handleError}
            className={`w-full transition-all duration-200 ${
              layoutMode === 'grid' ? 'h-full object-cover' : 'h-auto object-cover'
            } ${loaded ? 'opacity-100' : 'opacity-0'} ${
              globalGrayscale ? 'grayscale contrast-110' : ''
            } group-hover:scale-[1.015]`}
          />
        ) : (
          <div className="w-full min-h-[160px] flex flex-col items-center justify-center p-4 text-center bg-gradient-to-br from-zinc-200 to-zinc-300 dark:from-zinc-800 dark:to-zinc-900">
            <ImageOff className="w-5 h-5 text-zinc-500 mb-2" />
            <span className="text-xs text-zinc-600 dark:text-zinc-400 line-clamp-2">
              {image.title}
            </span>
          </div>
        )}

        {!loaded && !failed && (
          <div className="absolute inset-0 min-h-[140px] bg-zinc-200 dark:bg-[#191C22] animate-pulse" />
        )}

        {/* Measured gradient scrim for legible metadata on hover */}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-black/30 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150" />

        {/* Bottom clean unboxed metadata */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 p-2.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150">
          <p className="text-xs font-medium text-white line-clamp-1 leading-snug">
            {image.title}
          </p>
          <p className="mt-0.5 text-[11px] text-zinc-300 line-clamp-1 font-mono tabular-nums">
            {image.sourceName}
            {image.width && image.height ? ` · ${image.width}×${image.height}` : ''}
          </p>
        </div>
      </button>

      {/* Top-right action controls */}
      <div
        className={`absolute top-2 right-2 flex items-center gap-1.5 transition-opacity duration-150 ${
          isPinned || isCompareSelected
            ? 'opacity-100'
            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
        }`}
      >
        {onToggleCompare && compareMode && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleCompare(image);
            }}
            aria-label={isCompareSelected ? '比較選択を解除' : '比較に追加'}
            className={`w-8 h-8 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
              isCompareSelected
                ? 'bg-blue-600 text-white'
                : 'bg-black/70 text-zinc-200 hover:bg-black/90'
            }`}
          >
            <Check className="w-4 h-4" />
          </button>
        )}

        {onFindSimilar && !compareMode && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onFindSimilar(image);
            }}
            aria-label="類似資料を芋づる検索"
            title="この画像と似た資料を探す"
            className="w-8 h-8 rounded-md bg-black/70 text-zinc-100 hover:bg-blue-600 flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <Search className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onTogglePin(image);
          }}
          aria-label={isPinned ? '参考ボードから外す' : '参考ボードにピン留め'}
          title={isPinned ? 'ピン留め済み' : '参考ボードにピン留め'}
          className={`w-8 h-8 rounded-md flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
            isPinned
              ? 'bg-blue-600 text-white'
              : 'bg-black/70 text-zinc-100 hover:bg-black/90'
          }`}
        >
          <Bookmark className={`w-4 h-4 ${isPinned ? 'fill-current' : ''}`} />
        </button>

        {!compareMode && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpen(image);
            }}
            aria-label="拡大して観察"
            title="拡大・明度チェック"
            className="w-8 h-8 rounded-md bg-black/70 text-zinc-100 hover:bg-black/90 flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </article>
  );
};
