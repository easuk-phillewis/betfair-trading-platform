import type { JobType } from "../../src/generated/prisma/client";
import type { ClaimedJob, JobQueue, JobResult } from "./queue";

// In-memory JobQueue with the same rules as the SQL functions, for unit tests.
// claim(): QUEUED, run_after <= now, matching type, lowest priority then oldest; attempts + 1.
// releaseStale(): RUNNING with an old heartbeat goes back to QUEUED, or FAILED if attempts are used up.

export type FakeJob = {
  id: string;
  type: JobType;
  status: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED";
  attempts: number;
  maxAttempts: number;
  runAfter: number;
  priority: number;
  createdAt: number;
  heartbeatAt?: number;
  result?: JobResult;
  error?: string;
};

export class FakeQueue implements JobQueue {
  jobs: FakeJob[] = [];
  heartbeats = 0;
  private seq = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  add(type: JobType, overrides: Partial<FakeJob> = {}): FakeJob {
    this.seq += 1;
    const job: FakeJob = {
      id: `job-${this.seq}`,
      type,
      status: "QUEUED",
      attempts: 0,
      maxAttempts: 3,
      runAfter: 0,
      priority: 100,
      createdAt: this.seq,
      ...overrides,
    };
    this.jobs.push(job);
    return job;
  }

  get(id: string): FakeJob {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) throw new Error(`no job ${id}`);
    return job;
  }

  async claim(types: readonly JobType[]): Promise<ClaimedJob | null> {
    const next = this.jobs
      .filter((j) => j.status === "QUEUED" && j.runAfter <= this.now() && types.includes(j.type))
      .sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt)[0];
    if (!next) return null;
    next.status = "RUNNING";
    next.attempts += 1;
    next.heartbeatAt = this.now();
    return {
      id: next.id,
      type: next.type,
      payload: {},
      attempts: next.attempts,
      maxAttempts: next.maxAttempts,
      requestedBy: null,
    };
  }

  async complete(job: ClaimedJob, result: JobResult) {
    return this.finish(job, { status: "SUCCEEDED", result });
  }

  async retryLater(job: ClaimedJob, error: string, runAfter: Date) {
    return this.finish(job, { status: "QUEUED", error, runAfter: runAfter.getTime() });
  }

  async fail(job: ClaimedJob, error: string) {
    return this.finish(job, { status: "FAILED", error });
  }

  async heartbeat(job: ClaimedJob) {
    this.heartbeats += 1;
    const j = this.get(job.id);
    if (j.status === "RUNNING") j.heartbeatAt = this.now();
  }

  async releaseStale(timeoutMinutes: number) {
    let released = 0;
    for (const j of this.jobs) {
      if (j.status !== "RUNNING" || (j.heartbeatAt ?? 0) >= this.now() - timeoutMinutes * 60_000) {
        continue;
      }
      j.status = j.attempts >= j.maxAttempts ? "FAILED" : "QUEUED";
      released += 1;
    }
    return released;
  }

  private finish(job: ClaimedJob, changes: Partial<FakeJob>): boolean {
    const j = this.get(job.id);
    if (j.status !== "RUNNING") return false;
    Object.assign(j, changes);
    return true;
  }
}
