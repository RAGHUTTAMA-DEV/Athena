import * as dotenv from 'dotenv';
dotenv.config();

import { randomBytes } from 'node:crypto';
import { createStorage, InitializedStorage } from '../storage/storeFactory.js';
import { DurableRunQueue, QueuedRunJob } from './services/durableQueue.js';
import { Agent } from '../runtime/agent.js';
import { DEFAULT_AGENT_PROMPT } from '../prompts/index.js';
import { logger } from '../observability/logger.js';

export interface RunWorkerOptions {
  workerId?: string;
  concurrency?: number;
  pollIntervalMs?: number;
  leaseMs?: number;
  runTimeoutMs?: number;
  executor: (job: QueuedRunJob) => Promise<void>;
}

/**
 * Background worker that claims queued runs from DurableRunQueue with leases,
 * renews heartbeats, and supports graceful drain (R2).
 */
export class RunWorker {
  public readonly workerId: string;
  private concurrency: number;
  private pollIntervalMs: number;
  private leaseMs: number;
  private runTimeoutMs: number;
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private activeJobs: Set<Promise<void>> = new Set();

  constructor(
    private queue: DurableRunQueue,
    private options: RunWorkerOptions
  ) {
    this.workerId = options.workerId || `worker_${process.pid}_${randomBytes(3).toString('hex')}`;
    this.concurrency = options.concurrency ?? parseInt(process.env.WORKER_CONCURRENCY || '4', 10);
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.leaseMs = options.leaseMs ?? 60_000;
    this.runTimeoutMs = options.runTimeoutMs ?? 300_000;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const loop = async () => {
      if (!this.running) return;
      try {
        await this.tick();
      } catch (err: any) {
        logger.error({ err: err?.message || err, workerId: this.workerId }, 'worker_tick_error');
      }
      if (this.running) {
        this.timer = setTimeout(loop, this.pollIntervalMs);
      }
    };
    loop();
  }

  async tick(): Promise<number> {
    let claimedCount = 0;
    while (this.activeJobs.size < this.concurrency) {
      const job = await this.queue.claimNext(this.workerId, this.leaseMs);
      if (!job) break;
      claimedCount++;
      const p = this.processJob(job).finally(() => {
        this.activeJobs.delete(p);
      });
      this.activeJobs.add(p);
    }
    return claimedCount;
  }

  private async processJob(job: QueuedRunJob): Promise<void> {
    const hbInterval = Math.max(1000, Math.floor(this.leaseMs / 3));
    const hb = setInterval(() => {
      this.queue.heartbeat(job.id, this.workerId, this.leaseMs).catch(() => {});
    }, hbInterval);

    let timeoutTimer: NodeJS.Timeout | undefined;
    try {
      const execPromise = this.options.executor(job);
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timeoutTimer = setTimeout(() => {
          reject(new Error(`Worker job ${job.id} timed out after ${this.runTimeoutMs}ms`));
        }, this.runTimeoutMs);
      });
      await Promise.race([execPromise, timeoutPromise]);
      await this.queue.complete(job.id, this.workerId);
    } catch (err: any) {
      await this.queue.fail(job.id, this.workerId, err?.message || 'Worker execution failed');
    } finally {
      clearInterval(hb);
      if (timeoutTimer) clearTimeout(timeoutTimer);
    }
  }

  async stop(drainTimeoutMs = 30_000): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.activeJobs.size > 0) {
      await Promise.race([
        Promise.allSettled(Array.from(this.activeJobs)),
        new Promise<void>((resolve) => setTimeout(resolve, drainTimeoutMs))
      ]);
    }
  }
}

async function startStandaloneWorker() {
  const storage: InitializedStorage = await createStorage();
  const queue = new DurableRunQueue({
    sqliteDb: storage.sqliteDb,
    pgPool: storage.postgresDb?.getPool?.()
  });
  const agent = new Agent({
    provider: (process.env.LLM_PROVIDER as any) || 'gemini',
    modelName: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    maxTurns: parseInt(process.env.MAX_TURNS || '20', 10),
    systemPrompt: DEFAULT_AGENT_PROMPT,
    soulPath: './SOUL.md',
    storage
  });
  await agent.init();

  const worker = new RunWorker(queue, {
    executor: async (job) => {
      await storage.stores.run.update(job.runId, { status: 'running' });
      try {
        const answer = await agent.run(job.payload?.content || '', [], {
          sessionId: job.sessionId,
          runId: job.runId
        });
        await storage.stores.run.update(job.runId, { status: 'completed', finalResponse: answer });
      } catch (err: any) {
        await storage.stores.run.update(job.runId, { status: 'failed', error: err?.message || 'Run failed' });
        throw err;
      }
    }
  });

  worker.start();
  logger.info({ workerId: worker.workerId, driver: storage.driver }, 'athena_worker_started');

  const shutdown = async (signal: string) => {
    logger.info({ signal, workerId: worker.workerId }, 'athena_worker_draining');
    await worker.stop(30_000);
    await storage.close();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

const isMainModule =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('worker.js') || process.argv[1].endsWith('worker.ts'));

if (isMainModule) {
  startStandaloneWorker().catch((err) => {
    console.error('Worker failed to start:', err);
    process.exit(1);
  });
}
