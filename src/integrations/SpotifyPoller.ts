import { EventEmitter } from 'node:events';
import { fetch as undiciFetch } from 'undici';
import type { SpotifyArtist, SpotifyTrack } from '../types';
import { Logger } from '../utils/logger';

export interface SpotifyPollerConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  pollIntervalMs: number;
}

interface SpotifyTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
}

interface SpotifyCurrentlyPlayingResponse {
  is_playing: boolean;
  currently_playing_type?: string;
  item?: {
    id: string;
    name: string;
    external_urls?: { spotify?: string };
    artists?: Array<{
      id: string;
      name: string;
      external_urls?: { spotify?: string };
    }>;
    album?: {
      name: string;
      images?: Array<{ url: string; width?: number; height?: number }>;
    };
  } | null;
}

const TOKEN_ENDPOINT = 'https://accounts.spotify.com/api/token';
const CURRENTLY_PLAYING_ENDPOINT = 'https://api.spotify.com/v1/me/player/currently-playing';
const TOKEN_REFRESH_BUFFER_MS = 60 * 1000;

export class SpotifyPoller extends EventEmitter {
  private readonly logger: Logger;
  private accessToken: string | null = null;
  private tokenExpiresAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;

  constructor(
    private readonly config: SpotifyPollerConfig,
    logger?: Logger,
  ) {
    super();
    this.logger = logger ?? new Logger('SpotifyPoller');
  }

  public start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.logger.info(`Starting Spotify poller (interval: ${this.config.pollIntervalMs}ms)`);
    void this.scheduleNextTick(0);
  }

  public stop(): void {
    this.isRunning = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.logger.info('Spotify poller stopped.');
  }

  private scheduleNextTick(delayMs: number): void {
    if (!this.isRunning) return;
    this.timer = setTimeout(() => {
      void this.tick();
    }, delayMs);
  }

  private async tick(): Promise<void> {
    if (!this.isRunning) return;

    let nextDelayMs = this.config.pollIntervalMs;

    try {
      const result = await this.fetchCurrentlyPlaying();

      if (result.retryAfterMs !== undefined) {
        nextDelayMs = result.retryAfterMs;
      } else if (result.track) {
        this.emit('track', result.track);
      }
    } catch (error) {
      this.logger.error('Unexpected error during Spotify polling tick:', error);
    }

    this.scheduleNextTick(nextDelayMs);
  }

  private async ensureAccessToken(forceRefresh = false): Promise<string> {
    const now = Date.now();
    if (!forceRefresh && this.accessToken && now < this.tokenExpiresAt - TOKEN_REFRESH_BUFFER_MS) {
      return this.accessToken;
    }

    const credentials = Buffer.from(
      `${this.config.clientId}:${this.config.clientSecret}`,
    ).toString('base64');

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: this.config.refreshToken,
    });

    const response = await undiciFetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${credentials}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Spotify token refresh failed (HTTP ${response.status}): ${text}`);
    }

    const data = (await response.json()) as SpotifyTokenResponse;
    this.accessToken = data.access_token;
    this.tokenExpiresAt = Date.now() + data.expires_in * 1000;
    this.logger.debug(`Refreshed Spotify access token (expires in ${data.expires_in}s).`);

    return this.accessToken;
  }

  private async fetchCurrentlyPlaying(
    isRetryAfter401 = false,
  ): Promise<{ track?: SpotifyTrack; retryAfterMs?: number }> {
    const token = await this.ensureAccessToken(isRetryAfter401);

    const response = await undiciFetch(CURRENTLY_PLAYING_ENDPOINT, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (response.status === 204) {
      this.logger.debug('Spotify returned 204 No Content (nothing playing).');
      return {};
    }

    if (response.status === 401 && !isRetryAfter401) {
      this.logger.warn('Spotify returned 401 Unauthorized. Refreshing access token...');
      this.accessToken = null;
      return this.fetchCurrentlyPlaying(true);
    }

    if (response.status === 429) {
      const retryHeader = response.headers.get('retry-after');
      const retrySeconds = retryHeader ? Number.parseInt(retryHeader, 10) : 30;
      const safeSeconds = Number.isFinite(retrySeconds) && retrySeconds > 0 ? retrySeconds : 30;
      const retryAfterMs = (safeSeconds + 1) * 1000;

      this.logger.warn(
        `Spotify rate limit hit (429). Respecting Retry-After: waiting ${safeSeconds + 1}s.`,
      );
      return { retryAfterMs };
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      this.logger.warn(`Spotify API returned HTTP ${response.status}: ${text.slice(0, 200)}`);
      return {};
    }

    const data = (await response.json()) as SpotifyCurrentlyPlayingResponse;

    if (!data.is_playing || data.currently_playing_type !== 'track' || !data.item) {
      return {};
    }

    const artists: SpotifyArtist[] = (data.item.artists ?? []).map((artist) => ({
      id: artist.id,
      name: artist.name,
      ...(artist.external_urls?.spotify ? { externalUrl: artist.external_urls.spotify } : {}),
    }));

    if (artists.length === 0) {
      return {};
    }

    const albumImageUrl = data.item.album?.images?.[0]?.url;

    const track: SpotifyTrack = {
      id: data.item.id,
      name: data.item.name,
      artists,
      albumName: data.item.album?.name ?? 'Unknown Album',
      isPlaying: data.is_playing,
      ...(albumImageUrl ? { albumImageUrl } : {}),
      ...(data.item.external_urls?.spotify
        ? { externalUrl: data.item.external_urls.spotify }
        : {}),
    };

    return { track };
  }
}
