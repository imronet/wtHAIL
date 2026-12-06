import { EventEmitter } from 'node:events';
import type { FunaEvent, SearchResult, SpotifyArtist, SpotifyTrack } from '../types';
import { Logger } from '../utils/logger';
import type { SearchEngine } from './SearchEngine';
import type { StateStore } from './StateStore';

const ARTIST_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour
const MANUAL_USER_COOLDOWN_MS = 10 * 1000; // 10 seconds

export class ManualCooldownError extends Error {
  constructor(public readonly remainingSeconds: number) {
    super(`Manual command cooldown active. Wait ${remainingSeconds}s.`);
    this.name = 'ManualCooldownError';
  }
}

export class FunaOrchestrator extends EventEmitter {
  private readonly logger: Logger;
  private readonly manualUserCooldowns = new Map<string, number>();

  constructor(
    private readonly searchEngine: SearchEngine,
    private readonly stateStore: StateStore,
    logger?: Logger,
  ) {
    super();
    this.logger = logger ?? new Logger('FunaOrchestrator');
  }

  /**
   * Automatic mode (Spotify Now Playing):
   * 1. Ignore if track is paused or track.id matches lastTrackId.
   * 2. Consecutive artist filter: start with primary artist; if equal to lastProcessedArtistId,
   *    check secondary artists.
   * 3. 1-hour timeframe filter: if candidate was processed in the last 60m, iterate remaining
   *    artists looking for one not in cooldown and not equal to lastProcessedArtistId.
   * 4. Search controversies, pick first unposted URL, update StateStore, and emit 'funa'.
   */
  public async handleTrack(track: SpotifyTrack, now: number = Date.now()): Promise<FunaEvent | null> {
    if (!track.isPlaying || track.artists.length === 0) {
      return null;
    }

    if (track.id === this.stateStore.getLastTrackId()) {
      return null;
    }

    // Mark track as seen immediately so we don't re-evaluate on subsequent ticks
    this.stateStore.setLastTrackId(track.id);

    const candidate = this.selectEligibleArtist(track.artists, now);
    if (!candidate) {
      await this.stateStore.save(now);
      this.logger.debug(
        `Skipping track "${track.name}": all artists filtered by consecutive/1h cooldown.`,
      );
      return null;
    }

    this.logger.info(`Investigating artist "${candidate.name}" (from track "${track.name}")...`);

    const searchResponse = await this.searchEngine.searchControversy(candidate.name);
    const chosen = this.pickUnpostedResult(candidate.id, searchResponse.results);

    if (!chosen) {
      await this.stateStore.save(now);
      this.logger.info(
        `No new unposted controversy found for "${candidate.name}" (${searchResponse.results.length} results already posted or empty).`,
      );
      return null;
    }

    this.stateStore.recordArtistProcessed(candidate.id, chosen.url, now);
    await this.stateStore.save(now);

    const event: FunaEvent = {
      source: 'now_playing',
      artist: candidate,
      result: chosen,
      track,
      timestamp: now,
    };

    this.emit('funa', event);
    return event;
  }

  /**
   * Manual mode (/funa <artista>):
   * Bypasses Spotify filters and 1-hour artist cooldown.
   * Enforces a 10-second per-user anti-spam cooldown.
   */
  public async handleManualFuna(
    artistName: string,
    userId: string,
    userTag: string,
    now: number = Date.now(),
  ): Promise<FunaEvent | null> {
    const lastUsed = this.manualUserCooldowns.get(userId);
    if (lastUsed !== undefined && now - lastUsed < MANUAL_USER_COOLDOWN_MS) {
      const remainingMs = MANUAL_USER_COOLDOWN_MS - (now - lastUsed);
      throw new ManualCooldownError(Math.ceil(remainingMs / 1000));
    }

    this.manualUserCooldowns.set(userId, now);

    const normalizedKey = `manual:${artistName.trim().toLowerCase()}`;
    const searchResponse = await this.searchEngine.searchControversy(artistName);

    if (searchResponse.results.length === 0) {
      return null;
    }

    // Prefer an unposted result, or fall back to the top result for manual queries
    const chosen =
      this.pickUnpostedResult(normalizedKey, searchResponse.results) ?? searchResponse.results[0];

    this.stateStore.recordPostedUrl(normalizedKey, chosen.url);
    await this.stateStore.save(now);

    return {
      source: 'manual',
      artist: {
        id: normalizedKey,
        name: artistName.trim(),
      },
      result: chosen,
      requestedBy: {
        id: userId,
        tag: userTag,
      },
      timestamp: now,
    };
  }

  private selectEligibleArtist(artists: SpotifyArtist[], now: number): SpotifyArtist | null {
    const lastArtistId = this.stateStore.getLastProcessedArtistId();

    // Primary artist first, then secondary artists
    const orderedCandidates = [artists[0], ...artists.slice(1)];

    for (const artist of orderedCandidates) {
      if (artist.id === lastArtistId) {
        continue;
      }
      if (this.stateStore.isArtistInCooldown(artist.id, ARTIST_COOLDOWN_MS, now)) {
        continue;
      }
      return artist;
    }

    return null;
  }

  private pickUnpostedResult(artistKey: string, results: SearchResult[]): SearchResult | null {
    for (const result of results) {
      if (!this.stateStore.hasUrlBeenPosted(artistKey, result.url)) {
        return result;
      }
    }
    return null;
  }
}
