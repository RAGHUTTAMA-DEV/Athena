import { createHash, randomBytes } from 'node:crypto';
import { ParticipantRole } from '../communication/channelTypes.js';

export interface PairingRequestRecord {
  id: string;
  channel: string;
  externalUserId: string;
  codeHash: string;
  status: 'pending' | 'approved' | 'expired';
  lastNotifiedAt: number;
  createdAt: number;
  expiresAt: number;
}

export interface PairingBackend {
  sqliteDb?: any;
  pgPool?: any;
}

const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ONE_HOUR_MS = 60 * 60 * 1000;

export function hashPairingCode(code: string): string {
  return createHash('sha256').update(code.trim().toUpperCase(), 'utf8').digest('hex');
}

export function generatePairingCode(length = 8): string {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += PAIRING_ALPHABET[bytes[i] % PAIRING_ALPHABET.length];
  }
  return out;
}

/**
 * Manages pairing requests and channel allowlist for unknown senders (S3).
 * Supports SQLite, Postgres, or an in-memory fallback for unit tests.
 */
export class PairingManager {
  private memRequests: Map<string, PairingRequestRecord> = new Map();
  private memAllowlist: Map<string, { role: ParticipantRole; approvedAt: number }> = new Map();
  private ttlMs: number;
  private rateLimitMs: number;

  constructor(
    private backend?: PairingBackend,
    options?: { ttlMs?: number; rateLimitMs?: number }
  ) {
    this.ttlMs = options?.ttlMs ?? ONE_HOUR_MS;
    this.rateLimitMs = options?.rateLimitMs ?? ONE_HOUR_MS;
  }

  private allowKey(channel: string, externalUserId: string): string {
    return `${channel}:${externalUserId}`;
  }

  async getAllowlistedRole(channel: string, externalUserId: string): Promise<ParticipantRole | null> {
    if (this.backend?.sqliteDb) {
      try {
        const row = await this.backend.sqliteDb.get(
          `SELECT role FROM channel_allowlist WHERE channel = ? AND external_user_id = ?`,
          channel,
          externalUserId
        );
        return row ? (row.role as ParticipantRole) : null;
      } catch {
        // Table may not exist in legacy unmigrated DBs; fall through
      }
    }
    if (this.backend?.pgPool) {
      try {
        const res = await this.backend.pgPool.query(
          `SELECT role FROM channel_allowlist WHERE channel = $1 AND external_user_id = $2`,
          [channel, externalUserId]
        );
        return res.rows[0] ? (res.rows[0].role as ParticipantRole) : null;
      } catch {}
    }
    return this.memAllowlist.get(this.allowKey(channel, externalUserId))?.role ?? null;
  }

  async addToAllowlist(channel: string, externalUserId: string, role: ParticipantRole = 'collaborator'): Promise<void> {
    const now = Date.now();
    if (this.backend?.sqliteDb) {
      try {
        await this.backend.sqliteDb.run(
          `INSERT INTO channel_allowlist (channel, external_user_id, role, approved_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(channel, external_user_id) DO UPDATE SET role = excluded.role, approved_at = excluded.approved_at`,
          channel,
          externalUserId,
          role,
          now
        );
        return;
      } catch {}
    }
    if (this.backend?.pgPool) {
      try {
        await this.backend.pgPool.query(
          `INSERT INTO channel_allowlist (channel, external_user_id, role, approved_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT(channel, external_user_id) DO UPDATE SET role = EXCLUDED.role, approved_at = EXCLUDED.approved_at`,
          [channel, externalUserId, role, now]
        );
        return;
      } catch {}
    }
    this.memAllowlist.set(this.allowKey(channel, externalUserId), { role, approvedAt: now });
  }

  async createOrGetPendingCode(
    channel: string,
    externalUserId: string,
    now = Date.now()
  ): Promise<{ code?: string; rateLimited: boolean; request: PairingRequestRecord }> {
    const existing = await this.findActivePending(channel, externalUserId, now);
    if (existing && now - existing.lastNotifiedAt < this.rateLimitMs) {
      return { rateLimited: true, request: existing };
    }

    const code = generatePairingCode(8);
    const codeHash = hashPairingCode(code);
    const record: PairingRequestRecord = {
      id: `pair_${now}_${randomBytes(4).toString('hex')}`,
      channel,
      externalUserId,
      codeHash,
      status: 'pending',
      lastNotifiedAt: now,
      createdAt: now,
      expiresAt: now + this.ttlMs
    };

    if (this.backend?.sqliteDb) {
      try {
        // Expire any previous pending requests for this sender
        await this.backend.sqliteDb.run(
          `UPDATE pairing_requests SET status = 'expired' WHERE channel = ? AND external_user_id = ? AND status = 'pending'`,
          channel,
          externalUserId
        );
        await this.backend.sqliteDb.run(
          `INSERT INTO pairing_requests (id, channel, external_user_id, code_hash, status, last_notified_at, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          record.id,
          record.channel,
          record.externalUserId,
          record.codeHash,
          record.status,
          record.lastNotifiedAt,
          record.createdAt,
          record.expiresAt
        );
        return { code, rateLimited: false, request: record };
      } catch {}
    }

    if (this.backend?.pgPool) {
      try {
        await this.backend.pgPool.query(
          `UPDATE pairing_requests SET status = 'expired' WHERE channel = $1 AND external_user_id = $2 AND status = 'pending'`,
          [channel, externalUserId]
        );
        await this.backend.pgPool.query(
          `INSERT INTO pairing_requests (id, channel, external_user_id, code_hash, status, last_notified_at, created_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [record.id, record.channel, record.externalUserId, record.codeHash, record.status, record.lastNotifiedAt, record.createdAt, record.expiresAt]
        );
        return { code, rateLimited: false, request: record };
      } catch {}
    }

    for (const r of this.memRequests.values()) {
      if (r.channel === channel && r.externalUserId === externalUserId && r.status === 'pending') {
        r.status = 'expired';
      }
    }
    this.memRequests.set(record.id, record);
    return { code, rateLimited: false, request: record };
  }

  private async findActivePending(channel: string, externalUserId: string, now: number): Promise<PairingRequestRecord | null> {
    if (this.backend?.sqliteDb) {
      try {
        const row = await this.backend.sqliteDb.get(
          `SELECT * FROM pairing_requests WHERE channel = ? AND external_user_id = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at DESC LIMIT 1`,
          channel,
          externalUserId,
          now
        );
        return row ? this.mapRow(row) : null;
      } catch {}
    }
    if (this.backend?.pgPool) {
      try {
        const res = await this.backend.pgPool.query(
          `SELECT * FROM pairing_requests WHERE channel = $1 AND external_user_id = $2 AND status = 'pending' AND expires_at > $3 ORDER BY created_at DESC LIMIT 1`,
          [channel, externalUserId, now]
        );
        return res.rows[0] ? this.mapRow(res.rows[0]) : null;
      } catch {}
    }
    for (const r of this.memRequests.values()) {
      if (r.channel === channel && r.externalUserId === externalUserId && r.status === 'pending' && r.expiresAt > now) {
        return r;
      }
    }
    return null;
  }

  async listPending(now = Date.now()): Promise<PairingRequestRecord[]> {
    if (this.backend?.sqliteDb) {
      try {
        const rows = await this.backend.sqliteDb.all(
          `SELECT * FROM pairing_requests WHERE status = 'pending' AND expires_at > ? ORDER BY created_at DESC`,
          now
        );
        return rows.map((r: any) => this.mapRow(r));
      } catch {}
    }
    if (this.backend?.pgPool) {
      try {
        const res = await this.backend.pgPool.query(
          `SELECT * FROM pairing_requests WHERE status = 'pending' AND expires_at > $1 ORDER BY created_at DESC`,
          [now]
        );
        return res.rows.map((r: any) => this.mapRow(r));
      } catch {}
    }
    return Array.from(this.memRequests.values()).filter((r) => r.status === 'pending' && r.expiresAt > now);
  }

  async approve(
    channel: string,
    code: string,
    role: ParticipantRole = 'collaborator',
    now = Date.now()
  ): Promise<{ ok: boolean; externalUserId?: string; role?: ParticipantRole; reason?: string }> {
    const codeHash = hashPairingCode(code);

    if (this.backend?.sqliteDb) {
      try {
        const row = await this.backend.sqliteDb.get(
          `SELECT * FROM pairing_requests WHERE channel = ? AND code_hash = ? LIMIT 1`,
          channel,
          codeHash
        );
        if (!row) return { ok: false, reason: 'Invalid pairing code' };
        if (row.status !== 'pending') return { ok: false, reason: `Pairing code already ${row.status}` };
        if (Number(row.expires_at) <= now) {
          await this.backend.sqliteDb.run(`UPDATE pairing_requests SET status = 'expired' WHERE id = ?`, row.id);
          return { ok: false, reason: 'Pairing code expired' };
        }
        await this.backend.sqliteDb.run(`UPDATE pairing_requests SET status = 'approved' WHERE id = ?`, row.id);
        await this.addToAllowlist(channel, row.external_user_id, role);
        return { ok: true, externalUserId: row.external_user_id, role };
      } catch {}
    }

    if (this.backend?.pgPool) {
      try {
        const res = await this.backend.pgPool.query(
          `SELECT * FROM pairing_requests WHERE channel = $1 AND code_hash = $2 LIMIT 1`,
          [channel, codeHash]
        );
        const row = res.rows[0];
        if (!row) return { ok: false, reason: 'Invalid pairing code' };
        if (row.status !== 'pending') return { ok: false, reason: `Pairing code already ${row.status}` };
        if (Number(row.expires_at) <= now) {
          await this.backend.pgPool.query(`UPDATE pairing_requests SET status = 'expired' WHERE id = $1`, [row.id]);
          return { ok: false, reason: 'Pairing code expired' };
        }
        await this.backend.pgPool.query(`UPDATE pairing_requests SET status = 'approved' WHERE id = $1`, [row.id]);
        await this.addToAllowlist(channel, row.external_user_id, role);
        return { ok: true, externalUserId: row.external_user_id, role };
      } catch {}
    }

    for (const r of this.memRequests.values()) {
      if (r.channel === channel && r.codeHash === codeHash) {
        if (r.status !== 'pending') return { ok: false, reason: `Pairing code already ${r.status}` };
        if (r.expiresAt <= now) {
          r.status = 'expired';
          return { ok: false, reason: 'Pairing code expired' };
        }
        r.status = 'approved';
        await this.addToAllowlist(channel, r.externalUserId, role);
        return { ok: true, externalUserId: r.externalUserId, role };
      }
    }
    return { ok: false, reason: 'Invalid pairing code' };
  }

  private mapRow(row: any): PairingRequestRecord {
    return {
      id: row.id,
      channel: row.channel,
      externalUserId: row.external_user_id,
      codeHash: row.code_hash,
      status: row.status,
      lastNotifiedAt: Number(row.last_notified_at),
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at)
    };
  }
}
