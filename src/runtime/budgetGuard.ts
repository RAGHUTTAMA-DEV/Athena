import { budgetExceededTotal } from '../observability/metrics.js';

export interface BudgetLimits {
  dailyTokensPerKey: number;
  dailyCostUsdPerKey: number;
  maxRequestsPerSessionDay: number;
}

export interface BudgetCheckResult {
  allowed: boolean;
  reason?: string;
  retryAfterSeconds?: number;
}

export class BudgetExceededError extends Error {
  public readonly code = 'BUDGET_EXCEEDED';
  public readonly statusCode = 429;
  public readonly retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds = 3600) {
    super(message);
    this.name = 'BudgetExceededError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function getUtcDayKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function secondsUntilUtcMidnight(now = Date.now()): number {
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0);
  return Math.max(60, Math.ceil((next - now) / 1000));
}

/**
 * Enforces per-API-key daily token/cost caps, per-session limits,
 * and a global kill switch (R8).
 */
export class BudgetGuard {
  private memUsage: Map<string, { tokens: number; costUsd: number; requests: number }> = new Map();
  private limits: BudgetLimits;

  constructor(
    private backend?: { sqliteDb?: any; pgPool?: any },
    limits?: Partial<BudgetLimits>
  ) {
    this.limits = {
      dailyTokensPerKey: limits?.dailyTokensPerKey ?? parseInt(process.env.ATHENA_DAILY_TOKEN_CAP || '2000000', 10),
      dailyCostUsdPerKey: limits?.dailyCostUsdPerKey ?? parseFloat(process.env.ATHENA_DAILY_COST_CAP_USD || '25'),
      maxRequestsPerSessionDay: limits?.maxRequestsPerSessionDay ?? parseInt(process.env.ATHENA_SESSION_DAILY_RUN_CAP || '500', 10)
    };
  }

  async checkAndConsume(scopeKey: string, sessionId?: string): Promise<BudgetCheckResult> {
    if (process.env.ATHENA_KILL_SWITCH === '1') {
      budgetExceededTotal.inc({ scope: 'global_kill_switch' });
      return {
        allowed: false,
        reason: 'Global kill switch (ATHENA_KILL_SWITCH=1) is active.',
        retryAfterSeconds: 300
      };
    }

    const dayKey = getUtcDayKey();
    const retryAfter = secondsUntilUtcMidnight();

    const keyUsage = await this.getUsage(`key:${scopeKey}`, dayKey);
    if (keyUsage.tokens >= this.limits.dailyTokensPerKey) {
      budgetExceededTotal.inc({ scope: 'key_tokens' });
      return {
        allowed: false,
        reason: `Daily token budget exceeded for key (${keyUsage.tokens}/${this.limits.dailyTokensPerKey}).`,
        retryAfterSeconds: retryAfter
      };
    }
    if (keyUsage.costUsd >= this.limits.dailyCostUsdPerKey) {
      budgetExceededTotal.inc({ scope: 'key_cost' });
      return {
        allowed: false,
        reason: `Daily cost budget exceeded for key ($${keyUsage.costUsd.toFixed(4)}/$${this.limits.dailyCostUsdPerKey}).`,
        retryAfterSeconds: retryAfter
      };
    }

    if (sessionId) {
      const sessUsage = await this.getUsage(`session:${sessionId}`, dayKey);
      if (sessUsage.requests >= this.limits.maxRequestsPerSessionDay) {
        budgetExceededTotal.inc({ scope: 'session_requests' });
        return {
          allowed: false,
          reason: `Daily session run cap exceeded (${sessUsage.requests}/${this.limits.maxRequestsPerSessionDay}).`,
          retryAfterSeconds: retryAfter
        };
      }
      await this.recordUsage(`session:${sessionId}`, 0, 0, 1, dayKey);
    }

    await this.recordUsage(`key:${scopeKey}`, 0, 0, 1, dayKey);
    return { allowed: true };
  }

  async recordUsage(
    scopeKey: string,
    tokensDelta: number,
    costUsdDelta: number,
    requestsDelta = 0,
    dayKey = getUtcDayKey()
  ): Promise<void> {
    const now = Date.now();
    if (this.backend?.sqliteDb) {
      try {
        await this.backend.sqliteDb.run(
          `INSERT INTO budget_usage (scope_key, day_key, tokens_used, cost_usd, requests_count, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope_key, day_key) DO UPDATE SET
             tokens_used = tokens_used + excluded.tokens_used,
             cost_usd = cost_usd + excluded.cost_usd,
             requests_count = requests_count + excluded.requests_count,
             updated_at = excluded.updated_at`,
          scopeKey,
          dayKey,
          tokensDelta,
          costUsdDelta,
          requestsDelta,
          now
        );
        return;
      } catch {}
    }

    if (this.backend?.pgPool) {
      try {
        await this.backend.pgPool.query(
          `INSERT INTO budget_usage (scope_key, day_key, tokens_used, cost_usd, requests_count, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT(scope_key, day_key) DO UPDATE SET
             tokens_used = budget_usage.tokens_used + EXCLUDED.tokens_used,
             cost_usd = budget_usage.cost_usd + EXCLUDED.cost_usd,
             requests_count = budget_usage.requests_count + EXCLUDED.requests_count,
             updated_at = EXCLUDED.updated_at`,
          [scopeKey, dayKey, tokensDelta, costUsdDelta, requestsDelta, now]
        );
        return;
      } catch {}
    }

    const memKey = `${scopeKey}:${dayKey}`;
    const cur = this.memUsage.get(memKey) || { tokens: 0, costUsd: 0, requests: 0 };
    cur.tokens += tokensDelta;
    cur.costUsd += costUsdDelta;
    cur.requests += requestsDelta;
    this.memUsage.set(memKey, cur);
  }

  async getUsage(scopeKey: string, dayKey = getUtcDayKey()): Promise<{ tokens: number; costUsd: number; requests: number }> {
    if (this.backend?.sqliteDb) {
      try {
        const row = await this.backend.sqliteDb.get(
          `SELECT tokens_used, cost_usd, requests_count FROM budget_usage WHERE scope_key = ? AND day_key = ?`,
          scopeKey,
          dayKey
        );
        if (row) {
          return {
            tokens: Number(row.tokens_used || 0),
            costUsd: Number(row.cost_usd || 0),
            requests: Number(row.requests_count || 0)
          };
        }
        return { tokens: 0, costUsd: 0, requests: 0 };
      } catch {}
    }

    if (this.backend?.pgPool) {
      try {
        const res = await this.backend.pgPool.query(
          `SELECT tokens_used, cost_usd, requests_count FROM budget_usage WHERE scope_key = $1 AND day_key = $2`,
          [scopeKey, dayKey]
        );
        if (res.rows[0]) {
          return {
            tokens: Number(res.rows[0].tokens_used || 0),
            costUsd: Number(res.rows[0].cost_usd || 0),
            requests: Number(res.rows[0].requests_count || 0)
          };
        }
        return { tokens: 0, costUsd: 0, requests: 0 };
      } catch {}
    }

    return this.memUsage.get(`${scopeKey}:${dayKey}`) || { tokens: 0, costUsd: 0, requests: 0 };
  }
}
