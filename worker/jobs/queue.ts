import type { JobType } from "../../src/generated/prisma/client";
import type { Prisma } from "../../src/lib/db/prisma";

// The jobs table as a queue (Backend_Schema.md section 4). claim_next_job() locks one job with
// FOR UPDATE SKIP LOCKED, marks it RUNNING and counts the attempt; release_stale_jobs() re-queues
// jobs whose worker stopped sending heartbeats. Every update below is guarded by locked_by and
// status, so a job that was released and re-claimed elsewhere is never overwritten.

export type ClaimedJob = {
  id: string;
  type: JobType;
  payload: unknown;
  /** Attempts so far, including this one. */
  attempts: number;
  maxAttempts: number;
  requestedBy: string | null;
};

export type JobResult = Prisma.InputJsonValue | undefined;

export interface JobQueue {
  claim(types: readonly JobType[]): Promise<ClaimedJob | null>;
  complete(job: ClaimedJob, result: JobResult): Promise<boolean>;
  retryLater(job: ClaimedJob, error: string, runAfter: Date): Promise<boolean>;
  fail(job: ClaimedJob, error: string): Promise<boolean>;
  heartbeat(job: ClaimedJob): Promise<void>;
  releaseStale(timeoutMinutes: number): Promise<number>;
}

/** Works with the worker client or a transaction client (used by the integration tests). */
export type JobDb = Pick<Prisma.TransactionClient, "$queryRaw" | "job">;

type ClaimRow = {
  id: string;
  type: JobType;
  payload: unknown;
  attempts: number;
  max_attempts: number;
  requested_by: string | null;
};

const MAX_ERROR_LENGTH = 2000;
const trimError = (error: string) => error.slice(0, MAX_ERROR_LENGTH);

export function createPgJobQueue(db: JobDb, workerId: string): JobQueue {
  const mine = (job: ClaimedJob) => ({
    id: job.id,
    lockedBy: workerId,
    status: "RUNNING" as const,
  });
  const unlock = { lockedBy: null, lockedAt: null };

  return {
    async claim(types) {
      if (types.length === 0) return null; // NULL would mean "any type"
      const rows = await db.$queryRaw<ClaimRow[]>`
        SELECT id::text, type, payload, attempts, max_attempts, requested_by::text
          FROM claim_next_job(${workerId}, ${[...types]}::job_type[])`;
      const row = rows[0];
      if (!row) return null;
      return {
        id: row.id,
        type: row.type,
        payload: row.payload,
        attempts: row.attempts,
        maxAttempts: row.max_attempts,
        requestedBy: row.requested_by,
      };
    },

    async complete(job, result) {
      const { count } = await db.job.updateMany({
        where: mine(job),
        data: { ...unlock, status: "SUCCEEDED", result, error: null, finishedAt: new Date() },
      });
      return count === 1;
    },

    async retryLater(job, error, runAfter) {
      const { count } = await db.job.updateMany({
        where: mine(job),
        data: { ...unlock, status: "QUEUED", error: trimError(error), runAfter },
      });
      return count === 1;
    },

    async fail(job, error) {
      const { count } = await db.job.updateMany({
        where: mine(job),
        data: { ...unlock, status: "FAILED", error: trimError(error), finishedAt: new Date() },
      });
      return count === 1;
    },

    async heartbeat(job) {
      await db.job.updateMany({ where: mine(job), data: { heartbeatAt: new Date() } });
    },

    async releaseStale(timeoutMinutes) {
      const rows = await db.$queryRaw<{ n: number }[]>`
        SELECT release_stale_jobs(make_interval(mins => ${timeoutMinutes}::int)) AS n`;
      return rows[0]?.n ?? 0;
    },
  };
}
