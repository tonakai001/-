import 'dotenv/config';
import express from 'express';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expandDrawingQuery, generateSimilarQuery } from './server/geminiExpander.ts';
import {
  createStreamDedupState,
  runExhaustiveSearch,
  streamExhaustiveSearch,
} from './server/providers.ts';
import type {
  ExpansionResult,
  SearchOptions,
  SearchResponse,
  StreamSearchEvent,
} from './src/types/reference.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const app = express();
app.use(express.json({ limit: '1mb' }));

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  const lower = ip.toLowerCase();
  return (
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80') ||
    lower.startsWith('::ffff:127.') ||
    lower.startsWith('::ffff:10.') ||
    lower.startsWith('::ffff:192.168.')
  );
}

function normalizeVariant(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  const value = Math.floor(raw);
  if (value < 1) return 0;
  return Math.min(value, 30);
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.post('/api/search', async (req, res) => {
  const startedAt = Date.now();
  try {
    const body = (req.body || {}) as {
      query?: string;
      page?: number;
      variant?: number;
      options?: Partial<SearchOptions>;
      expansion?: ExpansionResult;
    };

    const query = typeof body.query === 'string' ? body.query.trim() : '';
    const page = typeof body.page === 'number' && body.page >= 1 ? Math.floor(body.page) : 1;
    const variant = normalizeVariant(body.variant);

    if (!query || query.length > 120) {
      res.status(400).json({ error: '検索ワードを1〜120文字で入力してください。' });
      return;
    }

    const expansion =
      body.expansion && body.expansion.originalQuery === query
        ? body.expansion
        : await expandDrawingQuery(query, body.options);

    const { images, sourceCounts, hasMore } = await runExhaustiveSearch(
      expansion,
      body.options,
      page,
      variant,
    );

    const payload: SearchResponse = {
      expansion,
      images,
      sourceCounts,
      page,
      hasMore,
      elapsedMs: Date.now() - startedAt,
    };

    res.json(payload);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Search failed';
    res.status(500).json({ error: `検索処理中にエラーが発生しました: ${message}` });
  }
});

app.post('/api/search-stream', async (req, res) => {
  const startedAt = Date.now();
  const body = (req.body || {}) as {
    query?: string;
    page?: number;
    variant?: number;
    options?: Partial<SearchOptions>;
    expansion?: ExpansionResult;
  };

  const query = typeof body.query === 'string' ? body.query.trim() : '';
  const page = typeof body.page === 'number' && body.page >= 1 ? Math.floor(body.page) : 1;
  const variant = normalizeVariant(body.variant);

  if (!query || query.length > 120) {
    res.status(400).json({ error: '検索ワードを1〜120文字で入力してください。' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let closed = false;
  res.on('close', () => {
    closed = true;
  });

  const sendEvent = (event: StreamSearchEvent) => {
    if (closed || res.writableEnded) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  try {
    const dedupState = createStreamDedupState(body.options?.excludeTerms || '');
    const reuseExpansion =
      body.expansion && body.expansion.originalQuery === query ? body.expansion : null;

    const expansion = reuseExpansion ?? (await expandDrawingQuery(query, body.options));
    sendEvent({ type: 'expansion', expansion });

    await streamExhaustiveSearch(
      expansion,
      body.options,
      page,
      dedupState,
      (batch) => {
        sendEvent({ type: 'batch', sourceId: batch[0].sourceId, images: batch });
      },
      variant,
    );

    sendEvent({
      type: 'done',
      totalCount: dedupState.totalCount,
      hasMore: dedupState.totalCount >= 16 && page < 5,
      elapsedMs: Date.now() - startedAt,
      sourceCounts: dedupState.sourceCounts,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Stream search failed';
    sendEvent({ type: 'error', error: message });
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

app.post('/api/similar-query', async (req, res) => {
  try {
    const body = (req.body || {}) as {
      title?: string;
      categories?: string[];
      matchedQuery?: string;
      description?: string;
      medium?: string;
    };
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title) {
      res.status(400).json({ error: 'タイトルが必要です' });
      return;
    }
    const result = await generateSimilarQuery({
      title,
      categories: Array.isArray(body.categories) ? body.categories : undefined,
      matchedQuery: body.matchedQuery,
      description: body.description,
      medium: body.medium,
    });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Similar query failed';
    res.status(500).json({ error: message });
  }
});

app.get('/api/image-proxy', async (req, res) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  if (!rawUrl) {
    res.status(400).json({ error: 'Missing url parameter' });
    return;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    res.status(400).json({ error: 'Invalid URL' });
    return;
  }

  if (parsed.protocol !== 'https:') {
    res.status(400).json({ error: 'Only HTTPS URLs are allowed' });
    return;
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    net.isIP(host) !== 0
  ) {
    if (net.isIP(host) === 0 || isPrivateIp(host)) {
      res.status(403).json({ error: 'Blocked host' });
      return;
    }
  } else {
    try {
      const addresses = await dns.lookup(host, { all: true });
      if (addresses.some((a) => isPrivateIp(a.address))) {
        res.status(403).json({ error: 'Blocked private IP resolution' });
        return;
      }
    } catch {
      res.status(400).json({ error: 'DNS lookup failed' });
      return;
    }
  }

  try {
    const upstream = await fetch(parsed.toString(), {
      headers: {
        'User-Agent': 'RefAtlasArtistReferenceTool/1.0',
        Accept: 'image/*,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(10000),
    });

    if (!upstream.ok) {
      res.status(upstream.status).json({ error: 'Upstream image fetch failed' });
      return;
    }

    const contentType = upstream.headers.get('content-type') || '';
    if (!contentType.startsWith('image/')) {
      res.status(415).json({ error: 'Not an image resource' });
      return;
    }

    const contentLength = Number(upstream.headers.get('content-length') || '0');
    if (contentLength > 15 * 1024 * 1024) {
      res.status(413).json({ error: 'Image too large' });
      return;
    }

    const arrayBuffer = await upstream.arrayBuffer();
    if (arrayBuffer.byteLength > 15 * 1024 * 1024) {
      res.status(413).json({ error: 'Image too large' });
      return;
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(Buffer.from(arrayBuffer));
  } catch {
    res.status(502).json({ error: 'Failed to proxy image' });
  }
});

async function startServer() {
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      if (req.path.startsWith('/api')) {
        const message = err instanceof Error ? err.message : 'Internal server error';
        res.status(500).json({ error: message });
        return;
      }
      next(err);
    },
  );

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`RefAtlas server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
