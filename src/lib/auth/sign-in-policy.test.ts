import { describe, expect, it } from "vitest";
import { decideSignIn } from "./sign-in-policy";

const TENANT = "66666666-7777-8888-9999-000000000000";
const policy = { tenantId: TENANT, allowedEmail: "Owner@Example.com" };

const claims = (overrides: Record<string, unknown> = {}) => ({
  oid: "11111111-aaaa-bbbb-cccc-222222222222",
  tid: TENANT,
  email: "owner@example.com",
  name: "Owner",
  ...overrides,
});

const decide = (c: unknown, providerId: string | undefined = "azure-ad") =>
  decideSignIn({ providerId, claims: c }, policy);

describe("decideSignIn", () => {
  it("allows the allowed email in the allowed tenant", () => {
    expect(decide(claims())).toEqual({
      allowed: true,
      identity: {
        entraObjectId: "11111111-aaaa-bbbb-cccc-222222222222",
        tenantId: TENANT,
        email: "owner@example.com",
        displayName: "Owner",
      },
    });
  });

  it("compares email and tenant without regard to case or surrounding spaces", () => {
    const result = decide(claims({ email: "  OWNER@example.COM ", tid: TENANT.toUpperCase() }));
    expect(result.allowed).toBe(true);
  });

  it("falls back to preferred_username when there is no email claim", () => {
    const result = decide(claims({ email: undefined, preferred_username: "owner@example.com" }));
    expect(result.allowed).toBe(true);
  });

  it("refuses a different account in the right tenant", () => {
    expect(decide(claims({ email: "someone.else@example.com" }))).toEqual({
      allowed: false,
      reason: "WRONG_EMAIL",
    });
  });

  it("refuses the allowed email from a different tenant", () => {
    expect(decide(claims({ tid: "99999999-0000-0000-0000-000000000000" }))).toEqual({
      allowed: false,
      reason: "WRONG_TENANT",
    });
  });

  it("refuses any other provider", () => {
    expect(decide(claims(), "github")).toEqual({ allowed: false, reason: "WRONG_PROVIDER" });
    expect(decideSignIn({ providerId: undefined, claims: claims() }, policy)).toEqual({
      allowed: false,
      reason: "WRONG_PROVIDER",
    });
  });

  it.each([
    ["no profile", undefined],
    ["no oid", claims({ oid: undefined })],
    ["no tid", claims({ tid: "" })],
    ["no email or username", claims({ email: undefined })],
    ["a username that is not an email", claims({ email: undefined, preferred_username: "owner" })],
  ])("refuses when there is %s", (_label, c) => {
    expect(decide(c)).toEqual({ allowed: false, reason: "MISSING_CLAIMS" });
  });
});
