import { fetch as undiciFetch } from 'undici';
import type { FunaMode, SearchProviderName, SearchResponse, SearchResult } from '../types';
import { Logger } from '../utils/logger';

export interface SearchEngineConfig {
  braveSearchApiKey?: string;
  googleApiKey?: string;
  googleCseId?: string;
}

export type FetchLike = typeof undiciFetch;

interface GoogleCseItem {
  title?: string;
  link?: string;
  snippet?: string;
  displayLink?: string;
}

interface GoogleCseResponse {
  items?: GoogleCseItem[];
}

interface BraveWebResult {
  title?: string;
  url?: string;
  description?: string;
  meta_url?: {
    hostname?: string;
  };
}

interface BraveSearchResponse {
  web?: {
    results?: BraveWebResult[];
  };
}

const EXCLUDED_DOMAINS = new Set<string>([
  // Lyrics sites
  'genius.com',
  'azlyrics.com',
  'letras.com',
  'letras.mus.br',
  'musixmatch.com',
  'songlyrics.com',
  'metrolyrics.com',
  'lyrics.com',
  'lyricsmode.com',
  'vagalume.com.br',
  'cifraclub.com',
  'ultimate-guitar.com',
  // Streaming / artist profiles
  'open.spotify.com',
  'spotify.com',
  'music.apple.com',
  'itunes.apple.com',
  'soundcloud.com',
  'bandcamp.com',
  'deezer.com',
  'tidal.com',
  'shazam.com',
  'last.fm',
  'pandora.com',
  'music.youtube.com',
  'audiomack.com',
  // Stores & marketplaces
  'amazon.com',
  'amazon.es',
  'amazon.com.mx',
  'ebay.com',
  'etsy.com',
  'mercadolibre.com',
  'mercadolibre.com.ar',
  'mercadolibre.com.mx',
  'aliexpress.com',
  'walmart.com',
  'target.com',
  'discogs.com',
  'ticketmaster.com',
  'stubhub.com',
  // Social noise / aggregators
  'pinterest.com',
  'tiktok.com',
  'instagram.com',
]);

const PREFERRED_KEYWORDS = [
  'polémica',
  'polemica',
  'controversia',
  'controversy',
  'escándalo',
  'escandalo',
  'scandal',
  'cancelado',
  'canceled',
  'cancelled',
  'accused',
  'acusado',
  'denuncia',
  'lawsuit',
  'demanda',
  'arrested',
  'detenido',
  'backlash',
  'funa',
];

export class SearchEngineError extends Error {
  constructor(
    message: string,
    public readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'SearchEngineError';
  }
}

export class SearchEngine {
  private readonly logger: Logger;
  private readonly fetchFn: FetchLike;

  constructor(
    private readonly config: SearchEngineConfig,
    logger?: Logger,
    fetchFn: FetchLike = undiciFetch,
  ) {
    this.logger = logger ?? new Logger('SearchEngine');
    this.fetchFn = fetchFn;
  }

  /**
   * Builds a targeted search query to avoid homonyms and lyrics/store noise.
   */
  public buildQuery(artistName: string, mode: FunaMode = 'normal'): string {
    const cleanName = artistName.replace(/"/g, '').trim();
    if (mode === 'israel') {
      return `"${cleanName}" (Israel OR Palestine OR Gaza OR Zionism OR boycott OR BDS OR "supports Israel" OR "apoya a Israel") -lyrics -letra -chords`;
    }
    return `"${cleanName}" (polémica OR controversia OR escándalo OR cancelado OR accused OR controversy OR scandal) -lyrics -letra -chords`;
  }

  /**
   * Searches for controversies related to the given artist, returning up to 5 cleaned results.
   * Primary: Brave Search API (when configured).
   * Secondary (Fallback): Google Custom Search JSON API when Brave fails or returns 429/403/402.
   */
  public async searchControversy(
    artistName: string,
    mode: FunaMode = 'normal',
  ): Promise<SearchResponse> {
    const query = this.buildQuery(artistName, mode);
    const hasBrave = Boolean(this.config.braveSearchApiKey);
    const hasGoogle = Boolean(this.config.googleApiKey && this.config.googleCseId);

    if (!hasBrave && !hasGoogle) {
      throw new SearchEngineError(
        'No search provider configured. Set BRAVE_SEARCH_API_KEY and/or GOOGLE_API_KEY + GOOGLE_CSE_ID.',
      );
    }

    if (hasBrave && this.config.braveSearchApiKey) {
      try {
        const braveResults = await this.searchBrave(query, this.config.braveSearchApiKey);
        return {
          results: this.filterAndRankResults(braveResults).slice(0, 5),
          provider: 'Brave Search',
          query,
        };
      } catch (error) {
        if (!hasGoogle) {
          throw error;
        }

        const reason =
          error instanceof SearchEngineError && error.statusCode
            ? `HTTP ${error.statusCode}`
            : error instanceof Error
              ? error.message
              : 'unknown error';

        this.logger.warn(
          `Brave Search API failed (${reason}). Falling back to Google Custom Search (CSE).`,
        );
      }
    }

    const googleResults = await this.searchGoogleCse(
      query,
      this.config.googleApiKey!,
      this.config.googleCseId!,
    );
    return {
      results: this.filterAndRankResults(googleResults).slice(0, 5),
      provider: 'Google CSE',
      query,
    };
  }

  private async searchGoogleCse(
    query: string,
    apiKey: string,
    cseId: string,
  ): Promise<SearchResult[]> {
    const url = new URL('https://www.googleapis.com/customsearch/v1');
    url.searchParams.set('key', apiKey);
    url.searchParams.set('cx', cseId);
    url.searchParams.set('q', query);
    url.searchParams.set('num', '10');

    const response = await this.fetchFn(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new SearchEngineError(
        `Google CSE failed with HTTP ${response.status}: ${body.slice(0, 200)}`,
        response.status,
      );
    }

    const data = (await response.json()) as GoogleCseResponse;
    const items = data.items ?? [];

    return items
      .filter((item): item is Required<Pick<GoogleCseItem, 'title' | 'link'>> & GoogleCseItem =>
        Boolean(item.title && item.link),
      )
      .map((item) => ({
        title: this.cleanHtmlText(item.title),
        url: item.link.trim(),
        snippet: this.cleanHtmlText(item.snippet ?? ''),
        displayLink: item.displayLink?.trim() || this.extractHostname(item.link),
        provider: 'Google CSE' as SearchProviderName,
      }));
  }

  private async searchBrave(query: string, apiKey: string): Promise<SearchResult[]> {
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.searchParams.set('q', query);
    url.searchParams.set('count', '10');

    const response = await this.fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Accept-Encoding': 'gzip',
        'X-Subscription-Token': apiKey,
      },
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new SearchEngineError(
        `Brave Search failed with HTTP ${response.status}: ${body.slice(0, 200)}`,
        response.status,
      );
    }

    const data = (await response.json()) as BraveSearchResponse;
    const items = data.web?.results ?? [];

    return items
      .filter((item): item is Required<Pick<BraveWebResult, 'title' | 'url'>> & BraveWebResult =>
        Boolean(item.title && item.url),
      )
      .map((item) => ({
        title: this.cleanHtmlText(item.title),
        url: item.url.trim(),
        snippet: this.cleanHtmlText(item.description ?? ''),
        displayLink: item.meta_url?.hostname?.trim() || this.extractHostname(item.url),
        provider: 'Brave Search' as SearchProviderName,
      }));
  }

  /**
   * Filters out junk domains (lyrics, stores, streaming profiles) and ranks
   * results that contain strong controversy/news signals higher.
   */
  public filterAndRankResults(results: SearchResult[]): SearchResult[] {
    const filtered = results.filter((result) => !this.isExcludedUrl(result.url));

    return filtered.sort((a, b) => this.scoreResult(b) - this.scoreResult(a));
  }

  private isExcludedUrl(rawUrl: string): boolean {
    const hostname = this.extractHostname(rawUrl).toLowerCase();
    if (!hostname) return true;

    for (const domain of EXCLUDED_DOMAINS) {
      if (hostname === domain || hostname.endsWith(`.${domain}`)) {
        return true;
      }
    }

    return false;
  }

  private scoreResult(result: SearchResult): number {
    const haystack = `${result.title} ${result.snippet}`.toLowerCase();
    let score = 0;

    for (const keyword of PREFERRED_KEYWORDS) {
      if (haystack.includes(keyword)) {
        score += 2;
      }
    }

    if (result.snippet.length > 60) {
      score += 1;
    }

    return score;
  }

  private extractHostname(rawUrl: string): string {
    try {
      return new URL(rawUrl).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  }

  private cleanHtmlText(raw: string): string {
    return raw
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
}
