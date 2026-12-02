import type { NextAuthOptions } from "next-auth";
import { getWebDb } from "@/lib/db/client";
import { loadWebEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { buildAuthOptions } from "./options";
import type { SignInIdentity } from "./sign-in-policy";

// Real auth options, built on first use so `next build` does not need the secrets.

const log = logger.child({ module: "auth" });

/**
 * First sign-in goes through upsert_user_on_signin() (CLAUDE.md rule 18). It is SECURITY DEFINER,
 * enforces the single-user rule, and runs before any user id exists, so it is the one web
 * database call that cannot go through withUser().
 */
async function upsertUser(identity: SignInIdentity): Promise<string> {
  const rows = await getWebDb().$queryRaw<{ id: string }[]>`
    SELECT upsert_user_on_signin(
      ${identity.entraObjectId}, ${identity.tenantId}, ${identity.email}, ${identity.displayName}
    )::text AS id`;
  const id = rows[0]?.id;
  if (!id) throw new Error("upsert_user_on_signin returned no id");
  return id;
}

let options: NextAuthOptions | undefined;

export function getAuthOptions(): NextAuthOptions {
  options ??= buildAuthOptions(loadWebEnv(), {
    upsertUser,
    // Log the reason only. Never the token, claims or email.
    onRefused: (reason, detail) =>
      log.warn(
        { reason, error: detail instanceof Error ? detail.message : undefined },
        "sign-in refused",
      ),
  });
  return options;
}
