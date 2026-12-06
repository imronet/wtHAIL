import fs from 'node:fs/promises';
import path from 'node:path';
import type { FunaMode, UserRecord } from '../types';
import { Logger } from '../utils/logger';

const DEFAULT_COOLDOWN_MS = 60 * 60 * 1000; // 60 minutes
const HISTORY_RETENTION_MS = 24 * 60 * 60 * 1000; // 24 hours

function createDefaultUser(userId: string): UserRecord {
  return {
    userId,
    active: true,
    muted: false,
    mode: 'normal',
    lastTrackId: null,
    lastProcessedArtistId: null,
    artistHistory: {},
  };
}

export class UserRegistry {
  private users: Record<string, UserRecord> = {};
  private readonly logger: Logger;

  constructor(
    private readonly filePath: string,
    logger?: Logger,
  ) {
    this.logger = logger ?? new Logger('UserRegistry');
  }

  public async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, Partial<UserRecord>>;

      const normalized: Record<string, UserRecord> = {};
      if (parsed && typeof parsed === 'object') {
        for (const [id, record] of Object.entries(parsed)) {
          if (!record || typeof record !== 'object') continue;
          normalized[id] = {
            userId: typeof record.userId === 'string' ? record.userId : id,
            active: typeof record.active === 'boolean' ? record.active : true,
            muted: typeof record.muted === 'boolean' ? record.muted : false,
            mode: record.mode === 'israel' ? 'israel' : 'normal',
            lastTrackId: typeof record.lastTrackId === 'string' ? record.lastTrackId : null,
            lastProcessedArtistId:
              typeof record.lastProcessedArtistId === 'string'
                ? record.lastProcessedArtistId
                : null,
            artistHistory:
              record.artistHistory && typeof record.artistHistory === 'object'
                ? { ...record.artistHistory }
                : {},
          };
        }
      }

      this.users = normalized;
      this.logger.info(`Loaded ${Object.keys(this.users).length} user(s) from ${this.filePath}`);
    } catch (error) {
      const isNotFound =
        error instanceof Error &&
        'code' in error &&
        (error as NodeJS.ErrnoException).code === 'ENOENT';

      if (isNotFound) {
        this.users = {};
        await this.save();
        this.logger.info(`Initialized new user registry at ${this.filePath}`);
      } else {
        this.logger.warn(`Failed to parse ${this.filePath}, resetting user registry.`, error);
        this.users = {};
        await this.save();
      }
    }
  }

  public async save(now: number = Date.now()): Promise<void> {
    this.pruneOldHistory(now);

    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true });

    const tmpPath = `${this.filePath}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(this.users, null, 2), 'utf-8');
    await fs.rename(tmpPath, this.filePath);
  }

  public getUser(userId: string): UserRecord | undefined {
    return this.users[userId];
  }

  public getActiveUnmutedUsers(): UserRecord[] {
    return Object.values(this.users).filter((u) => u.active && !u.muted);
  }

  public async join(userId: string): Promise<{ user: UserRecord; alreadyActive: boolean }> {
    const existing = this.users[userId];
    if (existing && existing.active) {
      return { user: existing, alreadyActive: true };
    }

    const user = existing
      ? { ...existing, active: true, muted: false }
      : createDefaultUser(userId);
    this.users[userId] = user;
    await this.save();

    return { user, alreadyActive: false };
  }

  public async leave(userId: string): Promise<boolean> {
    if (!this.users[userId]) {
      return false;
    }
    delete this.users[userId];
    await this.save();
    return true;
  }

  public async setMuted(userId: string, muted: boolean): Promise<UserRecord | null> {
    const user = this.users[userId];
    if (!user || !user.active) {
      return null;
    }
    user.muted = muted;
    await this.save();
    return user;
  }

  public async setMode(userId: string, mode: FunaMode): Promise<UserRecord | null> {
    const user = this.users[userId];
    if (!user || !user.active) {
      return null;
    }
    user.mode = mode;
    await this.save();
    return user;
  }

  public setLastTrackId(userId: string, trackId: string | null): void {
    const user = this.users[userId];
    if (user) {
      user.lastTrackId = trackId;
    }
  }

  public isArtistInCooldown(
    userId: string,
    artistId: string,
    cooldownMs: number = DEFAULT_COOLDOWN_MS,
    now: number = Date.now(),
  ): boolean {
    const user = this.users[userId];
    if (!user) return false;
    const lastSeen = user.artistHistory[artistId];
    if (typeof lastSeen !== 'number') return false;
    return now - lastSeen < cooldownMs;
  }

  public recordArtistProcessed(userId: string, artistId: string, now: number = Date.now()): void {
    const user = this.users[userId];
    if (!user) return;
    user.lastProcessedArtistId = artistId;
    user.artistHistory[artistId] = now;
  }

  private pruneOldHistory(now: number): void {
    for (const user of Object.values(this.users)) {
      for (const [artistId, ts] of Object.entries(user.artistHistory)) {
        if (now - ts > HISTORY_RETENTION_MS) {
          delete user.artistHistory[artistId];
        }
      }
    }
  }
}
