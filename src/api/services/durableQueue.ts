import { randomBytes } from 'node:crypto';

export interface QueuedRunJob {
  id: string;
  runId: string;
  sessionId: string;
  payload: any;
  status: 'queued' | 'running' | 'completed' | 'failed';
  workerId?: string;
  leaseExpiresAt?: number;
  attempts: number;
  idempotencyKey?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface QueueBackend {
  sqliteDb?: any;
  pgPool?: any;
}

/**
 * Durable DB-backed job queue for API/worker split (R2).
 * Supports SQLite and Postgres with lease-based claiming and crash-resume sweeping.
 */
export class DurableRunQueue {
  constructor(private backend: QueueBackend) {}

  async enqueue(input: {
    runId: string;
    sessionId: string;
    payload: any;
    idempotencyKey?: string;
  }): Promise<QueuedRunJob> {
    const now = Date.now();
    const id = `job_${now}_${randomBytes(4).toString('hex')}`;
    const payloadStr = JSON.stringify(input.payload);

    if (this.backend.sqliteDb) {
      if (input.idempotencyKey) {
        const existing = await this.backend.sqliteDb.get(
          `SELECT * FROM run_jobs WHERE idempotency_key = ? LIMIT 1`,
          input.idempotencyKey
        );
        if (existing) return this.mapRow(existing);
      }
      await this.backend.sqliteDb.run(
        `INSERT INTO run_jobs (id, run_id, session_id, payload, status, attempts, idempotency_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'queued', 0, ?, ?, ?)`,
        id,
        input.runId,
        input.sessionId,
        payloadStr,
        input.idempotencyKey ?? null,
        now,
        now
      );
      return {
        id,
        runId: input.runId,
        sessionId: input.sessionId,
        payload: input.payload,
        status: 'queued',
        attempts: 0,
        idempotencyKey: input.idempotencyKey,
        createdAt: now,
        updatedAt: now
      };
    }

    if (this.backend.pgPool) {
      if (input.idempotencyKey) {
        const existing = await this.backend.pgPool.query(
          `SELECT * FROM run_jobs WHERE idempotency_key = $1 LIMIT 1`,
          [input.idempotencyKey]
        );
        if (existing.rows[0]) return this.mapRow(existing.rows[0]);
      }
      await this.backend.pgPool.query(
        `INSERT INTO run_jobs (id, run_id, session_id, payload, status, attempts, idempotency_key, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'queued', 0, $5, $6, $7)`,
        [id, input.runId, input.sessionId, payloadStr, input.idempotencyKey ?? null, now, now]
      );
      return {
        id,
        runId: input.runId,
        sessionId: input.sessionId,
        payload: input.payload,
        status: 'queued',
        attempts: 0,
        idempotencyKey: input.idempotencyKey,
        createdAt: now,
        updatedAt: now
      };
    }

    throw new Error('DurableRunQueue requires sqliteDb or pgPool');
  }

  async reclaimExpired(now = Date.now()): Promise<number> {
    if (this.backend.sqliteDb) {
      const res = await this.backend.sqliteDb.run(
        `UPDATE run_jobs SET status = 'queued', worker_id = NULL, lease_expires_at = NULL, updated_at = ?
         WHERE status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?`,
        now,
        now
      );
      return res?.changes ?? 0;
    }
    if (this.backend.pgPool) {
      const res = await this.backend.pgPool.query(
        `UPDATE run_jobs SET status = 'queued', worker_id = NULL, lease_expires_at = NULL, updated_at = $1
         WHERE status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < $2`,
        [now, now]
      );
      return res?.rowCount ?? 0;
    }
    return 0;
  }

  async claimNext(workerId: string, leaseMs = 60_000, now = Date.now()): Promise<QueuedRunJob | null> {
    await this.reclaimExpired(now);
    const leaseExpiresAt = now + leaseMs;

    if (this.backend.sqliteDb) {
      const row = await this.backend.sqliteDb.get(
        `SELECT * FROM run_jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1`
      );
      if (!row) return null;
      const upd = await this.backend.sqliteDb.run(
        `UPDATE run_jobs SET status = 'running', worker_id = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ?
         WHERE id = ? AND status = 'queued'`,
        workerId,
        leaseExpiresAt,
        now,
        row.id
      );
      if (!upd || upd.changes === 0) return null;
      const updated = await this.backend.sqliteDb.get(`SELECT * FROM run_jobs WHERE id = ?`, row.id);
      return updated ? this.mapRow(updated) : null;
    }

    if (this.backend.pgPool) {
      const res = await this.backend.pgPool.query(
        `WITH next_job AS (
           SELECT id FROM run_jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED
         )
         UPDATE run_jobs j
         SET status = 'running', worker_id = $1, lease_expires_at = $2, attempts = attempts + 1, updated_at = $3
         FROM next_job
         WHERE j.id = next_job.id
         RETURNING j.*`,
        [workerId, leaseExpiresAt, now]
      );
      return res.rows[0] ? this.mapRow(res.rows[0]) : null;
    }

    return null;
  }

  async heartbeat(jobId: string, workerId: string, leaseMs = 60_000, now = Date.now()): Promise<boolean> {
    const leaseExpiresAt = now + leaseMs;
    if (this.backend.sqliteDb) {
      const res = await this.backend.sqliteDb.run(
        `UPDATE run_jobs SET lease_expires_at = ?, updated_at = ? WHERE id = ? AND worker_id = ? AND status = 'running'`,
        leaseExpiresAt,
        now,
        jobId,
        workerId
      );
      return (res?.changes ?? 0) > 0;
    }
    if (this.backend.pgPool) {
      const res = await this.backend.pgPool.query(
        `UPDATE run_jobs SET lease_expires_at = $1, updated_at = $2 WHERE id = $3 AND worker_id = $4 AND status = 'running'`,
        [leaseExpiresAt, now, jobId, workerId]
      );
      return (res?.rowCount ?? 0) > 0;
    }
    return false;
  }

  async complete(jobId: string, workerId: string, now = Date.now()): Promise<void> {
    if (this.backend.sqliteDb) {
      await this.backend.sqliteDb.run(
        `UPDATE run_jobs SET status = 'completed', lease_expires_at = NULL, updated_at = ? WHERE id = ? AND worker_id = ?`,
        now,
        jobId,
        workerId
      );
    } else if (this.backend.pgPool) {
      await this.backend.pgPool.query(
        `UPDATE run_jobs SET status = 'completed', lease_expires_at = NULL, updated_at = $1 WHERE id = $2 AND worker_id = $3`,
        [now, jobId, workerId]
      );
    }
  }

  async fail(jobId: string, workerId: string, error: string, now = Date.now()): Promise<void> {
    if (this.backend.sqliteDb) {
      await this.backend.sqliteDb.run(
        `UPDATE run_jobs SET status = 'failed', error = ?, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND worker_id = ?`,
        error,
        now,
        jobId,
        workerId
      );
    } else if (this.backend.pgPool) {
      await this.backend.pgPool.query(
        `UPDATE run_jobs SET status = 'failed', error = $1, lease_expires_at = NULL, updated_at = $2 WHERE id = $3 AND worker_id = $4`,
        [error, now, jobId, workerId]
      );
    }
  }

  async getJobByRunId(runId: string): Promise<QueuedRunJob | null> {
    if (this.backend.sqliteDb) {
      const row = await this.backend.sqliteDb.get(`SELECT * FROM run_jobs WHERE run_id = ? LIMIT 1`, runId);
      return row ? this.mapRow(row) : null;
    }
    if (this.backend.pgPool) {
      const res = await this.backend.pgPool.query(`SELECT * FROM run_jobs WHERE run_id = $1 LIMIT 1`, [runId]);
      return res.rows[0] ? this.mapRow(res.rows[0]) : null;
    }
    return null;
  }

  private mapRow(row: any): QueuedRunJob {
    let payload = row.payload;
    if (typeof payload === 'string') {
      try { payload = JSON.parse(payload); } catch {}
    }
    return {
      id: row.id,
      runId: row.run_id,
      sessionId: row.session_id,
      payload,
      status: row.status,
      workerId: row.worker_id ?? undefined,
      leaseExpiresAt: row.lease_expires_at ? Number(row.lease_expires_at) : undefined,
      attempts: Number(row.attempts ?? 0),
      idempotencyKey: row.idempotency_key ?? undefined,
      error: row.error ?? undefined,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }
}
