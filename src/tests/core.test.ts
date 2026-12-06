import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { FunaOrchestrator, ManualCooldownError } from '../core/FunaOrchestrator';
import { type FetchLike, SearchEngine } from '../core/SearchEngine';
import { StateStore } from '../core/StateStore';
import type { SpotifyTrack } from '../types';
import { Logger } from '../utils/logger';

const silentLogger = new Logger('Test', 'error');

function createMockFetch(
  responder: (url: string) => { status: number; body: unknown },
): FetchLike {
  return (async (input: string | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const { status, body } = responder(urlStr);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    } as Awaited<ReturnType<FetchLike>>;
  }) as FetchLike;
}

describe('SearchEngine', () => {
  it('uses Brave Search as primary and filters out lyrics/streaming domains', async () => {
    const mockFetch = createMockFetch(() => ({
      status: 200,
      body: {
        web: {
          results: [
            {
              title: 'Artist Lyrics - Song',
              url: 'https://genius.com/artist-song-lyrics',
              description: 'Lyrics for song',
              meta_url: { hostname: 'genius.com' },
            },
            {
              title: 'Artist on Spotify',
              url: 'https://open.spotify.com/artist/123',
              description: 'Listen on Spotify',
              meta_url: { hostname: 'open.spotify.com' },
            },
            {
              title: 'Artist faces backlash over controversy',
              url: 'https://rollingstone.com/music/artist-controversy-123',
              description: 'The artist was accused of...',
              meta_url: { hostname: 'rollingstone.com' },
            },
          ],
        },
      },
    }));

    const engine = new SearchEngine(
      { googleApiKey: 'g-key', googleCseId: 'cse-id', braveSearchApiKey: 'b-key' },
      silentLogger,
      mockFetch,
    );

    const response = await engine.searchControversy('Test Artist');
    assert.equal(response.provider, 'Brave Search');
    assert.equal(response.results.length, 1);
    assert.equal(response.results[0].displayLink, 'rollingstone.com');
  });

  it('falls back to Google CSE when Brave Search returns 429, 403, 402, or fails', async () => {
    for (const statusCode of [429, 403, 402]) {
      const mockFetch = createMockFetch((url) => {
        if (url.includes('search.brave.com')) {
          return { status: statusCode, body: 'Rate limit or quota error' };
        }
        return {
          status: 200,
          body: {
            items: [
              {
                title: 'Google: Artist scandal report',
                link: 'https://pitchfork.com/news/artist-scandal',
                snippet: 'Detailed controversy report',
                displayLink: 'pitchfork.com',
              },
            ],
          },
        };
      });

      const engine = new SearchEngine(
        { googleApiKey: 'g-key', googleCseId: 'cse-id', braveSearchApiKey: 'b-key' },
        silentLogger,
        mockFetch,
      );

      const response = await engine.searchControversy('Test Artist');
      assert.equal(response.provider, 'Google CSE');
      assert.equal(response.results.length, 1);
      assert.equal(response.results[0].url, 'https://pitchfork.com/news/artist-scandal');
    }
  });

  it('works with only Google CSE configured when Brave key is omitted', async () => {
    const mockFetch = createMockFetch(() => ({
      status: 200,
      body: {
        items: [
          {
            title: 'Google Only: Artist controversy',
            link: 'https://nme.com/news/artist-controversy',
            snippet: 'Controversy details',
            displayLink: 'nme.com',
          },
        ],
      },
    }));

    const engine = new SearchEngine(
      { googleApiKey: 'g-key', googleCseId: 'cse-id' },
      silentLogger,
      mockFetch,
    );

    const response = await engine.searchControversy('Test Artist');
    assert.equal(response.provider, 'Google CSE');
    assert.equal(response.results.length, 1);
  });
});

describe('StateStore & FunaOrchestrator', () => {
  async function createTempStore(): Promise<{ store: StateStore; cleanup: () => Promise<void> }> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wthial-test-'));
    const filePath = path.join(dir, 'state.json');
    const store = new StateStore(filePath, silentLogger);
    await store.load();
    return {
      store,
      cleanup: () => fs.rm(dir, { recursive: true, force: true }),
    };
  }

  function createEngineWithResults(urlsByArtist: Record<string, string[]>): SearchEngine {
    const mockFetch = createMockFetch((url) => {
      const parsed = new URL(url);
      const q = parsed.searchParams.get('q') ?? '';
      const matchedEntry = Object.entries(urlsByArtist).find(([name]) =>
        q.toLowerCase().includes(name.toLowerCase()),
      );
      const urls = matchedEntry ? matchedEntry[1] : [];
      return {
        status: 200,
        body: {
          items: urls.map((u, idx) => ({
            title: `Controversy #${idx + 1}`,
            link: u,
            snippet: 'Controversy details here',
            displayLink: new URL(u).hostname,
          })),
        },
      };
    });

    return new SearchEngine(
      { googleApiKey: 'g-key', googleCseId: 'cse-id' },
      silentLogger,
      mockFetch,
    );
  }

  it('ignores duplicate track.id and enforces consecutive + 1h cooldown with secondary artist fallback', async () => {
    const { store, cleanup } = await createTempStore();
    try {
      const engine = createEngineWithResults({
        'Artist A': ['https://news.example.com/a-1', 'https://news.example.com/a-2'],
        'Artist B': ['https://news.example.com/b-1'],
      });
      const orchestrator = new FunaOrchestrator(engine, store, silentLogger);

      const t0 = 1_700_000_000_000;
      const track1: SpotifyTrack = {
        id: 'track-1',
        name: 'Song One',
        albumName: 'Album 1',
        isPlaying: true,
        artists: [{ id: 'artist-a', name: 'Artist A' }],
      };

      // First track -> processes Artist A
      const ev1 = await orchestrator.handleTrack(track1, t0);
      assert.ok(ev1);
      assert.equal(ev1.artist.id, 'artist-a');
      assert.equal(ev1.result.url, 'https://news.example.com/a-1');

      // Same track.id -> ignored
      const evSame = await orchestrator.handleTrack(track1, t0 + 15_000);
      assert.equal(evSame, null);

      // New track with Artist A (consecutive + in 1h cooldown) and Artist B (eligible)
      const track2: SpotifyTrack = {
        id: 'track-2',
        name: 'Song Two (feat. Artist B)',
        albumName: 'Album 2',
        isPlaying: true,
        artists: [
          { id: 'artist-a', name: 'Artist A' },
          { id: 'artist-b', name: 'Artist B' },
        ],
      };

      const ev2 = await orchestrator.handleTrack(track2, t0 + 30_000);
      assert.ok(ev2);
      assert.equal(ev2.artist.id, 'artist-b');
      assert.equal(ev2.result.url, 'https://news.example.com/b-1');

      // New track with only Artist A still within 1h -> ignored
      const track3: SpotifyTrack = {
        id: 'track-3',
        name: 'Song Three',
        albumName: 'Album 3',
        isPlaying: true,
        artists: [{ id: 'artist-a', name: 'Artist A' }],
      };
      const ev3 = await orchestrator.handleTrack(track3, t0 + 10 * 60_000);
      assert.equal(ev3, null);

      // After 61 minutes, Artist A is eligible again and picks unposted URL a-2 (not a-1)
      const track4: SpotifyTrack = {
        id: 'track-4',
        name: 'Song Four',
        albumName: 'Album 4',
        isPlaying: true,
        artists: [{ id: 'artist-a', name: 'Artist A' }],
      };
      const ev4 = await orchestrator.handleTrack(track4, t0 + 61 * 60_000);
      assert.ok(ev4);
      assert.equal(ev4.artist.id, 'artist-a');
      assert.equal(ev4.result.url, 'https://news.example.com/a-2');
    } finally {
      await cleanup();
    }
  });

  it('enforces 10s per-user cooldown on manual /funa while bypassing 1h artist cooldown', async () => {
    const { store, cleanup } = await createTempStore();
    try {
      const engine = createEngineWithResults({
        'Artist A': ['https://news.example.com/a-1'],
      });
      const orchestrator = new FunaOrchestrator(engine, store, silentLogger);

      const t0 = 1_700_000_000_000;
      const ev1 = await orchestrator.handleManualFuna('Artist A', 'user-1', 'user#1', t0);
      assert.ok(ev1);
      assert.equal(ev1.source, 'manual');

      await assert.rejects(
        () => orchestrator.handleManualFuna('Artist A', 'user-1', 'user#1', t0 + 3000),
        (err: unknown) => err instanceof ManualCooldownError && err.remainingSeconds === 7,
      );

      // After 10s, same user can query again
      const ev2 = await orchestrator.handleManualFuna('Artist A', 'user-1', 'user#1', t0 + 10_001);
      assert.ok(ev2);
    } finally {
      await cleanup();
    }
  });
});
