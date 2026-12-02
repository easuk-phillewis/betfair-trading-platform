import type { Account, Profile, Session, User } from "next-auth";
import type { JWT } from "next-auth/jwt";
import { describe, expect, it, vi } from "vitest";
import { buildAuthOptions, type AuthDeps } from "./options";

const TENANT = "66666666-7777-8888-9999-000000000000";
const USER_ID = "3f2b8c1e-0d4a-4c6b-9e7f-1a2b3c4d5e6f";

const env = {
  AZURE_AD_CLIENT_ID: "11111111-2222-3333-4444-555555555555",
  AZURE_AD_CLIENT_SECRET: "test-client-secret",
  AZURE_AD_TENANT_ID: TENANT,
  ALLOWED_EMAIL: "owner@example.com",
  NEXTAUTH_SECRET: "test-secret-that-is-at-least-32-characters-long",
};

function setup(upsertUser: AuthDeps["upsertUser"] = async () => USER_ID) {
  const deps = { upsertUser: vi.fn(upsertUser), onRefused: vi.fn() };
  const options = buildAuthOptions(env, deps);
  const callbacks = options.callbacks;
  if (!callbacks?.signIn || !callbacks.jwt || !callbacks.session) throw new Error("callbacks");
  return { deps, options, callbacks: callbacks as Required<typeof callbacks> };
}

const account = { provider: "azure-ad", type: "oauth", providerAccountId: "sub-1" } as Account;
const profile = (email: string, tid = TENANT) =>
  ({ oid: "entra-oid-1", tid, email, name: "Owner" }) as Profile;
const newUser = (): User => ({ id: "sub-1", email: "owner@example.com", name: "Owner" });

describe("auth options", () => {
  it("uses JWT sessions and only the Azure AD provider", () => {
    const { options } = setup();
    expect(options.session?.strategy).toBe("jwt");
    expect(options.providers.map((p) => p.id)).toEqual(["azure-ad"]);
  });
});

describe("signIn callback", () => {
  it("lets the allowed user in, upserts them, and carries the database id on the user", async () => {
    const { callbacks, deps } = setup();
    const user = newUser();
    const result = await callbacks.signIn({ user, account, profile: profile("Owner@Example.com") });

    expect(result).toBe(true);
    expect(deps.upsertUser).toHaveBeenCalledWith({
      entraObjectId: "entra-oid-1",
      tenantId: TENANT,
      email: "owner@example.com",
      displayName: "Owner",
    });
    expect(user.id).toBe(USER_ID);
  });

  it("refuses a different account without touching the database", async () => {
    const { callbacks, deps } = setup();
    const result = await callbacks.signIn({
      user: newUser(),
      account,
      profile: profile("intruder@example.com"),
    });
    expect(result).toBe(false);
    expect(deps.upsertUser).not.toHaveBeenCalled();
    expect(deps.onRefused).toHaveBeenCalledWith("WRONG_EMAIL");
  });

  it("refuses the right email from another tenant", async () => {
    const { callbacks, deps } = setup();
    const result = await callbacks.signIn({
      user: newUser(),
      account,
      profile: profile("owner@example.com", "99999999-0000-0000-0000-000000000000"),
    });
    expect(result).toBe(false);
    expect(deps.onRefused).toHaveBeenCalledWith("WRONG_TENANT");
  });

  it("refuses when the database refuses (single-user guard or disabled user)", async () => {
    const refusal = new Error("This platform is single-user: a different user already exists");
    const { callbacks, deps } = setup(async () => {
      throw refusal;
    });
    const result = await callbacks.signIn({
      user: newUser(),
      account,
      profile: profile("owner@example.com"),
    });
    expect(result).toBe(false);
    expect(deps.onRefused).toHaveBeenCalledWith("DATABASE_REFUSED", refusal);
  });
});

describe("jwt and session callbacks", () => {
  it("puts the user id into the token at sign-in and keeps it afterwards", async () => {
    const { callbacks } = setup();
    const signedIn = (await callbacks.jwt({
      token: {} as JWT,
      user: { ...newUser(), id: USER_ID },
    } as Parameters<typeof callbacks.jwt>[0])) as JWT;
    expect(signedIn.userId).toBe(USER_ID);

    const later = (await callbacks.jwt({ token: signedIn } as Parameters<
      typeof callbacks.jwt
    >[0])) as JWT;
    expect(later.userId).toBe(USER_ID);
  });

  it("refuses to issue a token when sign-in produced no database id", async () => {
    const { callbacks } = setup();
    await expect(
      callbacks.jwt({ token: {} as JWT, user: newUser() } as Parameters<typeof callbacks.jwt>[0]),
    ).rejects.toThrow("Sign-in did not produce a user id");
  });

  it("exposes the user id on the session", async () => {
    const { callbacks } = setup();
    const session = (await callbacks.session({
      session: { user: { email: "owner@example.com" }, expires: "" },
      token: { userId: USER_ID },
    } as Parameters<typeof callbacks.session>[0])) as Session;
    expect(session.user?.id).toBe(USER_ID);
  });
});
