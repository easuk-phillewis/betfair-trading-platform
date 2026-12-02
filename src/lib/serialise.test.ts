import { describe, expect, it } from "vitest";
import { serialiseBigInt } from "./serialise";

describe("serialiseBigInt", () => {
  it("turns BigInt into a string without losing precision", () => {
    expect(serialiseBigInt(9007199254740993n)).toBe("9007199254740993");
  });

  it("recurses into plain objects and arrays", () => {
    const value = { id: 1n, nested: { ids: [2n, 3n] }, name: "x", count: 4, empty: null };
    expect(serialiseBigInt(value)).toEqual({
      id: "1",
      nested: { ids: ["2", "3"] },
      name: "x",
      count: 4,
      empty: null,
    });
  });

  it("leaves Date and other objects with toJSON alone", () => {
    const at = new Date("2026-12-02T12:00:00Z");
    const decimalLike = { toJSON: () => "2.50" };
    const result = serialiseBigInt({ at, price: decimalLike });
    expect(result.at).toBe(at);
    expect(result.price).toBe(decimalLike);
    expect(JSON.stringify(result)).toBe('{"at":"2026-12-02T12:00:00.000Z","price":"2.50"}');
  });

  it("produces something JSON.stringify accepts", () => {
    expect(() => JSON.stringify({ id: 1n })).toThrow(TypeError);
    expect(JSON.stringify(serialiseBigInt({ id: 1n }))).toBe('{"id":"1"}');
  });
});
