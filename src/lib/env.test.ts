import { describe, expect, it, vi } from "vitest";
import {
  EnvError,
  exitOnInvalidEnv,
  loadClaudeEnv,
  loadSmtpEnv,
  loadWebEnv,
  loadWorkerEnv,
  unconfiguredFeatures,
  validateEnv,
  webEnvSchema,
  workerEnvSchema,
} from "./env";

// Obviously fake test values. None of these are real credentials.
const validWeb = {
  DATABASE_URL_WEB: "postgresql://app_web:test-password@localhost:5432/betfair",
  NEXTAUTH_URL: "http://localhost:3000",
  NEXTAUTH_SECRET: "test-secret-that-is-at-least-32-characters-long",
  AZURE_AD_CLIENT_ID: "11111111-2222-3333-4444-555555555555",
  AZURE_AD_CLIENT_SECRET: "test-client-secret",
  AZURE_AD_TENANT_ID: "66666666-7777-8888-9999-000000000000",
  ALLOWED_EMAIL: "user@example.com",
  ANTHROPIC_API_KEY: "test-anthropic-key",
  CLAUDE_MODEL_MATCHING: "claude-haiku-5-5",
  CLAUDE_MODEL_ANALYSIS: "claude-opus-5-5",
};

const validWorker = {
  DATABASE_URL_WORKER: "postgres://app_worker:test-password@localhost:5432/betfair",
  BETFAIR_APP_KEY: "test-app-key",
  BETFAIR_USERNAME: "test-user",
  BETFAIR_PASSWORD: "test-betfair-password",
};

const validSmtp = {
  SMTP_HOST: "smtp.example.com",
  SMTP_PORT: "587",
  SMTP_USER: "test-smtp-user",
  SMTP_PASSWORD: "test-smtp-password",
  ALERT_EMAIL_TO: "alerts@example.com",
};

const validClaude = {
  ANTHROPIC_API_KEY: "test-anthropic-key",
  CLAUDE_MODEL_MATCHING: "claude-haiku-5-5",
  CLAUDE_MODEL_ANALYSIS: "claude-opus-5-5",
};

const without = (source: Record<string, string>, key: string) => {
  const copy = { ...source };
  delete copy[key];
  return copy;
};

describe("web environment", () => {
  it("accepts a complete, valid set", () => {
    const env = loadWebEnv(validWeb);
    expect(env.ALLOWED_EMAIL).toBe("user@example.com");
    expect(env.DATABASE_URL_WEB).toBe(validWeb.DATABASE_URL_WEB);
  });

  it("does not require worker-only variables", () => {
    expect(validateEnv(webEnvSchema, validWeb).ok).toBe(true);
  });

  it.each(Object.keys(validWeb))("fails when %s is missing", (key) => {
    const result = validateEnv(webEnvSchema, without(validWeb, key));
    expect(result).toEqual({ ok: false, problems: [`${key}: missing`] });
  });

  it("treats an empty value as missing", () => {
    const result = validateEnv(webEnvSchema, { ...validWeb, NEXTAUTH_SECRET: "  " });
    expect(result).toEqual({ ok: false, problems: ["NEXTAUTH_SECRET: missing"] });
  });

  it("rejects malformed values", () => {
    const result = validateEnv(webEnvSchema, {
      ...validWeb,
      DATABASE_URL_WEB: "mysql://localhost/db",
      ALLOWED_EMAIL: "not-an-email",
      AZURE_AD_TENANT_ID: "not-a-guid",
      NEXTAUTH_SECRET: "too-short",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.map((p) => p.split(":")[0])).toEqual([
      "ALLOWED_EMAIL",
      "AZURE_AD_TENANT_ID",
      "DATABASE_URL_WEB",
      "NEXTAUTH_SECRET",
    ]);
    expect(result.problems.every((p) => p.includes("invalid"))).toBe(true);
  });

  it("throws an EnvError that lists every problem", () => {
    const source = without(without(validWeb, "ALLOWED_EMAIL"), "ANTHROPIC_API_KEY");
    expect(() => loadWebEnv(source)).toThrow(EnvError);
    expect(() => loadWebEnv(source)).toThrow(
      /Invalid web environment configuration:\n {2}- ALLOWED_EMAIL: missing\n {2}- ANTHROPIC_API_KEY: missing/,
    );
  });

  it("never includes secret values in the error", () => {
    const source = { ...validWeb, DATABASE_URL_WEB: "mysql://app_web:hunter2-secret@db/x" };
    const result = validateEnv(webEnvSchema, source);
    expect(JSON.stringify(result)).not.toContain("hunter2-secret");
  });
});

describe("worker environment", () => {
  it("starts with only the database and Betfair settings", () => {
    const env = loadWorkerEnv(validWorker);
    expect(env.BETFAIR_USERNAME).toBe("test-user");
    expect(env.BETFAIR_CERT_PEM).toBeUndefined();
    expect(env.SCRAPER_PROXY_URL).toBeUndefined();
  });

  it("does not require web-only variables", () => {
    expect(validateEnv(workerEnvSchema, validWorker).ok).toBe(true);
  });

  it.each(Object.keys(validWorker))("fails when %s is missing", (key) => {
    const result = validateEnv(workerEnvSchema, without(validWorker, key));
    expect(result).toEqual({ ok: false, problems: [`${key}: missing`] });
  });

  it("accepts the Betfair certificate pair when both are set", () => {
    const env = loadWorkerEnv({ ...validWorker, BETFAIR_CERT_PEM: "cert", BETFAIR_KEY_PEM: "key" });
    expect(env.BETFAIR_KEY_PEM).toBe("key");
  });

  it("rejects half a Betfair certificate pair", () => {
    const result = validateEnv(workerEnvSchema, { ...validWorker, BETFAIR_CERT_PEM: "cert" });
    expect(result).toEqual({
      ok: false,
      problems: ["BETFAIR_KEY_PEM: BETFAIR_CERT_PEM and BETFAIR_KEY_PEM must be set together"],
    });
  });

  it("treats an empty optional proxy as not set, and validates a set one", () => {
    expect(loadWorkerEnv({ ...validWorker, SCRAPER_PROXY_URL: "" }).SCRAPER_PROXY_URL).toBe(
      undefined,
    );
    expect(validateEnv(workerEnvSchema, { ...validWorker, SCRAPER_PROXY_URL: "nope" }).ok).toBe(
      false,
    );
  });
});

describe("optional worker features (validated when used)", () => {
  it("loads SMTP settings and converts SMTP_PORT to a number", () => {
    expect(loadSmtpEnv(validSmtp).SMTP_PORT).toBe(587);
  });

  it.each(Object.keys(validSmtp))("SMTP fails when %s is missing", (key) => {
    expect(() => loadSmtpEnv(without(validSmtp, key))).toThrow(`${key}: missing`);
  });

  it("rejects an out-of-range SMTP port", () => {
    expect(() => loadSmtpEnv({ ...validSmtp, SMTP_PORT: "70000" })).toThrow(EnvError);
  });

  it("loads Claude settings, and names what is missing", () => {
    expect(loadClaudeEnv(validClaude).CLAUDE_MODEL_MATCHING).toBe("claude-haiku-5-5");
    expect(() => loadClaudeEnv(without(validClaude, "ANTHROPIC_API_KEY"))).toThrow(
      /Invalid Claude API environment configuration:\n {2}- ANTHROPIC_API_KEY: missing/,
    );
  });

  it("lists the features that are not configured yet", () => {
    expect(unconfiguredFeatures(validWorker)).toEqual([
      "email alerts (SMTP_*, ALERT_EMAIL_TO)",
      "Claude API (ANTHROPIC_API_KEY, CLAUDE_MODEL_*)",
    ]);
    expect(unconfiguredFeatures({ ...validWorker, ...validSmtp, ...validClaude })).toEqual([]);
  });
});

describe("exitOnInvalidEnv", () => {
  const deps = () => ({
    exit: vi.fn((code: number): never => {
      throw new Error(`exit ${code}`);
    }),
    writeError: vi.fn(),
  });

  it("returns the env when valid", () => {
    const d = deps();
    expect(exitOnInvalidEnv(() => loadWebEnv(validWeb), d).ALLOWED_EMAIL).toBe("user@example.com");
    expect(d.exit).not.toHaveBeenCalled();
  });

  it("prints the problems and exits with code 1 when invalid", () => {
    const d = deps();
    expect(() => exitOnInvalidEnv(() => loadWebEnv({}), d)).toThrow("exit 1");
    expect(d.exit).toHaveBeenCalledWith(1);
    expect(d.writeError).toHaveBeenCalledWith(expect.stringContaining("DATABASE_URL_WEB: missing"));
  });

  it("rethrows errors that are not about the environment", () => {
    const d = deps();
    expect(() =>
      exitOnInvalidEnv(() => {
        throw new TypeError("boom");
      }, d),
    ).toThrow(TypeError);
    expect(d.exit).not.toHaveBeenCalled();
  });
});
