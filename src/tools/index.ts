import { Tool } from '../runtime/types.js';
import { calculateTool } from './calculate.js';
import { systemTimeTool } from './systemTime.js';
import { readFileTool } from './readFile.js';
import { terminalTool } from './terminal.js';
import { writeFileTool, deleteFileTool, listFilesTool } from './filesystem.js';
import { replaceFileContentTool } from './editFile.js';
import { grepSearchTool } from './grepSearch.js';
import { browserTool } from './browser.js';
import { searchWebTool } from './searchWeb.js';
import { skillManageTool } from './skillManage.js';
import { semanticMemoryTool } from './semanticMemory.js';
import { executePythonTool } from './executePython.js';
import { delegateTaskTool } from './delegateTask.js';
import { cronjobTool } from './cronjob.js';
import {
  browserNavigateTool,
  browserActionTool,
  browserScreenshotTool,
  browserTabManageTool,
  browserSessionManageTool,
  browserExtractTool
} from './browserTools.js';
import { delegateCodingTaskTool } from './delegateCodingTask.js';
import { processManageTool } from './processManage.js';
import { researchWebTool } from './researchWeb.js';
import { ingestDocumentTool } from './ingestDocument.js';
import { searchDocumentsTool } from './searchDocuments.js';
import { readDocumentTool } from './readDocument.js';
import {
  computerInspectTool,
  computerInteractTool,
  computerManageWindowTool
} from './computerTools.js';
import {
  routineManageTool,
  workflowLearnTool
} from './routineTools.js';
import { agentDelegateTool } from './agentDelegate.js';
import { agentMessageSendTool, agentMailboxCheckTool } from './agentMessageTools.js';
import {
  proactiveHeartbeatConfigTool,
  webhookManageTool,
  eventReplayTool
} from './proactiveTools.js';
import {
  sendMessageTool,
  calendarManageTool,
  reminderSetTool
} from './communicationTools.js';
import {
  imageInspectTool,
  imageGenerateTool,
  voiceTranscribeTool,
  voiceSpeakTool,
  voiceGoalCreateTool
} from './multimodalTools.js';
import {
  approvalRequestTool,
  artifactManageTool,
  verificationInspectTool
} from './reliabilityTools.js';
import { searchToolsTool } from './searchTools.js';

export const tools: Tool[] = [
  searchToolsTool,
  calculateTool,
  systemTimeTool,
  readFileTool,
  replaceFileContentTool,
  grepSearchTool,
  terminalTool,
  processManageTool,
  writeFileTool,
  deleteFileTool,
  listFilesTool,
  browserTool,
  searchWebTool,
  skillManageTool,
  semanticMemoryTool,
  executePythonTool,
  delegateTaskTool,
  cronjobTool,
  browserNavigateTool,
  browserActionTool,
  browserScreenshotTool,
  browserTabManageTool,
  browserSessionManageTool,
  browserExtractTool,
  delegateCodingTaskTool,
  researchWebTool,
  ingestDocumentTool,
  searchDocumentsTool,
  readDocumentTool,
  computerInspectTool,
  computerInteractTool,
  computerManageWindowTool,
  routineManageTool,
  workflowLearnTool,
  agentDelegateTool,
  agentMessageSendTool,
  agentMailboxCheckTool,
  proactiveHeartbeatConfigTool,
  webhookManageTool,
  eventReplayTool,
  sendMessageTool,
  calendarManageTool,
  reminderSetTool,
  imageInspectTool,
  imageGenerateTool,
  voiceTranscribeTool,
  voiceSpeakTool,
  voiceGoalCreateTool,
  approvalRequestTool,
  artifactManageTool,
  verificationInspectTool
];

export * from './processManage.js';
export * from './processManager.js';
export * from './browserTools.js';
export * from './computerTools.js';
export * from './routineTools.js';
export * from './agentDelegate.js';
export * from './agentMessageTools.js';
export * from './proactiveTools.js';
export * from './communicationTools.js';
export * from './multimodalTools.js';
export * from './reliabilityTools.js';
export * from './searchTools.js';
import { DEFAULT_TOOL_MANIFESTS, ToolManifest } from './toolRuntime.js';
export * from './toolRuntime.js';

// Attach manifests to all registered tools
for (const tool of tools) {
  if (!tool.manifest) {
    const meta = DEFAULT_TOOL_MANIFESTS[tool.definition.name];
    if (meta) {
      tool.manifest = {
        name: tool.definition.name,
        version: meta.version || '1.0.0',
        description: tool.definition.description,
        riskLevel: meta.riskLevel || (tool.requiresConfirmation ? 'confirm' : 'safe'),
        parallelSafe: meta.parallelSafe ?? false,
        timeoutMs: meta.timeoutMs || 30000,
        permissions: meta.permissions || [],
        tags: meta.tags || [],
        maxOutputBytes: meta.maxOutputBytes || 16384
      };
    }
  }
}

export const toolsRegistry = new Map<string, Tool>(
  tools.map(t => [t.definition.name, t])
);

import { SearchableToolRegistry } from './toolRegistry.js';

export * from './executionBackend.js';
export * from './sandboxBackend.js';
export * from './filesystemEngine.js';
export * from './processManager.js';
export * from './toolRegistry.js';
export * from './toolDiscovery.js';

export const searchableToolRegistry = new SearchableToolRegistry(tools);

export function registerDynamicTools(dynamicTools: Tool[]) {
  for (const tool of dynamicTools) {
    if (!tool.manifest) {
      tool.manifest = {
        name: tool.definition.name,
        version: '1.0.0',
        description: tool.definition.description,
        riskLevel: tool.requiresConfirmation ? 'confirm' : 'safe',
        parallelSafe: false,
        timeoutMs: 30000,
        permissions: [],
        tags: ['mcp', 'dynamic'],
        maxOutputBytes: 16384
      };
    }
    if (!toolsRegistry.has(tool.definition.name)) {
      tools.push(tool);
    }
    toolsRegistry.set(tool.definition.name, tool);
    searchableToolRegistry.register(tool);
  }
}

import { WorkflowRegistry } from '../workflows/registry.js';
import { WorkflowExecutor } from '../workflows/executor.js';
import {
  createRunWorkflowTool,
  createCreateWorkflowTool,
  createGetWorkflowTool
} from '../workflows/chatTools.js';
import {
  createAddWorkflowNodeTool,
  createRemoveWorkflowNodeTool,
  createUpdateWorkflowNodeTool,
  createAddWorkflowEdgeTool,
  createRemoveWorkflowEdgeTool,
  createUpdateWorkflowSettingsTool
} from '../workflows/patchTools.js';

/**
 * Registers all workflow chat and refinement patch tools into the global tools registry.
 */
export function registerWorkflowTools(registry: WorkflowRegistry, executor: WorkflowExecutor): Tool[] {
  const workflowTools: Tool[] = [
    createRunWorkflowTool(registry, executor),
    createCreateWorkflowTool(registry),
    createGetWorkflowTool(registry),
    createAddWorkflowNodeTool(registry),
    createRemoveWorkflowNodeTool(registry),
    createUpdateWorkflowNodeTool(registry),
    createAddWorkflowEdgeTool(registry),
    createRemoveWorkflowEdgeTool(registry),
    createUpdateWorkflowSettingsTool(registry)
  ];

  registerDynamicTools(workflowTools);
  return workflowTools;
}



