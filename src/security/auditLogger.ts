import { randomBytes } from 'node:crypto';

export type AuditEventType =
  | 'approval_decision'
  | 'policy_denial'
  | 'pairing_approved'
  | 'key_rotation'
  | 'memory_deleted'
  | 'workspace_purged';

export interface AuditRecord {
  id: string;
  eventType: AuditEventType;
  actor: string;
  target?: string;
  details?: Record<string, any>;
  createdAt: number;
}

/**
 * Append-only audit log for security-sensitive operations (R10).
 */
export class AuditLogger {
  private memLogs: AuditRecord[] = [];

  constructor(private backend?: { sqliteDb?: any; pgPool?: any }) {}

  async log(
    eventType: AuditEventType,
    actor: string,
    target?: string,
    details?: Record<string, any>
  ): Promise<AuditRecord> {
    const now = Date.now();
    const id = `aud_${now}_${randomBytes(4).toString('hex')}`;
    const record: AuditRecord = { id, eventType, actor, target, details, createdAt: now };

    if (this.backend?.sqliteDb) {
      try {
        await this.backend.sqliteDb.run(
          `INSERT INTO audit_logs (id, event_type, actor, target, details, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
          id,
          eventType,
          actor,
          target ?? null,
          details ? JSON.stringify(details) : null,
          now
        );
        return record;
      } catch {}
    }

    if (this.backend?.pgPool) {
      try {
        await this.backend.pgPool.query(
          `INSERT INTO audit_logs (id, event_type, actor, target, details, created_at) VALUES ($1, $2, $3, $4, $5, $6)`,
          [id, eventType, actor, target ?? null, details ? JSON.stringify(details) : null, now]
        );
        return record;
      } catch {}
    }

    this.memLogs.push(record);
    return record;
  }

  async list(limit = 100): Promise<AuditRecord[]> {
    if (this.backend?.sqliteDb) {
      try {
        const rows = await this.backend.sqliteDb.all(
          `SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?`,
          limit
        );
        return rows.map((r: any) => ({
          id: r.id,
          eventType: r.event_type,
          actor: r.actor,
          target: r.target ?? undefined,
          details: r.details ? JSON.parse(r.details) : undefined,
          createdAt: Number(r.created_at)
        }));
      } catch {}
    }
    if (this.backend?.pgPool) {
      try {
        const res = await this.backend.pgPool.query(
          `SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT $1`,
          [limit]
        );
        return res.rows.map((r: any) => ({
          id: r.id,
          eventType: r.event_type,
          actor: r.actor,
          target: r.target ?? undefined,
          details: r.details ? JSON.parse(r.details) : undefined,
          createdAt: Number(r.created_at)
        }));
      } catch {}
    }
    return this.memLogs.slice(-limit).reverse();
  }
}
