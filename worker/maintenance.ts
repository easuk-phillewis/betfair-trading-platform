import type { Db } from "../src/lib/db/prisma";

// CLAUDE.md rule 16: the worker calls create_monthly_partitions(3) once a day.
// Partitions are never created any other way.
export const PARTITION_MONTHS_AHEAD = 3;

export async function createMonthlyPartitions(db: Pick<Db, "$queryRaw">): Promise<number> {
  const rows = await db.$queryRaw<{ created: number }[]>`
    SELECT create_monthly_partitions(${PARTITION_MONTHS_AHEAD}::int) AS created`;
  return rows[0]?.created ?? 0;
}
