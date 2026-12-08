import { ToolRiskLevel } from '../tools/toolTypes.js';

export type TaintSourceType = 'web' | 'email' | 'file' | 'mcp' | 'subagent' | 'stranger';

export interface TaintSource {
  source: TaintSourceType;
  origin?: string;
  at: number;
}

export interface RunSecurityContext {
  tainted: boolean;
  taintSources: TaintSource[];
  hasPrivateData: boolean;
  egressAllowlist: string[];
}

export interface TaintEvalResult {
  action: 'allow' | 'require_confirmation' | 'deny';
  reason?: string;
  ruleId?: string;
}

const HIGH_RISK_TOOLS = new Set([
  'executeCommand',
  'terminalExec',
  'writeFile',
  'replaceFileContent',
  'deleteFile',
  'sendMessage',
  'computerAction',
  'browserNavigate',
  'browserAction',
  'webFetch'
]);

const EGRESS_TOOLS = new Set([
  'browserNavigate',
  'browserAction',
  'webFetch',
  'researchWeb'
]);

export function parseEgressAllowlist(raw?: string): string[] {
  const src = raw ?? process.env.ATHENA_EGRESS_ALLOWLIST ?? '';
  return src
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function isDomainAllowlisted(urlStr: string, allowlist: string[]): boolean {
  if (!allowlist || allowlist.length === 0) return false;
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    return allowlist.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

export class TaintTracker {
  static createContext(egressAllowlist?: string[]): RunSecurityContext {
    return {
      tainted: false,
      taintSources: [],
      hasPrivateData: false,
      egressAllowlist: egressAllowlist ?? parseEgressAllowlist()
    };
  }

  static markTainted(ctx: RunSecurityContext, source: TaintSourceType, origin?: string): void {
    ctx.tainted = true;
    ctx.taintSources.push({ source, origin, at: Date.now() });
  }

  static markPrivateData(ctx: RunSecurityContext): void {
    ctx.hasPrivateData = true;
  }

  static sourceForTool(toolName: string, mcpServer?: string): TaintSourceType | null {
    if (mcpServer) return 'mcp';
    if (['webFetch', 'researchWeb', 'browserNavigate', 'browserAction', 'webSearch'].includes(toolName)) {
      return 'web';
    }
    if (['readFile', 'parseDocument', 'searchDocuments'].includes(toolName)) {
      return 'file';
    }
    if (['delegateTask', 'agentDelegate'].includes(toolName)) {
      return 'subagent';
    }
    return null;
  }

  static evaluateToolCall(
    ctx: RunSecurityContext | undefined,
    toolName: string,
    args: any,
    riskLevel?: ToolRiskLevel
  ): TaintEvalResult {
    if (!ctx || !ctx.tainted) {
      return { action: 'allow' };
    }

    // Egress allowlist check for network/browser tools in tainted runs
    if (EGRESS_TOOLS.has(toolName) && typeof args?.url === 'string' && args.url.trim()) {
      if (!isDomainAllowlisted(args.url, ctx.egressAllowlist)) {
        return {
          action: 'deny',
          reason: `Egress blocked in tainted run: URL "${args.url}" is not in egress allowlist.`,
          ruleId: 'TAINT_EGRESS_DENIED'
        };
      }
    }

    // High-risk tools (or lethal trifecta) require explicit approval when run is tainted
    const isHighRisk = HIGH_RISK_TOOLS.has(toolName) || riskLevel === 'confirm' || riskLevel === 'destructive';
    if (isHighRisk) {
      return {
        action: 'require_confirmation',
        reason: `tainted_context: tool "${toolName}" requires explicit approval because run holds untrusted data (${ctx.taintSources.map((s) => s.source).join(', ')})`,
        ruleId: 'TAINT_APPROVAL_REQUIRED'
      };
    }

    return { action: 'allow' };
  }
}
