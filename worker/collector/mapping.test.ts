import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BetfairApiError, BetfairLoginError, BetfairResponseError } from "../betfair/client";
import { marketBookSchema } from "../betfair/schemas";
import { FIXTURES_DIR } from "../betfair/smoke";
import { errorType, selectionStatus, startingPrices, toExchangeRows } from "./mapping";

const books = z
  .array(marketBookSchema)
  .parse(JSON.parse(readFileSync(path.join(FIXTURES_DIR, "gb-win-book.json"), "utf8")));

describe("toExchangeRows", () => {
  it("keeps the best 3 back and lay prices with sizes, last traded and matched", () => {
    const [book] = books;
    if (!book) throw new Error("fixture missing");
    const [first] = toExchangeRows(book);
    expect(first).toEqual({
      betfairSelectionId: 100610193,
      selectionStatus: "ACTIVE",
      back: [
        { price: 1.16, size: 194.97 },
        { price: 1.15, size: 553.6 },
        { price: 1.14, size: 108.73 },
      ],
      lay: [
        { price: 1.17, size: 345.43 },
        { price: 1.18, size: 266.63 },
        { price: 1.19, size: 61.7 },
      ],
      lastTradedPrice: 1.16,
      selectionMatched: 6800.69,
    });
  });

  it("leaves missing levels empty rather than zero", () => {
    const book = marketBookSchema.parse({
      marketId: "1.1",
      isMarketDataDelayed: false,
      status: "OPEN",
      runners: [
        {
          selectionId: 1,
          handicap: 0,
          status: "ACTIVE",
          ex: { availableToBack: [{ price: 3, size: 2 }] },
        },
      ],
    });
    const [row] = toExchangeRows(book);
    expect(row?.back[1]).toEqual({ price: null, size: null });
    expect(row?.lay[0]).toEqual({ price: null, size: null });
    expect(row?.lastTradedPrice).toBeNull();
  });
});

describe("startingPrices", () => {
  it("returns only reconciled BSPs (NaN and missing are skipped)", () => {
    const book = marketBookSchema.parse({
      marketId: "1.1",
      isMarketDataDelayed: false,
      status: "CLOSED",
      runners: [
        { selectionId: 1, handicap: 0, status: "WINNER", sp: { actualSP: 4.2 } },
        { selectionId: 2, handicap: 0, status: "LOSER", sp: { actualSP: "NaN" } },
        { selectionId: 3, handicap: 0, status: "LOSER" },
      ],
    });
    expect(startingPrices(book)).toEqual([{ betfairSelectionId: 1, bsp: 4.2 }]);
  });
});

describe("selectionStatus", () => {
  it("maps Betfair runner statuses", () => {
    expect(selectionStatus("REMOVED_VACANT")).toBe("REMOVED");
    expect(selectionStatus("PLACED")).toBe("LOSER");
    expect(selectionStatus("HIDDEN")).toBe("ACTIVE");
  });
});

describe("errorType", () => {
  it("records a reason for every failure", () => {
    expect(errorType(new BetfairLoginError("INVALID_USERNAME_OR_PASSWORD", true))).toBe("AUTH");
    expect(errorType(new BetfairApiError("listMarketBook", "TOO_MANY_REQUESTS", 200))).toBe(
      "RATE_LIMIT",
    );
    expect(errorType(new BetfairApiError("listMarketBook", "NETWORK_ERROR", null))).toBe("TIMEOUT");
    expect(errorType(new BetfairResponseError("listMarketBook", []))).toBe("LAYOUT_CHANGED");
    expect(errorType(new Error("x"))).toBe("OTHER");
  });
});
