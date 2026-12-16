import React, { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Contrast,
  Download,
  ExternalLink,
  FlipHorizontal2,
  FlipVertical2,
  Grid3x3,
  Palette,
  RotateCcw,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ReferenceImage } from '../types/reference';
import { API_BASE } from '../utils/apiBase';
import { extractPaletteFromUrl } from '../utils/colorPalette';

interface ReferenceLightboxProps {
  image: ReferenceImage;
  hasPrev: boolean;
  hasNext: boolean;
  isPinned: boolean;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  onTogglePin: (image: ReferenceImage) => void;
  onSearchRelated: (term: string) => void;
  onFindSimilar: (image: ReferenceImage) => void;
}

type GridOverlayMode = 'off' | 'thirds' | 'diagonal';

export const ReferenceLightbox: React.FC<ReferenceLightboxProps> = ({
  image,
  hasPrev,
  hasNext,
  isPinned,
  onClose,
  onPrev,
  onNext,
  onTogglePin,
  onSearchRelated,
  onFindSimilar,
}) => {
  const [src, setSrc] = useState(image.fullUrl || image.thumbUrl);
  const [grayscale, setGrayscale] = useState(false);
  const [contrastBoost, setContrastBoost] = useState(false);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [gridMode, setGridMode] = useState<GridOverlayMode>('off');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [palette, setPalette] = useState<string[]>([]);
  const [paletteLoading, setPaletteLoading] = useState(false);
  const [copiedHex, setCopiedHex] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  useEffect(() => {
    setSrc(image.fullUrl || image.thumbUrl);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setPalette([]);
    setPaletteLoading(true);

    let cancelled = false;
    extractPaletteFromUrl(image.thumbUrl)
      .then((colors) => {
        if (!cancelled) setPalette(colors);
      })
      .catch(() => {
        if (!cancelled) setPalette([]);
      })
      .finally(() => {
        if (!cancelled) setPaletteLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [image]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && hasPrev) onPrev();
      else if (e.key === 'ArrowRight' && hasNext) onNext();
      else if (e.key.toLowerCase() === 'g') setGrayscale((v) => !v);
      else if (e.key.toLowerCase() === 'h') setFlipH((v) => !v);
      else if (e.key.toLowerCase() === 'v') setFlipV((v) => !v);
      else if (e.key.toLowerCase() === 'c') setContrastBoost((v) => !v);
      else if (e.key.toLowerCase() === 'p') onTogglePin(image);
      else if (e.key.toLowerCase() === 'x') {
        setGridMode((m) => (m === 'off' ? 'thirds' : m === 'thirds' ? 'diagonal' : 'off'));
      } else if (e.key === '0') {
        setZoom(1);
        setPan({ x: 0, y: 0 });
        setFlipH(false);
        setFlipV(false);
        setGrayscale(false);
        setContrastBoost(false);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose, onPrev, onNext, hasPrev, hasNext, onTogglePin, image]);

  const handleResetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setGrayscale(false);
    setContrastBoost(false);
    setFlipH(false);
    setFlipV(false);
    setGridMode('off');
  };

  const handleCopyHex = (hex: string) => {
    navigator.clipboard?.writeText(hex);
    setCopiedHex(hex);
    setTimeout(() => setCopiedHex(null), 1200);
  };

  const handleDownload = async () => {
    setDownloading(true);
    try {
      const targetUrl = image.fullUrl || image.thumbUrl;
      const res = await fetch(`${API_BASE}/api/image-proxy?url=${encodeURIComponent(targetUrl)}`);
      if (!res.ok) throw new Error('Download failed');
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const ext = blob.type.includes('png') ? 'png' : blob.type.includes('webp') ? 'webp' : 'jpg';
      const safeName = image.title.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40) || 'reference';
      a.href = blobUrl;
      a.download = `${safeName}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
    } catch {
      // Fallback: fall back to proxy direct link if blob failed
    } finally {
      setDownloading(false);
    }
  };

  const filterClasses = [
    grayscale ? 'grayscale' : '',
    contrastBoost ? 'contrast-135 brightness-105' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className="fixed inset-0 z-50 bg-[#090A0D]/95 backdrop-blur-sm flex flex-col lg:flex-row"
      role="dialog"
      aria-modal="true"
      aria-label={image.title}
    >
      {/* Main Study Viewport */}
      <div className="relative flex-1 flex flex-col min-w-0 min-h-0">
        {/* Top Study Toolbar */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-zinc-800/80 bg-[#0D0F13]/90">
          <div className="flex items-center gap-1.5 overflow-x-auto">
            <button
              type="button"
              onClick={() => setGrayscale((v) => !v)}
              title="グレースケール切替 (G)"
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                grayscale ? 'bg-blue-600 text-white' : 'bg-zinc-800/80 text-zinc-200 hover:bg-zinc-700'
              }`}
            >
              <Contrast className="w-3.5 h-3.5" />
              <span>明度(G)</span>
            </button>

            <button
              type="button"
              onClick={() => setFlipH((v) => !v)}
              title="左右反転 (H)"
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                flipH ? 'bg-blue-600 text-white' : 'bg-zinc-800/80 text-zinc-200 hover:bg-zinc-700'
              }`}
            >
              <FlipHorizontal2 className="w-3.5 h-3.5" />
              <span>左右反転(H)</span>
            </button>

            <button
              type="button"
              onClick={() => setFlipV((v) => !v)}
              title="上下反転 (V)"
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                flipV ? 'bg-blue-600 text-white' : 'bg-zinc-800/80 text-zinc-200 hover:bg-zinc-700'
              }`}
            >
              <FlipVertical2 className="w-3.5 h-3.5" />
              <span>上下反転(V)</span>
            </button>

            <button
              type="button"
              onClick={() => setContrastBoost((v) => !v)}
              title="陰影コントラスト強調 (C)"
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                contrastBoost ? 'bg-blue-600 text-white' : 'bg-zinc-800/80 text-zinc-200 hover:bg-zinc-700'
              }`}
            >
              陰影強調(C)
            </button>

            <button
              type="button"
              onClick={() =>
                setGridMode((m) => (m === 'off' ? 'thirds' : m === 'thirds' ? 'diagonal' : 'off'))
              }
              title="構図・比率グリッド (X)"
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                gridMode !== 'off' ? 'bg-blue-600 text-white' : 'bg-zinc-800/80 text-zinc-200 hover:bg-zinc-700'
              }`}
            >
              <Grid3x3 className="w-3.5 h-3.5" />
              <span>
                {gridMode === 'off' ? '補助線(X)' : gridMode === 'thirds' ? '3分割' : '対角線'}
              </span>
            </button>

            <div className="h-4 w-px bg-zinc-700 mx-1 shrink-0" />

            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))}
              aria-label="縮小"
              className="p-1.5 rounded-md bg-zinc-800/80 text-zinc-200 hover:bg-zinc-700 cursor-pointer shrink-0"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="text-xs font-mono tabular-nums text-zinc-300 w-11 text-center shrink-0">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(4, Number((z + 0.5).toFixed(1))))}
              aria-label="拡大"
              className="p-1.5 rounded-md bg-zinc-800/80 text-zinc-200 hover:bg-zinc-700 cursor-pointer shrink-0"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={handleResetView}
              title="表示をリセット (0)"
              className="p-1.5 rounded-md bg-zinc-800/80 text-zinc-300 hover:bg-zinc-700 cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="閉じる"
            className="w-9 h-9 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-100 flex items-center justify-center shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Interactive Image Stage */}
        <div
          className="relative flex-1 overflow-hidden flex items-center justify-center select-none"
          onWheel={(e) => {
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.25 : -0.25;
            setZoom((z) => {
              const next = Math.max(1, Math.min(4, Number((z + delta).toFixed(2))));
              if (next === 1) setPan({ x: 0, y: 0 });
              return next;
            });
          }}
          onPointerDown={(e) => {
            if (zoom <= 1) return;
            dragRef.current = {
              active: true,
              startX: e.clientX,
              startY: e.clientY,
              origX: pan.x,
              origY: pan.y,
            };
          }}
          onPointerMove={(e) => {
            if (!dragRef.current.active) return;
            setPan({
              x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
              y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
            });
          }}
          onPointerUp={() => {
            dragRef.current.active = false;
          }}
          onPointerLeave={() => {
            dragRef.current.active = false;
          }}
        >
          {hasPrev && (
            <button
              type="button"
              onClick={onPrev}
              aria-label="前の資料"
              className="absolute left-3 z-20 w-10 h-10 rounded-full bg-black/65 hover:bg-black/90 text-white flex items-center justify-center border border-zinc-700 cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
          )}

          {hasNext && (
            <button
              type="button"
              onClick={onNext}
              aria-label="次の資料"
              className="absolute right-3 z-20 w-10 h-10 rounded-full bg-black/65 hover:bg-black/90 text-white flex items-center justify-center border border-zinc-700 cursor-pointer"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          )}

          <div
            className={`relative max-w-[92%] max-h-[88%] flex items-center justify-center ${
              zoom > 1 ? 'cursor-grab active:cursor-grabbing' : ''
            }`}
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transition: dragRef.current.active ? 'none' : 'transform 140ms cubic-bezier(0.16, 1, 0.3, 1)',
            }}
          >
            <img
              src={src}
              alt={image.title}
              referrerPolicy="no-referrer"
              draggable={false}
              onError={() => {
                if (src !== image.thumbUrl) setSrc(image.thumbUrl);
              }}
              style={{
                transform: `scaleX(${flipH ? -1 : 1}) scaleY(${flipV ? -1 : 1})`,
              }}
              className={`max-w-full max-h-[80vh] lg:max-h-[86vh] object-contain rounded-sm shadow-2xl ${filterClasses}`}
            />

            {/* Composition Helper Grid Overlay */}
            {gridMode !== 'off' && (
              <svg
                className="pointer-events-none absolute inset-0 w-full h-full"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
              >
                {gridMode === 'thirds' && (
                  <g stroke="rgba(59,130,246,0.75)" strokeWidth="0.35">
                    <line x1="33.33" y1="0" x2="33.33" y2="100" />
                    <line x1="66.66" y1="0" x2="66.66" y2="100" />
                    <line x1="0" y1="33.33" x2="100" y2="33.33" />
                    <line x1="0" y1="66.66" x2="100" y2="66.66" />
                  </g>
                )}
                {gridMode === 'diagonal' && (
                  <g stroke="rgba(245,158,11,0.75)" strokeWidth="0.35">
                    <line x1="0" y1="0" x2="100" y2="100" />
                    <line x1="100" y1="0" x2="0" y2="100" />
                    <line x1="50" y1="0" x2="50" y2="100" strokeDasharray="2 2" />
                    <line x1="0" y1="50" x2="100" y2="50" strokeDasharray="2 2" />
                  </g>
                )}
              </svg>
            )}
          </div>
        </div>
      </div>

      {/* Right Reference Detail Panel */}
      <aside className="w-full lg:w-[340px] shrink-0 border-t lg:border-t-0 lg:border-l border-zinc-800 bg-[#111318] text-zinc-100 p-5 overflow-y-auto max-h-[38vh] lg:max-h-none flex flex-col gap-5">
        <div>
          <p className="text-xs text-zinc-400">
            {image.facetLabel} · {image.sourceName}
          </p>
          <h2 className="mt-1.5 text-base font-semibold text-white leading-snug">
            {image.title}
          </h2>
        </div>

        {/* Action Buttons */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onTogglePin(image)}
            className={`px-3 py-2 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              isPinned
                ? 'bg-blue-600 text-white'
                : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-100'
            }`}
          >
            <Bookmark className={`w-3.5 h-3.5 ${isPinned ? 'fill-current' : ''}`} />
            <span>{isPinned ? 'ボード保存済み' : 'ボードに保存(P)'}</span>
          </button>

          <button
            type="button"
            onClick={handleDownload}
            disabled={downloading}
            className="px-3 py-2 rounded-md text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-100 flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{downloading ? '保存中...' : '画像を保存'}</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            onClose();
            onFindSimilar(image);
          }}
          className="w-full px-3 py-2 rounded-md border border-blue-500/50 bg-blue-600/15 hover:bg-blue-600/25 text-blue-300 text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
        >
          <Search className="w-3.5 h-3.5" />
          <span>この資料に似た画像を芋づる検索</span>
        </button>

        {/* Color Swatches */}
        <div className="pt-4 border-t border-zinc-800">
          <div className="flex items-center justify-between text-xs text-zinc-400 mb-2.5">
            <span className="flex items-center gap-1.5 font-medium text-zinc-300">
              <Palette className="w-3.5 h-3.5" />
              配色サンプリング
            </span>
            <span>クリックでHEXコピー</span>
          </div>
          {paletteLoading ? (
            <div className="grid grid-cols-6 gap-1.5 h-8">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="rounded bg-zinc-800 animate-pulse" />
              ))}
            </div>
          ) : palette.length > 0 ? (
            <div className="grid grid-cols-3 gap-2">
              {palette.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => handleCopyHex(hex)}
                  className="group flex items-center gap-2 p-1.5 rounded-md bg-zinc-900 border border-zinc-800 hover:border-zinc-600 transition-colors cursor-pointer text-left"
                >
                  <span
                    className="w-4 h-4 rounded-sm shrink-0 border border-white/10"
                    style={{ backgroundColor: hex }}
                  />
                  <span className="text-[11px] font-mono tabular-nums text-zinc-300 truncate">
                    {copiedHex === hex ? (
                      <span className="inline-flex items-center gap-0.5 text-blue-400">
                        <Check className="w-3 h-3" /> OK
                      </span>
                    ) : (
                      hex
                    )}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-xs text-zinc-500">色情報を読み込めませんでした</p>
          )}
        </div>

        {/* Unboxed Metadata Details */}
        <dl className="pt-4 border-t border-zinc-800 space-y-2.5 text-xs">
          {image.width && image.height && (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500 shrink-0">解像度</dt>
              <dd className="font-mono tabular-nums text-zinc-200">
                {image.width} × {image.height} px
              </dd>
            </div>
          )}
          {image.author && (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500 shrink-0">作者 / 出典</dt>
              <dd className="text-zinc-200 text-right">{image.author}</dd>
            </div>
          )}
          {image.date && (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500 shrink-0">年代 / 撮影日</dt>
              <dd className="text-zinc-200 text-right font-mono tabular-nums">{image.date}</dd>
            </div>
          )}
          {image.medium && (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500 shrink-0">技法 / 素材</dt>
              <dd className="text-zinc-200 text-right">{image.medium}</dd>
            </div>
          )}
          {image.license && (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500 shrink-0">ライセンス</dt>
              <dd className="text-zinc-300 text-right">{image.license}</dd>
            </div>
          )}
          <div className="flex justify-between gap-3">
            <dt className="text-zinc-500 shrink-0">ヒットクエリ</dt>
            <dd className="text-right">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onSearchRelated(image.matchedQuery);
                }}
                className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 hover:underline cursor-pointer"
              >
                <Search className="w-3 h-3" />
                <span>{image.matchedQuery}</span>
              </button>
            </dd>
          </div>
        </dl>

        {image.description && (
          <p className="pt-4 border-t border-zinc-800 text-xs text-zinc-400 leading-relaxed">
            {image.description}
          </p>
        )}

        {image.categories && image.categories.length > 0 && (
          <div className="pt-4 border-t border-zinc-800 text-xs">
            <p className="text-zinc-500 mb-1.5">関連カテゴリ（クリックで検索）</p>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-zinc-300">
              {image.categories.map((cat, i) => (
                <React.Fragment key={cat}>
                  {i > 0 && <span aria-hidden="true" className="text-zinc-600">·</span>}
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onSearchRelated(cat);
                    }}
                    className="hover:text-blue-400 hover:underline cursor-pointer text-left"
                  >
                    {cat}
                  </button>
                </React.Fragment>
              ))}
            </div>
          </div>
        )}

        <div className="mt-auto pt-4 border-t border-zinc-800">
          <a
            href={image.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full px-3 py-2 rounded-md border border-zinc-700 hover:border-zinc-500 text-xs text-zinc-200 flex items-center justify-center gap-1.5 transition-colors"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>元のアーカイブページを開く</span>
          </a>
        </div>
      </aside>
    </div>
  );
};
