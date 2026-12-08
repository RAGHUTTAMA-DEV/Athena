import { randomBytes } from 'node:crypto';
import { ObfuscationDetector } from '../security/obfuscationDetector.js';
import { ToolRiskLevel } from '../tools/toolTypes.js';

export type ApprovalRuleDecision = 'allow' | 'deny';
export type ApprovalRuleScope = 'workspace' | 'global';

export interface ApprovalRule {
  id: string;
  tool: string;
  pattern: string;
  scope: ApprovalRuleScope;
  decision: ApprovalRuleDecision;
  createdAt: number;
  expiresAt?: number;
}

const SHELL_CHAIN_OPERATORS = /[;&|`$<>]/;

/**
 * Persisted approval rules (F5).
 * Normalizes obfuscated commands before matching, blocks "always" on critical tools
 * or tainted runs, and prevents chained commands from matching simple allow patterns.
 */
export class ApprovalRulesStore {
  private memRules: ApprovalRule[] = [];

  constructor(private backend?: { sqliteDb?: any; pgPool?: any }) {}

  async addRule(input: {
    tool: string;
    pattern: string;
    scope?: ApprovalRuleScope;
    decision: ApprovalRuleDecision;
    riskLevel?: ToolRiskLevel;
    tainted?: boolean;
    expiresAt?: number;
  }): Promise<ApprovalRule> {
    if (input.decision === 'allow' && input.riskLevel === 'destructive') {
      throw new Error('Cannot create "always allow" rule for destructive/critical tools.');
    }
    if (input.decision === 'allow' && input.tainted) {
      throw new Error('Cannot create "always allow" rule from a tainted run.');
    }

    const now = Date.now();
    const rule: ApprovalRule = {
      id: `rule_${now}_${randomBytes(3).toString('hex')}`,
      tool: input.tool,
      pattern: input.pattern.trim(),
      scope: input.scope || 'workspace',
      decision: input.decision,
      createdAt: now,
      expiresAt: input.expiresAt
    };

    if (this.backend?.sqliteDb) {
      await this.backend.sqliteDb.run(
        `INSERT INTO approval_rules (id, tool, pattern, scope, decision, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        rule.id,
        rule.tool,
        rule.pattern,
        rule.scope,
        rule.decision,
        rule.createdAt,
        rule.expiresAt ?? null
      );
      return rule;
    }
    if (this.backend?.pgPool) {
      await this.backend.pgPool.query(
        `INSERT INTO approval_rules (id, tool, pattern, scope, decision, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [rule.id, rule.tool, rule.pattern, rule.scope, rule.decision, rule.createdAt, rule.expiresAt ?? null]
      );
      return rule;
    }

    this.memRules.push(rule);
    return rule;
  }

  async listRules(): Promise<ApprovalRule[]> {
    const now = Date.now();
    if (this.backend?.sqliteDb) {
      const rows = await this.backend.sqliteDb.all(
        `SELECT * FROM approval_rules WHERE expires_at IS NULL OR expires_at > ? ORDER BY created_at DESC`,
        now
      );
      return rows.map(this.mapRow);
    }
    if (this.backend?.pgPool) {
      const res = await this.backend.pgPool.query(
        `SELECT * FROM approval_rules WHERE expires_at IS NULL OR expires_at > $1 ORDER BY created_at DESC`,
        [now]
      );
      return res.rows.map(this.mapRow);
    }
    return this.memRules.filter((r) => !r.expiresAt || r.expiresAt > now);
  }

  async revokeRule(id: string): Promise<boolean> {
    if (this.backend?.sqliteDb) {
      const res = await this.backend.sqliteDb.run(`DELETE FROM approval_rules WHERE id = ?`, id);
      return (res?.changes ?? 0) > 0;
    }
    if (this.backend?.pgPool) {
      const res = await this.backend.pgPool.query(`DELETE FROM approval_rules WHERE id = $1`, [id]);
      return (res?.rowCount ?? 0) > 0;
    }
    const before = this.memRules.length;
    this.memRules = this.memRules.filter((r) => r.id !== id);
    return this.memRules.length < before;
  }

  async evaluate(
    tool: string,
    args: any,
    options?: { tainted?: boolean; riskLevel?: ToolRiskLevel }
  ): Promise<ApprovalRuleDecision | null> {
    const rawTarget = typeof args?.command === 'string' ? args.command : JSON.stringify(args || {});
    const obf = ObfuscationDetector.getInstance().analyze(rawTarget);
    const normalized = (obf.isObfuscated ? obf.decodedCommand : rawTarget).trim();

    const rules = (await this.listRules()).filter((r) => r.tool === tool || r.tool === '*');

    // Deny rules always win
    for (const r of rules) {
      if (r.decision === 'deny' && this.matchesPattern(normalized, r.pattern)) {
        return 'deny';
      }
    }

    // Tainted runs or critical/destructive tools never auto-allow via rules
    if (options?.tainted || options?.riskLevel === 'destructive') {
      return null;
    }

    for (const r of rules) {
      if (r.decision === 'allow') {
        // Prevent shell chaining from sneaking past a safe command allow rule
        if (SHELL_CHAIN_OPERATORS.test(normalized) && !SHELL_CHAIN_OPERATORS.test(r.pattern)) {
          continue;
        }
        if (this.matchesPattern(normalized, r.pattern)) {
          return 'allow';
        }
      }
    }

    return null;
  }

  private matchesPattern(candidate: string, pattern: string): boolean {
    if (pattern === '*') return true;
    return candidate === pattern || candidate.startsWith(`${pattern} `);
  }

  private mapRow(r: any): ApprovalRule {
    return {
      id: r.id,
      tool: r.tool,
      pattern: r.pattern,
      scope: r.scope,
      decision: r.decision,
      createdAt: Number(r.created_at),
      expiresAt: r.expires_at ? Number(r.expires_at) : undefined
    };
  }
}
