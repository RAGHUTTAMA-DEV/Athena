import {
  ChannelAdapter,
  ChannelType,
  InboundMessage,
  OutboundMessage,
  OutboundMessageResult,
  Participant,
  ParticipantRole
} from '../communication/channelTypes.js';
import { CommunicationStore } from '../storage/stores/types.js';
import { Agent } from '../runtime/agent.js';
import { PromptDefense } from '../security/promptDefense.js';
import { CredentialManager } from '../security/credentialManager.js';
import { Principal, policyForRole } from '../security/principal.js';
import { PairingManager, PairingBackend } from './pairingManager.js';
import { ActiveRunRegistry, handleSlashCommand, isSlashCommand } from './slashCommands.js';

export type DmPolicy = 'pairing' | 'allowlist' | 'open';

export interface ChannelGatewayConfig {
  ownerIds?: string[];
  ownerEmails?: string[];
  restrictStrangers?: boolean; // Defaults to true
  dmPolicy?: DmPolicy;         // Defaults to 'pairing'
  pairingBackend?: PairingBackend;
  pairingManager?: PairingManager;
}

/**
 * Extracts the canonical lowercase email address from a From/sender string.
 * Never trusts display names like `"owner@gmail.com" <attacker@evil.com>`.
 */
export function extractEmailAddress(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const angleMatch = trimmed.match(/<([^<>\s]+@[^<>\s]+)>/);
  const candidate = (angleMatch ? angleMatch[1] : trimmed).trim().toLowerCase();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(candidate)) {
    return null;
  }
  return candidate;
}

/**
 * Requires explicit DKIM, SPF, or DMARC pass in Authentication-Results
 * before an inbound email can be trusted as owner.
 */
export function hasValidEmailAuth(rawPayload?: any): boolean {
  if (!rawPayload) return false;
  const rawHeader =
    rawPayload?.headers?.['authentication-results'] ??
    rawPayload?.headers?.['Authentication-Results'] ??
    rawPayload?.authenticationResults;
  if (!rawHeader) return false;
  const text = Array.isArray(rawHeader) ? rawHeader.join(' ') : String(rawHeader);
  const lower = text.toLowerCase();
  return /\b(dkim=pass|spf=pass|dmarc=pass)\b/.test(lower);
}

export const PRIVILEGED_PATTERNS = [
  /\b(exec|run|execute|bash|sh|cmd|powershell|terminal)\b/i,
  /\b(delete|rm|unlink|remove|overwrite|format|kill|shutdown)\b/i,
  /\b(curl|wget|nc|netcat|invoke-expression|iex)\b/i,
  /\b(computer|mouse|click|type|screen|desktop)\b/i
];

export class ChannelGatewayManager {
  private adapters: Map<ChannelType, ChannelAdapter> = new Map();
  private store: CommunicationStore;
  private agent?: Agent;
  private config: ChannelGatewayConfig;
  private pairingManager: PairingManager;
  private activeRuns: ActiveRunRegistry = new ActiveRunRegistry();

  constructor(store: CommunicationStore, agent?: Agent, config: ChannelGatewayConfig = {}) {
    this.store = store;
    this.agent = agent;
    this.config = {
      restrictStrangers: true,
      dmPolicy: 'pairing',
      ...config
    };
    this.pairingManager = config.pairingManager || new PairingManager(config.pairingBackend);
  }

  getPairingManager(): PairingManager {
    return this.pairingManager;
  }

  setAgent(agent: Agent): void {
    this.agent = agent;
  }

  registerAdapter(adapter: ChannelAdapter): void {
    this.adapters.set(adapter.type, adapter);
    adapter.onMessage(async (msg: InboundMessage) => {
      await this.handleInboundMessage(msg);
    });
  }

  getAdapter(type: ChannelType): ChannelAdapter | undefined {
    return this.adapters.get(type);
  }

  listAdapters(): ChannelAdapter[] {
    return Array.from(this.adapters.values());
  }

  async startAll(): Promise<void> {
    for (const adapter of this.adapters.values()) {
      await adapter.initialize();
      await adapter.start();
    }
  }

  async stopAll(): Promise<void> {
    for (const adapter of this.adapters.values()) {
      await adapter.stop();
    }
  }

  /**
   * Determine sender role: owner vs collaborator vs stranger.
   */
  resolveSenderRole(
    channelType: ChannelType,
    externalUserId: string,
    designatedRole?: ParticipantRole,
    rawPayload?: any
  ): ParticipantRole {
    if (designatedRole && designatedRole !== 'stranger') return designatedRole;

    const owners = this.config.ownerIds || [];
    const ownerEmails = this.config.ownerEmails || [];

    if (owners.includes(externalUserId)) {
      return 'owner';
    }

    if (channelType === 'email') {
      const parsed = extractEmailAddress(externalUserId);
      if (
        parsed &&
        hasValidEmailAuth(rawPayload) &&
        ownerEmails.some((e) => parsed === e.trim().toLowerCase())
      ) {
        return 'owner';
      }
      return 'stranger';
    }

    return designatedRole || 'stranger';
  }

  /**
   * Main Inbound Pipeline:
   * 1. Persistence & metadata resolution (channel, conversation, participant)
   * 2. Untrusted input boundary (PromptDefense)
   * 3. Privilege separation guard (strangers blocked from privileged actions)
   * 4. Agent reasoning loop execution
   * 5. Secret redaction & outbound delivery
   */
  async handleInboundMessage(msg: InboundMessage): Promise<OutboundMessageResult> {
    const timestamp = Date.now();

    // 1. Ensure channel recorded
    let channel = await this.store.getChannel(msg.channelId);
    if (!channel) {
      channel = await this.store.saveChannel({
        id: msg.channelId,
        type: msg.channelType,
        name: `${msg.channelType.toUpperCase()} Gateway Channel`,
        status: 'active',
        createdAt: timestamp,
        updatedAt: timestamp
      });
    }

    // 2. Ensure conversation recorded
    let conversation = await this.store.getConversationByThread(msg.channelId, msg.externalThreadId);
    if (!conversation) {
      conversation = await this.store.saveConversation({
        id: msg.conversationId || `conv_${msg.channelType}_${msg.externalThreadId}`,
        channelId: msg.channelId,
        externalThreadId: msg.externalThreadId,
        title: `Thread ${msg.externalThreadId}`,
        activeSessionId: `${msg.channelType}_${msg.externalThreadId}`,
        createdAt: timestamp,
        updatedAt: timestamp
      });
    }

    // 3. Ensure participant recorded with authoritative role (including allowlist)
    let role = this.resolveSenderRole(msg.channelType, msg.sender.externalUserId, msg.sender.role, msg.rawPayload);
    if (role === 'stranger') {
      const allowlisted = await this.pairingManager.getAllowlistedRole(msg.channelType, msg.sender.externalUserId);
      if (allowlisted) {
        role = allowlisted;
      }
    }
    let participant = await this.store.getParticipantByExternal(conversation.id, msg.sender.externalUserId);
    if (!participant) {
      participant = await this.store.saveParticipant({
        id: msg.sender.id || `part_${msg.channelType}_${msg.sender.externalUserId}`,
        conversationId: conversation.id,
        externalUserId: msg.sender.externalUserId,
        displayName: msg.sender.displayName || msg.sender.externalUserId,
        role,
        createdAt: timestamp
      });
    } else if (participant.role !== role) {
      participant.role = role;
      await this.store.saveParticipant(participant);
    }

    // 4. Untrusted Input Boundary (PromptDefense)
    const promptDefense = PromptDefense.getInstance();
    const defenseResult = promptDefense.analyzeAndSanitize(msg.content);
    let effectiveContent = msg.content;
    const metadata: Record<string, any> = {
      senderRole: role,
      injectionDetected: defenseResult.hasInjection,
      threats: defenseResult.threats
    };

    if (defenseResult.hasInjection) {
      effectiveContent = defenseResult.sanitizedContent;
    }

    // Save Inbound Message in store
    await this.store.saveMessage({
      id: msg.id,
      channelId: msg.channelId,
      conversationId: conversation.id,
      direction: 'inbound',
      senderId: participant.id,
      content: msg.content,
      attachments: msg.attachments,
      status: 'received',
      metadata,
      timestamp
    });

    // 4.5 DM Policy Gate (S3): pairing / allowlist / open
    const dmPolicy = this.config.dmPolicy || 'pairing';
    if (role === 'stranger' && dmPolicy !== 'open') {
      if (dmPolicy === 'pairing') {
        const pairing = await this.pairingManager.createOrGetPendingCode(msg.channelType, msg.sender.externalUserId);
        if (!pairing.rateLimited && pairing.code) {
          const pairingText = `🔐 Pairing required. Your code is: ${pairing.code} (expires in 1 hour). Ask the owner to approve with: athena pairing approve ${msg.channelType} ${pairing.code}`;
          await this.store.saveMessage({
            id: `out_pair_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            channelId: msg.channelId,
            conversationId: conversation.id,
            direction: 'outbound',
            recipientId: participant.id,
            content: pairingText,
            status: 'blocked_policy',
            replyToId: msg.id,
            metadata: { pairingRequired: true },
            timestamp: Date.now()
          });
          const adapter = this.adapters.get(msg.channelType);
          if (adapter) {
            await adapter.send({
              channelId: msg.channelId,
              channelType: msg.channelType,
              conversationId: conversation.id,
              recipientId: participant.externalUserId,
              externalThreadId: msg.externalThreadId,
              content: pairingText,
              replyToId: msg.id
            });
          }
        }
        return {
          success: false,
          policyBlocked: true,
          error: pairing.rateLimited ? 'Pairing required (rate limited)' : 'Pairing required'
        };
      }
      return {
        success: false,
        policyBlocked: true,
        error: 'Sender is not on the allowlist'
      };
    }

    // 5. Privilege Separation Tripwire (logging + fast-fail for open DMs; real enforcement is in PolicyEngine/ToolExecutor)
    if (role === 'stranger' && this.config.restrictStrangers) {
      const isPrivilegedAttempt = PRIVILEGED_PATTERNS.some(p => p.test(msg.content));
      if (isPrivilegedAttempt) {
        const denialText = '⛔ Access Denied: Stranger / unauthorized participant cannot execute privileged or destructive actions on this system.';
        
        await this.store.saveMessage({
          id: `out_denied_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          channelId: msg.channelId,
          conversationId: conversation.id,
          direction: 'outbound',
          recipientId: participant.id,
          content: denialText,
          status: 'blocked_policy',
          replyToId: msg.id,
          metadata: { blockedReason: 'stranger_privilege_violation' },
          timestamp: Date.now()
        });

        const adapter = this.adapters.get(msg.channelType);
        if (adapter) {
          await adapter.send({
            channelId: msg.channelId,
            channelType: msg.channelType,
            conversationId: conversation.id,
            recipientId: participant.externalUserId,
            externalThreadId: msg.externalThreadId,
            content: denialText,
            replyToId: msg.id
          });
        }

        return {
          success: false,
          policyBlocked: true,
          error: 'Stranger privilege violation blocked by policy'
        };
      }
    }

    // 5.5 Owner-only Slash Commands & Interrupt-and-Redirect (F4)
    const sessionId = conversation.activeSessionId || `${msg.channelType}_${msg.externalThreadId}`;
    if (isSlashCommand(effectiveContent)) {
      const slashRes = await handleSlashCommand(effectiveContent, {
        sessionId,
        role,
        onStopRun: (sid) => this.activeRuns.stop(sid),
        onNewSession: async (sid) => {
          if (this.agent && typeof (this.agent as any).clearHistory === 'function') {
            await (this.agent as any).clearHistory(sid);
          }
        },
        onStatus: () => `Session: ${sessionId} | Active run: ${this.activeRuns.hasActive(sessionId)}`
      });
      if (slashRes.handled) {
        const replyText = slashRes.reply || 'Done.';
        const adapter = this.adapters.get(msg.channelType);
        if (adapter) {
          await adapter.send({
            channelId: msg.channelId,
            channelType: msg.channelType,
            conversationId: conversation.id,
            recipientId: participant.externalUserId,
            externalThreadId: msg.externalThreadId,
            content: replyText,
            replyToId: msg.id
          });
        }
        return {
          success: slashRes.allowed,
          policyBlocked: !slashRes.allowed,
          error: slashRes.allowed ? undefined : replyText
        };
      }
    }

    // 6. Execute Agent Core Reasoning Loop with Principal & ToolPolicy (S2) & Interrupt-and-Redirect (F4)
    let responseText = '';
    if (this.agent) {
      const cts = this.activeRuns.register(sessionId);
      try {
        const principal: Principal =
          role === 'owner'
            ? { role: 'owner', id: msg.sender.externalUserId }
            : role === 'collaborator'
              ? { role: 'collaborator', id: msg.sender.externalUserId }
              : { role: 'stranger', id: msg.sender.externalUserId, channel: msg.channelType };
        const runRes = await this.agent.run(effectiveContent, [], {
          sessionId,
          principal,
          toolPolicy: policyForRole(role),
          cancellationToken: cts.token
        });
        responseText = (runRes as any)?.output || (runRes as any)?.result || String(runRes || '');
      } catch (err: any) {
        responseText = `An error occurred while processing your request: ${err.message}`;
      } finally {
        this.activeRuns.clear(sessionId, cts);
      }
    } else {
      responseText = `[Athena Core Echo via ${msg.channelType}]: Received: ${effectiveContent}`;
    }

    // 7. Outbound Secret Redaction (CredentialManager)
    const credentialManager = CredentialManager.getInstance();
    const redactedResponse = credentialManager.redactString(responseText);

    // 8. Save Outbound Message in Store
    const outboundMsgId = `out_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    await this.store.saveMessage({
      id: outboundMsgId,
      channelId: msg.channelId,
      conversationId: conversation.id,
      direction: 'outbound',
      recipientId: participant.id,
      content: redactedResponse,
      status: 'sent',
      replyToId: msg.id,
      metadata: { sanitized: true },
      timestamp: Date.now()
    });

    // 9. Send via matching Channel Adapter
    const adapter = this.adapters.get(msg.channelType);
    if (!adapter) {
      return {
        success: false,
        error: `No adapter registered for channel type ${msg.channelType}`
      };
    }

    const sendRes = await adapter.send({
      id: outboundMsgId,
      channelId: msg.channelId,
      channelType: msg.channelType,
      conversationId: conversation.id,
      recipientId: participant.externalUserId,
      externalThreadId: msg.externalThreadId,
      content: redactedResponse,
      replyToId: msg.id
    });

    return sendRes;
  }
}
