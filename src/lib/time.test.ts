import { describe, expect, it } from "vitest";
import {
  formatUkDateTime,
  formatUkDateTimeWithZone,
  formatUkTime,
  parseUtcTimestamp,
  secondsToStart,
  toUtcIso,
  ukZoneAbbreviation,
} from "./time";

const utc = (iso: string) => new Date(iso);

describe("UK display", () => {
  it("shows GMT in winter (UK time equals UTC)", () => {
    expect(formatUkDateTimeWithZone(utc("2026-01-15T15:00:00Z"))).toBe("15 Jan 2026 15:00 GMT");
  });

  it("shows BST in summer (UTC + 1)", () => {
    expect(formatUkDateTimeWithZone(utc("2026-07-01T14:30:00Z"))).toBe("01 Jul 2026 15:30 BST");
  });

  it("handles the March clock change (01:00 UTC on 29 March 2026)", () => {
    expect(formatUkDateTime(utc("2026-03-29T00:59:00Z"))).toBe("29 Mar 2026 00:59");
    expect(ukZoneAbbreviation(utc("2026-03-29T00:59:00Z"))).toBe("GMT");
    expect(formatUkDateTime(utc("2026-03-29T01:00:00Z"))).toBe("29 Mar 2026 02:00");
    expect(ukZoneAbbreviation(utc("2026-03-29T01:00:00Z"))).toBe("BST");
  });

  it("handles the October clock change (01:00 UTC on 25 October 2026)", () => {
    expect(formatUkDateTimeWithZone(utc("2026-10-25T00:30:00Z"))).toBe("25 Oct 2026 01:30 BST");
    expect(formatUkDateTimeWithZone(utc("2026-10-25T01:30:00Z"))).toBe("25 Oct 2026 01:30 GMT");
  });

  it("uses a 24-hour clock with midnight as 00", () => {
    expect(formatUkTime(utc("2026-12-02T00:05:00Z"))).toBe("00:05");
    expect(formatUkTime(utc("2026-07-01T23:05:00Z"))).toBe("00:05");
  });
});

describe("UTC storage", () => {
  it("serialises as ISO 8601 with a Z suffix", () => {
    expect(toUtcIso(utc("2026-07-01T15:30:00+01:00"))).toBe("2026-07-01T14:30:00.000Z");
  });

  it("parses timestamps with Z or an offset", () => {
    expect(parseUtcTimestamp("2026-07-01T14:30:00Z").toISOString()).toBe(
      "2026-07-01T14:30:00.000Z",
    );
    expect(parseUtcTimestamp("2026-07-01T15:30:00+01:00").toISOString()).toBe(
      "2026-07-01T14:30:00.000Z",
    );
  });

  it("rejects timestamps without a zone, and invalid dates", () => {
    expect(() => parseUtcTimestamp("2026-07-01T14:30:00")).toThrow(RangeError);
    expect(() => parseUtcTimestamp("not a date")).toThrow(RangeError);
    expect(() => parseUtcTimestamp("2026-13-45T00:00:00Z")).toThrow(RangeError);
  });
});

describe("secondsToStart", () => {
  const start = utc("2026-12-05T15:00:00Z");

  it("is positive before the start", () => {
    expect(secondsToStart(start, utc("2026-12-05T14:00:00Z"))).toBe(3600);
  });

  it("is zero at the start and negative after", () => {
    expect(secondsToStart(start, start)).toBe(0);
    expect(secondsToStart(start, utc("2026-12-05T15:00:30Z"))).toBe(-30);
  });
});
