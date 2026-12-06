/**
 * Shared domain types for wtHIAL (What The Hell Am I Listening).
 */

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

export type FunaTriggerSource = 'now_playing' | 'manual';

export interface FunaEvent {
  source: FunaTriggerSource;
  artist: SpotifyArtist;
  result: SearchResult;
  track?: SpotifyTrack;
  requestedBy?: {
    id: string;
    tag: string;
  };
  timestamp: number;
}

export interface PersistedState {
  lastTrackId: string | null;
  lastProcessedArtistId: string | null;
  /** Map of artistId -> epoch timestamp (ms) of last processed funa */
  artistHistory: Record<string, number>;
  /** Map of artistKey (artistId or normalized name) -> list of already posted URLs */
  postedUrls: Record<string, string[]>;
}
