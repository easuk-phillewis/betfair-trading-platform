import { z } from "zod";

// Environment validation (CLAUDE.md rule 5, Tech_Stack.md section 10).
// The web app and the worker have separate schemas so each only requires what it uses.
// Error messages name the variable and the problem. They never include the value.

export type EnvSource = Readonly<Record<string, string | undefined>>;

/** `KEY=` in a .env file gives an empty string. Treat that the same as not set. */
const emptyToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const required = <T extends z.ZodType>(schema: T) => z.preprocess(emptyToUndefined, schema);
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess(emptyToUndefined, schema.optional());

const text = z.string().min(1);
const postgresUrl = z.url({ protocol: /^postgres(ql)?$/, error: "must be a postgresql:// URL" });
const httpUrl = z.url({ protocol: /^https?$/, error: "must be an http(s):// URL" });
const port = z.coerce.number().int().min(1).max(65535);

const claudeVars = {
  ANTHROPIC_API_KEY: required(text),
  CLAUDE_MODEL_MATCHING: required(text),
  CLAUDE_MODEL_ANALYSIS: required(text),
};

export const webEnvSchema = z.object({
  /** Connection string for the app_web role (never the owner role in DATABASE_URL). */
  DATABASE_URL_WEB: required(postgresUrl),
  NEXTAUTH_URL: required(httpUrl),
  NEXTAUTH_SECRET: required(z.string().min(32, "must be at least 32 characters")),
  AZURE_AD_CLIENT_ID: required(z.guid()),
  AZURE_AD_CLIENT_SECRET: required(text),
  AZURE_AD_TENANT_ID: required(z.guid()),
  ALLOWED_EMAIL: required(z.email()),
  ...claudeVars,
});

/**
 * Email alerts (Step 4.5). Not required for the worker to start, so collection is never blocked
 * by alert settings (decided by Phil, 2 December 2026). Validated with loadSmtpEnv() when used.
 */
export const smtpEnvSchema = z.object({
  SMTP_HOST: required(text),
  SMTP_PORT: required(port),
  SMTP_USER: required(text),
  SMTP_PASSWORD: required(text),
  ALERT_EMAIL_TO: required(z.email()),
});

/** Claude API for the worker's AI jobs (Phase 5). Validated with loadClaudeEnv() when used. */
export const claudeEnvSchema = z.object(claudeVars);

/** What the worker needs to start: the database and Betfair. */
export const workerEnvSchema = z
  .object({
    /** Connection string for the app_worker role (never the owner role in DATABASE_URL). */
    DATABASE_URL_WORKER: required(postgresUrl),
    BETFAIR_APP_KEY: required(text),
    BETFAIR_USERNAME: required(text),
    BETFAIR_PASSWORD: required(text),
    /** Certificate login only. Set both or neither. */
    BETFAIR_CERT_PEM: optional(text),
    BETFAIR_KEY_PEM: optional(text),
    /** Optional proxy for Oddschecker scraping (DC-06). */
    SCRAPER_PROXY_URL: optional(z.url()),
  })
  .superRefine((env, ctx) => {
    if (Boolean(env.BETFAIR_CERT_PEM) !== Boolean(env.BETFAIR_KEY_PEM)) {
      ctx.addIssue({
        code: "custom",
        path: [env.BETFAIR_CERT_PEM ? "BETFAIR_KEY_PEM" : "BETFAIR_CERT_PEM"],
        message: "BETFAIR_CERT_PEM and BETFAIR_KEY_PEM must be set together",
      });
    }
  });

export type WebEnv = z.output<typeof webEnvSchema>;
export type WorkerEnv = z.output<typeof workerEnvSchema>;
export type SmtpEnv = z.output<typeof smtpEnvSchema>;
export type ClaudeEnv = z.output<typeof claudeEnvSchema>;

export type EnvResult<T> = { ok: true; env: T } | { ok: false; problems: string[] };

export class EnvError extends Error {
  override name = "EnvError";
}

function describeIssue(issue: z.core.$ZodIssue, source: EnvSource): string {
  const name = issue.path.map(String).join(".") || "(environment)";
  if (issue.code === "custom") return `${name}: ${issue.message}`;
  const raw = source[name];
  if (raw === undefined || raw.trim() === "") return `${name}: missing`;
  return `${name}: invalid (${issue.message})`;
}

/** Validates without throwing. Problems are sorted and never contain values. */
export function validateEnv<S extends z.ZodType>(
  schema: S,
  source: EnvSource,
): EnvResult<z.output<S>> {
  const result = schema.safeParse(source);
  if (result.success) return { ok: true, env: result.data };
  const problems = result.error.issues.map((issue) => describeIssue(issue, source));
  return { ok: false, problems: [...new Set(problems)].sort() };
}

function loadEnv<S extends z.ZodType>(schema: S, label: string, source: EnvSource): z.output<S> {
  const result = validateEnv(schema, source);
  if (result.ok) return result.env;
  const lines = result.problems.map((problem) => `  - ${problem}`).join("\n");
  throw new EnvError(
    `Invalid ${label} environment configuration:\n${lines}\nSee .env.example for the full list.`,
  );
}

export const loadWebEnv = (source: EnvSource = process.env): WebEnv =>
  loadEnv(webEnvSchema, "web", source);

export const loadWorkerEnv = (source: EnvSource = process.env): WorkerEnv =>
  loadEnv(workerEnvSchema, "worker", source);

/** Call when email alerts are about to be used. Throws EnvError naming what is missing. */
export const loadSmtpEnv = (source: EnvSource = process.env): SmtpEnv =>
  loadEnv(smtpEnvSchema, "SMTP (email alerts)", source);

/** Call when a Claude API job is about to run. Throws EnvError naming what is missing. */
export const loadClaudeEnv = (source: EnvSource = process.env): ClaudeEnv =>
  loadEnv(claudeEnvSchema, "Claude API", source);

/** Optional feature groups that are not configured yet, for a start-up warning. */
export function unconfiguredFeatures(source: EnvSource = process.env): string[] {
  const missing: string[] = [];
  if (!validateEnv(smtpEnvSchema, source).ok) missing.push("email alerts (SMTP_*, ALERT_EMAIL_TO)");
  if (!validateEnv(claudeEnvSchema, source).ok)
    missing.push("Claude API (ANTHROPIC_API_KEY, CLAUDE_MODEL_*)");
  return missing;
}

type ExitDeps = { exit: (code: number) => never; writeError: (message: string) => void };

/** For process start-up: on invalid config, print the problems and exit with code 1. */
export function exitOnInvalidEnv<T>(
  load: () => T,
  deps: ExitDeps = { exit: process.exit, writeError: console.error },
): T {
  try {
    return load();
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    deps.writeError(error.message);
    return deps.exit(1);
  }
}
