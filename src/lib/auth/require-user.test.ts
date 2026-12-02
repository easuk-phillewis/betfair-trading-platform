import type { Session } from "next-auth";
import { describe, expect, it } from "vitest";
import { requireUser, UnauthorizedError } from "./require-user";

const USER_ID = "3f2b8c1e-0d4a-4c6b-9e7f-1a2b3c4d5e6f";
const sessionWith = (user: Session["user"]): Session => ({ user, expires: "2099-01-01" });

describe("requireUser", () => {
  it("returns the user id from a valid session", async () => {
    await expect(requireUser(async () => sessionWith({ id: USER_ID }))).resolves.toEqual({
      userId: USER_ID,
    });
  });

  it.each([
    ["no session", null],
    ["a session without a user", sessionWith(undefined)],
    ["a user without an id", sessionWith({ email: "owner@example.com" })],
    ["an id that is not a UUID", sessionWith({ id: "not-a-uuid" })],
  ])("throws a 401 UnauthorizedError for %s", async (_label, session) => {
    const attempt = requireUser(async () => session);
    await expect(attempt).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(attempt).rejects.toMatchObject({ status: 401 });
  });
});
