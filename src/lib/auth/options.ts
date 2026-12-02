import type { NextAuthOptions } from "next-auth";
import AzureADProvider from "next-auth/providers/azure-ad";
import { z } from "zod";
import type { WebEnv } from "@/lib/env";
import { decideSignIn, type SignInIdentity, type SignInRefusal } from "./sign-in-policy";

// next-auth v4 with Microsoft Entra ID and stateless JWT sessions (no adapter, no auth tables).
// Built from injected dependencies so the callbacks can be unit-tested.

export type AuthDeps = {
  /** Calls upsert_user_on_signin() and returns users.id. Throws if the database refuses. */
  upsertUser: (identity: SignInIdentity) => Promise<string>;
  onRefused: (reason: SignInRefusal | "DATABASE_REFUSED", detail?: unknown) => void;
};

type AuthEnv = Pick<
  WebEnv,
  | "AZURE_AD_CLIENT_ID"
  | "AZURE_AD_CLIENT_SECRET"
  | "AZURE_AD_TENANT_ID"
  | "ALLOWED_EMAIL"
  | "NEXTAUTH_SECRET"
>;

const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;
const userIdSchema = z.uuid();

export function buildAuthOptions(env: AuthEnv, deps: AuthDeps): NextAuthOptions {
  const policy = { tenantId: env.AZURE_AD_TENANT_ID, allowedEmail: env.ALLOWED_EMAIL };

  return {
    secret: env.NEXTAUTH_SECRET,
    session: { strategy: "jwt", maxAge: SESSION_MAX_AGE_SECONDS },
    providers: [
      AzureADProvider({
        clientId: env.AZURE_AD_CLIENT_ID,
        clientSecret: env.AZURE_AD_CLIENT_SECRET,
        tenantId: env.AZURE_AD_TENANT_ID,
        // Replaces the default profile(), which also fetches a photo from Microsoft Graph.
        profile: (profile: Record<string, unknown>) => ({
          id: String(profile.sub),
          name: typeof profile.name === "string" ? profile.name : null,
          email: typeof profile.email === "string" ? profile.email : null,
          image: null,
        }),
      }),
    ],
    callbacks: {
      async signIn({ user, account, profile }) {
        const decision = decideSignIn({ providerId: account?.provider, claims: profile }, policy);
        if (!decision.allowed) {
          deps.onRefused(decision.reason);
          return false;
        }
        try {
          // Without an adapter, next-auth passes this same `user` object to the jwt callback,
          // so the database user id set here becomes token.sub and then token.userId.
          user.id = await deps.upsertUser(decision.identity);
          user.email = decision.identity.email;
          return true;
        } catch (error) {
          deps.onRefused("DATABASE_REFUSED", error);
          return false;
        }
      },
      async jwt({ token, user }) {
        if (user) {
          const userId = userIdSchema.safeParse(user.id);
          if (!userId.success) throw new Error("Sign-in did not produce a user id");
          token.userId = userId.data;
        }
        return token;
      },
      async session({ session, token }) {
        if (session.user && token.userId) session.user.id = token.userId;
        return session;
      },
    },
  };
}
