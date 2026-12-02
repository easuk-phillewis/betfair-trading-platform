import { differenceInSeconds, isValid, parseISO } from "date-fns";

// Store UTC, display UK time (CLAUDE.md rule 8, PRD DS-03).
// Display uses Intl with Europe/London, so the March and October clock changes are handled by ICU.

export const UK_TIME_ZONE = "Europe/London";

const ukFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: UK_TIME_ZONE,
  year: "numeric",
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZoneName: "short",
});

function ukParts(date: Date): Partial<Record<Intl.DateTimeFormatPartTypes, string>> {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const part of ukFormatter.formatToParts(date)) parts[part.type] = part.value;
  return parts;
}

/** UK wall-clock time, for example "29 Mar 2026 02:00". */
export function formatUkDateTime(date: Date): string {
  const p = ukParts(date);
  return `${p.day} ${p.month} ${p.year} ${p.hour}:${p.minute}`;
}

/** UK wall-clock time of day, for example "14:05". */
export function formatUkTime(date: Date): string {
  const p = ukParts(date);
  return `${p.hour}:${p.minute}`;
}

/** "GMT" or "BST" for the given instant. */
export function ukZoneAbbreviation(date: Date): string {
  return ukParts(date).timeZoneName ?? "";
}

/** UK time with the zone, for example "25 Oct 2026 01:30 BST". */
export function formatUkDateTimeWithZone(date: Date): string {
  return `${formatUkDateTime(date)} ${ukZoneAbbreviation(date)}`;
}

/** The value stored and sent over the API: ISO 8601 in UTC with a Z suffix. */
export function toUtcIso(date: Date): string {
  return date.toISOString();
}

const HAS_ZONE = /(Z|[+-]\d{2}:?\d{2})$/i;

/** Parses an ISO 8601 timestamp. Rejects values without a zone, since they are ambiguous. */
export function parseUtcTimestamp(value: string): Date {
  const date = parseISO(value);
  if (!HAS_ZONE.test(value.trim()) || !isValid(date)) {
    throw new RangeError("Expected an ISO 8601 timestamp with a zone (Z or an offset)");
  }
  return date;
}

/** Whole seconds from `at` until the scheduled start. Negative after the start. */
export function secondsToStart(scheduledStart: Date, at: Date): number {
  return differenceInSeconds(scheduledStart, at);
}
