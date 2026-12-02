import { z } from "zod";

// Who may sign in (PRD SE-02, Backend_Schema.md section 5): only the Microsoft Entra ID
// provider, only the configured tenant, and only the one allowed email address.
// Pure function so the decision can be unit-tested without next-auth or a database.

export const AZURE_AD_PROVIDER_ID = "azure-ad";

export type SignInPolicy = { tenantId: string; allowedEmail: string };

export type SignInIdentity = {
  entraObjectId: string;
  tenantId: string;
  email: string;
  displayName: string | null;
};

export type SignInRefusal = "WRONG_PROVIDER" | "MISSING_CLAIMS" | "WRONG_TENANT" | "WRONG_EMAIL";

export type SignInDecision =
  { allowed: true; identity: SignInIdentity } | { allowed: false; reason: SignInRefusal };

/** The ID token claims we rely on. `email` needs the optional claim; `preferred_username` is the fallback. */
const claimsSchema = z.object({
  oid: z.string().min(1),
  tid: z.string().min(1),
  email: z.string().optional(),
  preferred_username: z.string().optional(),
  name: z.string().optional(),
});

const normaliseEmail = (email: string) => email.trim().toLowerCase();
const normaliseId = (id: string) => id.trim().toLowerCase();

export function decideSignIn(
  input: { providerId: string | undefined; claims: unknown },
  policy: SignInPolicy,
): SignInDecision {
  if (input.providerId !== AZURE_AD_PROVIDER_ID)
    return { allowed: false, reason: "WRONG_PROVIDER" };

  const parsed = claimsSchema.safeParse(input.claims);
  if (!parsed.success) return { allowed: false, reason: "MISSING_CLAIMS" };
  const claims = parsed.data;

  const rawEmail = claims.email ?? claims.preferred_username;
  const email = rawEmail ? normaliseEmail(rawEmail) : "";
  if (!z.email().safeParse(email).success) return { allowed: false, reason: "MISSING_CLAIMS" };

  if (normaliseId(claims.tid) !== normaliseId(policy.tenantId)) {
    return { allowed: false, reason: "WRONG_TENANT" };
  }
  if (email !== normaliseEmail(policy.allowedEmail))
    return { allowed: false, reason: "WRONG_EMAIL" };

  return {
    allowed: true,
    identity: {
      entraObjectId: claims.oid,
      tenantId: claims.tid,
      email,
      displayName: claims.name ?? null,
    },
  };
}
