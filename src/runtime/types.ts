export interface TextPart {
  text: string;
}

export interface InlineDataPart {
  inlineData: {
    mimeType: string;
    data: string;
  };
}

export interface FunctionCallPart {
  functionCall: {
    id?: string;
    name: string;
    args: Record<string, any>;
  };
}

export interface FunctionResponsePart {
  functionResponse: {
    id?: string;
    name: string;
    response: Record<string, any>;
  };
}

export type Part = TextPart | InlineDataPart | FunctionCallPart | FunctionResponsePart;

export interface AgentMediaAttachment {
  filePath?: string;
  mimeType: string;
  dataBase64?: string;
  name?: string;
  pageNumber?: number;
}

export interface Message {
  role: 'user' | 'model';
  parts: Part[];
}

export interface ToolParameter {
    type: 'STRING' | 'NUMBER' | 'BOOLEAN' | 'INTEGER' | 'OBJECT' | 'ARRAY';
    description?: string;
    properties?: Record<string, ToolParameter>;
    required?: string[];
    items?: ToolParameter;
    enum?: string[];
}

import type { ToolDefinition, ToolManifest } from '../tools/toolTypes.js';
export type { ToolDefinition } from '../tools/toolTypes.js';

export interface Tool {
  definition: ToolDefinition;
  manifest?: ToolManifest;
  execute: (args: any, context?: ToolContext) => Promise<any> | any;
  requiresConfirmation?: boolean;
}

import { CancellationToken } from './cancellation.js';
import { RunBudget } from './runState.js';
import { AgentEventEmitter } from './events.js';
import { Principal, ToolPolicy } from '../security/principal.js';
import { RunSecurityContext } from '../security/taintTracker.js';

export interface ToolContext {
  confirm?: (toolName: string, args: any) => Promise<boolean>;
  memory?: any;
  depth?: number;
  sessionId?: string;
  runId?: string;
  parentRunId?: string;
  rootRunId?: string;
  goalId?: string;
  taskId?: string;
  isBackground?: boolean;
  cancellationToken?: CancellationToken;
  budget?: RunBudget;
  events?: AgentEventEmitter;
  idempotencyKey?: string;
  onUpdate?: (status: { type: 'thought' | 'tool_call' | 'tool_response' | 'error' | 'memory'; message: string }) => void;
  provider?: ProviderType;
  modelName?: string;
  nvidiaApiKey?: string;
  nvidiaBaseUrl?: string;
  agent?: any;
  principal?: Principal;
  toolPolicy?: ToolPolicy;
  securityContext?: RunSecurityContext;
}

export interface RunOptions {
  runId?: string;
  parentRunId?: string;
  rootRunId?: string;
  sessionId?: string;
  goalId?: string;
  taskId?: string;
  isBackground?: boolean;
  budget?: RunBudget;
  cancellationToken?: CancellationToken;
  events?: AgentEventEmitter;
  onUpdate?: (status: { type: 'thought' | 'tool_call' | 'tool_response' | 'error' | 'memory'; message: string }) => void;
  confirm?: (toolName: string, args: any) => Promise<boolean>;
  mediaAttachments?: AgentMediaAttachment[];
  forcedTools?: string[];
  persistedUserPrompt?: string;
  toolIntent?: string;
  principal?: Principal;
  toolPolicy?: ToolPolicy;
  securityContext?: RunSecurityContext;
}

export type ProviderType = 'gemini' | 'nvidia' | 'ollama';

export interface AgentConfig {
  provider?: ProviderType;
  modelName: string;
  maxTurns: number;
  systemPrompt: string;
  soulPath?: string;
  dbPath?: string;
  storage?: any;
  memory?: any;
  skillsPath?: string;
  allowedTools?: string[];
  depth?: number;
  taskId?: string;
  consolidationThreshold?: number;
  nvidiaApiKey?: string;
  nvidiaBaseUrl?: string;
  ollamaBaseUrl?: string;
  enableRouting?: boolean;
  enableFallback?: boolean;
  fallbackProvider?: ProviderType;
  fallbackModelName?: string;
  fallbackApiKey?: string;
}


