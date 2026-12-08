import * as dotenv from 'dotenv';
dotenv.config();

import { createStorage } from '../storage/storeFactory.js';
import { createAthenaServer } from './server.js';
import { validateApiKeyStrength } from './auth.js';
import { tools, registerDynamicTools } from '../tools/index.js';
import { MCPManager } from '../mcp/mcpManager.js';
import { Agent } from '../runtime/agent.js';
import { DEFAULT_AGENT_PROMPT } from '../prompts/index.js';

export interface ResolvedServerConfig {
  port: number;
  host: string;
  apiKey?: string;
  insecureDev: boolean;
  corsOrigins: string[];
}

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost';
}

export function resolveServerConfig(env: NodeJS.ProcessEnv = process.env): ResolvedServerConfig {
  const port = parseInt(env.PORT || '3000', 10);
  const host = env.HOST || '127.0.0.1';
  const insecureDev = env.ATHENA_INSECURE_DEV === '1';
  const apiKey = env.ATHENA_API_KEY;

  if (insecureDev) {
    if (!isLoopbackHost(host)) {
      throw new Error(
        `Refusing to start: ATHENA_INSECURE_DEV=1 is only allowed on loopback hosts (127.0.0.1, ::1, localhost), got HOST=${host}`
      );
    }
    console.warn('⚠️  [SECURITY WARNING] ATHENA_INSECURE_DEV=1 is enabled. API authentication is disabled on loopback.');
  } else {
    const keyCheck = validateApiKeyStrength(apiKey);
    if (!keyCheck.valid) {
      throw new Error(
        `Refusing to start: set a strong ATHENA_API_KEY (>=32 chars, not a placeholder). (${keyCheck.reason})`
      );
    }
  }

  const rawCors = env.CORS_ORIGINS ?? env.CORS_ORIGIN ?? '';
  if (!env.CORS_ORIGINS && env.CORS_ORIGIN) {
    console.warn('[Config Warning] CORS_ORIGIN is deprecated; use CORS_ORIGINS instead.');
  }
  const corsOrigins = rawCors
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && s !== '*');

  if (corsOrigins.length === 0) {
    corsOrigins.push(
      `http://localhost:${port}`,
      `http://127.0.0.1:${port}`,
      'http://localhost:5173',
      'http://127.0.0.1:5173'
    );
  }

  return {
    port,
    host,
    apiKey,
    insecureDev,
    corsOrigins
  };
}

async function bootstrap() {
  const config = resolveServerConfig(process.env);

  console.log('🚀 Initializing Athena Backend Storage...');
  const storage = await createStorage();
  console.log('✔ Storage initialized with driver: [' + storage.driver + ']');

  console.log('🔌 Connecting Model Context Protocol (MCP) servers...');
  const mcpManager = new MCPManager();
  try {
    const mcpTools = await mcpManager.loadAndInitialize('./mcp_servers.json');
    if (mcpTools.length > 0) {
      registerDynamicTools(mcpTools);
      console.log(`✔ Loaded & registered ${mcpTools.length} dynamic MCP tools into Athena agent runtime.`);
    }
  } catch (err: any) {
    console.warn(`[MCP Warning] Failed to initialize MCP servers: ${err.message}`);
  }

  console.log('🤖 Initializing Autonomous Agent Core...');
  const agent = new Agent({
    provider: (process.env.LLM_PROVIDER as any) || 'gemini',
    modelName: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    maxTurns: parseInt(process.env.MAX_TURNS || '20', 10),
    systemPrompt: DEFAULT_AGENT_PROMPT,
    soulPath: './SOUL.md',
    storage
  });
  await agent.init();
  console.log('✔ Agent Core initialized with SOUL.md & memory.');

  const app = await createAthenaServer({
    storage,
    agent,
    corsOrigin: config.corsOrigins,
    apiKey: config.apiKey,
    insecureDev: config.insecureDev
  });

  const server = app.listen(config.port, config.host, () => {
    app.httpServer = server;
    console.log(`
=================================================================
               🏛️  ATHENA AUTONOMOUS AGENT PLATFORM
=================================================================
  🚀 Server Running:     http://${config.host}:${config.port}
  📖 Interactive Docs:   http://${config.host}:${config.port}/docs
  📜 OpenAPI 3.1 Spec:   http://${config.host}:${config.port}/api/v1/openapi.json
  🩺 Health Live:        http://${config.host}:${config.port}/health/live
  🩺 Health Ready:       http://${config.host}:${config.port}/health/ready
  🤖 Active LLM Model:   ${process.env.GEMINI_MODEL || 'gemini-2.5-flash'} (${process.env.LLM_PROVIDER || 'gemini'})
  💾 Database Driver:    ${storage.driver.toUpperCase()}
  🔒 CORS Origins:       ${config.corsOrigins.join(', ')}
  🛠️  Registered Tools:   ${tools.length} real tools
=================================================================
`);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\nReceived ${signal}. Draining Athena server...`);
    const hardStop = setTimeout(() => {
      console.error('Graceful shutdown exceeded 45s deadline; forcing exit.');
      process.exit(1);
    }, 45_000);
    hardStop.unref();

    try {
      app.setReady?.(false);
      await mcpManager.closeAll();
      await app.close();
      console.log('✔ Server drained, MCP connections and database storage closed cleanly.');
      process.exit(0);
    } catch (err) {
      console.error('Error during shutdown:', err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (err) => {
    console.error('[unhandledRejection]', err);
  });
  process.on('uncaughtException', (err) => {
    console.error('[uncaughtException]', err);
    shutdown('uncaughtException');
  });
}

const isMainModule =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('startServer.js') || process.argv[1].endsWith('startServer.ts'));

if (isMainModule) {
  bootstrap().catch((err) => {
    console.error('❌ Failed to start Athena backend server:', err);
    process.exit(1);
  });
}
