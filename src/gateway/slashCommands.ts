import { ParticipantRole } from '../communication/channelTypes.js';
import { CancellationTokenSource } from '../runtime/cancellation.js';

export interface SlashCommandContext {
  sessionId: string;
  role: ParticipantRole;
  activeModels?: string[];
  currentModel?: string;
  onNewSession?: (sessionId: string) => Promise<void> | void;
  onStopRun?: (sessionId: string) => Promise<boolean> | boolean;
  onStatus?: (sessionId: string) => Promise<string> | string;
  onSwitchModel?: (model: string) => Promise<boolean> | boolean;
  onApprove?: (approvalId: string) => Promise<boolean> | boolean;
  onDeny?: (approvalId: string) => Promise<boolean> | boolean;
  onListMemory?: (sessionId: string) => Promise<string> | string;
  onListSkills?: () => Promise<string> | string;
}

export interface SlashCommandResult {
  handled: boolean;
  allowed: boolean;
  reply?: string;
}

const SLASH_COMMANDS = new Set([
  '/new',
  '/reset',
  '/stop',
  '/status',
  '/model',
  '/approve',
  '/deny',
  '/memory',
  '/skills'
]);

export function isSlashCommand(content: string): boolean {
  const first = (content || '').trim().split(/\s+/)[0]?.toLowerCase();
  return SLASH_COMMANDS.has(first);
}

/**
 * Owner-only chat-native slash command handler (F4).
 */
export async function handleSlashCommand(
  content: string,
  ctx: SlashCommandContext
): Promise<SlashCommandResult> {
  const trimmed = (content || '').trim();
  const parts = trimmed.split(/\s+/);
  const cmd = parts[0]?.toLowerCase();
  const arg = parts.slice(1).join(' ').trim();

  if (!SLASH_COMMANDS.has(cmd)) {
    return { handled: false, allowed: true };
  }

  if (ctx.role !== 'owner') {
    return {
      handled: true,
      allowed: false,
      reply: `⛔ Access Denied: Slash command "${cmd}" is owner-only.`
    };
  }

  switch (cmd) {
    case '/new':
    case '/reset': {
      await ctx.onNewSession?.(ctx.sessionId);
      return { handled: true, allowed: true, reply: `🔄 Session "${ctx.sessionId}" reset.` };
    }
    case '/stop': {
      const stopped = await ctx.onStopRun?.(ctx.sessionId);
      return {
        handled: true,
        allowed: true,
        reply: stopped ? '🛑 Active run cancellation requested.' : 'ℹ️ No active run in this session.'
      };
    }
    case '/status': {
      const status = (await ctx.onStatus?.(ctx.sessionId)) || `Session: ${ctx.sessionId} | Model: ${ctx.currentModel || 'default'}`;
      return { handled: true, allowed: true, reply: status };
    }
    case '/model': {
      if (!arg) {
        return {
          handled: true,
          allowed: true,
          reply: `Current model: ${ctx.currentModel || 'default'}. Configured: ${(ctx.activeModels || []).join(', ') || 'none'}`
        };
      }
      if (ctx.activeModels && ctx.activeModels.length > 0 && !ctx.activeModels.includes(arg)) {
        return {
          handled: true,
          allowed: false,
          reply: `❌ Model "${arg}" is not in configured models (${ctx.activeModels.join(', ')}).`
        };
      }
      const switched = await ctx.onSwitchModel?.(arg);
      return {
        handled: true,
        allowed: Boolean(switched),
        reply: switched ? `🤖 Switched model to "${arg}".` : `❌ Could not switch to model "${arg}".`
      };
    }
    case '/approve': {
      if (!arg) return { handled: true, allowed: true, reply: 'Usage: /approve <approvalId>' };
      const ok = await ctx.onApprove?.(arg);
      return { handled: true, allowed: true, reply: ok ? `✅ Approved ${arg}.` : `❌ Approval ${arg} not found.` };
    }
    case '/deny': {
      if (!arg) return { handled: true, allowed: true, reply: 'Usage: /deny <approvalId>' };
      const ok = await ctx.onDeny?.(arg);
      return { handled: true, allowed: true, reply: ok ? `🚫 Denied ${arg}.` : `❌ Approval ${arg} not found.` };
    }
    case '/memory': {
      const memText = (await ctx.onListMemory?.(ctx.sessionId)) || 'No memories found.';
      return { handled: true, allowed: true, reply: memText };
    }
    case '/skills': {
      const skillsText = (await ctx.onListSkills?.()) || 'No skills loaded.';
      return { handled: true, allowed: true, reply: skillsText };
    }
    default:
      return { handled: false, allowed: true };
  }
}

/**
 * Tracks active CancellationTokenSources per session for /stop and interrupt-and-redirect (F4).
 */
export class ActiveRunRegistry {
  private active: Map<string, CancellationTokenSource> = new Map();

  register(sessionId: string): CancellationTokenSource {
    // Cooperative interrupt-and-redirect: cancel any prior active run for this session
    const prev = this.active.get(sessionId);
    if (prev && !prev.token.isCancelled) {
      prev.cancel('Interrupted by new user message (interrupt-and-redirect)');
    }
    const cts = new CancellationTokenSource();
    this.active.set(sessionId, cts);
    return cts;
  }

  stop(sessionId: string, reason = 'Stopped by /stop command'): boolean {
    const cts = this.active.get(sessionId);
    if (!cts || cts.token.isCancelled) return false;
    cts.cancel(reason);
    return true;
  }

  clear(sessionId: string, cts: CancellationTokenSource): void {
    if (this.active.get(sessionId) === cts) {
      this.active.delete(sessionId);
    }
  }

  hasActive(sessionId: string): boolean {
    const cts = this.active.get(sessionId);
    return Boolean(cts && !cts.token.isCancelled);
  }
}
