import { EventEmitter } from 'node:events';
import type {
  FunaEvent,
  FunaMode,
  SearchResult,
  SpotifyArtist,
  SpotifyTrack,
} from '../types';
import type { UserRegistry } from '../users/UserRegistry';
import { Logger } from '../utils/logger';
import type { DramaAnalyzer } from './DramaAnalyzer';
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

export type ManualFunaOutcome =
  | { relevant: true; event: FunaEvent }
  | { relevant: false; mode: FunaMode; artistName: string };

export class FunaOrchestrator extends EventEmitter {
  private readonly logger: Logger;
  private readonly manualUserCooldowns = new Map<string, number>();

  constructor(
    private readonly searchEngine: SearchEngine,
    private readonly stateStore: StateStore,
    private readonly dramaAnalyzer: DramaAnalyzer,
    private readonly userRegistry: UserRegistry,
    logger?: Logger,
  ) {
    super();
    this.logger = logger ?? new Logger('FunaOrchestrator');
  }

  /**
   * Multi-user automatic mode (Discord PresenceWatcher):
   * Tracks per-user lastTrackId, consecutive artist, and 60-minute artist cooldown.
   * Emits 'funa' both when a relevant controversy is found and when the artist is clean.
   */
  public async handleUserTrack(
    userId: string,
    track: SpotifyTrack,
    now: number = Date.now(),
  ): Promise<FunaEvent | null> {
    const user = this.userRegistry.getUser(userId);
    if (!user || !user.active || user.muted) {
      return null;
    }

    if (!track.isPlaying || track.artists.length === 0) {
      return null;
    }

    if (track.id === user.lastTrackId) {
      return null;
    }

    this.userRegistry.setLastTrackId(userId, track.id);

    const candidate = this.selectEligibleArtist(
      track.artists,
      user.lastProcessedArtistId,
      (artistId) => this.userRegistry.isArtistInCooldown(userId, artistId, ARTIST_COOLDOWN_MS, now),
    );

    if (!candidate) {
      await this.userRegistry.save(now);
      this.logger.debug(
        `Skipping track "${track.name}" for user ${userId}: all artists filtered by consecutive/1h cooldown.`,
      );
      return null;
    }

    this.logger.info(
      `Investigating artist "${candidate.name}" for user ${userId} (mode: ${user.mode}, track: "${track.name}")...`,
    );

    const searchResponse = await this.searchEngine.searchControversy(candidate.name, user.mode);
    const dedupeKey = `${userId}:${candidate.id}:${user.mode}`;
    const unposted = searchResponse.results.filter(
      (r) => !this.stateStore.hasUrlBeenPosted(dedupeKey, r.url),
    );

    // Always record artist cooldown so we don't re-query the same artist for 60 minutes
    this.userRegistry.recordArtistProcessed(userId, candidate.id, now);
    await this.userRegistry.save(now);

    if (searchResponse.results.length > 0 && unposted.length === 0) {
      this.logger.info(
        `All controversy URLs for "${candidate.name}" were already posted for user ${userId}.`,
      );
      return null;
    }

    const analysis = await this.dramaAnalyzer.analyze(candidate.name, user.mode, unposted);

    if (!analysis.isRelevant) {
      this.logger.info(
        `DramaAnalyzer marked "${candidate.name}" as clean/not relevant (mode: ${user.mode}) — emitting clean embed.`,
      );
      const cleanEvent: FunaEvent = {
        source: 'now_playing',
        mode: user.mode,
        isRelevant: false,
        artist: candidate,
        targetUserId: userId,
        track,
        timestamp: now,
      };
      this.emit('funa', cleanEvent);
      return cleanEvent;
    }

    const matchedProvider =
      unposted.find((r) => r.url === analysis.bestUrl)?.provider ?? searchResponse.provider;

    this.stateStore.recordPostedUrl(dedupeKey, analysis.bestUrl);
    await this.stateStore.save(now);

    const event: FunaEvent = {
      source: 'now_playing',
      mode: user.mode,
      isRelevant: true,
      artist: candidate,
      targetUserId: userId,
      track,
      result: {
        title: analysis.headline,
        snippet: analysis.summary,
        url: analysis.bestUrl,
        displayLink: analysis.sourceDomain,
        provider: matchedProvider,
      },
      timestamp: now,
    };

    this.emit('funa', event);
    return event;
  }

  /**
   * Manual mode (/funa <artista> [modo]):
   * Respects the user's configured mode unless overridden.
   * Bypasses presence filters and 1-hour artist cooldown.
   * Enforces a 10-second per-user anti-spam cooldown.
   */
  public async handleManualFuna(
    artistName: string,
    userId: string,
    userTag: string,
    modeOverride?: FunaMode,
    now: number = Date.now(),
  ): Promise<ManualFunaOutcome> {
    const lastUsed = this.manualUserCooldowns.get(userId);
    if (lastUsed !== undefined && now - lastUsed < MANUAL_USER_COOLDOWN_MS) {
      const remainingMs = MANUAL_USER_COOLDOWN_MS - (now - lastUsed);
      throw new ManualCooldownError(Math.ceil(remainingMs / 1000));
    }

    this.manualUserCooldowns.set(userId, now);

    const mode: FunaMode = modeOverride ?? this.userRegistry.getUser(userId)?.mode ?? 'normal';
    const cleanName = artistName.trim();
    const searchResponse = await this.searchEngine.searchControversy(cleanName, mode);

    if (searchResponse.results.length === 0) {
      return { relevant: false, mode, artistName: cleanName };
    }

    const analysis = await this.dramaAnalyzer.analyze(cleanName, mode, searchResponse.results);
    if (!analysis.isRelevant) {
      return { relevant: false, mode, artistName: cleanName };
    }

    const normalizedKey = `manual:${mode}:${cleanName.toLowerCase()}`;
    const matchedProvider =
      searchResponse.results.find((r) => r.url === analysis.bestUrl)?.provider ??
      searchResponse.provider;

    this.stateStore.recordPostedUrl(normalizedKey, analysis.bestUrl);
    await this.stateStore.save(now);

    const result: SearchResult = {
      title: analysis.headline,
      snippet: analysis.summary,
      url: analysis.bestUrl,
      displayLink: analysis.sourceDomain,
      provider: matchedProvider,
    };

    return {
      relevant: true,
      event: {
        source: 'manual',
        mode,
        isRelevant: true,
        artist: {
          id: normalizedKey,
          name: cleanName,
        },
        result,
        requestedBy: {
          id: userId,
          tag: userTag,
        },
        timestamp: now,
      },
    };
  }

  private selectEligibleArtist(
    artists: SpotifyArtist[],
    lastArtistId: string | null,
    isInCooldown: (artistId: string) => boolean,
  ): SpotifyArtist | null {
    const orderedCandidates = [artists[0], ...artists.slice(1)];

    for (const artist of orderedCandidates) {
      if (artist.id === lastArtistId) {
        continue;
      }
      if (isInCooldown(artist.id)) {
        continue;
      }
      return artist;
    }

    return null;
  }
}
