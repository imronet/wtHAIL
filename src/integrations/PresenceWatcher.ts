import { ActivityType, Client, Presence } from 'discord.js';
import type { FunaOrchestrator } from '../core/FunaOrchestrator';
import type { SpotifyArtist, SpotifyTrack } from '../types';
import type { UserRegistry } from '../users/UserRegistry';
import { Logger } from '../utils/logger';

export class PresenceWatcher {
  private readonly logger: Logger;
  private listener: ((oldPresence: Presence | null, newPresence: Presence) => void) | null = null;

  constructor(
    private readonly client: Client,
    private readonly userRegistry: UserRegistry,
    private readonly orchestrator: FunaOrchestrator,
    logger?: Logger,
  ) {
    this.logger = logger ?? new Logger('PresenceWatcher');
  }

  public start(): void {
    if (this.listener) return;

    this.listener = (_oldPresence, newPresence) => {
      void this.handlePresenceUpdate(newPresence);
    };

    this.client.on('presenceUpdate', this.listener);
    this.logger.info('PresenceWatcher started (listening for Discord Spotify presences).');
  }

  public stop(): void {
    if (!this.listener) return;
    this.client.off('presenceUpdate', this.listener);
    this.listener = null;
    this.logger.info('PresenceWatcher stopped.');
  }

  private async handlePresenceUpdate(presence: Presence): Promise<void> {
    const userId = presence.userId;
    const user = this.userRegistry.getUser(userId);
    if (!user || !user.active || user.muted) {
      return;
    }

    const spotifyActivity = presence.activities.find(
      (act) => act.type === ActivityType.Listening && act.name === 'Spotify',
    );

    if (!spotifyActivity) {
      return;
    }

    const track = this.extractTrackFromActivity(spotifyActivity);
    if (!track) {
      return;
    }

    try {
      await this.orchestrator.handleUserTrack(userId, track);
    } catch (error) {
      this.logger.error(`Error handling presence track for user ${userId}:`, error);
    }
  }

  private extractTrackFromActivity(
    activity: Presence['activities'][number],
  ): SpotifyTrack | null {
    const trackName = activity.details?.trim();
    const stateRaw = activity.state?.trim();

    if (!trackName || !stateRaw) {
      return null;
    }

    const artists: SpotifyArtist[] = stateRaw
      .split('; ')
      .map((name) => name.trim())
      .filter(Boolean)
      .map((name) => ({
        id: name.toLowerCase(),
        name,
      }));

    if (artists.length === 0) {
      return null;
    }

    const syncId = (activity as { syncId?: string | null }).syncId?.trim() || undefined;
    const trackId = syncId ?? `${trackName.toLowerCase()}:${artists.map((a) => a.id).join(',')}`;
    const albumName = activity.assets?.largeText?.trim() || 'Unknown Album';
    const albumImageUrl = activity.assets?.largeImageURL() ?? undefined;
    const externalUrl = syncId ? `https://open.spotify.com/track/${syncId}` : undefined;

    return {
      id: trackId,
      name: trackName,
      artists,
      albumName,
      isPlaying: true,
      ...(albumImageUrl ? { albumImageUrl } : {}),
      ...(externalUrl ? { externalUrl } : {}),
    };
  }
}
