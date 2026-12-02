import { describe, expect, it } from "vitest";
import { createLogger } from "./logger";

function capture() {
  const lines: string[] = [];
  return { lines, destination: { write: (chunk: string) => void lines.push(chunk) } };
}

describe("logger", () => {
  it("writes one JSON object per line with the level label and an ISO time", () => {
    const { lines, destination } = capture();
    createLogger("test", { level: "info", destination }).info({ marketId: "1.234" }, "collected");
    const entry = JSON.parse(lines[0] ?? "{}");
    expect(entry).toMatchObject({
      level: "info",
      name: "test",
      marketId: "1.234",
      msg: "collected",
    });
    expect(entry.time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it("redacts secrets at the top level, one level down and in headers", () => {
    const { lines, destination } = capture();
    createLogger("test", { level: "info", destination }).info({
      password: "p1",
      betfair: { appKey: "k1", sessionToken: "t1" },
      headers: { "x-authentication": "t2", authorization: "Bearer t3" },
    });
    const output = lines.join("");
    for (const secret of ['"p1"', '"k1"', '"t1"', '"t2"', "Bearer t3"]) {
      expect(output).not.toContain(secret);
    }
    expect(output.match(/\[REDACTED\]/g)).toHaveLength(5);
  });

  it("respects the level", () => {
    const { lines, destination } = capture();
    createLogger("test", { level: "warn", destination }).info("hidden");
    expect(lines).toHaveLength(0);
  });
});
