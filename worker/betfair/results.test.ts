import { describe, expect, it } from "vitest";
import { marketOutcome } from "./results";
import { marketBookSchema, RUNNER_STATUSES } from "./schemas";

// Synthetic settled-market books (hand-written, not recorded from Betfair).
const book = (status: string, runners: [number, (typeof RUNNER_STATUSES)[number]][]) =>
  marketBookSchema.parse({
    marketId: "1.234",
    isMarketDataDelayed: false,
    status,
    runners: runners.map(([selectionId, s]) => ({ selectionId, handicap: 0, status: s })),
  });

describe("marketOutcome", () => {
  it("is pending while the market is open or suspended", () => {
    expect(marketOutcome(book("OPEN", [[1, "ACTIVE"]]))).toEqual({
      state: "PENDING",
      marketStatus: "OPEN",
    });
    expect(marketOutcome(book("SUSPENDED", [[1, "ACTIVE"]]))).toMatchObject({ state: "PENDING" });
  });

  it("is pending when the market is closed but runners are not yet settled", () => {
    expect(
      marketOutcome(
        book("CLOSED", [
          [1, "ACTIVE"],
          [2, "ACTIVE"],
        ]),
      ),
    ).toMatchObject({ state: "PENDING" });
  });

  it("lists winners, placed, losers and non-runners once settled", () => {
    const outcome = marketOutcome(
      book("CLOSED", [
        [1, "WINNER"],
        [2, "PLACED"],
        [3, "LOSER"],
        [4, "REMOVED"],
        [5, "REMOVED_VACANT"],
      ]),
    );
    expect(outcome).toEqual({
      state: "SETTLED",
      winners: [1],
      placed: [2],
      losers: [3],
      removed: [4, 5],
    });
  });

  it("handles a dead heat (two winners)", () => {
    expect(
      marketOutcome(
        book("CLOSED", [
          [1, "WINNER"],
          [2, "WINNER"],
          [3, "LOSER"],
        ]),
      ),
    ).toMatchObject({
      winners: [1, 2],
    });
  });

  it("is void when a closed market has no winner", () => {
    expect(
      marketOutcome(
        book("CLOSED", [
          [1, "REMOVED"],
          [2, "LOSER"],
        ]),
      ),
    ).toEqual({ state: "VOID", removed: [1] });
  });
});

describe("market book schema", () => {
  it("turns Betfair's NaN and Infinity SP prices into null", () => {
    const parsed = marketBookSchema.parse({
      marketId: "1.1",
      isMarketDataDelayed: false,
      status: "OPEN",
      runners: [
        {
          selectionId: 1,
          handicap: 0,
          status: "ACTIVE",
          sp: { nearPrice: "NaN", farPrice: "Infinity", actualSP: 4.2 },
        },
      ],
    });
    expect(parsed.runners[0]?.sp).toEqual({ nearPrice: null, farPrice: null, actualSP: 4.2 });
  });
});
