import { getWebDb } from "@/lib/db/client";
import { logger } from "@/lib/logger";

// Public (no sign-in): used by Azure Container Apps probes. Reports status only, never details.
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    await getWebDb().$queryRaw`SELECT 1`;
    return Response.json({ status: "ok" });
  } catch (error) {
    logger.error(
      { module: "health", error: error instanceof Error ? error.message : String(error) },
      "health check failed",
    );
    return Response.json({ status: "error" }, { status: 503 });
  }
}
