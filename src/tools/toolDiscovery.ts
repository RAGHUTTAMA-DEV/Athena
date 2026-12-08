import { Tool } from './toolTypes.js';
import { SearchableToolRegistry } from './toolRegistry.js';
import { PolicyEngine } from '../security/policyEngine.js';

export interface ToolDiscoveryOptions {
  maxTools?: number;
  maxPromptTokens?: number;
  recentContext?: string;
  isBackground?: boolean;
  policyEngine?: PolicyEngine;
  forcedTools?: string[];
}

export class ToolDiscoveryPipeline {
  private static capabilityKeywords: Record<string, string[]> = {
    'fs:read': ['read', 'view', 'cat', 'open', 'inspect', 'file', 'content', 'grep', 'search', 'find', 'log', 'logs', 'csv', 'json', 'data', 'bug', 'bugs', 'test', 'tests', 'workspace', 'directory'],
    'fs:write': ['write', 'edit', 'replace', 'modify', 'save', 'update', 'delete', 'remove', 'move', 'copy', 'create', 'fix', 'add', 'export'],
    'cmd:exec': ['run', 'exec', 'execute', 'terminal', 'shell', 'command', 'bash', 'powershell', 'npm', 'git', 'node', 'python', 'script', 'compile', 'build', 'convert', 'generate', 'test', 'tests', 'bug', 'bugs', 'fix', 'csv', 'log', 'logs', 'analyze', 'analysis'],
    'net:http': ['search', 'google', 'web', 'fetch', 'url', 'http', 'api', 'curl', 'query', 'nodejs', 'lts', 'release', 'version', 'website', 'source', 'live'],
    'browser': ['browser', 'navigate', 'click', 'page', 'screenshot', 'dom', 'form', 'webpage'],
    'system': ['cron', 'schedule', 'timer', 'reminder', 'background', 'skill', 'delegate', 'routine', 'routines', 'automate', 'automated', 'standing', 'multiagent', 'multi-agent', 'specialist', 'researcher', 'coder', 'reviewer', 'planner', 'agent', 'agents', 'handoff', 'mailbox'],
    'workflow': ['workflow', 'workflows', 'dag', 'pipeline', '@workflow', 'createworkflow', 'runworkflow', 'getworkflow', 'addworkflownode', 'orchestrator'],
    'memory': ['remember', 'memory', 'recall', 'fact', 'preference', 'store'],
    'research': ['research', 'investigate', 'cite', 'sources', 'report', 'corroborate', 'evidence', 'documents', 'document', 'pdf', 'docx', 'xlsx', 'csv', 'ingest', 'rag', 'knowledge', 'read', 'summarize'],
    'computer': ['computer', 'desktop', 'window', 'windows', 'screen', 'screenshot', 'mouse', 'keyboard', 'click', 'type', 'scroll', 'accessibility', 'tree', 'hwnd', 'foreground', 'focus', 'drag', 'button', 'display', 'resolution'],
    'proactive': ['webhook', 'webhooks', 'heartbeat', 'proactive', 'stall', 'stalled', 'replay', 'endpoint', 'receipts'],
    'communication': ['message', 'channel', 'send', 'email', 'telegram', 'discord', 'slack', 'whatsapp', 'outbound', 'inbound', 'conversation', 'recipient'],
    'calendar': ['calendar', 'calender', 'calneder', 'calander', 'event', 'events', 'deadline', 'deadlines', 'reminder', 'reminders', 'schedule', 'schedules', 'scheduling', 'meeting', 'meetings', 'appointment', 'appointments'],
    'multimodal': ['multimodal', 'image', 'picture', 'photo', 'vision', 'ocr', 'inspect', 'generate', 'voice', 'audio', 'speech', 'transcribe', 'tts', 'stt', 'listen', 'speak', 'talk', 'wav', 'mp3'],
    'vision': ['vision', 'image', 'inspect', 'see', 'look', 'screenshot', 'photo', 'picture', 'ocr'],
    'voice': ['voice', 'audio', 'speech', 'transcribe', 'stt', 'tts', 'speak', 'talk', 'listen', 'sound', 'wav', 'mp3']
  };

  /**
   * Stage 1: Detect required capabilities from task intent and context.
   */
  public static detectCapabilities(intent: string, recentContext?: string): string[] {
    const combined = `${intent} ${recentContext || ''}`.toLowerCase();
    const detected: Set<string> = new Set();

    for (const [capability, keywords] of Object.entries(this.capabilityKeywords)) {
      for (const kw of keywords) {
        const regex = new RegExp(`\\b${kw}\\b`, 'i');
        if (regex.test(combined)) {
          detected.add(capability);
          break;
        }
      }
    }

    return Array.from(detected);
  }

  /**
   * Estimates tokens of a tool definition schema.
   */
  private static estimateToolTokens(tool: Tool): number {
    const jsonStr = JSON.stringify(tool.definition);
    return Math.ceil(jsonStr.length / 4);
  }

  /**
   * Executes the full 5-stage discovery pipeline:
   * 1. Capability Detection
   * 2. Search & Discovery
   * 3. Ranking
   * 4. Permission & Security Filtering
   * 5. Bounded Prompt Budgeting
   */
  public static discover(
    registry: SearchableToolRegistry,
    intent: string,
    options?: ToolDiscoveryOptions
  ): Tool[] {
    const maxTools = options?.maxTools || 64;
    const maxPromptTokens = options?.maxPromptTokens || 24000;
    const policyEngine = options?.policyEngine || PolicyEngine.getInstance();
    const forcedTools = new Set(options?.forcedTools || []);

    // If registry is very small (<= 5 tools), return all permitted tools
    if (registry.size() <= 5) {
      return registry.getAll().filter(t => {
        const check = policyEngine.evaluateToolCall(t.definition.name, {}, t.manifest?.permissions, {
          isBackground: options?.isBackground
        });
        return check.allowed;
      });
    }

    // Stage 1: Capability Detection
    const capabilities = this.detectCapabilities(intent, options?.recentContext);

    // Combined query: search current intent plus recent conversational context so follow-ups maintain tool availability
    const searchQuery = options?.recentContext
      ? `${intent} ${options.recentContext}`
      : intent;

    // Stage 2: Search & Discovery
    const scored = registry.search(searchQuery, {
      limit: Math.max(maxTools * 2, 40),
      capabilities
    });

    // Stage 3: Ranking
    const rankedTools: Tool[] = [];
    const seenNames = new Set<string>();

    // Always include forced tools first if registered
    for (const forced of forcedTools) {
      const tool = registry.get(forced);
      if (tool && !seenNames.has(tool.definition.name)) {
        rankedTools.push(tool);
        seenNames.add(tool.definition.name);
      }
    }

    const topScore = scored.length > 0 ? scored[0].score : 0;
    const minThreshold = Math.max(1.5, topScore * 0.25);
    const relevantScored = scored.filter(item => {
      if (item.score < minThreshold) return false;
      const isDestructive = item.tool.manifest?.riskLevel === 'destructive' || item.tool.definition.risk === 'destructive';
      const hasExecPermission = item.tool.manifest?.permissions?.includes('cmd:exec') || item.tool.definition.capabilities?.includes('cmd:exec');
      if (isDestructive && !hasExecPermission && !/\b(delete|remove|destroy|kill|rm|drop|erase)\b/i.test(intent)) {
        return false;
      }
      return true;
    });

    for (const item of relevantScored) {
      if (!seenNames.has(item.tool.definition.name)) {
        rankedTools.push(item.tool);
        seenNames.add(item.tool.definition.name);
      }
    }

    // Stage 3b: Throttled MCP Server & Domain Coherence
    // MCP servers provide specialized suites of tools. To prevent tool bloating and
    // context window exhaustion, throttle automatic inclusion to at most 3 tools per server.
    // Additional tools are dynamically discovered via searchTools({ server: "..." }).
    const MAX_MCP_TOOLS_PER_SERVER = 3;
    const mcpServerCounts = new Map<string, number>();

    // Count tools already selected from each MCP server
    for (const tool of rankedTools) {
      const server = tool.manifest?.mcpServer || tool.definition.mcpServer || (tool.manifest?.tags?.find(t => t.startsWith('mcp:'))?.replace('mcp:', ''));
      if (server) {
        mcpServerCounts.set(server, (mcpServerCounts.get(server) || 0) + 1);
      }
    }

    // Include up to MAX_MCP_TOOLS_PER_SERVER per active MCP server
    if (mcpServerCounts.size > 0) {
      for (const t of registry.getAll()) {
        const server = t.manifest?.mcpServer || t.definition.mcpServer || (t.manifest?.tags?.find(tag => tag.startsWith('mcp:'))?.replace('mcp:', ''));
        if (server && mcpServerCounts.has(server) && !seenNames.has(t.definition.name)) {
          const currentCount = mcpServerCounts.get(server) || 0;
          if (currentCount < MAX_MCP_TOOLS_PER_SERVER) {
            rankedTools.push(t);
            seenNames.add(t.definition.name);
            mcpServerCounts.set(server, currentCount + 1);
          }
        }
      }
    }

    // Fallback: If no tools matched, pull core tools
    if (rankedTools.length < 3) {
      for (const t of registry.getAll().slice(0, 5)) {
        if (!seenNames.has(t.definition.name)) {
          rankedTools.push(t);
          seenNames.add(t.definition.name);
        }
      }
    }

    // Stage 4: Permission & Security Filtering
    const permittedTools: Tool[] = [];
    for (const tool of rankedTools) {
      const check = policyEngine.evaluateToolCall(
        tool.definition.name,
        {},
        tool.manifest?.permissions,
        { isBackground: options?.isBackground }
      );
      if (check.allowed) {
        permittedTools.push(tool);
      }
    }

    // Stage 5: Bounded Prompt Budgeting
    const selected: Tool[] = [];
    let currentTokens = 0;

    for (const tool of permittedTools) {
      if (selected.length >= maxTools) break;

      const toolTokens = this.estimateToolTokens(tool);
      if (currentTokens + toolTokens <= maxPromptTokens || selected.length < 3) {
        selected.push(tool);
        currentTokens += toolTokens;
      }
    }

    return selected;
  }
}
