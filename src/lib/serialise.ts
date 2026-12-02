// BigInt ids (market_snapshots.id, signals.id) go out as strings (CLAUDE.md rule 17).
// JSON.stringify throws on BigInt, and JavaScript numbers lose precision above 2^53.

export type SerialisedBigInt<T> = T extends bigint
  ? string
  : T extends { toJSON(): unknown }
    ? T
    : T extends readonly (infer U)[]
      ? SerialisedBigInt<U>[]
      : T extends object
        ? { [K in keyof T]: SerialisedBigInt<T[K]> }
        : T;

/** A plain object without its own toJSON (Date, Prisma Decimal and the like serialise themselves). */
function isPlainObject(value: object): value is Record<string, unknown> {
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  return typeof (value as { toJSON?: unknown }).toJSON !== "function";
}

/**
 * Returns a copy with every BigInt turned into a decimal string. Recurses into arrays and
 * plain objects only. Anything with a toJSON() (Date, Prisma Decimal) is left as it is.
 */
export function serialiseBigInt<T>(value: T): SerialisedBigInt<T> {
  return convert(value) as SerialisedBigInt<T>;
}

function convert(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(convert);
  if (value !== null && typeof value === "object" && isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, convert(item)]));
  }
  return value;
}
