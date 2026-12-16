import { GoogleGenAI } from '@google/genai';
import {
  DEFAULT_SEARCH_OPTIONS,
  LANGUAGE_LABELS,
  type ExpansionResult,
  type SearchFacet,
  type SearchLanguage,
  type SearchOptions,
} from '../src/types/reference.ts';

let cachedAi: GoogleGenAI | null = null;
const expansionCache = new Map<string, ExpansionResult>();

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (!cachedAi) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedAi;
}

interface RawExpansionJson {
  primaryJapanese?: string;
  primaryEnglish?: string;
  japaneseTerms?: string[];
  foreignPrimaryTerms?: Record<string, string>;
  facets?: Array<{
    id?: string;
    labelJa?: string;
    queryJa?: string;
    queryEn?: string;
    foreignQueries?: Record<string, string>;
  }>;
  drawingNotes?: string[];
  relevantSpecialSources?: Array<'inaturalist' | 'nasa'>;
  negativeTerms?: string[];
}

const GENERIC_NOISE_JA_RE =
  /^(秋|冬|春|夏|昼|夜|朝|夕方|質感|風景画|背景|画像|写真|イラスト|装備|見上げ|俯瞰|構造|パーツ|基本|全体)$/;

function buildFallbackResult(
  query: string,
  options: SearchOptions,
  aiWarning?: string,
): ExpansionResult {
  return {
    originalQuery: query,
    primaryJapanese: query,
    primaryEnglish: query,
    japaneseTerms: [query],
    foreignPrimaryTerms: {},
    selectedLanguages: options.languages,
    facets: [{ id: 'direct', labelJa: '直接検索', queryJa: query, queryEn: query }],
    drawingNotes: [],
    relevantSpecialSources: ['inaturalist', 'nasa'],
    negativeTerms: [],
    aiExpanded: false,
    aiWarning,
  };
}

async function callGeminiInteraction(
  ai: GoogleGenAI,
  params: {
    input: string;
    systemInstruction: string;
    schema: Record<string, unknown>;
    timeoutMs: number;
  },
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  try {
    const interactionPromise = ai.interactions.create(
      {
        model: 'gemini-3.5-flash-lite',
        input: params.input,
        system_instruction: params.systemInstruction,
        generation_config: { thinking_level: 'minimal' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: params.schema,
        },
      },
      { signal: controller.signal },
    );

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('AI expansion timed out')), params.timeoutMs);
    });

    const interaction = await Promise.race([interactionPromise, timeoutPromise]);
    const jsonText = interaction.output_text?.trim();
    if (!jsonText) {
      throw new Error('Gemini returned empty structured response');
    }
    return jsonText;
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error('AI expansion timed out');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function expandDrawingQuery(
  rawQuery: string,
  rawOptions?: Partial<SearchOptions>,
): Promise<ExpansionResult> {
  const query = rawQuery.trim();
  const options: SearchOptions = {
    ...DEFAULT_SEARCH_OPTIONS,
    ...rawOptions,
    languages:
      rawOptions?.languages && rawOptions.languages.length > 0
        ? rawOptions.languages
        : ['ja'],
  };

  const foreignLangs = options.languages.filter((l): l is SearchLanguage => l !== 'ja');
  const cacheKey = [
    'v6',
    query.toLowerCase(),
    options.languages.slice().sort().join(','),
    options.mediaFocus,
    options.includeTerms.trim().toLowerCase(),
  ].join('|');

  const cached = expansionCache.get(cacheKey);
  if (cached) return cached;

  const ai = getAiClient();
  if (!ai) {
    return buildFallbackResult(
      query,
      options,
      'GEMINI_API_KEYが未設定のため、入力ワードそのままの直接検索を実行しました。Settings > Secrets でAPIキーを設定するとAI連想展開が有効になります。',
    );
  }

  const foreignListText =
    foreignLangs.length > 0
      ? foreignLangs.map((code) => `${code} (${LANGUAGE_LABELS[code]})`).join(', ')
      : 'なし';

  const mediaHint =
    options.mediaFocus === 'photo'
      ? '実写・写真中心のクエリにすること。'
      : options.mediaFocus === 'artwork'
        ? '図面・絵画・歴史資料・解剖図中心のクエリにすること。'
        : '写真と図版をバランスよく含めること。';

  const includeHint = options.includeTerms.trim()
    ? `追加語 "${options.includeTerms.trim()}" を反映すること。`
    : '';

  const foreignProperties: Record<string, { type: 'string' }> = {};
  for (const code of foreignLangs) {
    foreignProperties[code] = { type: 'string' };
  }

  const systemInstruction = `作画資料検索エンジン用のクエリ展開器として、入力語を「画像アーカイブでノイズなく的確にヒットする具体的な名詞」へ簡潔に展開してください。

ルール:
1. primaryJapanese: 対象を明確に表す具体的な日本語名詞（「〇〇の質感」「〇〇の構造」のような抽象修飾語は除き、対象物そのものにする。例: "ガラスの質感"→"ガラス器", "騎士の鎧"→"西洋甲冑"）。複合語を曖昧な1文字「帯」「翼」「手」等に縮めない。
2. primaryEnglish: 美術館・Wikimediaで的確にヒットする短い英語名詞1〜2語（"material", "texture", "reflection"等の抽象語を3語以上並べない。船名・映画名等と被る語は避ける。例: "ガラスの質感"→"clear glassware", "騎士の鎧"→"plate armor", "鷲の翼"→"eagle wings flying", "和服の帯"→"kimono obi"）。
3. japaneseTerms: 同義語・具体例・専門名詞を3〜5個（各2文字以上。略語・季節・抽象語は禁止）。
4. foreignPrimaryTerms: 指定外国語 [${foreignListText}] の代表名詞。
5. facets: 6つの切り口（全体形 / 構造・パーツ / 別角度 / 素材・質感 / 時代・様式 / 使用例・環境）。queryJaには曖昧語（見上げ・質感・風景画・写真等）を付けず具体名詞1〜2語、queryEnにはそのまま検索にヒットする英語1〜3語を簡潔に記載。
6. negativeTerms: 混入しやすい無関係語を英語・日本語混在で6個程度列挙。
7. drawingNotes: 作画時の観察ポイントを日本語で3つ（各25文字以内）。
8. relevantSpecialSources: 生物なら "inaturalist"、宇宙・雲・気象なら "nasa"、無関係なら []。
${mediaHint} ${includeHint}`;

  const schemaProperties: Record<string, unknown> = {
    primaryJapanese: { type: 'string' },
    primaryEnglish: { type: 'string' },
    japaneseTerms: {
      type: 'array',
      items: { type: 'string' },
    },
    facets: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          labelJa: { type: 'string' },
          queryJa: { type: 'string' },
          queryEn: { type: 'string' },
          ...(foreignLangs.length > 0
            ? {
                foreignQueries: {
                  type: 'object',
                  properties: foreignProperties,
                  required: foreignLangs,
                },
              }
            : {}),
        },
        required:
          foreignLangs.length > 0
            ? ['id', 'labelJa', 'queryJa', 'queryEn', 'foreignQueries']
            : ['id', 'labelJa', 'queryJa', 'queryEn'],
      },
    },
    negativeTerms: {
      type: 'array',
      items: { type: 'string' },
    },
    drawingNotes: {
      type: 'array',
      items: { type: 'string' },
    },
    relevantSpecialSources: {
      type: 'array',
      items: {
        type: 'string',
        enum: ['inaturalist', 'nasa'],
      },
    },
  };

  const requiredFields = [
    'primaryJapanese',
    'primaryEnglish',
    'japaneseTerms',
    'facets',
    'negativeTerms',
    'drawingNotes',
    'relevantSpecialSources',
  ];

  if (foreignLangs.length > 0) {
    schemaProperties.foreignPrimaryTerms = {
      type: 'object',
      properties: foreignProperties,
      required: foreignLangs,
    };
    requiredFields.push('foreignPrimaryTerms');
  }

  const fullSchema = {
    type: 'object',
    properties: schemaProperties,
    required: requiredFields,
  };

  try {
    let jsonText: string;
    try {
      jsonText = await callGeminiInteraction(ai, {
        input: `作画資料キーワード: "${query}"`,
        systemInstruction,
        schema: fullSchema,
        timeoutMs: 8500,
      });
    } catch (firstErr) {
      // Tail-latency resilience: automatically retry once with a compact 4-facet prompt
      const firstMsg = firstErr instanceof Error ? firstErr.message : '';
      const isRetryable =
        firstMsg.includes('timed out') ||
        firstMsg.includes('503') ||
        firstMsg.includes('500') ||
        firstMsg.includes('429') ||
        firstMsg.includes('fetch');
      if (!isRetryable) throw firstErr;

      const compactSystem = `作画資料検索クエリ展開: 入力語を簡潔なJSONで返してください。
primaryJapanese(具体名詞), primaryEnglish(英語2〜3語), japaneseTerms(3個, 2文字以上), negativeTerms(誤爆語4個, 英日混在), facets(4個: 全体形/構造/別角度/様式), relevantSpecialSources("inaturalist"|"nasa")。${mediaHint}`;

      const compactSchema: Record<string, unknown> = {
        type: 'object',
        properties: {
          primaryJapanese: { type: 'string' },
          primaryEnglish: { type: 'string' },
          japaneseTerms: { type: 'array', items: { type: 'string' } },
          negativeTerms: { type: 'array', items: { type: 'string' } },
          relevantSpecialSources: {
            type: 'array',
            items: { type: 'string', enum: ['inaturalist', 'nasa'] },
          },
          facets: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                labelJa: { type: 'string' },
                queryJa: { type: 'string' },
                queryEn: { type: 'string' },
              },
              required: ['id', 'labelJa', 'queryJa', 'queryEn'],
            },
          },
          ...(foreignLangs.length > 0
            ? {
                foreignPrimaryTerms: {
                  type: 'object',
                  properties: foreignProperties,
                  required: foreignLangs,
                },
              }
            : {}),
        },
        required: [
          'primaryJapanese',
          'primaryEnglish',
          'japaneseTerms',
          'negativeTerms',
          'facets',
          'relevantSpecialSources',
          ...(foreignLangs.length > 0 ? ['foreignPrimaryTerms'] : []),
        ],
      };

      jsonText = await callGeminiInteraction(ai, {
        input: `検索語: "${query}"`,
        systemInstruction: compactSystem,
        schema: compactSchema,
        timeoutMs: 8500,
      });
    }

    const parsed = JSON.parse(jsonText) as RawExpansionJson;
    const rawPrimaryJa = (parsed.primaryJapanese || query).trim();
    const primaryJapanese =
      query.length >= 2 && rawPrimaryJa.length <= 1 ? query : rawPrimaryJa;
    const primaryEnglish = (parsed.primaryEnglish || query).trim();

    const sanitizedFacets: SearchFacet[] = (parsed.facets || [])
      .filter((f) => f && (f.queryJa || f.queryEn) && f.labelJa)
      .slice(0, 6)
      .map((f, idx) => {
        const cleanForeign: Partial<Record<SearchLanguage, string>> = {};
        if (f.foreignQueries) {
          for (const lang of foreignLangs) {
            const val = f.foreignQueries[lang]?.trim();
            if (val) cleanForeign[lang] = val;
          }
        }
        const candidateJa = (f.queryJa || primaryJapanese).trim();
        const isTooShortForCompound = query.length >= 2 && candidateJa.length <= 1;
        const safeJa =
          GENERIC_NOISE_JA_RE.test(candidateJa) || isTooShortForCompound
            ? primaryJapanese
            : candidateJa;
        return {
          id: (f.id || `facet-${idx}`).replace(/[^a-zA-Z0-9_-]/g, ''),
          labelJa: f.labelJa!.trim(),
          queryJa: safeJa,
          queryEn: (f.queryEn || primaryEnglish).trim(),
          foreignQueries: Object.keys(cleanForeign).length > 0 ? cleanForeign : undefined,
        };
      });

    if (sanitizedFacets.length === 0) {
      sanitizedFacets.push({
        id: 'core',
        labelJa: '基本資料',
        queryJa: primaryJapanese,
        queryEn: primaryEnglish,
      });
    }

    const cleanPrimaryForeign: Partial<Record<SearchLanguage, string>> = {};
    if (parsed.foreignPrimaryTerms) {
      for (const lang of foreignLangs) {
        const val = parsed.foreignPrimaryTerms[lang]?.trim();
        if (val) cleanPrimaryForeign[lang] = val;
      }
    }

    const validSpecial = (parsed.relevantSpecialSources || []).filter(
      (s): s is 'inaturalist' | 'nasa' => s === 'inaturalist' || s === 'nasa',
    );

    const cleanTerms = Array.from(
      new Set(
        [
          query,
          primaryJapanese,
          ...(parsed.japaneseTerms || [])
            .map((t) => t.trim())
            .filter((t) => t.length >= 2 && !GENERIC_NOISE_JA_RE.test(t)),
        ].filter(Boolean),
      ),
    ).slice(0, 6);

    const negativeTerms = (parsed.negativeTerms || [])
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length >= 2 && t !== query.toLowerCase() && t !== primaryJapanese.toLowerCase())
      .slice(0, 8);

    const result: ExpansionResult = {
      originalQuery: query,
      primaryJapanese,
      primaryEnglish,
      japaneseTerms: cleanTerms,
      foreignPrimaryTerms: cleanPrimaryForeign,
      selectedLanguages: options.languages,
      facets: sanitizedFacets,
      drawingNotes: (parsed.drawingNotes || []).map((n) => n.trim()).filter(Boolean).slice(0, 4),
      relevantSpecialSources: validSpecial,
      negativeTerms,
      aiExpanded: true,
    };

    if (expansionCache.size > 200) {
      const oldestKey = expansionCache.keys().next().value;
      if (oldestKey) expansionCache.delete(oldestKey);
    }
    expansionCache.set(cacheKey, result);
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown Gemini API error';
    return buildFallbackResult(
      query,
      options,
      `AI連想展開でエラーが発生したため直接検索を実行しました (${message})`,
    );
  }
}

export async function generateSimilarQuery(input: {
  title: string;
  categories?: string[];
  matchedQuery?: string;
  description?: string;
  medium?: string;
}): Promise<{ query: string }> {
  const fallback =
    input.categories?.[0] ||
    input.title.replace(/\([^)]*\)/g, '').trim().slice(0, 40) ||
    input.matchedQuery ||
    '';

  const ai = getAiClient();
  if (!ai) {
    return { query: fallback };
  }

  try {
    const jsonText = await callGeminiInteraction(ai, {
      input: JSON.stringify({
        title: input.title,
        categories: input.categories?.slice(0, 4),
        medium: input.medium,
        description: input.description?.slice(0, 140),
        previousQuery: input.matchedQuery,
      }),
      systemInstruction:
        'この作画資料画像のタイトル・カテゴリ・素材情報から、同じ造形様式・モチーフ・角度の資料を芋づる式にさらに多く検索できる自然な日本語の検索語（2〜3語の名詞）を1つだけJSON {"query": "..."} で返してください。',
      schema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
        },
        required: ['query'],
      },
      timeoutMs: 6000,
    });
    const parsed = JSON.parse(jsonText) as { query?: string };
    const clean = parsed.query?.trim();
    return { query: clean || fallback };
  } catch {
    return { query: fallback };
  }
}
