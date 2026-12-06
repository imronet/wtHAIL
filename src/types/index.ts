/**
 * Shared domain types for wtHAIL (What The Hell Am I Listening To?).
 */

export type FunaMode = 'normal' | 'israel';

export interface SpotifyArtist {
  id: string;
  name: string;
  externalUrl?: string;
}

export interface SpotifyTrack {
  id: string;
  name: string;
  artists: SpotifyArtist[];
  albumName: string;
  albumImageUrl?: string;
  externalUrl?: string;
  isPlaying: boolean;
}

export type SearchProviderName = 'Google CSE' | 'Brave Search';

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  displayLink: string;
  provider: SearchProviderName;
}

export interface SearchResponse {
  results: SearchResult[];
  provider: SearchProviderName;
  query: string;
}

export interface DramaAnalysisResult {
  isRelevant: boolean;
  headline: string;
  summary: string;
  bestUrl: string;
  sourceDomain: string;
}

export type FunaTriggerSource = 'now_playing' | 'manual';

export interface FunaEvent {
  source: FunaTriggerSource;
  mode: FunaMode;
  isRelevant: boolean;
  artist: SpotifyArtist;
  result?: SearchResult;
  track?: SpotifyTrack;
  targetUserId?: string;
  requestedBy?: {
    id: string;
    tag: string;
  };
  timestamp: number;
}

export interface UserRecord {
  userId: string;
  active: boolean;
  muted: boolean;
  mode: FunaMode;
  lastTrackId: string | null;
  lastProcessedArtistId: string | null;
  /** Map of artistId -> epoch timestamp (ms) of last processed funa for this user */
  artistHistory: Record<string, number>;
}

export interface PersistedState {
  lastTrackId: string | null;
  lastProcessedArtistId: string | null;
  /** Map of artistId -> epoch timestamp (ms) of last processed funa */
  artistHistory: Record<string, number>;
  /** Map of artistKey (artistId or normalized name) -> list of already posted URLs */
  postedUrls: Record<string, string[]>;
}
