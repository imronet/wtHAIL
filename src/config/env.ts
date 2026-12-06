import dotenv from 'dotenv';
import path from 'node:path';

dotenv.config();

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface AppConfig {
  discord: {
    token: string;
    clientId: string;
    channelId: string;
    guildId?: string;
  };
  search: {
    braveSearchApiKey?: string;
    googleApiKey?: string;
    googleCseId?: string;
  };
  gemini: {
    apiKey?: string;
    model: string;
  };
  storage: {
    stateFilePath: string;
    usersFilePath: string;
  };
  logLevel: LogLevel;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function parseLogLevel(value: string | undefined): LogLevel {
  const normalized = (value ?? 'info').trim().toLowerCase();
  if (normalized === 'debug' || normalized === 'info' || normalized === 'warn' || normalized === 'error') {
    return normalized;
  }
  return 'info';
}

export function loadConfig(): AppConfig {
  const guildId = process.env.DISCORD_GUILD_ID?.trim();
  const braveKey = process.env.BRAVE_SEARCH_API_KEY?.trim();
  const googleApiKey = process.env.GOOGLE_API_KEY?.trim();
  const googleCseId = process.env.GOOGLE_CSE_ID?.trim();
  const hasGoogle = Boolean(googleApiKey && googleCseId);

  if (!braveKey && !hasGoogle) {
    throw new Error(
      'Missing search provider configuration: provide BRAVE_SEARCH_API_KEY and/or both GOOGLE_API_KEY and GOOGLE_CSE_ID.',
    );
  }

  const geminiApiKey = process.env.GEMINI_API_KEY?.trim();
  const geminiModel = process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';

  const statePath = process.env.STATE_FILE_PATH?.trim() || './data/state.json';
  const usersPath = process.env.USERS_FILE_PATH?.trim() || './data/users.json';

  return {
    discord: {
      token: requireEnv('DISCORD_TOKEN'),
      clientId: requireEnv('DISCORD_CLIENT_ID'),
      channelId: requireEnv('DISCORD_CHANNEL_ID'),
      ...(guildId ? { guildId } : {}),
    },
    search: {
      ...(braveKey ? { braveSearchApiKey: braveKey } : {}),
      ...(hasGoogle ? { googleApiKey, googleCseId } : {}),
    },
    gemini: {
      ...(geminiApiKey ? { apiKey: geminiApiKey } : {}),
      model: geminiModel,
    },
    storage: {
      stateFilePath: path.resolve(process.cwd(), statePath),
      usersFilePath: path.resolve(process.cwd(), usersPath),
    },
    logLevel: parseLogLevel(process.env.LOG_LEVEL),
  };
}
