import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { CapabilityRegistry } from '../../tools/capabilityRegistry.js';
import { InitializedStorage } from '../../storage/storeFactory.js';
import { AuditLogger } from '../../security/auditLogger.js';
import { importSkillMd, SkillScanBlockedError } from '../../learning/skillEcosystem.js';

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', '.browser-session-data', '.vscode', '.harness']);

function scanWorkspace(rootDir: string, query: string, limit = 40): Array<{ name: string; path: string; type: 'file' | 'folder' }> {
  const results: Array<{ name: string; path: string; type: 'file' | 'folder' }> = [];
  const q = query.toLowerCase();

  function walk(dir: string, relBase: string, depth: number) {
    if (results.length >= limit || depth > 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (results.length >= limit) break;
      if (IGNORED_DIRS.has(entry.name)) continue;
      if (entry.name.endsWith('.db') || entry.name === '.env') continue;

      const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
      const isDir = entry.isDirectory();

      if (!q || relPath.toLowerCase().includes(q) || entry.name.toLowerCase().includes(q)) {
        results.push({
          name: entry.name,
          path: relPath,
          type: isDir ? 'folder' : 'file'
        });
      }

      if (isDir) {
        walk(path.join(dir, entry.name), relPath, depth + 1);
      }
    }
  }

  walk(rootDir, '', 0);
  return results;
}

export class SystemController {
  private capabilityRegistry = CapabilityRegistry.getInstance();
  private ready = true;

  constructor(private storage: InitializedStorage, private auditLogger?: AuditLogger) {}

  setReady(ready: boolean): void {
    this.ready = ready;
  }

  isReady(): boolean {
    return this.ready;
  }

  getLiveness = async (req: Request, res: Response): Promise<void> => {
    res.json({
      status: 'ok',
      uptime: process.uptime(),
      timestamp: Date.now()
    });
  };

  getReadiness = async (req: Request, res: Response): Promise<void> => {
    try {
      if (!this.ready) {
        res.status(503).json({
          status: 'draining',
          database: { driver: this.storage.driver, connected: false }
        });
        return;
      }
      const dbOk = await this.storage.ping();
      if (!dbOk) {
        res.status(503).json({
          status: 'unready',
          database: { driver: this.storage.driver, connected: false }
        });
        return;
      }
      res.json({
        status: 'ready',
        database: { driver: this.storage.driver, connected: true }
      });
    } catch (err: any) {
      res.status(503).json({
        status: 'unready',
        error: err.message,
        database: { driver: this.storage.driver, connected: false }
      });
    }
  };

  listCapabilities = async (req: Request, res: Response): Promise<void> => {
    try {
      const list = this.capabilityRegistry.list();
      res.json({ capabilities: list, count: list.length });
    } catch (err: any) {
      res.status(500).json({
        error: { code: 'CAPABILITIES_FETCH_FAILED', message: err.message, requestId: req.id }
      });
    }
  };

  getPolicy = async (req: Request, res: Response): Promise<void> => {
    res.json({
      policy: {
        sandboxEnforced: true,
        sensitivePathPatterns: ['\\.env', '\\.git', 'id_rsa', '\\.pem', 'credentials\\.json'],
        promptInjectionDefense: 'active',
        maxTurnBudget: 20,
        allowedChannels: ['cli', 'telegram', 'api']
      }
    });
  };

  listFiles = async (req: Request, res: Response): Promise<void> => {
    try {
      const q = req.query.q ? String(req.query.q) : '';
      const files = scanWorkspace(process.cwd(), q, 40);
      res.json({ files });
    } catch (err: any) {
      res.status(500).json({
        error: { code: 'FILES_LIST_FAILED', message: 'An unexpected internal error occurred', requestId: req.id }
      });
    }
  };

  listMemories = async (req: Request, res: Response): Promise<void> => {
    try {
      const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : 100;
      let memories: any[] = [];
      if (this.storage.sqliteDb) {
        memories = await this.storage.sqliteDb.all(
          `SELECT id, scope, scope_id, fact, confidence, status, source_type, created_at, updated_at
           FROM scoped_memory ORDER BY updated_at DESC LIMIT ?`,
          limit
        );
      } else if (this.storage.postgresDb) {
        const r = await this.storage.postgresDb.getPool().query(
          `SELECT id, scope, scope_id, fact, confidence, status, source_type, created_at, updated_at
           FROM scoped_memory ORDER BY updated_at DESC LIMIT $1`,
          [limit]
        );
        memories = r.rows;
      }
      res.json({ memories, count: memories.length });
    } catch (err: any) {
      console.error('[SystemController] listMemories failed', { requestId: req.id, err });
      res.status(500).json({
        error: { code: 'MEMORY_LIST_FAILED', message: 'An unexpected internal error occurred', requestId: req.id }
      });
    }
  };

  deleteMemory = async (req: Request, res: Response): Promise<void> => {
    try {
      const id = String(req.params.id);
      if (this.storage.stores.memory?.delete) {
        await this.storage.stores.memory.delete(id);
      } else if (this.storage.sqliteDb) {
        await this.storage.sqliteDb.run(`DELETE FROM scoped_memory WHERE id = ?`, id);
      } else if (this.storage.postgresDb) {
        await this.storage.postgresDb.getPool().query(`DELETE FROM scoped_memory WHERE id = $1`, [id]);
      }
      await this.auditLogger?.log('memory_deleted', req.auth?.userId || 'api', id);
      res.json({ deleted: true, id });
    } catch (err: any) {
      console.error('[SystemController] deleteMemory failed', { requestId: req.id, err });
      res.status(500).json({
        error: { code: 'MEMORY_DELETE_FAILED', message: 'An unexpected internal error occurred', requestId: req.id }
      });
    }
  };

  exportUserData = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.auth?.workspaceId;
      const goals = this.storage.stores.goal?.list ? await this.storage.stores.goal.list({ workspaceId, limit: 1000 }) : [];
      const docs = this.storage.stores.researchDocument?.list ? await this.storage.stores.researchDocument.list({ workspaceId, limit: 1000 }) : [];
      const runs = this.storage.stores.run?.list ? await this.storage.stores.run.list(undefined, 1000) : [];
      res.json({
        exportedAt: new Date().toISOString(),
        workspaceId: workspaceId ?? null,
        goals,
        documents: docs,
        runs
      });
    } catch (err: any) {
      console.error('[SystemController] exportUserData failed', { requestId: req.id, err });
      res.status(500).json({
        error: { code: 'EXPORT_FAILED', message: 'An unexpected internal error occurred', requestId: req.id }
      });
    }
  };

  purgeWorkspaceData = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.auth?.workspaceId;
      if (!workspaceId) {
        res.status(400).json({
          error: { code: 'WORKSPACE_REQUIRED', message: 'x-workspace-id header is required to purge workspace data', requestId: req.id }
        });
        return;
      }
      if (this.storage.sqliteDb) {
        await this.storage.sqliteDb.run(`DELETE FROM goals WHERE workspace_id = ?`, workspaceId);
        await this.storage.sqliteDb.run(`DELETE FROM research_documents WHERE workspace_id = ?`, workspaceId);
      } else if (this.storage.postgresDb) {
        const pool = this.storage.postgresDb.getPool();
        await pool.query(`DELETE FROM goals WHERE workspace_id = $1`, [workspaceId]);
        await pool.query(`DELETE FROM research_documents WHERE workspace_id = $1`, [workspaceId]);
      }
      await this.auditLogger?.log('workspace_purged', req.auth?.userId || 'api', String(workspaceId));
      res.json({ purged: true, workspaceId });
    } catch (err: any) {
      console.error('[SystemController] purgeWorkspaceData failed', { requestId: req.id, err });
      res.status(500).json({
        error: { code: 'PURGE_FAILED', message: 'An unexpected internal error occurred', requestId: req.id }
      });
    }
  };

  listAuditLogs = async (req: Request, res: Response): Promise<void> => {
    try {
      const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : 50;
      const logs = this.auditLogger ? await this.auditLogger.list(limit) : [];
      res.json({ logs, count: logs.length });
    } catch (err: any) {
      res.status(500).json({
        error: { code: 'AUDIT_FETCH_FAILED', message: 'An unexpected internal error occurred', requestId: req.id }
      });
    }
  };

  importSkill = async (req: Request, res: Response): Promise<void> => {
    try {
      const { content, explicitApprove } = req.body || {};
      if (!content || typeof content !== 'string') {
        res.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: 'Field "content" (SKILL.md markdown) is required', requestId: req.id }
        });
        return;
      }
      const result = importSkillMd(content, undefined, { explicitApprove: Boolean(explicitApprove) });
      res.status(201).json(result);
    } catch (err: any) {
      if (err instanceof SkillScanBlockedError) {
        res.status(400).json({
          error: {
            code: err.code,
            message: err.message,
            requestId: req.id,
            details: { findings: err.findings }
          }
        });
        return;
      }
      res.status(400).json({
        error: { code: 'SKILL_IMPORT_FAILED', message: err.message, requestId: req.id }
      });
    }
  };
}
