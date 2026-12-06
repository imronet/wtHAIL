import fs from 'node:fs/promises';
import path from 'node:path';
import type { PersistedState } from '../types';
import { Logger } from '../utils/logger';

const DEFAULT_COOLDOWN_MS = 60 * 60 * 1000; // 60 minutes
const HISTORY_RETENTION_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_URLS_PER_ARTIST = 50;

function createDefaultState(): PersistedState {
  return {
    lastTrackId: null,
    lastProcessedArtistId: null,
    artistHistory: {},
    postedUrls: {},
  };
}

export class StateStore {
  private state: PersistedState = createDefaultState();
  private readonly logger: Logger;

  constructor(
    private readonly filePath: string,
    logger?: Logger,
  ) {
    this.logger = logger ?? new Logger('StateStore');
  }

  /**
   * Loads persisted state from disk, or initializes a fresh state file if none exists.
   */
  public async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PersistedState>;

      this.state = {
        lastTrackId: typeof parsed.lastTrackId === 'string' ? parsed.lastTrackId : null,
        lastProcessedArtistId:
          typeof parsed.lastProcessedArtistId === 'string' ? parsed.lastProcessedArtistId : null,
        artistHistory:
          parsed.artistHistory && typeof parsed.artistHistory === 'object'
            ? { ...parsed.artistHistory }
            : {},
        postedUrls:
          parsed.postedUrls && typeof parsed.postedUrls === 'object'
            ? { ...parsed.postedUrls }
            : {},
      };

      this.logger.info(`Loaded state from ${this.filePath}`);
    } catch (error) {
      const isNotFound =
        error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT';

      if (isNotFound) {
        this.state = createDefaultState();
        await this.save();
        this.logger.info(`Initialized new state file at ${this.filePath}`);
      } else {
        this.logger.warn(`Failed to parse state file at ${this.filePath}, resetting to default.`, error);
        this.state = createDefaultState();
        await this.save();
      }
    }
  }

  /**
   * Atomically persists the current state to disk.
   */
  public async save(now: number = Date.now()): Promise<void> {
    this.pruneOldHistory(now);

    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true });

    const tmpPath = `${this.filePath}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(this.state, null, 2), 'utf-8');
    await fs.rename(tmpPath, this.filePath);
  }

  public getLastTrackId(): string | null {
    return this.state.lastTrackId;
  }

  public setLastTrackId(trackId: string | null): void {
    this.state.lastTrackId = trackId;
  }

  public getLastProcessedArtistId(): string | null {
    return this.state.lastProcessedArtistId;
  }

  public setLastProcessedArtistId(artistId: string | null): void {
    this.state.lastProcessedArtistId = artistId;
  }

  /**
   * Returns true if the artist was processed within the cooldown window (default 60 minutes).
   */
  public isArtistInCooldown(
    artistId: string,
    cooldownMs: number = DEFAULT_COOLDOWN_MS,
    now: number = Date.now(),
  ): boolean {
    const lastSeen = this.state.artistHistory[artistId];
    if (typeof lastSeen !== 'number') {
      return false;
    }
    return now - lastSeen < cooldownMs;
  }

  public hasUrlBeenPosted(artistKey: string, url: string): boolean {
    const urls = this.state.postedUrls[artistKey];
    if (!urls) return false;
    return urls.includes(url);
  }

  public recordPostedUrl(artistKey: string, url: string): void {
    const existing = this.state.postedUrls[artistKey] ?? [];
    if (!existing.includes(url)) {
      const updated = [...existing, url];
      this.state.postedUrls[artistKey] =
        updated.length > MAX_URLS_PER_ARTIST
          ? updated.slice(updated.length - MAX_URLS_PER_ARTIST)
          : updated;
    }
  }

  public recordArtistProcessed(artistId: string, url: string, now: number = Date.now()): void {
    this.state.lastProcessedArtistId = artistId;
    this.state.artistHistory[artistId] = now;
    this.recordPostedUrl(artistId, url);
  }

  private pruneOldHistory(now: number = Date.now()): void {
    for (const [artistId, timestamp] of Object.entries(this.state.artistHistory)) {
      if (now - timestamp > HISTORY_RETENTION_MS) {
        delete this.state.artistHistory[artistId];
      }
    }
  }
}
