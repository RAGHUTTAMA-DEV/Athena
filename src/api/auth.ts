import { Request, Response, NextFunction } from 'express';
import { timingSafeEqual, createHash } from 'node:crypto';

export interface AuthContext {
  userId?: string;
  workspaceId?: number;
  allowedWorkspaces: number[];
  roles?: string[];
  isAuthorized: boolean;
}

export interface ApiKeyEntry {
  key: string;
  userId?: string;
  workspaceIds: number[];
  roles?: string[];
}

export interface AuthMiddlewareOptions {
  apiKey?: string;
  apiKeys?: ApiKeyEntry[];
  defaultWorkspaces?: number[];
  insecureDev?: boolean;
}

const KEY_PLACEHOLDERS = ['change_in_production', 'your_', 'secret_key'];

export function validateApiKeyStrength(key: string | undefined): { valid: boolean; reason?: string } {
  if (!key || typeof key !== 'string') {
    return { valid: false, reason: 'ATHENA_API_KEY is missing' };
  }
  if (key.length < 32) {
    return { valid: false, reason: 'ATHENA_API_KEY must be at least 32 characters' };
  }
  const lower = key.toLowerCase();
  const matched = KEY_PLACEHOLDERS.find((p) => lower.includes(p));
  if (matched) {
    return { valid: false, reason: `ATHENA_API_KEY contains placeholder "${matched}"` };
  }
  return { valid: true };
}

export function constantTimeCompare(a: string, b: string): boolean {
  if (!a || !b) return false;
  const hashA = createHash('sha256').update(a, 'utf8').digest();
  const hashB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(hashA, hashB);
}

function parseDefaultWorkspaces(raw?: string): number[] {
  if (!raw) return [1];
  const parsed = raw
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n > 0);
  return parsed.length > 0 ? parsed : [1];
}

export function authMiddleware(optionsOrKey?: string | AuthMiddlewareOptions) {
  const opts: AuthMiddlewareOptions =
    typeof optionsOrKey === 'string'
      ? { apiKey: optionsOrKey }
      : optionsOrKey || {};

  return (req: Request, res: Response, next: NextFunction) => {
    // Exclude health and documentation from auth
    if (
      req.path.startsWith('/health') ||
      req.path.startsWith('/metrics') ||
      req.path.startsWith('/docs') ||
      req.path.startsWith('/api/v1/openapi.json')
    ) {
      return next();
    }

    const defaultWorkspaces = opts.defaultWorkspaces || parseDefaultWorkspaces(process.env.ATHENA_ALLOWED_WORKSPACES);

    if (opts.insecureDev && process.env.ATHENA_INSECURE_DEV === '1') {
      const wsResult = resolveWorkspaceId(req.headers['x-workspace-id'], defaultWorkspaces);
      if (!wsResult.ok) {
        return res.status(wsResult.status).json({
          error: {
            code: wsResult.code,
            message: wsResult.message,
            requestId: req.id,
            details: {}
          }
        });
      }
      req.auth = {
        userId: 'dev_local',
        workspaceId: wsResult.workspaceId,
        allowedWorkspaces: defaultWorkspaces,
        roles: ['owner'],
        isAuthorized: true
      };
      return next();
    }

    const authHeader = req.headers.authorization;
    const customHeader = req.headers['x-api-key'] as string | undefined;
    const queryToken = req.method === 'GET' && req.path.endsWith('/events')
      ? ((req.query.apiKey || req.query.token) as string | undefined)
      : undefined;
    const token = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : (customHeader?.trim() || queryToken?.trim());

    if (!token) {
      return res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Invalid or missing API key',
          requestId: req.id,
          details: {}
        }
      });
    }

    let matchedEntry: ApiKeyEntry | null = null;

    if (opts.apiKeys && opts.apiKeys.length > 0) {
      for (const entry of opts.apiKeys) {
        if (entry.key && constantTimeCompare(token, entry.key)) {
          matchedEntry = entry;
          break;
        }
      }
    }

    if (!matchedEntry) {
      const configuredKey = opts.apiKey ?? process.env.ATHENA_API_KEY;
      if (configuredKey && constantTimeCompare(token, configuredKey)) {
        matchedEntry = {
          key: configuredKey,
          userId: 'api_owner',
          workspaceIds: defaultWorkspaces,
          roles: ['owner']
        };
      }
    }

    if (!matchedEntry) {
      return res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Invalid or missing API key',
          requestId: req.id,
          details: {}
        }
      });
    }

    const wsResult = resolveWorkspaceId(req.headers['x-workspace-id'], matchedEntry.workspaceIds);
    if (!wsResult.ok) {
      return res.status(wsResult.status).json({
        error: {
          code: wsResult.code,
          message: wsResult.message,
          requestId: req.id,
          details: {}
        }
      });
    }

    req.auth = {
      userId: matchedEntry.userId,
      workspaceId: wsResult.workspaceId,
      allowedWorkspaces: matchedEntry.workspaceIds,
      roles: matchedEntry.roles || ['owner'],
      isAuthorized: true
    };

    next();
  };
}

function resolveWorkspaceId(
  headerVal: string | string[] | undefined,
  allowedWorkspaces: number[]
): { ok: true; workspaceId: number | undefined } | { ok: false; status: number; code: string; message: string } {
  if (headerVal === undefined || headerVal === '') {
    return { ok: true, workspaceId: undefined };
  }
  const raw = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_WORKSPACE_ID',
      message: 'x-workspace-id must be a positive integer'
    };
  }
  if (!allowedWorkspaces.includes(parsed)) {
    return {
      ok: false,
      status: 403,
      code: 'WORKSPACE_ACCESS_DENIED',
      message: `Access denied to workspace ${parsed}`
    };
  }
  return { ok: true, workspaceId: parsed };
}
