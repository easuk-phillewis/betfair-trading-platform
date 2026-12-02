import NextAuth from "next-auth";
import { getAuthOptions } from "@/lib/auth/auth";

// Options are built per request (cached after the first) so `next build` needs no secrets.
type RouteContext = { params: Promise<{ nextauth: string[] }> };

function handler(req: Request, context: RouteContext): Promise<Response> {
  // next-auth 4 types the App Router form loosely; it awaits context.params itself.
  return NextAuth(req as never, context as never, getAuthOptions()) as Promise<Response>;
}

export { handler as GET, handler as POST };
