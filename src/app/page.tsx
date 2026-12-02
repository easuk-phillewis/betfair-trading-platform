import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { SignOutButton } from "@/components/sign-out-button";
import { getAuthOptions } from "@/lib/auth/auth";
import { requireUser, UnauthorizedError } from "@/lib/auth/require-user";

// Blank signed-in home page (Step 0.7). proxy.ts already redirects signed-out visitors;
// requireUser() here is the second check.
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await getServerSession(getAuthOptions());
  try {
    await requireUser(async () => session);
  } catch (error) {
    if (error instanceof UnauthorizedError) redirect("/api/auth/signin?callbackUrl=/");
    throw error;
  }

  return (
    <main className="mx-auto max-w-3xl p-8">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Betfair Trading Platform</h1>
        <SignOutButton />
      </div>
      <p className="mt-2 text-neutral-600 dark:text-neutral-400">
        Signed in as {session?.user?.email}. Version 1 collects prices and simulates trades. It
        places no real bets.
      </p>
    </main>
  );
}
