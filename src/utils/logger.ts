import type { LogLevel } from '../config/env';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export class Logger {
  private readonly minPriority: number;

  constructor(
    private readonly context: string,
    level: LogLevel = 'info',
  ) {
    this.minPriority = LEVEL_PRIORITY[level];
  }

  private format(level: string, message: string): string {
    const ts = new Date().toISOString();
    return `[${ts}] [${level.toUpperCase()}] [${this.context}] ${message}`;
  }

  public debug(message: string, meta?: unknown): void {
    if (this.minPriority <= LEVEL_PRIORITY.debug) {
      console.debug(this.format('debug', message), ...(meta !== undefined ? [meta] : []));
    }
  }

  public info(message: string, meta?: unknown): void {
    if (this.minPriority <= LEVEL_PRIORITY.info) {
      console.info(this.format('info', message), ...(meta !== undefined ? [meta] : []));
    }
  }

  public warn(message: string, meta?: unknown): void {
    if (this.minPriority <= LEVEL_PRIORITY.warn) {
      console.warn(this.format('warn', message), ...(meta !== undefined ? [meta] : []));
    }
  }

  public error(message: string, meta?: unknown): void {
    if (this.minPriority <= LEVEL_PRIORITY.error) {
      console.error(this.format('error', message), ...(meta !== undefined ? [meta] : []));
    }
  }
}
