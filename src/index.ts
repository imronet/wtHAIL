import { loadConfig } from './config/env';
import { DramaAnalyzer } from './core/DramaAnalyzer';
import { FunaOrchestrator } from './core/FunaOrchestrator';
import { SearchEngine } from './core/SearchEngine';
import { StateStore } from './core/StateStore';
import { DiscordBot } from './integrations/DiscordBot';
import { PresenceWatcher } from './integrations/PresenceWatcher';
import type { FunaEvent } from './types';
import { UserRegistry } from './users/UserRegistry';
import { Logger } from './utils/logger';

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const logger = new Logger('wtHAIL', config.logLevel);

  logger.info('Initializing wtHAIL (What The Hell Am I Listening To?)...');

  const stateStore = new StateStore(
    config.storage.stateFilePath,
    new Logger('StateStore', config.logLevel),
  );
  await stateStore.load();

  const userRegistry = new UserRegistry(
    config.storage.usersFilePath,
    new Logger('UserRegistry', config.logLevel),
  );
  await userRegistry.load();

  const searchEngine = new SearchEngine(
    config.search,
    new Logger('SearchEngine', config.logLevel),
  );

  const dramaAnalyzer = new DramaAnalyzer(
    config.gemini,
    new Logger('DramaAnalyzer', config.logLevel),
  );

  const orchestrator = new FunaOrchestrator(
    searchEngine,
    stateStore,
    dramaAnalyzer,
    userRegistry,
    new Logger('FunaOrchestrator', config.logLevel),
  );

  const discordBot = new DiscordBot(
    config.discord,
    orchestrator,
    userRegistry,
    new Logger('DiscordBot', config.logLevel),
  );

  const presenceWatcher = new PresenceWatcher(
    discordBot.getClient(),
    userRegistry,
    orchestrator,
    new Logger('PresenceWatcher', config.logLevel),
  );

  orchestrator.on('funa', (event: FunaEvent) => {
    void discordBot.publishFuna(event);
  });

  await discordBot.start();
  presenceWatcher.start();

  const shutdown = async (signal: string): Promise<void> => {
    logger.info(`Received ${signal}. Shutting down gracefully...`);
    presenceWatcher.stop();
    await stateStore.save().catch((err) => logger.error('Error saving state on exit:', err));
    await userRegistry.save().catch((err) => logger.error('Error saving users on exit:', err));
    await discordBot.stop().catch((err) => logger.error('Error stopping Discord bot:', err));
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void bootstrap().catch((error) => {
  console.error('[wtHAIL] Fatal startup error:', error);
  process.exit(1);
});
