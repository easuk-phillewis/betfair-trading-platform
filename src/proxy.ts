import { getToken } from "next-auth/jwt";
import { NextResponse, type NextRequest } from "next/server";

// Next.js 16 proxy (formerly middleware): send signed-out page requests to sign-in.
// API routes are excluded by the matcher: /api/auth and /api/health are public, and every
// /api/v1 handler calls requireUser(), which answers 401 instead of redirecting.

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const token = await getToken({ req: request, secret: process.env.NEXTAUTH_SECRET });
  if (token?.userId) return NextResponse.next();

  const signIn = new URL("/api/auth/signin", request.url);
  signIn.searchParams.set("callbackUrl", request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.redirect(signIn);
}

export const config = {
  matcher: ["/((?!api/|_next/static|_next/image|favicon.ico).*)"],
};
