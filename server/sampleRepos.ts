import type { EvalQuestion, RepoFile, SourceType } from '../src/types.ts';

export interface BundledRepo {
  id: string;
  name: string;
  description: string;
  origin: 'bundled' | 'github';
  files: RepoFile[];
  evalQuestions: EvalQuestion[];
}

function makeFile(
  path: string,
  sourceType: SourceType,
  language: RepoFile['language'],
  rawContent: string,
): RepoFile {
  const content = rawContent.trimStart();
  const lineCount = content.split('\n').length;
  return { path, sourceType, language, content, lineCount };
}

function findSpan(
  files: RepoFile[],
  filePath: string,
  startNeedle: string,
  endNeedle?: string,
): { startLine: number; endLine: number } {
  const file = files.find((f) => f.path === filePath);
  if (!file) {
    return { startLine: 1, endLine: 1 };
  }
  const lines = file.content.split('\n');
  const startIdx = lines.findIndex((line) => line.includes(startNeedle));
  if (startIdx === -1) {
    return { startLine: 1, endLine: Math.min(5, lines.length) };
  }
  if (!endNeedle) {
    return { startLine: startIdx + 1, endLine: Math.min(startIdx + 6, lines.length) };
  }
  let endIdx = lines.findIndex((line, idx) => idx >= startIdx && line.includes(endNeedle));
  if (endIdx === -1) {
    endIdx = Math.min(startIdx + 10, lines.length - 1);
  }
  return { startLine: startIdx + 1, endLine: endIdx + 1 };
}

// ---------------------------------------------------------------------------
// Repository 1: chronos-queue (Distributed Task Queue & Retry Scheduler)
// ---------------------------------------------------------------------------
const chronosFiles: RepoFile[] = [
  makeFile(
    'src/types.ts',
    'code',
    'typescript',
    `export type JobState = 'queued' | 'active' | 'completed' | 'failed' | 'dead_letter';

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitterRatio: number;
  backoffMode: 'exponential' | 'linear';
}

export interface JobPayload<T = Record<string, unknown>> {
  id: string;
  queueName: string;
  data: T;
  attempt: number;
  state: JobState;
  idempotencyKey?: string;
  createdAtMs: number;
  nextRunAtMs: number;
  lastError?: string;
}

export interface LeaseRecord {
  jobId: string;
  workerId: string;
  acquiredAtMs: number;
  expiresAtMs: number;
  fencingToken: number;
}

export interface QueueStorageAdapter {
  enqueue(job: JobPayload): Promise<void>;
  claimNext(queueName: string, workerId: string, leaseTtlMs: number): Promise<LeaseRecord | null>;
  renewLease(jobId: string, fencingToken: number, extendMs: number): Promise<boolean>;
  completeJob(jobId: string, fencingToken: number): Promise<void>;
  rescheduleJob(jobId: string, fencingToken: number, nextRunAtMs: number, errorMsg: string): Promise<void>;
  moveToDeadLetter(jobId: string, fencingToken: number, reason: string): Promise<void>;
  getJob(jobId: string): Promise<JobPayload | null>;
}
`,
  ),

  makeFile(
    'src/backoff.ts',
    'code',
    'typescript',
    `import type { RetryPolicy } from './types.ts';

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 5,
  baseDelayMs: 500,
  maxDelayMs: 60_000,
  jitterRatio: 0.25,
  backoffMode: 'exponential',
};

/**
 * Computes the next retry delay in milliseconds.
 * Note: attempt is 1-indexed (first failure corresponds to attempt === 1).
 */
export function computeBackoffDelayMs(
  attempt: number,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  randomFn: () => number = Math.random,
): number {
  const safeAttempt = Math.max(1, attempt);
  let rawDelay: number;

  if (policy.backoffMode === 'linear') {
    rawDelay = policy.baseDelayMs * safeAttempt;
  } else {
    // Exponential doubling capped at maxDelayMs before jitter is applied
    rawDelay = policy.baseDelayMs * Math.pow(2, safeAttempt - 1);
  }

  const cappedDelay = Math.min(rawDelay, policy.maxDelayMs);
  const jitterWindow = cappedDelay * policy.jitterRatio;
  // Equal-jitter: keeps delay bounded in [cappedDelay - jitterWindow, cappedDelay]
  // BUG-NOTE: When jitterRatio > 1.0 is supplied via misconfigured env, offset can become negative.
  const offset = randomFn() * jitterWindow;
  return Math.round(cappedDelay - offset);
}

export function shouldExhaustToDeadLetter(attempt: number, policy: RetryPolicy): boolean {
  return attempt >= policy.maxAttempts;
}
`,
  ),

  makeFile(
    'src/storage/redis-adapter.ts',
    'code',
    'typescript',
    `import type { JobPayload, LeaseRecord, QueueStorageAdapter } from '../types.ts';

export class FencingTokenMismatchError extends Error {
  public readonly jobId: string;
  public readonly expectedToken: number;
  public readonly receivedToken: number;

  constructor(jobId: string, expectedToken: number, receivedToken: number) {
    super(
      \`Fencing token mismatch for job \${jobId}: expected \${expectedToken}, received \${receivedToken}\`,
    );
    this.name = 'FencingTokenMismatchError';
    this.jobId = jobId;
    this.expectedToken = expectedToken;
    this.receivedToken = receivedToken;
  }
}

export class InMemoryRedisAdapter implements QueueStorageAdapter {
  private readonly jobs = new Map<string, JobPayload>();
  private readonly leases = new Map<string, LeaseRecord>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly deadLetters = new Map<string, { job: JobPayload; reason: string }>();
  private fencingCounter = 0;

  async enqueue(job: JobPayload): Promise<void> {
    if (job.idempotencyKey) {
      const existingId = this.idempotencyIndex.get(job.idempotencyKey);
      if (existingId && this.jobs.has(existingId)) {
        // Deduplicate silently when an active or queued job already holds the key
        return;
      }
      this.idempotencyIndex.set(job.idempotencyKey, job.id);
    }
    this.jobs.set(job.id, { ...job });
  }

  async claimNext(
    queueName: string,
    workerId: string,
    leaseTtlMs: number,
  ): Promise<LeaseRecord | null> {
    const now = Date.now();
    for (const job of this.jobs.values()) {
      const existingLease = this.leases.get(job.id);
      const leaseExpired = existingLease ? existingLease.expiresAtMs <= now : true;
      const isRunnable =
        job.queueName === queueName &&
        (job.state === 'queued' || (job.state === 'active' && leaseExpired)) &&
        job.nextRunAtMs <= now;

      if (isRunnable) {
        this.fencingCounter += 1;
        job.state = 'active';
        job.attempt += 1;
        const lease: LeaseRecord = {
          jobId: job.id,
          workerId,
          acquiredAtMs: now,
          expiresAtMs: now + leaseTtlMs,
          fencingToken: this.fencingCounter,
        };
        this.leases.set(job.id, lease);
        return lease;
      }
    }
    return null;
  }

  async renewLease(jobId: string, fencingToken: number, extendMs: number): Promise<boolean> {
    const lease = this.leases.get(jobId);
    if (!lease || lease.fencingToken !== fencingToken) {
      return false;
    }
    lease.expiresAtMs = Date.now() + extendMs;
    return true;
  }

  async completeJob(jobId: string, fencingToken: number): Promise<void> {
    this.assertValidLease(jobId, fencingToken);
    const job = this.jobs.get(jobId);
    if (job) {
      job.state = 'completed';
    }
    this.leases.delete(jobId);
  }

  async rescheduleJob(
    jobId: string,
    fencingToken: number,
    nextRunAtMs: number,
    errorMsg: string,
  ): Promise<void> {
    this.assertValidLease(jobId, fencingToken);
    const job = this.jobs.get(jobId);
    if (job) {
      job.state = 'queued';
      job.nextRunAtMs = nextRunAtMs;
      job.lastError = errorMsg;
    }
    this.leases.delete(jobId);
  }

  async moveToDeadLetter(jobId: string, fencingToken: number, reason: string): Promise<void> {
    this.assertValidLease(jobId, fencingToken);
    const job = this.jobs.get(jobId);
    if (job) {
      job.state = 'dead_letter';
      job.lastError = reason;
      this.deadLetters.set(jobId, { job: { ...job }, reason });
      // NOTE: idempotencyIndex entry is intentionally NOT cleared on DLQ transition
      // unless explicitly purged, preventing accidental re-ingestion of poison pills.
    }
    this.leases.delete(jobId);
  }

  async getJob(jobId: string): Promise<JobPayload | null> {
    return this.jobs.get(jobId) ?? null;
  }

  getDeadLetters(): Array<{ job: JobPayload; reason: string }> {
    return Array.from(this.deadLetters.values());
  }

  private assertValidLease(jobId: string, fencingToken: number): void {
    const lease = this.leases.get(jobId);
    if (!lease) {
      throw new FencingTokenMismatchError(jobId, -1, fencingToken);
    }
    if (lease.fencingToken !== fencingToken) {
      throw new FencingTokenMismatchError(jobId, lease.fencingToken, fencingToken);
    }
  }
}
`,
  ),

  makeFile(
    'src/worker.ts',
    'code',
    'typescript',
    `import {
  DEFAULT_RETRY_POLICY,
  computeBackoffDelayMs,
  shouldExhaustToDeadLetter,
} from './backoff.ts';
import type { JobPayload, QueueStorageAdapter, RetryPolicy } from './types.ts';

export interface WorkerOptions {
  workerId: string;
  queueName: string;
  leaseTtlMs: number;
  heartbeatIntervalMs: number;
  retryPolicy?: RetryPolicy;
}

export type JobHandler = (job: JobPayload, signal: AbortSignal) => Promise<void>;

export class QueueWorker {
  private readonly storage: QueueStorageAdapter;
  private readonly options: WorkerOptions;
  private readonly handler: JobHandler;
  private readonly retryPolicy: RetryPolicy;

  constructor(storage: QueueStorageAdapter, options: WorkerOptions, handler: JobHandler) {
    this.storage = storage;
    this.options = options;
    this.handler = handler;
    this.retryPolicy = options.retryPolicy ?? DEFAULT_RETRY_POLICY;
  }

  async processOneTick(): Promise<'idle' | 'completed' | 'retried' | 'dead_lettered' | 'lease_lost'> {
    const lease = await this.storage.claimNext(
      this.options.queueName,
      this.options.workerId,
      this.options.leaseTtlMs,
    );
    if (!lease) {
      return 'idle';
    }

    const job = await this.storage.getJob(lease.jobId);
    if (!job) {
      return 'idle';
    }

    const abortController = new AbortController();
    const heartbeatTimer = setInterval(async () => {
      const ok = await this.storage.renewLease(
        lease.jobId,
        lease.fencingToken,
        this.options.leaseTtlMs,
      );
      if (!ok) {
        abortController.abort(new Error('Lease renewal rejected due to stale fencing token'));
      }
    }, this.options.heartbeatIntervalMs);

    try {
      await this.handler(job, abortController.signal);
      clearInterval(heartbeatTimer);
      await this.storage.completeJob(job.id, lease.fencingToken);
      return 'completed';
    } catch (err) {
      clearInterval(heartbeatTimer);
      const message = err instanceof Error ? err.message : String(err);

      if (abortController.signal.aborted) {
        // Another worker stole the expired lease; do NOT attempt reschedule with stale token
        return 'lease_lost';
      }

      if (shouldExhaustToDeadLetter(job.attempt, this.retryPolicy)) {
        await this.storage.moveToDeadLetter(job.id, lease.fencingToken, message);
        return 'dead_lettered';
      }

      const delayMs = computeBackoffDelayMs(job.attempt, this.retryPolicy);
      const nextRunAtMs = Date.now() + Math.max(0, delayMs);
      await this.storage.rescheduleJob(job.id, lease.fencingToken, nextRunAtMs, message);
      return 'retried';
    }
  }
}
`,
  ),

  makeFile(
    'src/queue.ts',
    'code',
    'typescript',
    `import crypto from 'node:crypto';
import type { JobPayload, QueueStorageAdapter } from './types.ts';

export interface EnqueueOptions {
  idempotencyKey?: string;
  delayMs?: number;
}

export class TaskQueue {
  private readonly storage: QueueStorageAdapter;
  private readonly queueName: string;

  constructor(queueName: string, storage: QueueStorageAdapter) {
    this.queueName = queueName;
    this.storage = storage;
  }

  async add<T extends Record<string, unknown>>(
    data: T,
    options: EnqueueOptions = {},
  ): Promise<JobPayload<T>> {
    const now = Date.now();
    const job: JobPayload<T> = {
      id: crypto.randomUUID(),
      queueName: this.queueName,
      data,
      attempt: 0,
      state: 'queued',
      idempotencyKey: options.idempotencyKey,
      createdAtMs: now,
      nextRunAtMs: now + (options.delayMs ?? 0),
    };
    await this.storage.enqueue(job);
    return job;
  }

  async inspect(jobId: string): Promise<JobPayload | null> {
    return this.storage.getJob(jobId);
  }
}
`,
  ),

  makeFile(
    'tests/backoff.test.ts',
    'test',
    'typescript',
    `import { describe, it, expect } from 'vitest';
import { computeBackoffDelayMs, shouldExhaustToDeadLetter } from '../src/backoff.ts';
import type { RetryPolicy } from '../src/types.ts';

const fixedPolicy: RetryPolicy = {
  maxAttempts: 4,
  baseDelayMs: 1000,
  maxDelayMs: 8000,
  jitterRatio: 0.25,
  backoffMode: 'exponential',
};

describe('computeBackoffDelayMs', () => {
  it('doubles exponentially and caps at maxDelayMs when randomFn returns 0', () => {
    expect(computeBackoffDelayMs(1, fixedPolicy, () => 0)).toBe(1000);
    expect(computeBackoffDelayMs(2, fixedPolicy, () => 0)).toBe(2000);
    expect(computeBackoffDelayMs(3, fixedPolicy, () => 0)).toBe(4000);
    expect(computeBackoffDelayMs(5, fixedPolicy, () => 0)).toBe(8000);
  });

  it('applies bounded equal-jitter subtraction up to jitterRatio', () => {
    // At attempt 2, raw = 2000, jitterWindow = 500 -> min delay = 1500
    expect(computeBackoffDelayMs(2, fixedPolicy, () => 1)).toBe(1500);
  });

  it('clamps non-positive attempt values safely to attempt 1', () => {
    expect(computeBackoffDelayMs(0, fixedPolicy, () => 0)).toBe(1000);
  });
});

describe('shouldExhaustToDeadLetter', () => {
  it('transitions to dead letter once attempt reaches maxAttempts', () => {
    expect(shouldExhaustToDeadLetter(3, fixedPolicy)).toBe(false);
    expect(shouldExhaustToDeadLetter(4, fixedPolicy)).toBe(true);
  });
});
`,
  ),

  makeFile(
    'tests/worker-dlq.test.ts',
    'test',
    'typescript',
    `import { describe, it, expect } from 'vitest';
import { TaskQueue } from '../src/queue.ts';
import { QueueWorker } from '../src/worker.ts';
import { InMemoryRedisAdapter } from '../src/storage/redis-adapter.ts';

describe('QueueWorker lease fencing and DLQ flow', () => {
  it('moves failing jobs to dead_letter after maxAttempts', async () => {
    const adapter = new InMemoryRedisAdapter();
    const queue = new TaskQueue('emails', adapter);
    const job = await queue.add({ to: 'ops@example.com' }, { idempotencyKey: 'welcome-1' });

    const worker = new QueueWorker(
      adapter,
      {
        workerId: 'worker-a',
        queueName: 'emails',
        leaseTtlMs: 2000,
        heartbeatIntervalMs: 500,
        retryPolicy: {
          maxAttempts: 2,
          baseDelayMs: 0,
          maxDelayMs: 0,
          jitterRatio: 0,
          backoffMode: 'linear',
        },
      },
      async () => {
        throw new Error('SMTP 503 upstream unavailable');
      },
    );

    expect(await worker.processOneTick()).toBe('retried');
    expect(await worker.processOneTick()).toBe('dead_lettered');

    const stored = await queue.inspect(job.id);
    expect(stored?.state).toBe('dead_letter');
    expect(adapter.getDeadLetters()).toHaveLength(1);
  });

  it('aborts stale worker via AbortController when fencing token is superseded', async () => {
    const adapter = new InMemoryRedisAdapter();
    const queue = new TaskQueue('billing', adapter);
    await queue.add({ invoiceId: 'inv-99' });

    const lease1 = await adapter.claimNext('billing', 'worker-slow', 1);
    expect(lease1?.fencingToken).toBe(1);

    // Wait 5ms so lease1 expires, then worker-fast steals it with fencingToken 2
    await new Promise((r) => setTimeout(r, 5));
    const lease2 = await adapter.claimNext('billing', 'worker-fast', 5000);
    expect(lease2?.fencingToken).toBe(2);

    await expect(adapter.completeJob(lease1!.jobId, lease1!.fencingToken)).rejects.toThrow(
      /Fencing token mismatch/,
    );
  });
});
`,
  ),

  makeFile(
    'docs/retry-semantics.md',
    'docs',
    'markdown',
    `# Chronos Queue Retry & Lease Semantics

## Lease Acquisition and Fencing Tokens

Workers claim runnable jobs via \`QueueStorageAdapter.claimNext\`. Every claim increments a strictly monotonic \`fencingToken\` stored on the \`LeaseRecord\`.

When a worker holds a long-running job, a background heartbeat calls \`renewLease\` every \`heartbeatIntervalMs\`. If another worker reclaims an expired lease first, \`renewLease\` returns \`false\` and the worker aborts its \`AbortController\` signal so the handler stops work immediately.

## Backoff and Dead-Letter Queue (DLQ)

Failed attempts check \`shouldExhaustToDeadLetter(job.attempt, policy)\` before computing a retry delay. Once \`job.attempt >= policy.maxAttempts\`, the job transitions to \`dead_letter\` via \`moveToDeadLetter\`.

### Idempotency Key Retention

When a job enters \`dead_letter\`, its \`idempotencyKey\` remains registered in \`idempotencyIndex\`. This prevents automated producers from endlessly re-enqueuing poison-pill payloads until an operator manually inspects or purges the DLQ.

### Known Configuration Constraint

\`jitterRatio\` must remain in the \`[0, 1]\` interval. Setting \`jitterRatio > 1.0\` in environment overrides causes \`computeBackoffDelayMs\` to subtract more than \`cappedDelay\`, producing negative delays (clamped to \`0\` at reschedule time by \`QueueWorker\`).
`,
  ),

  makeFile(
    'logs/worker-incident-2026-11.log',
    'logs',
    'log',
    `2026-11-14T08:12:01.104Z INFO  [worker-03] Claimed job=job_8412 queue=invoice-pdf attempt=1 fencingToken=418
2026-11-14T08:12:31.219Z WARN  [worker-03] Event loop blocked 31100ms during PDF rasterization; heartbeat missed
2026-11-14T08:12:31.224Z INFO  [worker-07] Reclaimed expired lease job=job_8412 attempt=2 fencingToken=419
2026-11-14T08:12:32.008Z ERROR [worker-03] FencingTokenMismatchError: Fencing token mismatch for job job_8412: expected 419, received 418
    at InMemoryRedisAdapter.assertValidLease (src/storage/redis-adapter.ts:109:13)
    at InMemoryRedisAdapter.completeJob (src/storage/redis-adapter.ts:69:10)
    at QueueWorker.processOneTick (src/worker.ts:53:26)
2026-11-14T08:14:09.512Z ERROR [worker-02] Negative backoff computed (-12400ms) for job=job_8499 policy.jitterRatio=1.45; clamped to 0ms causing tight retry storm
    at computeBackoffDelayMs (src/backoff.ts:31:10)
    at QueueWorker.processOneTick (src/worker.ts:69:23)
2026-11-14T08:14:10.015Z WARN  [producer-api] Dropped duplicate enqueue idempotencyKey=inv_2026_8499 because prior job remains in dead_letter state
`,
  ),
];

const chronosEvalQuestions: EvalQuestion[] = [
  {
    id: 'cq-eval-1',
    repoId: 'chronos-queue',
    question:
      'Why did worker-03 throw FencingTokenMismatchError on job_8412 in the November incident log, and how does QueueWorker normally avoid calling rescheduleJob with a stale token?',
    category: 'bug_root_cause',
    expectedTargets: [
      {
        filePath: 'logs/worker-incident-2026-11.log',
        ...findSpan(chronosFiles, 'logs/worker-incident-2026-11.log', 'Claimed job=job_8412', 'QueueWorker.processOneTick'),
        sourceType: 'logs',
        description: 'Incident log showing event loop stall, lease reclaim with token 419, and FencingTokenMismatchError',
      },
      {
        filePath: 'src/storage/redis-adapter.ts',
        ...findSpan(chronosFiles, 'src/storage/redis-adapter.ts', 'private assertValidLease', 'FencingTokenMismatchError(jobId, lease.fencingToken'),
        sourceType: 'code',
        description: 'assertValidLease comparing stored fencingToken against incoming token',
      },
      {
        filePath: 'src/worker.ts',
        ...findSpan(chronosFiles, 'src/worker.ts', 'if (abortController.signal.aborted)', "return 'lease_lost'"),
        sourceType: 'code',
        description: 'QueueWorker returning lease_lost when AbortController aborted after renewLease failure',
      },
    ],
  },
  {
    id: 'cq-eval-2',
    repoId: 'chronos-queue',
    question:
      'What caused the tight retry storm for job_8499 when jitterRatio was 1.45, and where is the negative delay clamped?',
    category: 'bug_root_cause',
    expectedTargets: [
      {
        filePath: 'logs/worker-incident-2026-11.log',
        ...findSpan(chronosFiles, 'logs/worker-incident-2026-11.log', 'Negative backoff computed'),
        sourceType: 'logs',
        description: 'Error log reporting -12400ms delay with jitterRatio=1.45',
      },
      {
        filePath: 'src/backoff.ts',
        ...findSpan(chronosFiles, 'src/backoff.ts', 'const jitterWindow', 'return Math.round(cappedDelay - offset)'),
        sourceType: 'code',
        description: 'Equal-jitter subtraction producing negative offset when jitterRatio > 1.0',
      },
      {
        filePath: 'src/worker.ts',
        ...findSpan(chronosFiles, 'src/worker.ts', 'const delayMs = computeBackoffDelayMs', 'await this.storage.rescheduleJob'),
        sourceType: 'code',
        description: 'QueueWorker clamping delay via Math.max(0, delayMs)',
      },
    ],
  },
  {
    id: 'cq-eval-3',
    repoId: 'chronos-queue',
    question:
      'Why does producer-api silently drop re-enqueued jobs that share an idempotencyKey with a dead-lettered job, and is this behavior intentional?',
    category: 'cross_file_flow',
    expectedTargets: [
      {
        filePath: 'src/storage/redis-adapter.ts',
        ...findSpan(chronosFiles, 'src/storage/redis-adapter.ts', 'async enqueue(', 'this.jobs.set'),
        sourceType: 'code',
        description: 'enqueue checking idempotencyIndex and returning early if job exists',
      },
      {
        filePath: 'src/storage/redis-adapter.ts',
        ...findSpan(chronosFiles, 'src/storage/redis-adapter.ts', 'async moveToDeadLetter', 'this.leases.delete'),
        sourceType: 'code',
        description: 'moveToDeadLetter preserving idempotencyIndex entry',
      },
      {
        filePath: 'docs/retry-semantics.md',
        ...findSpan(chronosFiles, 'docs/retry-semantics.md', '### Idempotency Key Retention', 'purges the DLQ'),
        sourceType: 'docs',
        description: 'Documentation confirming poison-pill protection design decision',
      },
    ],
  },
  {
    id: 'cq-eval-4',
    repoId: 'chronos-queue',
    question:
      'How do the test suites verify both dead-letter exhaustion and stale fencing token rejection?',
    category: 'test_coverage',
    expectedTargets: [
      {
        filePath: 'tests/worker-dlq.test.ts',
        ...findSpan(chronosFiles, 'tests/worker-dlq.test.ts', "it('moves failing jobs", 'expect(adapter.getDeadLetters'),
        sourceType: 'test',
        description: 'DLQ exhaustion test checking retried -> dead_lettered transition',
      },
      {
        filePath: 'tests/worker-dlq.test.ts',
        ...findSpan(chronosFiles, 'tests/worker-dlq.test.ts', "it('aborts stale worker", 'Fencing token mismatch'),
        sourceType: 'test',
        description: 'Stale fencing token rejection test across lease expiration',
      },
      {
        filePath: 'tests/backoff.test.ts',
        ...findSpan(chronosFiles, 'tests/backoff.test.ts', "describe('shouldExhaustToDeadLetter'", 'expect(shouldExhaustToDeadLetter(4'),
        sourceType: 'test',
        description: 'Unit test verifying maxAttempts threshold check',
      },
    ],
  },
];

// ---------------------------------------------------------------------------
// Repository 2: veritas-auth (Stateless JWT & OAuth2 Token Gateway)
// ---------------------------------------------------------------------------
const veritasFiles: RepoFile[] = [
  makeFile(
    'src/errors.ts',
    'code',
    'typescript',
    `export class AuthGatewayError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 401) {
    super(message);
    this.name = 'AuthGatewayError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class UnknownKeyIdError extends AuthGatewayError {
  constructor(kid: string) {
    super('UNKNOWN_KID', \`Signing key '\${kid}' not found in active JWKS cache\`, 401);
  }
}

export class TokenExpiredError extends AuthGatewayError {
  constructor(exp: number) {
    super('TOKEN_EXPIRED', \`Token expired at unix timestamp \${exp}\`, 401);
  }
}
`,
  ),

  makeFile(
    'src/jwks-cache.ts',
    'code',
    'typescript',
    `import { UnknownKeyIdError } from './errors.ts';

export interface JwkKey {
  kid: string;
  alg: 'RS256' | 'ES256';
  publicKeyPem: string;
  notAfterMs?: number;
}

export interface JwksFetcher {
  fetchKeys(): Promise<JwkKey[]>;
}

export class JwksCache {
  private readonly fetcher: JwksFetcher;
  private readonly ttlMs: number;
  private readonly minRefreshCooldownMs: number;
  private keysById = new Map<string, JwkKey>();
  private lastRefreshedAtMs = 0;
  private inflightRefresh: Promise<void> | null = null;

  constructor(fetcher: JwksFetcher, ttlMs = 300_000, minRefreshCooldownMs = 15_000) {
    this.fetcher = fetcher;
    this.ttlMs = ttlMs;
    this.minRefreshCooldownMs = minRefreshCooldownMs;
  }

  async getKey(kid: string): Promise<JwkKey> {
    const now = Date.now();
    const isStale = now - this.lastRefreshedAtMs > this.ttlMs;

    if (isStale || !this.keysById.has(kid)) {
      const canForceRefresh = now - this.lastRefreshedAtMs >= this.minRefreshCooldownMs;
      if (isStale || canForceRefresh) {
        await this.refresh();
      }
    }

    const key = this.keysById.get(kid);
    if (!key) {
      throw new UnknownKeyIdError(kid);
    }
    if (key.notAfterMs && key.notAfterMs <= now) {
      throw new UnknownKeyIdError(kid);
    }
    return key;
  }

  private async refresh(): Promise<void> {
    if (this.inflightRefresh) {
      return this.inflightRefresh;
    }

    this.inflightRefresh = (async () => {
      try {
        const keys = await this.fetcher.fetchKeys();
        const nextMap = new Map<string, JwkKey>();
        for (const k of keys) {
          nextMap.set(k.kid, k);
        }
        this.keysById = nextMap;
        this.lastRefreshedAtMs = Date.now();
      } finally {
        this.inflightRefresh = null;
      }
    })();

    return this.inflightRefresh;
  }
}
`,
  ),

  makeFile(
    'src/jwt.ts',
    'code',
    'typescript',
    `import crypto from 'node:crypto';
import { AuthGatewayError, TokenExpiredError } from './errors.ts';
import type { JwksCache } from './jwks-cache.ts';

export interface JwtClaims {
  sub: string;
  iss: string;
  aud: string;
  exp: number;
  iat: number;
  scope?: string;
}

export interface VerifyOptions {
  expectedIssuer: string;
  expectedAudience: string;
  clockSkewSeconds?: number;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const raw = Buffer.from(padded, 'base64').toString('utf8');
  return JSON.parse(raw) as T;
}

export async function verifyBearerJwt(
  token: string,
  jwks: JwksCache,
  options: VerifyOptions,
): Promise<JwtClaims> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new AuthGatewayError('MALFORMED_JWT', 'JWT must have header, payload, and signature');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerB64);

  if (!header.alg || header.alg === 'none') {
    throw new AuthGatewayError('DISALLOWED_ALG', 'Unsigned or none-algorithm JWTs are rejected');
  }
  if (!header.kid) {
    throw new AuthGatewayError('MISSING_KID', 'JWT header must specify a key id (kid)');
  }

  const key = await jwks.getKey(header.kid);
  if (key.alg !== header.alg) {
    throw new AuthGatewayError(
      'ALG_MISMATCH',
      \`Token alg \${header.alg} does not match JWK alg \${key.alg}\`,
    );
  }

  const signingInput = \`\${headerB64}.\${payloadB64}\`;
  const signature = Buffer.from(
    signatureB64.replace(/-/g, '+').replace(/_/g, '/'),
    'base64',
  );
  const verified = crypto.verify(
    'RSA-SHA256',
    Buffer.from(signingInput, 'utf8'),
    key.publicKeyPem,
    signature,
  );
  if (!verified) {
    throw new AuthGatewayError('INVALID_SIGNATURE', 'Cryptographic signature verification failed');
  }

  const claims = decodeBase64UrlJson<JwtClaims>(payloadB64);
  const nowSec = Math.floor(Date.now() / 1000);
  const skew = options.clockSkewSeconds ?? 30;

  if (claims.exp + skew <= nowSec) {
    throw new TokenExpiredError(claims.exp);
  }
  if (claims.iss !== options.expectedIssuer || claims.aud !== options.expectedAudience) {
    throw new AuthGatewayError('CLAIMS_REJECTED', 'Issuer or audience claim mismatch', 403);
  }

  return claims;
}
`,
  ),

  makeFile(
    'src/middleware.ts',
    'code',
    'typescript',
    `import { AuthGatewayError } from './errors.ts';
import type { JwksCache } from './jwks-cache.ts';
import { verifyBearerJwt, type JwtClaims, type VerifyOptions } from './jwt.ts';

export interface GatewayRequest {
  headers: Record<string, string | undefined>;
  ip: string;
}

export interface AuthContext {
  claims: JwtClaims;
  requiredScopes: string[];
}

export async function authenticateRequest(
  req: GatewayRequest,
  jwks: JwksCache,
  verifyOptions: VerifyOptions,
  requiredScopes: string[] = [],
): Promise<AuthContext> {
  const authHeader = req.headers.authorization ?? req.headers.Authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new AuthGatewayError('MISSING_BEARER', 'Authorization Bearer token is required');
  }

  const token = authHeader.slice('Bearer '.length).trim();
  const claims = await verifyBearerJwt(token, jwks, verifyOptions);

  if (requiredScopes.length > 0) {
    const granted = new Set((claims.scope ?? '').split(/\\s+/).filter(Boolean));
    const missing = requiredScopes.filter((s) => !granted.has(s));
    if (missing.length > 0) {
      throw new AuthGatewayError(
        'INSUFFICIENT_SCOPE',
        \`Missing required scopes: \${missing.join(', ')}\`,
        403,
      );
    }
  }

  return { claims, requiredScopes };
}
`,
  ),

  makeFile(
    'tests/jwks-rotation.test.ts',
    'test',
    'typescript',
    `import { describe, it, expect, vi } from 'vitest';
import { JwksCache, type JwkKey } from '../src/jwks-cache.ts';
import { UnknownKeyIdError } from '../src/errors.ts';

describe('JwksCache key rotation and cooldown protection', () => {
  it('coalesces concurrent refreshes and throttles repeated unknown-kid lookups', async () => {
    const keys: JwkKey[] = [{ kid: 'k-2026-11', alg: 'RS256', publicKeyPem: 'PEM_1' }];
    const fetchKeys = vi.fn(async () => keys);
    const cache = new JwksCache({ fetchKeys }, 300_000, 15_000);

    // Concurrent reads for k-2026-11 coalesce into 1 upstream fetch
    const [a, b] = await Promise.all([cache.getKey('k-2026-11'), cache.getKey('k-2026-11')]);
    expect(a.kid).toBe('k-2026-11');
    expect(b.kid).toBe('k-2026-11');
    expect(fetchKeys).toHaveBeenCalledTimes(1);

    // Immediate unknown kid is blocked by 15s minRefreshCooldownMs
    await expect(cache.getKey('k-rotated-new')).rejects.toBeInstanceOf(UnknownKeyIdError);
    expect(fetchKeys).toHaveBeenCalledTimes(1);
  });
});
`,
  ),

  makeFile(
    'docs/security-model.md',
    'docs',
    'markdown',
    `# Veritas Auth Gateway Security Model

## Algorithm Confusion Protection

\`verifyBearerJwt\` explicitly rejects \`alg: "none"\` tokens and validates that the token header \`alg\` strictly matches the pinned \`alg\` property on the fetched JWK before running \`crypto.verify\`.

## Key Rotation & Cache Stampede Guard

\`JwksCache\` enforces two protections against upstream IdP outages and kid-enumeration attacks:
1. **In-flight Coalescing**: Concurrent callers awaiting a refresh share a single \`inflightRefresh\` promise.
2. **Refresh Cooldown**: Forced refreshes triggered by an unknown \`kid\` are rate-limited by \`minRefreshCooldownMs\` (default 15,000 ms). During an unannounced IdP key rotation within 15 seconds of a prior refresh, valid newly issued tokens will briefly fail with \`UNKNOWN_KID\` until the cooldown window elapses.
`,
  ),

  makeFile(
    'logs/key-rotation-failure.log',
    'logs',
    'log',
    `2026-11-18T14:00:02.011Z INFO  [jwks-cache] Cache TTL expired; refreshed 2 keys (k-2026-10, k-2026-11)
2026-11-18T14:00:08.442Z WARN  [auth-gw] Upstream IdP began signing with unannounced kid=k-2026-12 (6.4s after last refresh)
2026-11-18T14:00:08.445Z ERROR [auth-gw] UnknownKeyIdError: Signing key 'k-2026-12' not found in active JWKS cache
    at JwksCache.getKey (src/jwks-cache.ts:40:13)
    at verifyBearerJwt (src/jwt.ts:44:15)
    at authenticateRequest (src/middleware.ts:24:18)
2026-11-18T14:00:17.102Z INFO  [jwks-cache] Cooldown elapsed (>15000ms); fetched k-2026-12 and restored 200 OK traffic
`,
  ),
];

const veritasEvalQuestions: EvalQuestion[] = [
  {
    id: 'va-eval-1',
    repoId: 'veritas-auth',
    question:
      'Why did newly issued tokens with kid=k-2026-12 fail for ~9 seconds at 14:00:08Z before recovering at 14:00:17Z?',
    category: 'bug_root_cause',
    expectedTargets: [
      {
        filePath: 'logs/key-rotation-failure.log',
        ...findSpan(veritasFiles, 'logs/key-rotation-failure.log', 'Upstream IdP began signing', 'restored 200 OK'),
        sourceType: 'logs',
        description: 'Log timeline showing rotation 6.4s after refresh and recovery after 15s cooldown',
      },
      {
        filePath: 'src/jwks-cache.ts',
        ...findSpan(veritasFiles, 'src/jwks-cache.ts', 'const canForceRefresh', 'throw new UnknownKeyIdError'),
        sourceType: 'code',
        description: 'Cooldown gate in JwksCache.getKey blocking forced refresh within minRefreshCooldownMs',
      },
      {
        filePath: 'docs/security-model.md',
        ...findSpan(veritasFiles, 'docs/security-model.md', 'Refresh Cooldown', 'cooldown window elapses'),
        sourceType: 'docs',
        description: 'Security doc explaining intentional 15s unknown-kid refresh cooldown',
      },
    ],
  },
  {
    id: 'va-eval-2',
    repoId: 'veritas-auth',
    question:
      'How does verifyBearerJwt prevent algorithm confusion attacks and validate token signatures?',
    category: 'architecture',
    expectedTargets: [
      {
        filePath: 'src/jwt.ts',
        ...findSpan(veritasFiles, 'src/jwt.ts', "if (!header.alg || header.alg === 'none')", 'ALG_MISMATCH'),
        sourceType: 'code',
        description: 'Rejection of none algorithm and verification that header.alg matches key.alg',
      },
      {
        filePath: 'src/jwt.ts',
        ...findSpan(veritasFiles, 'src/jwt.ts', 'const verified = crypto.verify', 'INVALID_SIGNATURE'),
        sourceType: 'code',
        description: 'RSA-SHA256 signature verification using pinned key.publicKeyPem',
      },
      {
        filePath: 'docs/security-model.md',
        ...findSpan(veritasFiles, 'docs/security-model.md', '## Algorithm Confusion Protection', 'crypto.verify'),
        sourceType: 'docs',
        description: 'Security model doc detailing alg validation',
      },
    ],
  },
  {
    id: 'va-eval-3',
    repoId: 'veritas-auth',
    question:
      'What test verifies that JwksCache coalesces concurrent fetches and throttles immediate unknown-kid refreshes?',
    category: 'test_coverage',
    expectedTargets: [
      {
        filePath: 'tests/jwks-rotation.test.ts',
        ...findSpan(veritasFiles, 'tests/jwks-rotation.test.ts', "it('coalesces concurrent refreshes", 'toHaveBeenCalledTimes(1)'),
        sourceType: 'test',
        description: 'Test asserting single upstream fetch on concurrent getKey and UnknownKeyIdError during cooldown',
      },
      {
        filePath: 'src/jwks-cache.ts',
        ...findSpan(veritasFiles, 'src/jwks-cache.ts', 'private async refresh', 'return this.inflightRefresh'),
        sourceType: 'code',
        description: 'inflightRefresh promise coalescing logic',
      },
    ],
  },
];

export const BUNDLED_REPOS: Record<string, BundledRepo> = {
  'chronos-queue': {
    id: 'chronos-queue',
    name: 'chronos-queue',
    description:
      'Distributed TypeScript task queue with fencing-token leases, equal-jitter exponential backoff, DLQ retention, and incident logs.',
    origin: 'bundled',
    files: chronosFiles,
    evalQuestions: chronosEvalQuestions,
  },
  'veritas-auth': {
    id: 'veritas-auth',
    name: 'veritas-auth',
    description:
      'Stateless JWT & JWKS authentication gateway with algorithm-confusion guards, stampede coalescing, and rotation incident logs.',
    origin: 'bundled',
    files: veritasFiles,
    evalQuestions: veritasEvalQuestions,
  },
};
