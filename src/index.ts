import { loadConfig } from './config/env';
import { FunaOrchestrator } from './core/FunaOrchestrator';
import { SearchEngine } from './core/SearchEngine';
import { StateStore } from './core/StateStore';
import { DiscordBot } from './integrations/DiscordBot';
import { SpotifyPoller } from './integrations/SpotifyPoller';
import type { FunaEvent, SpotifyTrack } from './types';
import { Logger } from './utils/logger';

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const logger = new Logger('wtHIAL', config.logLevel);

  logger.info('Initializing wtHIAL (What The Hell Am I Listening)...');

  const stateStore = new StateStore(
    config.storage.stateFilePath,
    new Logger('StateStore', config.logLevel),
  );
  await stateStore.load();

  const searchEngine = new SearchEngine(
    config.search,
    new Logger('SearchEngine', config.logLevel),
  );

  const orchestrator = new FunaOrchestrator(
    searchEngine,
    stateStore,
    new Logger('FunaOrchestrator', config.logLevel),
  );

  const discordBot = new DiscordBot(
    config.discord,
    orchestrator,
    new Logger('DiscordBot', config.logLevel),
  );

  const spotifyPoller = new SpotifyPoller(
    config.spotify,
    new Logger('SpotifyPoller', config.logLevel),
  );

  orchestrator.on('funa', (event: FunaEvent) => {
    void discordBot.publishFuna(event);
  });

  spotifyPoller.on('track', (track: SpotifyTrack) => {
    void orchestrator.handleTrack(track).catch((error) => {
      logger.error('Error processing Spotify track in orchestrator:', error);
    });
  });

  await discordBot.start();
  spotifyPoller.start();

  const shutdown = async (signal: string): Promise<void> => {
    logger.info(`Received ${signal}. Shutting down gracefully...`);
    spotifyPoller.stop();
    await stateStore.save().catch((err) => logger.error('Error saving state on exit:', err));
    await discordBot.stop().catch((err) => logger.error('Error stopping Discord bot:', err));
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void bootstrap().catch((error) => {
  console.error('[wtHIAL] Fatal startup error:', error);
  process.exit(1);
});
