import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DramaAnalyzer } from '../core/DramaAnalyzer';
import { FunaOrchestrator, ManualCooldownError } from '../core/FunaOrchestrator';
import { type FetchLike, SearchEngine } from '../core/SearchEngine';
import { StateStore } from '../core/StateStore';
import type { SearchResult, SpotifyTrack } from '../types';
import { UserRegistry } from '../users/UserRegistry';
import { Logger } from '../utils/logger';

const silentLogger = new Logger('Test', 'error');

function createMockFetch(
  responder: (url: string, init?: RequestInit) => { status: number; body: unknown },
): FetchLike {
  return (async (input: string | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const { status, body } = responder(urlStr, init);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    } as Awaited<ReturnType<FetchLike>>;
  }) as FetchLike;
}

describe('SearchEngine', () => {
  it('uses Brave Search as primary, cleans HTML, and filters out lyrics/streaming domains', async () => {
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
              title: '<strong>Test Artist</strong> faces backlash over controversy',
              url: 'https://rollingstone.com/music/artist-controversy-123',
              description: 'The artist was <strong>accused</strong> of &quot;something&quot;.',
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

    const response = await engine.searchControversy('Test Artist', 'normal');
    assert.equal(response.provider, 'Brave Search');
    assert.equal(response.results.length, 1);
    assert.equal(response.results[0].displayLink, 'rollingstone.com');
    assert.equal(response.results[0].title, 'Test Artist faces backlash over controversy');
    assert.equal(response.results[0].snippet, 'The artist was accused of "something".');
  });

  it('builds mode-specific queries for normal and israel modes', () => {
    const engine = new SearchEngine({ braveSearchApiKey: 'b-key' }, silentLogger);
    const normalQ = engine.buildQuery('Radiohead', 'normal');
    const israelQ = engine.buildQuery('Radiohead', 'israel');

    assert.ok(normalQ.includes('polémica OR controversia'));
    assert.ok(israelQ.includes('Israel OR Palestine OR Gaza'));
    assert.ok(israelQ.includes('BDS'));
  });

  it('falls back to Google CSE when Brave Search returns 429, 403, or 402', async () => {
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
});

describe('DramaAnalyzer', () => {
  const sampleResults: SearchResult[] = [
    {
      title: 'Test Artist involved in tour controversy',
      url: 'https://nme.com/news/test-artist',
      snippet: 'Test Artist cancelled shows after backlash.',
      displayLink: 'nme.com',
      provider: 'Brave Search',
    },
  ];

  it('parses strict JSON from Gemini API when relevant', async () => {
    const mockFetch = createMockFetch((url) => {
      assert.ok(url.includes('generativelanguage.googleapis.com'));
      return {
        status: 200,
        body: {
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      isRelevant: true,
                      headline: 'Test Artist cancela gira tras polémica',
                      summary: 'El artista canceló varios conciertos luego de recibir críticas.',
                      bestUrl: 'https://nme.com/news/test-artist',
                      sourceDomain: 'nme.com',
                    }),
                  },
                ],
              },
            },
          ],
        },
      };
    });

    const analyzer = new DramaAnalyzer(
      { apiKey: 'gemini-key', model: 'gemini-3.5-flash-lite' },
      silentLogger,
      mockFetch,
    );

    const result = await analyzer.analyze('Test Artist', 'normal', sampleResults);
    assert.equal(result.isRelevant, true);
    assert.equal(result.headline, 'Test Artist cancela gira tras polémica');
    assert.equal(result.bestUrl, 'https://nme.com/news/test-artist');
  });

  it('returns isRelevant: false when Gemini marks results as irrelevant', async () => {
    const mockFetch = createMockFetch(() => ({
      status: 200,
      body: {
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    isRelevant: false,
                    headline: '',
                    summary: '',
                    bestUrl: '',
                    sourceDomain: '',
                  }),
                },
              ],
            },
          },
        ],
      },
    }));

    const analyzer = new DramaAnalyzer(
      { apiKey: 'gemini-key', model: 'gemini-3.5-flash-lite' },
      silentLogger,
      mockFetch,
    );

    const result = await analyzer.analyze('Clean Artist', 'israel', sampleResults);
    assert.equal(result.isRelevant, false);
  });

  it('uses local HTML-clean & name-match fallback when GEMINI_API_KEY is missing', async () => {
    const analyzer = new DramaAnalyzer({ model: 'gemini-3.5-flash-lite' }, silentLogger);

    const matching = await analyzer.analyze('Test Artist', 'normal', [
      {
        title: '<strong>Test Artist</strong> scandal',
        url: 'https://example.com/1',
        snippet: 'Details about <b>Test Artist</b>.',
        displayLink: 'example.com',
        provider: 'Brave Search',
      },
    ]);
    assert.equal(matching.isRelevant, true);
    assert.equal(matching.headline, '**Test Artist** scandal');

    const unrelated = await analyzer.analyze('Completely Different', 'normal', sampleResults);
    assert.equal(unrelated.isRelevant, false);
  });
});

describe('UserRegistry', () => {
  it('persists join, mode, mute, leave, and per-user cooldown across reloads', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wthial-users-'));
    const usersPath = path.join(dir, 'users.json');

    try {
      const registry = new UserRegistry(usersPath, silentLogger);
      await registry.load();

      const { user, alreadyActive } = await registry.join('u-1');
      assert.equal(alreadyActive, false);
      assert.equal(user.mode, 'normal');
      assert.equal(user.muted, false);

      const secondJoin = await registry.join('u-1');
      assert.equal(secondJoin.alreadyActive, true);

      await registry.setMode('u-1', 'israel');
      await registry.setMuted('u-1', true);

      const t0 = 1_700_000_000_000;
      registry.recordArtistProcessed('u-1', 'artist-x', t0);
      await registry.save(t0);

      // Reload from disk
      const reloaded = new UserRegistry(usersPath, silentLogger);
      await reloaded.load();
      const loadedUser = reloaded.getUser('u-1');
      assert.ok(loadedUser);
      assert.equal(loadedUser.mode, 'israel');
      assert.equal(loadedUser.muted, true);
      assert.equal(reloaded.isArtistInCooldown('u-1', 'artist-x', 60 * 60_000, t0 + 10_000), true);
      assert.equal(
        reloaded.isArtistInCooldown('u-1', 'artist-x', 60 * 60_000, t0 + 61 * 60_000),
        false,
      );

      const removed = await reloaded.leave('u-1');
      assert.equal(removed, true);
      assert.equal(reloaded.getUser('u-1'), undefined);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('StateStore & FunaOrchestrator', () => {
  async function createTempEnv(): Promise<{
    store: StateStore;
    registry: UserRegistry;
    cleanup: () => Promise<void>;
  }> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wthial-test-'));
    const store = new StateStore(path.join(dir, 'state.json'), silentLogger);
    const registry = new UserRegistry(path.join(dir, 'users.json'), silentLogger);
    await store.load();
    await registry.load();
    return {
      store,
      registry,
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
      const artistLabel = matchedEntry ? matchedEntry[0] : 'Unknown';
      return {
        status: 200,
        body: {
          items: urls.map((u, idx) => ({
            title: `${artistLabel} Controversy #${idx + 1}`,
            link: u,
            snippet: `${artistLabel} controversy details here`,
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

  it('tracks multi-user presence independently and respects user mode & 1h cooldown', async () => {
    const { store, registry, cleanup } = await createTempEnv();
    try {
      const engine = createEngineWithResults({
        'Artist A': ['https://news.example.com/a-1', 'https://news.example.com/a-2'],
        'Artist B': ['https://news.example.com/b-1'],
      });
      const analyzer = new DramaAnalyzer({ model: 'gemini-3.5-flash-lite' }, silentLogger);
      const orchestrator = new FunaOrchestrator(engine, store, analyzer, registry, silentLogger);

      await registry.join('user-1');
      await registry.setMode('user-1', 'israel');
      await registry.join('user-2');

      const t0 = 1_700_000_000_000;
      const track1: SpotifyTrack = {
        id: 'track-1',
        name: 'Song One',
        albumName: 'Album 1',
        isPlaying: true,
        artists: [{ id: 'artist-a', name: 'Artist A' }],
      };

      const ev1 = await orchestrator.handleUserTrack('user-1', track1, t0);
      assert.ok(ev1);
      assert.equal(ev1.targetUserId, 'user-1');
      assert.equal(ev1.mode, 'israel');
      assert.equal(ev1.artist.id, 'artist-a');

      // Same track for user-2 works independently in 'normal' mode
      const evUser2 = await orchestrator.handleUserTrack('user-2', track1, t0 + 1000);
      assert.ok(evUser2);
      assert.equal(evUser2.targetUserId, 'user-2');
      assert.equal(evUser2.mode, 'normal');

      // Same track again for user-1 -> ignored
      const evSame = await orchestrator.handleUserTrack('user-1', track1, t0 + 15_000);
      assert.equal(evSame, null);

      // New track for user-1 with Artist A (in cooldown) & Artist B (eligible) -> picks Artist B
      const track2: SpotifyTrack = {
        id: 'track-2',
        name: 'Song Two',
        albumName: 'Album 2',
        isPlaying: true,
        artists: [
          { id: 'artist-a', name: 'Artist A' },
          { id: 'artist-b', name: 'Artist B' },
        ],
      };
      const ev2 = await orchestrator.handleUserTrack('user-1', track2, t0 + 30_000);
      assert.ok(ev2);
      assert.equal(ev2.artist.id, 'artist-b');
    } finally {
      await cleanup();
    }
  });

  it('emits clean event in Now Playing when artist is irrelevant and still records 60m cooldown', async () => {
    const { store, registry, cleanup } = await createTempEnv();
    try {
      const engine = createEngineWithResults({});
      const analyzer = new DramaAnalyzer({ model: 'gemini-3.5-flash-lite' }, silentLogger);
      const orchestrator = new FunaOrchestrator(engine, store, analyzer, registry, silentLogger);

      await registry.join('user-clean');
      await registry.setMode('user-clean', 'israel');

      const emitted: Array<{ isRelevant: boolean; mode: string; targetUserId?: string }> = [];
      orchestrator.on('funa', (ev) => emitted.push(ev));

      const t0 = 1_700_000_000_000;
      const track1: SpotifyTrack = {
        id: 'clean-track-1',
        name: 'Clean Song',
        albumName: 'Clean Album',
        isPlaying: true,
        artists: [{ id: 'clean-artist', name: 'Clean Artist' }],
      };

      const ev1 = await orchestrator.handleUserTrack('user-clean', track1, t0);
      assert.ok(ev1);
      assert.equal(ev1.isRelevant, false);
      assert.equal(ev1.mode, 'israel');
      assert.equal(ev1.targetUserId, 'user-clean');
      assert.equal(emitted.length, 1);

      // Next track by same artist within 60m is still blocked by cooldown
      const track2: SpotifyTrack = {
        id: 'clean-track-2',
        name: 'Clean Song 2',
        albumName: 'Clean Album',
        isPlaying: true,
        artists: [{ id: 'clean-artist', name: 'Clean Artist' }],
      };
      const ev2 = await orchestrator.handleUserTrack('user-clean', track2, t0 + 10 * 60_000);
      assert.equal(ev2, null);
    } finally {
      await cleanup();
    }
  });

  it('enforces 10s per-user cooldown on manual /funa and returns clean outcome when irrelevant', async () => {
    const { store, registry, cleanup } = await createTempEnv();
    try {
      const engine = createEngineWithResults({
        'Artist A': ['https://news.example.com/a-1'],
      });
      const analyzer = new DramaAnalyzer({ model: 'gemini-3.5-flash-lite' }, silentLogger);
      const orchestrator = new FunaOrchestrator(engine, store, analyzer, registry, silentLogger);

      const t0 = 1_700_000_000_000;
      const outcome1 = await orchestrator.handleManualFuna(
        'Artist A',
        'user-1',
        'user#1',
        undefined,
        t0,
      );
      assert.equal(outcome1.relevant, true);

      await assert.rejects(
        () => orchestrator.handleManualFuna('Artist A', 'user-1', 'user#1', undefined, t0 + 3000),
        (err: unknown) => err instanceof ManualCooldownError && err.remainingSeconds === 7,
      );

      // Clean artist returns relevant: false
      const outcomeClean = await orchestrator.handleManualFuna(
        'Unknown Clean Artist',
        'user-1',
        'user#1',
        'israel',
        t0 + 11_000,
      );
      assert.equal(outcomeClean.relevant, false);
      if (!outcomeClean.relevant) {
        assert.equal(outcomeClean.mode, 'israel');
      }
    } finally {
      await cleanup();
    }
  });
});
