import type { PinnedBoardItem } from '../types/reference';
import { API_BASE } from './apiBase';

function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

export async function extractPaletteFromUrl(imageUrl: string): Promise<string[]> {
  const proxyUrl = `${API_BASE}/api/image-proxy?url=${encodeURIComponent(imageUrl)}`;

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Image load failed'));
    el.src = proxyUrl;
  });

  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];

  ctx.drawImage(img, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);

  // Quantize into 24x24x24 buckets to find dominant distinct hues
  const buckets = new Map<string, { count: number; r: number; g: number; b: number }>();
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 128) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const qr = Math.floor(r / 24);
    const qg = Math.floor(g / 24);
    const qb = Math.floor(b / 24);
    const key = `${qr}-${qg}-${qb}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.count += 1;
      existing.r += r;
      existing.g += g;
      existing.b += b;
    } else {
      buckets.set(key, { count: 1, r, g, b });
    }
  }

  const sorted = Array.from(buckets.values())
    .sort((a, b) => b.count - a.count)
    .map((b) => ({
      r: b.r / b.count,
      g: b.g / b.count,
      b: b.b / b.count,
    }));

  const picked: Array<{ r: number; g: number; b: number }> = [];
  for (const candidate of sorted) {
    const tooClose = picked.some(
      (p) =>
        Math.hypot(p.r - candidate.r, p.g - candidate.g, p.b - candidate.b) < 42,
    );
    if (!tooClose) {
      picked.push(candidate);
      if (picked.length >= 6) break;
    }
  }

  return picked.map((c) => rgbToHex(c.r, c.g, c.b));
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function exportBoardAsHtml(items: PinnedBoardItem[], boardName = 'RefAtlas Reference Sheet'): void {
  const cards = items
    .map((item) => {
      const meta = [item.sourceName, item.facetLabel, item.date].filter(Boolean).join(' · ');
      return `
        <figure style="break-inside:avoid;margin:0 0 16px;background:#16181d;border:1px solid #262932;border-radius:8px;overflow:hidden;">
          <a href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener noreferrer" style="display:block;text-decoration:none;">
            <img src="${escapeHtml(item.thumbUrl)}" alt="${escapeHtml(item.title)}" referrerpolicy="no-referrer" style="width:100%;height:auto;display:block;" />
          </a>
          <figcaption style="padding:10px 12px;font-size:12px;line-height:1.45;color:#e5e7eb;">
            <div style="font-weight:600;margin-bottom:4px;">${escapeHtml(item.title)}</div>
            <div style="color:#9ca3af;font-size:11px;">${escapeHtml(meta)}</div>
            ${item.note ? `<div style="margin-top:6px;padding-top:6px;border-top:1px solid #262932;color:#cbd5e1;">${escapeHtml(item.note)}</div>` : ''}
          </figcaption>
        </figure>
      `;
    })
    .join('\n');

  const html = `<!doctype html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(boardName)}</title>
  <style>
    body { margin: 0; padding: 32px; background: #0b0c0e; color: #f1f2f4; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    header { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 24px; border-bottom: 1px solid #262932; padding-bottom: 12px; }
    h1 { margin: 0; font-size: 20px; }
    .count { color: #9ca3af; font-size: 13px; }
    .wall { column-count: 4; column-gap: 16px; }
    @media (max-width: 1100px) { .wall { column-count: 2; } }
    @media (max-width: 640px) { .wall { column-count: 1; } }
  </style>
</head>
<body>
  <header>
    <h1>${escapeHtml(boardName)}</h1>
    <div class="count">${items.length} references · Exported ${new Date().toLocaleDateString('ja-JP')}</div>
  </header>
  <div class="wall">${cards}</div>
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `refatlas-board-${new Date().toISOString().slice(0, 10)}.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
