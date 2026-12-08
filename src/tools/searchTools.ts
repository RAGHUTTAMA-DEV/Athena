import { Tool } from './toolTypes.js';

export interface SearchToolsResult {
  success: boolean;
  count: number;
  tools: Array<{
    name: string;
    description: string;
    capabilities: string[];
    parameters?: any;
    mcpServer?: string;
  }>;
  hint: string;
}

let _toolsRegistry: Map<string, Tool> | null = null;
let _searchableRegistry: any = null;

async function getRegistries(context?: any) {
  if (context?.toolsRegistry && context?.registry) {
    return { toolsRegistry: context.toolsRegistry as Map<string, Tool>, searchableToolRegistry: context.registry };
  }
  if (!_toolsRegistry || !_searchableRegistry) {
    const mod = await import('./index.js');
    _toolsRegistry = mod.toolsRegistry;
    _searchableRegistry = mod.searchableToolRegistry;
  }
  return { toolsRegistry: _toolsRegistry!, searchableToolRegistry: _searchableRegistry };
}

export const searchToolsTool: Tool = {
  definition: {
    name: 'searchTools',
    description: 'Search and dynamically discover tools in the Athena registry by query, capability, tags, or MCP server name. Use this whenever you need capabilities (e.g. terminal execution, shell, python, github, notion, database, email, calendar) that are not currently in your active tool declarations.',
    capabilities: ['system', 'tool:search'],
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'Search keywords, tool name, or capability (e.g. "terminal command", "executeCommand", "python", "github pr", "notion")'
        },
        server: {
          type: 'STRING',
          description: 'Optional MCP server name to filter tools from (e.g. "github", "notion", "gmail", "filesystem", "calendar")'
        },
        limit: {
          type: 'INTEGER',
          description: 'Maximum number of tools to return (default: 8, max: 20)'
        }
      },
      required: ['query']
    }
  },
  execute: async (
    args: { query: string; server?: string; limit?: number },
    context?: any
  ): Promise<SearchToolsResult> => {
    const limit = Math.min(Math.max(args?.limit || 8, 1), 20);
    const query = (args?.query || '').trim();
    const queryLower = query.toLowerCase();

    const { toolsRegistry, searchableToolRegistry } = await getRegistries(context);

    const matchedTools: Tool[] = [];
    const seenNames = new Set<string>();

    // 1. Exact match check in toolsRegistry
    if (toolsRegistry && toolsRegistry.has(query)) {
      const exact = toolsRegistry.get(query)!;
      matchedTools.push(exact);
      seenNames.add(exact.definition.name);
    } else if (toolsRegistry) {
      // Check case-insensitive exact name
      for (const [name, tool] of toolsRegistry.entries()) {
        if (name.toLowerCase() === queryLower) {
          matchedTools.push(tool);
          seenNames.add(tool.definition.name);
          break;
        }
      }
    }

    // 2. Server filter if specified
    const serverFilter = args?.server?.toLowerCase().trim();

    // 3. SearchableToolRegistry query
    if (searchableToolRegistry) {
      const scored = searchableToolRegistry.search(query, {
        limit: Math.max(limit * 3, 30)
      });

      for (const item of scored) {
        if (seenNames.has(item.tool.definition.name)) continue;

        if (serverFilter) {
          const tServer =
            item.tool.manifest?.mcpServer ||
            item.tool.definition.mcpServer ||
            item.tool.manifest?.tags?.find((t: string) => t.startsWith('mcp:'))?.replace('mcp:', '');
          const matchesServer =
            tServer?.toLowerCase() === serverFilter ||
            item.tool.definition.name.toLowerCase().startsWith(serverFilter + '_');
          if (!matchesServer) continue;
        }

        matchedTools.push(item.tool);
        seenNames.add(item.tool.definition.name);
        if (matchedTools.length >= limit) break;
      }
    }

    // 4. If server was specified but query had few hits, pull tools by server prefix
    if (serverFilter && toolsRegistry && matchedTools.length < limit) {
      for (const [name, tool] of toolsRegistry.entries()) {
        if (seenNames.has(name)) continue;
        const tServer =
          tool.manifest?.mcpServer ||
          tool.definition.mcpServer ||
          tool.manifest?.tags?.find((t: string) => t.startsWith('mcp:'))?.replace('mcp:', '');
        if (
          tServer?.toLowerCase() === serverFilter ||
          name.toLowerCase().startsWith(serverFilter + '_')
        ) {
          matchedTools.push(tool);
          seenNames.add(name);
          if (matchedTools.length >= limit) break;
        }
      }
    }

    // 5. Activate matched tools in the caller context if supported
    if (context?.activateTools && typeof context.activateTools === 'function') {
      try {
        context.activateTools(matchedTools);
      } catch (err) {
        // Silently continue if activation hook throws
      }
    }

    const includeFullParams = matchedTools.length <= 3;

    return {
      success: true,
      count: matchedTools.length,
      tools: matchedTools.map(t => ({
        name: t.definition.name,
        description: t.definition.description || '',
        capabilities: (t.definition.capabilities || t.manifest?.capabilities || []) as string[],
        parameters: includeFullParams
          ? t.definition.parameters
          : {
              type: t.definition.parameters?.type || 'OBJECT',
              required: t.definition.parameters?.required || [],
              properties: Object.keys(t.definition.parameters?.properties || {})
            },
        mcpServer: t.manifest?.mcpServer || t.definition.mcpServer
      })),
      hint: matchedTools.length > 0
        ? `Found ${matchedTools.length} tool(s). These are now activated and ready to call.`
        : `No tools matched query "${query}". Try searching by broader keywords or capability names.`
    };
  }
};
