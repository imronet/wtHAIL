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
  spotify: {
    clientId: string;
    clientSecret: string;
    refreshToken: string;
    pollIntervalMs: number;
  };
  search: {
    braveSearchApiKey?: string;
    googleApiKey?: string;
    googleCseId?: string;
  };
  storage: {
    stateFilePath: string;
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

function parsePositiveInt(value: string | undefined, fallback: number, name: string): number {
  if (!value || value.trim() === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Environment variable ${name} must be a positive integer, received "${value}"`);
  }
  return parsed;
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
  const statePath = process.env.STATE_FILE_PATH?.trim() || './data/state.json';

  if (!braveKey && !hasGoogle) {
    throw new Error(
      'Missing search provider configuration: provide BRAVE_SEARCH_API_KEY and/or both GOOGLE_API_KEY and GOOGLE_CSE_ID.',
    );
  }

  return {
    discord: {
      token: requireEnv('DISCORD_TOKEN'),
      clientId: requireEnv('DISCORD_CLIENT_ID'),
      channelId: requireEnv('DISCORD_CHANNEL_ID'),
      ...(guildId ? { guildId } : {}),
    },
    spotify: {
      clientId: requireEnv('SPOTIFY_CLIENT_ID'),
      clientSecret: requireEnv('SPOTIFY_CLIENT_SECRET'),
      refreshToken: requireEnv('SPOTIFY_REFRESH_TOKEN'),
      pollIntervalMs: parsePositiveInt(process.env.POLL_INTERVAL_MS, 15000, 'POLL_INTERVAL_MS'),
    },
    search: {
      ...(braveKey ? { braveSearchApiKey: braveKey } : {}),
      ...(hasGoogle ? { googleApiKey, googleCseId } : {}),
    },
    storage: {
      stateFilePath: path.resolve(process.cwd(), statePath),
    },
    logLevel: parseLogLevel(process.env.LOG_LEVEL),
  };
}
