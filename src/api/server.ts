import express, { Express, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import * as http from 'http';
import { InitializedStorage } from '../storage/storeFactory.js';
import { SSEManager } from './events/sseManager.js';
import { DispatchService } from './services/dispatchService.js';
import { HydrationService } from './services/hydrationService.js';
import { ApprovalService } from './services/approvalService.js';
import { ArtifactService } from './services/artifactService.js';
import { AttachmentService } from './services/attachmentService.js';
import { authMiddleware, ApiKeyEntry } from './auth.js';
import { athenaOpenApiSpec, renderSwaggerUiHtml } from './openApiSpec.js';
import { logger } from '../observability/logger.js';
import { metricsRegistry, httpRequestsTotal } from '../observability/metrics.js';
import { DurableRunQueue } from './services/durableQueue.js';
import { BudgetGuard } from '../runtime/budgetGuard.js';
import { AuditLogger } from '../security/auditLogger.js';

// Route registrations
import { registerSessionsRoutes } from './routes/sessionsRoutes.js';
import { registerRunsRoutes } from './routes/runsRoutes.js';
import { registerApprovalsRoutes } from './routes/approvalsRoutes.js';
import { registerArtifactsRoutes } from './routes/artifactsRoutes.js';
import { registerGoalsRoutes } from './routes/goalsRoutes.js';
import { registerHarnessRoutes } from './routes/harnessRoutes.js';
import { registerComputerRoutes } from './routes/computerRoutes.js';
import { registerBrowserRoutes } from './routes/browserRoutes.js';
import { registerResearchRoutes } from './routes/researchRoutes.js';
import { registerMultiagentRoutes } from './routes/multiagentRoutes.js';
import { registerLearningRoutes } from './routes/learningRoutes.js';
import { registerCommunicationRoutes } from './routes/communicationRoutes.js';
import { registerProactiveRoutes } from './routes/proactiveRoutes.js';
import { registerReliabilityRoutes } from './routes/reliabilityRoutes.js';
import { registerToolsRoutes } from './routes/toolsRoutes.js';
import { registerIntelligenceRoutes } from './routes/intelligenceRoutes.js';
import { registerSystemRoutes } from './routes/systemRoutes.js';
import { registerWorkflowRoutes, WorkflowServices } from './routes/workflowRoutes.js';
import { WorkflowRegistry } from '../workflows/registry.js';
import { WorkflowExecutor } from '../workflows/executor.js';
import { WorkflowTriggerAdapter } from '../workflows/triggerAdapter.js';
import { CredentialVault } from '../workflows/integrations/credentialVault.js';
import { createOAuthRouter } from '../workflows/integrations/oauthRouter.js';
import { AgentRunner } from './services/dispatchService.js';
import { AgentEventEmitter } from '../runtime/events.js';
import { Agent } from '../runtime/agent.js';
import { DEFAULT_AGENT_PROMPT } from '../prompts/index.js';
import { ToolExecutor } from '../tools/toolRuntime.js';
import { registerWorkflowTools } from '../tools/index.js';

export interface ServerOptions {
  storage: InitializedStorage;
  agent?: any;
  agentRunner?: AgentRunner;
  port?: number;
  host?: string;
  corsOrigin?: string | string[] | boolean;
  apiKey?: string;
  apiKeys?: ApiKeyEntry[];
  insecureDev?: boolean;
  rateLimitMax?: number;
  strictRateLimitMax?: number;
  logger?: boolean;
}

export interface AthenaExpressApp extends Express {
  sseManager: SSEManager;
  storage: InitializedStorage;
  setReady?: (ready: boolean) => void;
  close: () => Promise<void>;
  httpServer?: http.Server;
}

export async function createAthenaServer(options: ServerOptions): Promise<AthenaExpressApp> {
  const app = express() as AthenaExpressApp;

  // 1. Request ID & Structured Request Logging middleware (R6)
  app.use((req: Request, res: Response, next: NextFunction) => {
    const start = Date.now();
    req.id = (req.headers['x-request-id'] as string) || `req_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    res.setHeader('x-request-id', req.id);
    res.on('finish', () => {
      const latencyMs = Date.now() - start;
      const routePath = (req as any).route?.path || req.path;
      httpRequestsTotal.inc({ method: req.method, path: routePath, status: String(res.statusCode) });
      logger.info({
        requestId: req.id,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        latencyMs,
        apiKeyId: req.auth?.userId
      }, 'http_request');
    });
    next();
  });

  // 1.2 Prometheus /metrics endpoint (R6)
  app.get('/metrics', async (_req: Request, res: Response) => {
    res.setHeader('Content-Type', metricsRegistry.contentType);
    res.send(await metricsRegistry.metrics());
  });

  // 1.5 Security Headers (helmet)
  app.use(helmet({ contentSecurityPolicy: false }));

  // 2. CORS middleware (explicit allowlist by default, never '*')
  app.use(cors({
    origin: options.corsOrigin ?? false,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-api-key', 'x-idempotency-key', 'x-workspace-id', 'last-event-id', 'x-signature']
  }));

  // 3. Body parsers: 50mb ONLY on attachment upload route, 1mb default everywhere else
  app.use('/api/v1/attachments/upload', express.json({ limit: '50mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // 4. OpenAPI 3.1 & Interactive Documentation (Swagger UI)
  app.get('/api/v1/openapi.json', (req: Request, res: Response) => {
    res.json(athenaOpenApiSpec);
  });

  app.get('/docs', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderSwaggerUiHtml('/api/v1/openapi.json'));
  });

  // 5. Global Authentication & Workspace Scoping Middleware
  app.use(authMiddleware({
    apiKey: options.apiKey,
    apiKeys: options.apiKeys,
    insecureDev: options.insecureDev
  }));

  // 5.5 Rate Limiting (per API key + IP)
  const keyGenerator = (req: Request): string => {
    const authHeader = req.headers.authorization;
    const apiKeyHeader = req.headers['x-api-key'];
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : (typeof apiKeyHeader === 'string' ? apiKeyHeader : '');
    const ipKey = ipKeyGenerator(req.ip || '127.0.0.1');
    return `${token || 'anon'}:${ipKey}`;
  };

  const apiRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: options.rateLimitMax ?? parseInt(process.env.ATHENA_RATE_LIMIT_MAX || '300', 10),
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
    skip: (req) => req.path.startsWith('/health') || (req.method === 'GET' && req.path.endsWith('/events')),
    handler: (req, res) => {
      res.status(429).json({
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many requests, please try again later.',
          requestId: req.id,
          details: {}
        }
      });
    }
  });

  const strictRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: options.strictRateLimitMax ?? parseInt(process.env.ATHENA_STRICT_RATE_LIMIT_MAX || '60', 10),
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
    handler: (req, res) => {
      res.status(429).json({
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many requests to this endpoint, please try again later.',
          requestId: req.id,
          details: {}
        }
      });
    }
  });

  app.use('/api', apiRateLimiter);
  app.use('/api/v1/sessions/:sessionId/messages', strictRateLimiter);
  app.use('/api/v1/pairing', strictRateLimiter);

  // 6. Instantiate Core Platform Services
  const sseManager = new SSEManager();
  const approvalService = new ApprovalService(
    options.storage.stores.approval,
    options.storage.stores.runWait,
    sseManager
  );

  const attachmentService = new AttachmentService(options.storage.stores);

  let runner = options.agentRunner;
  if (!runner && options.agent) {
    runner = async (input, runId, callbacks) => {
      const history: any[] = [];
      const prepared = await attachmentService.preparePromptContext({
        userPrompt: input.content,
        attachments: input.attachments,
        sessionId: input.sessionId
      });
      const events = new AgentEventEmitter();
      events.onAny((ev) => {
        if (options.storage.stores.event?.saveRunEvent && ev.type !== 'status_change' && ev.type !== 'completed') {
          options.storage.stores.event.saveRunEvent(ev).catch((err: any) => {
            console.error('[RunEvent Error] saveRunEvent failed', { runId, err: err?.message || err });
          });
        }
      });
      return options.agent.run(prepared.promptText, history, {
        sessionId: input.sessionId,
        runId,
        events,
        onUpdate: callbacks.onUpdate,
        confirm: callbacks.confirm,
        mediaAttachments: prepared.mediaAttachments,
        forcedTools: prepared.forcedTools,
        persistedUserPrompt: prepared.persistedUserPrompt,
        toolIntent: input.content
      });
    };
  }

  const backend = {
    sqliteDb: options.storage.sqliteDb,
    pgPool: options.storage.postgresDb?.getPool?.()
  };
  const durableQueue = (backend.sqliteDb || backend.pgPool) ? new DurableRunQueue(backend) : undefined;
  const budgetGuard = new BudgetGuard(backend);
  const auditLogger = new AuditLogger(backend);

  const dispatchService = new DispatchService(
    options.storage.stores.run,
    sseManager,
    runner,
    approvalService,
    durableQueue,
    budgetGuard
  );
  const hydrationService = new HydrationService(
    options.storage.stores.run,
    options.storage.stores.approval,
    options.storage.stores.goal,
    options.storage.stores.task
  );
  const artifactService = new ArtifactService(options.storage.stores.artifact);

  // 7. Register Modular Subsystem Routes
  registerSessionsRoutes(app, { dispatch: dispatchService, hydration: hydrationService, sse: sseManager, stores: options.storage.stores, storage: options.storage, agent: options.agent });
  registerRunsRoutes(app, { stores: options.storage.stores, sse: sseManager });
  registerApprovalsRoutes(app, { approvalService, stores: options.storage.stores, storage: options.storage });
  registerArtifactsRoutes(app, { artifactService });
  registerGoalsRoutes(app, { stores: options.storage.stores, agent: options.agent });
  registerHarnessRoutes(app);
  registerComputerRoutes(app);
  registerBrowserRoutes(app, { stores: options.storage.stores });
  registerResearchRoutes(app, { stores: options.storage.stores });
  registerMultiagentRoutes(app, { stores: options.storage.stores });
  registerLearningRoutes(app, { stores: options.storage.stores });
  registerCommunicationRoutes(app, { stores: options.storage.stores, storage: options.storage });
  registerProactiveRoutes(app, { stores: options.storage.stores });
  registerReliabilityRoutes(app);
  registerToolsRoutes(app);
  registerIntelligenceRoutes(app, { stores: options.storage.stores });
  const systemController = registerSystemRoutes(app, { storage: options.storage, auditLogger });

  let triggerAdapter: WorkflowTriggerAdapter | undefined;
  const workflowDb: any = options.storage.sqliteDb || (options.storage.postgresDb ? createPostgresWorkflowDbAdapter(options.storage.postgresDb) : null);
  if (workflowDb) {
    const db = workflowDb;
    const vault = new CredentialVault(db);
    const wfRegistry = new WorkflowRegistry(db);
    const wfExecutor = new WorkflowExecutor({
      registry: wfRegistry,
      credentialVault: vault,
      events: options.agent?.events,
      policy: options.agent?.policyEngine,
      promptDefense: options.agent?.promptDefense,
      approvalEngine: options.agent?.approvalEngine,
      selfRepair: options.agent?.selfRepairEngine,
      toolExecutor: options.agent?.toolExecutor || new ToolExecutor(),
      agentFactory: {
        create: (cfg: any) => {
          return new Agent({
            provider: (process.env.LLM_PROVIDER as any) || 'gemini',
            modelName: cfg.modelOverride || process.env.GEMINI_MODEL || 'gemini-2.5-flash',
            maxTurns: cfg.budget?.maxTurns || 15,
            systemPrompt: cfg.systemPromptOverride || DEFAULT_AGENT_PROMPT,
            allowedTools: cfg.allowedTools,
            soulPath: './SOUL.md',
            dbPath: process.env.DATABASE_PATH || './state.db'
          });
        }
      }
    });
    triggerAdapter = new WorkflowTriggerAdapter({
      registry: wfRegistry,
      executor: wfExecutor,
      db
    });
    await triggerAdapter.init();

    registerWorkflowRoutes(app, {
      registry: wfRegistry,
      executor: wfExecutor,
      triggerAdapter,
      sseManager
    });

    // Expose workflow creation, inspection, and execution tools to Athena chat agent runtime
    registerWorkflowTools(wfRegistry, wfExecutor);

    const oauthRouter = createOAuthRouter({ vault });
    app.use('/api/v1/integrations', oauthRouter);
  }

  // 8. Standardized Error Envelope Middleware (never leak 5xx internals)
  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    const rawStatus = err?.statusCode || err?.status || 500;
    const statusCode = typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
    const isServerError = statusCode >= 500;

    if (isServerError) {
      console.error('[API Internal Error]', {
        requestId: req.id,
        method: req.method,
        path: req.path,
        statusCode,
        err: err?.stack || err?.message || err
      });
    }

    const errorCode = isServerError
      ? 'INTERNAL_SERVER_ERROR'
      : (err?.code || (statusCode === 413 ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST'));

    const message = isServerError
      ? 'An unexpected internal error occurred'
      : (err?.expose !== false && err?.message ? err.message : 'Request failed');

    res.status(statusCode).json({
      error: {
        code: errorCode,
        message,
        requestId: req.id,
        details: isServerError ? {} : (err?.details || {})
      }
    });
  });

  // 9. Attach services and cleanup helpers
  app.sseManager = sseManager;
  app.storage = options.storage;

  app.setReady = (ready: boolean) => systemController.setReady(ready);

  app.close = async () => {
    systemController.setReady(false);
    if (app.httpServer) {
      await new Promise<void>((resolve) => app.httpServer?.close(() => resolve()));
    }
    await dispatchService.drain({ timeoutMs: 30_000 });
    if (triggerAdapter) {
      await triggerAdapter.stop();
    }
    sseManager.close();
    await options.storage.close();
  };

  return app;
}

function createPostgresWorkflowDbAdapter(pgDb: any) {
  const pool = pgDb.getPool();
  const convertPlaceholders = (sql: string) => {
    let idx = 0;
    return sql.replace(/\?/g, () => `$${++idx}`);
  };
  return {
    run: async (sql: string, ...params: any[]) => {
      const res = await pool.query(convertPlaceholders(sql), params);
      return { changes: res.rowCount ?? 0 };
    },
    get: async (sql: string, ...params: any[]) => {
      const res = await pool.query(convertPlaceholders(sql), params);
      return res.rows[0] ?? undefined;
    },
    all: async (sql: string, ...params: any[]) => {
      const res = await pool.query(convertPlaceholders(sql), params);
      return res.rows;
    },
    exec: async (sql: string) => {
      await pool.query(sql);
    }
  };
}
