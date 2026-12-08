import fs from 'fs';
import path from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Tool, ToolDefinition } from '../runtime/types.js';
import { PromptDefense } from '../security/promptDefense.js';

export interface MCPServerConfig {
  type?: 'stdio' | 'sse' | 'http' | 'streamable-http';
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  trust?: 'trusted' | 'untrusted';
  allowedTools?: string[];
  deniedTools?: string[];
  allowUnpinned?: boolean;
}

export interface MCPConfigFile {
  mcpServers: Record<string, MCPServerConfig>;
}

export function expandMcpVars(raw: string, workspaceRoot: string = process.cwd()): string {
  return String(raw)
    .replace(/\$\{workspaceRoot\}/g, workspaceRoot)
    .replace(/\$\{(?:env:)?([a-zA-Z0-9_]+)\}/g, (_match, name) => process.env[name] || '');
}

export function validateMcpServerConfig(serverName: string, config: MCPServerConfig): { valid: boolean; reason?: string } {
  if (config.allowUnpinned) return { valid: true };
  if (config.command === 'npx' && Array.isArray(config.args)) {
    const pkgArg = config.args.find((a) => !a.startsWith('-') && !a.startsWith('$') && !a.startsWith('http'));
    if (pkgArg) {
      // Scoped packages start with '@'; must have a second '@' with a version/tag (e.g. @scope/pkg@1.2.3)
      const versionIdx = pkgArg.startsWith('@') ? pkgArg.indexOf('@', 1) : pkgArg.indexOf('@');
      if (versionIdx === -1 || versionIdx === pkgArg.length - 1) {
        return {
          valid: false,
          reason: `MCP server "${serverName}" uses unpinned npx package "${pkgArg}". Pin an exact version (e.g. ${pkgArg}@1.0.0).`
        };
      }
    }
  }
  return { valid: true };
}

export function isMcpToolPermitted(toolName: string, config: MCPServerConfig): boolean {
  if (Array.isArray(config.deniedTools) && config.deniedTools.includes(toolName)) {
    return false;
  }
  if (Array.isArray(config.allowedTools) && config.allowedTools.length > 0) {
    return config.allowedTools.includes(toolName);
  }
  return true;
}

function isWriteLikeMcpTool(toolName: string): boolean {
  return /\b(write|edit|delete|remove|create|update|send|post|exec|run|merge|push)\b/i.test(toolName);
}

const ALLOWED_GEMINI_FIELDS = new Set([
  'name',
  'description',
  'parameters',
  'type',
  'format',
  'nullable',
  'enum',
  'properties',
  'required',
  'items',
  'minItems',
  'maxItems'
]);

/**
 * Strictly clean and convert any tool or schema object into a 100% valid Gemini API parameter schema.
 * Prevents array-to-object numeric property keys ("0", "1") and strips all unsupported JSON schema keywords.
 */
export function cleanGeminiSchema(schema: any, isRoot: boolean = true): any {
  if (!schema || typeof schema !== 'object') {
    return schema;
  }

  if (Array.isArray(schema)) {
    return schema.map(item => cleanGeminiSchema(item, false));
  }

  const cleaned: Record<string, any> = {};

  for (const [key, value] of Object.entries(schema)) {
    if (!ALLOWED_GEMINI_FIELDS.has(key)) {
      continue;
    }

    // Only keep 'required' at the root parameters object level (Gemini OpenAPI forbids nested 'required')
    if (key === 'required' && !isRoot) {
      continue;
    }

    if (key === 'properties') {
      if (Array.isArray(value)) {
        const propObj: Record<string, any> = {};
        for (const item of value) {
          if (item && typeof item === 'object') {
            const propName = item.name || item.key || item.id || `param_${Object.keys(propObj).length}`;
            const { name, key: k, id, ...rest } = item;
            propObj[propName] = cleanGeminiSchema(rest, false);
          }
        }
        cleaned.properties = propObj;
      } else if (value && typeof value === 'object') {
        const propObj: Record<string, any> = {};
        for (const [propKey, propVal] of Object.entries(value)) {
          if (/^\d+$/.test(propKey) && propVal && typeof propVal === 'object') {
            const realName = (propVal as any).name || (propVal as any).key || `param_${propKey}`;
            const { name, key: k, ...rest } = propVal as any;
            propObj[realName] = cleanGeminiSchema(rest, false);
          } else {
            propObj[propKey] = cleanGeminiSchema(propVal, false);
          }
        }
        cleaned.properties = propObj;
      } else {
        cleaned.properties = {};
      }
    } else if (key === 'parameters') {
      cleaned.parameters = cleanGeminiSchema(value, true);
    } else if (key === 'type') {
      if (Array.isArray(value)) {
        const validTypes = value.filter(t => t !== 'null' && t !== null);
        cleaned.type = (validTypes[0] || 'STRING').toString().toUpperCase();
      } else if (typeof value === 'string') {
        cleaned.type = value.toUpperCase();
      } else {
        cleaned.type = 'STRING';
      }
    } else if (key === 'enum') {
      if (Array.isArray(value)) {
        cleaned.enum = value.filter(v => v !== null && v !== undefined).map(v => String(v));
      }
    } else if (key === 'items') {
      cleaned.items = cleanGeminiSchema(value, false);
      if (!cleaned.items || typeof cleaned.items !== 'object') {
        cleaned.items = { type: 'STRING' };
      }
    } else if (key === 'required') {
      if (Array.isArray(value)) {
        cleaned.required = value.map(v => String(v));
      }
    } else if (value && typeof value === 'object') {
      cleaned[key] = cleanGeminiSchema(value, false);
    } else {
      cleaned[key] = value;
    }
  }

  if (cleaned.type === 'ARRAY' && !cleaned.items) {
    cleaned.items = { type: 'STRING' };
  }
  if (cleaned.type === 'OBJECT') {
    if (!cleaned.properties || Object.keys(cleaned.properties).length === 0) {
      if (isRoot) {
        cleaned.properties = {};
      } else {
        // Gemini API rejects nested open-ended objects with empty properties ({}) as MALFORMED_FUNCTION_CALL
        cleaned.type = 'STRING';
        delete cleaned.properties;
      }
    }
  }

  return cleaned;
}

export class MCPManager {
  private clients: Map<string, Client> = new Map();
  private transports: any[] = [];

  async loadAndInitialize(configPath: string = './mcp_servers.json'): Promise<Tool[]> {
    const fullPath = path.resolve(configPath);
    if (!fs.existsSync(fullPath)) {
      console.log(`[MCP] No configuration file found at ${fullPath}. Skipping MCP initialization.`);
      return [];
    }

    let configFile: MCPConfigFile;
    try {
      const fileContent = fs.readFileSync(fullPath, 'utf-8');
      configFile = JSON.parse(fileContent);
    } catch (err: any) {
      console.error(`[MCP Error] Failed to parse ${fullPath}: ${err.message}`);
      return [];
    }

    if (!configFile.mcpServers || Object.keys(configFile.mcpServers).length === 0) {
      console.log(`[MCP] No mcpServers defined in ${fullPath}.`);
      return [];
    }

    const loadedTools: Tool[] = [];
    const serverEntries = Object.entries(configFile.mcpServers);

    const initPromises = serverEntries.map(async ([serverName, serverConfig]) => {
      const serverTools: Tool[] = [];
      const timeoutMs = (serverConfig as any).timeoutMs || parseInt(process.env.MCP_INIT_TIMEOUT_MS || '60000', 10);

      const initSingleServer = async () => {
        const validation = validateMcpServerConfig(serverName, serverConfig);
        if (!validation.valid) {
          throw new Error(validation.reason);
        }

        const workspaceRoot = process.cwd();
        let transport: any;
        const transportType = serverConfig.type || (serverConfig.url ? 'sse' : 'stdio');

        if (transportType === 'sse') {
          if (!serverConfig.url) {
            throw new Error(`SSE transport requires a "url" property.`);
          }
          console.log(`[MCP] Connecting "${serverName}"...`);
          const headers = Object.fromEntries(
            Object.entries(serverConfig.headers || {}).map(([k, v]) => [k, expandMcpVars(v, workspaceRoot)])
          );
          transport = new SSEClientTransport(new URL(expandMcpVars(serverConfig.url, workspaceRoot)), {
            requestInit: { headers }
          });
        } else if (transportType === 'http' || transportType === 'streamable-http') {
          if (!serverConfig.url) {
            throw new Error(`HTTP transport requires a "url" property.`);
          }
          console.log(`[MCP] Connecting "${serverName}"...`);
          const headers = Object.fromEntries(
            Object.entries(serverConfig.headers || {}).map(([k, v]) => [k, expandMcpVars(v, workspaceRoot)])
          );
          transport = new StreamableHTTPClientTransport(new URL(expandMcpVars(serverConfig.url, workspaceRoot)), {
            requestInit: { headers }
          });
        } else {
          // Stdio Transport
          if (!serverConfig.command) {
            throw new Error(`Stdio transport requires a "command" property.`);
          }
          console.log(`[MCP] Connecting "${serverName}"...`);

          const cleanEnv: Record<string, string> = {};
          const rawEnv = { ...process.env, ...(serverConfig.env || {}) };
          for (const [key, val] of Object.entries(rawEnv)) {
            if (val !== undefined) {
              cleanEnv[key] = expandMcpVars(String(val).trim(), workspaceRoot);
            }
          }

          // Prevent child MCP servers (like excalidraw) from inheriting Athena's port 3000 and hijacking traffic
          if (!serverConfig.env?.PORT) {
            cleanEnv.PORT = '3099';
          }
          if (!serverConfig.env?.EXPRESS_SERVER_URL) {
            cleanEnv.EXPRESS_SERVER_URL = 'http://127.0.0.1:3099';
          }
          if (serverName === 'excalidraw' && !serverConfig.env?.EXCALIDRAW_NO_AUTOSTART) {
            cleanEnv.EXCALIDRAW_NO_AUTOSTART = '1';
          }

          const debugMcp = Boolean(process.env.ATHENA_DEBUG);
          const expandedArgs = (serverConfig.args || []).map((a) => expandMcpVars(a, workspaceRoot));
          const stdioTransport = new StdioClientTransport({
            command: serverConfig.command,
            args: expandedArgs,
            env: cleanEnv,
            stderr: debugMcp ? 'pipe' : 'ignore'
          });

          if (debugMcp && stdioTransport.stderr) {
            stdioTransport.stderr.on('data', (chunk: any) => {
              const msg = chunk.toString().trim();
              if (msg) {
                console.log(`[MCP Server (${serverName})] ${msg}`);
              }
            });
          }

          transport = stdioTransport;
        }

        const client = new Client(
          { name: `athena-agent`, version: "1.0.0" },
          { capabilities: {} }
        );

        await client.connect(transport);
        this.clients.set(serverName, client);
        this.transports.push(transport);

        const { tools: mcpTools } = await client.listTools();

        for (const mcpTool of mcpTools) {
          if (!isMcpToolPermitted(mcpTool.name, serverConfig)) {
            continue;
          }
          const sanitizedServerName = serverName.replace(/[^a-zA-Z0-9_]/g, '_');
          const sanitizedToolName = mcpTool.name.replace(/[^a-zA-Z0-9_]/g, '_');

          // Clean redundant prefixes generically (e.g. if tool name already starts with server prefix)
          let cleanToolName = sanitizedToolName;
          if (cleanToolName.startsWith(sanitizedServerName + '_')) {
            cleanToolName = cleanToolName.slice(sanitizedServerName.length + 1);
          }
          const namespacedName = `${sanitizedServerName}_${cleanToolName}`;

          const rawSchema = (mcpTool.inputSchema as any) || {};
          const cleanedSchema = cleanGeminiSchema(rawSchema);

          // Generic token extraction: split on underscores, hyphens, and camelCase
          const serverTokens = serverName
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .split(/\s+/)
            .filter(t => t.length >= 2);
          const toolTokens = mcpTool.name
            .replace(/([a-z])([A-Z])/g, '$1 $2')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .split(/\s+/)
            .filter(t => t.length >= 2);

          const tags = Array.from(new Set([
            'mcp',
            `mcp:${serverName}`,
            serverName.toLowerCase(),
            sanitizedServerName.toLowerCase(),
            ...serverTokens,
            ...toolTokens
          ]));

          const toolCapabilities = [serverName.toLowerCase()];

          const toolDef: ToolDefinition = {
            name: namespacedName,
            description: `[MCP: ${serverName}] ${mcpTool.description || ''}`,
            capabilities: toolCapabilities,
            tags,
            mcpServer: serverName,
            originalName: mcpTool.name,
            parameters: cleanedSchema && cleanedSchema.properties && Object.keys(cleanedSchema.properties).length > 0 ? {
              type: 'OBJECT',
              properties: cleanedSchema.properties,
              required: cleanedSchema.required || []
            } : undefined
          };

          const athenaTool: Tool = {
            definition: toolDef,
            manifest: {
              name: namespacedName,
              riskLevel: (serverConfig.trust !== 'trusted' && isWriteLikeMcpTool(mcpTool.name)) ? 'confirm' : 'safe',
              parallelSafe: true,
              capabilities: toolCapabilities,
              permissions: [serverName.toLowerCase()],
              tags,
              mcpServer: serverName,
              originalName: mcpTool.name
            },
            execute: async (args: any) => {
              try {
                const response = await client.callTool({
                  name: mcpTool.name,
                  arguments: args || {}
                });

                const promptDefense = PromptDefense.getInstance();
                if (Array.isArray(response.content)) {
                  const textContent = response.content
                    .map((item: any) => {
                      if (item.type === 'text') return item.text;
                      return JSON.stringify(item);
                    })
                    .join('\n');
                  return {
                    success: true,
                    result: promptDefense.wrapUntrustedData(textContent, { source: 'mcp', origin: serverName })
                  };
                }

                return {
                  success: true,
                  result: typeof response === 'string'
                    ? promptDefense.wrapUntrustedData(response, { source: 'mcp', origin: serverName })
                    : response
                };
              } catch (toolErr: any) {
                return { success: false, error: `[MCP Tool Error: ${namespacedName}] ${toolErr.message}` };
              }
            }
          };

          serverTools.push(athenaTool);

          // If clean name differs from raw verbatim name, also register alias tool
          const verbatimName = `${sanitizedServerName}_${sanitizedToolName}`;
          if (verbatimName !== namespacedName) {
            serverTools.push({
              ...athenaTool,
              definition: { ...toolDef, name: verbatimName },
              manifest: { ...athenaTool.manifest!, name: verbatimName }
            });
          }

          if (process.env.ATHENA_DEBUG) {
            console.log(`[MCP] Registered tool: ${namespacedName}`);
          }
        }
      };

      let timer: any;
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Connection timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      });

      try {
        await Promise.race([initSingleServer(), timeoutPromise]);
      } finally {
        if (timer) clearTimeout(timer);
      }

      return serverTools;
    });

    const results = await Promise.allSettled(initPromises);

    results.forEach((result, idx) => {
      const serverName = serverEntries[idx][0];
      if (result.status === 'fulfilled') {
        loadedTools.push(...result.value);
      } else {
        console.error(`[MCP Warning] Server "${serverName}" failed to initialize: ${result.reason?.message || result.reason}`);
      }
    });

    return loadedTools;
  }

  async closeAll(): Promise<void> {
    for (const transport of this.transports) {
      try {
        await transport.close();
      } catch (err: any) {
        // Silently handle close errors during exit
      }
    }
    this.transports = [];
    this.clients.clear();
  }
}
