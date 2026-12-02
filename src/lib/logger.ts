import { pino, stdTimeFunctions, type DestinationStream, type Level, type Logger } from "pino";

// JSON logs only (pino-pretty is excluded, Tech_Stack.md section 5). Read in Azure Log Analytics.

/** Fields that must never reach the logs, at the top level or one object down. */
const SECRET_KEYS = [
  "password",
  "secret",
  "token",
  "accessToken",
  "sessionToken",
  "apiKey",
  "appKey",
  "authorization",
  "cookie",
  "connectionString",
];

export const REDACT_PATHS = [
  ...SECRET_KEYS.flatMap((key) => [key, `*.${key}`]),
  "headers.authorization",
  "headers.cookie",
  'headers["x-authentication"]',
  'headers["x-application"]',
  "*.headers.authorization",
  "*.headers.cookie",
  '*.headers["x-authentication"]',
  '*.headers["x-application"]',
];

type LoggerOptions = { level?: Level | "silent"; destination?: DestinationStream };

const defaultLevel = (): Level | "silent" => (process.env.NODE_ENV === "test" ? "silent" : "info");

export function createLogger(name: string, options: LoggerOptions = {}): Logger {
  const config = {
    name,
    level: options.level ?? defaultLevel(),
    timestamp: stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
    formatters: { level: (label: string) => ({ level: label }) },
  };
  return options.destination ? pino(config, options.destination) : pino(config);
}

export const logger = createLogger("betfair-trading");
