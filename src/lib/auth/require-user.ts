import { getServerSession, type Session } from "next-auth";
import { z } from "zod";
import { getAuthOptions } from "./auth";

// For route handlers and server components: who is signed in, or a 401.

export class UnauthorizedError extends Error {
  override name = "UnauthorizedError";
  readonly status = 401;
  constructor() {
    super("Sign-in required");
  }
}

export type CurrentUser = { userId: string };

type GetSession = () => Promise<Session | null>;

const defaultGetSession: GetSession = () => getServerSession(getAuthOptions());

const userIdSchema = z.uuid();

/** Returns the signed-in user's id. Throws UnauthorizedError when there is no valid session. */
export async function requireUser(
  getSession: GetSession = defaultGetSession,
): Promise<CurrentUser> {
  const session = await getSession();
  const userId = userIdSchema.safeParse(session?.user?.id);
  if (!userId.success) throw new UnauthorizedError();
  return { userId: userId.data };
}
