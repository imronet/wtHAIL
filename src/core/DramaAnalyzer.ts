import { fetch as undiciFetch } from 'undici';
import type { DramaAnalysisResult, FunaMode, SearchResult } from '../types';
import { Logger } from '../utils/logger';
import type { FetchLike } from './SearchEngine';

export interface DramaAnalyzerConfig {
  apiKey?: string;
  model?: string;
}

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
      }>;
    };
  }>;
}

export class DramaAnalyzer {
  private readonly logger: Logger;
  private readonly fetchFn: FetchLike;

  constructor(
    private readonly config: DramaAnalyzerConfig,
    logger?: Logger,
    fetchFn: FetchLike = undiciFetch,
  ) {
    this.logger = logger ?? new Logger('DramaAnalyzer');
    this.fetchFn = fetchFn;
  }

  public async analyze(
    artistName: string,
    mode: FunaMode,
    results: SearchResult[],
  ): Promise<DramaAnalysisResult> {
    if (results.length === 0) {
      return this.emptyIrrelevant();
    }

    if (!this.config.apiKey) {
      this.logger.debug('GEMINI_API_KEY not configured; using local HTML-clean & name-match fallback.');
      return this.fallbackAnalyze(artistName, results);
    }

    try {
      return await this.analyzeWithGemini(artistName, mode, results, this.config.apiKey);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Gemini analysis failed (${reason}). Using local fallback analyzer.`);
      return this.fallbackAnalyze(artistName, results);
    }
  }

  private async analyzeWithGemini(
    artistName: string,
    mode: FunaMode,
    results: SearchResult[],
    apiKey: string,
  ): Promise<DramaAnalysisResult> {
    const model = this.config.model || DEFAULT_GEMINI_MODEL;
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model,
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const prompt = this.buildPrompt(artistName, mode, results);

    const response = await this.fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2,
        },
      }),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`);
    }

    const data = (await response.json()) as GeminiResponse;
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      throw new Error('Gemini returned empty response text');
    }

    const parsed = JSON.parse(rawText) as Partial<DramaAnalysisResult>;
    const isRelevant = Boolean(parsed.isRelevant);

    if (!isRelevant) {
      return this.emptyIrrelevant();
    }

    const matchedResult =
      results.find((r) => r.url === parsed.bestUrl) ?? results[0];

    return {
      isRelevant: true,
      headline: this.sanitizePlainText(parsed.headline || matchedResult.title),
      summary: this.sanitizePlainText(parsed.summary || matchedResult.snippet),
      bestUrl: matchedResult.url,
      sourceDomain: this.sanitizePlainText(parsed.sourceDomain || matchedResult.displayLink),
    };
  }

  private buildPrompt(artistName: string, mode: FunaMode, results: SearchResult[]): string {
    const modeInstruction =
      mode === 'israel'
        ? `MODO ISRAEL/BOICOT: Evalúa únicamente si existe una postura pública verificable, declaración, cancelación de concierto, carta abierta o boicot relacionado con Israel, Palestina, Gaza o BDS protagonizado por "${artistName}". Si no hay una postura pública clara y verificable del artista sobre este tema, DEBES devolver "isRelevant": false.`
        : `MODO NORMAL: Evalúa si alguno de los resultados trata sobre una polémica, controversia, escándalo, acusación o funa real protagonizada por "${artistName}".`;

    const serializedResults = results.map((r, i) => ({
      index: i + 1,
      title: r.title,
      snippet: r.snippet,
      url: r.url,
      sourceDomain: r.displayLink,
    }));

    return [
      `Eres un verificador estricto de noticias musicales para el bot wtHAIL.`,
      `Artista consultado: "${artistName}"`,
      modeInstruction,
      ``,
      `REGLA ESTRICTA DE RELEVANCIA:`,
      `- Si ninguno de los resultados habla realmente del artista "${artistName}" (por ejemplo, habla de otro artista homónimo, un programa de TV, una película o un tema sin relación), DEBES devolver "isRelevant": false.`,
      `- No inventes hechos que no estén en los resultados.`,
      `- Elimina cualquier etiqueta HTML residual.`,
      ``,
      `Resultados de búsqueda (Top ${results.length}):`,
      JSON.stringify(serializedResults, null, 2),
      ``,
      `Devuelve ÚNICAMENTE un objeto JSON válido con este esquema exacto:`,
      `{`,
      `  "isRelevant": boolean,`,
      `  "headline": "Titular corto y claro en español",`,
      `  "summary": "Resumen natural de 2-3 frases en español explicando la polémica o postura sin HTML crudo.",`,
      `  "bestUrl": "URL exacta del mejor resultado",`,
      `  "sourceDomain": "dominio.com"`,
      `}`,
    ].join('\n');
  }

  private fallbackAnalyze(artistName: string, results: SearchResult[]): DramaAnalysisResult {
    const tokens = artistName
      .toLowerCase()
      .split(/\s+/)
      .map((t) => t.replace(/[^a-z0-9áéíóúñü]/gi, ''))
      .filter((t) => t.length >= 2);

    const matching = results.find((result) => {
      const haystack = `${result.title} ${result.snippet}`.toLowerCase();
      if (haystack.includes(artistName.toLowerCase())) {
        return true;
      }
      return tokens.length > 0 && tokens.every((token) => haystack.includes(token));
    });

    if (!matching) {
      return this.emptyIrrelevant();
    }

    return {
      isRelevant: true,
      headline: this.formatFallbackHtml(matching.title),
      summary: this.formatFallbackHtml(matching.snippet),
      bestUrl: matching.url,
      sourceDomain: matching.displayLink,
    };
  }

  private formatFallbackHtml(raw: string): string {
    return raw
      .replace(/<\/?(strong|b)>/gi, '**')
      .replace(/<[^>]*>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&#x27;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private sanitizePlainText(raw: string): string {
    return raw.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  }

  private emptyIrrelevant(): DramaAnalysisResult {
    return {
      isRelevant: false,
      headline: '',
      summary: '',
      bestUrl: '',
      sourceDomain: '',
    };
  }
}
