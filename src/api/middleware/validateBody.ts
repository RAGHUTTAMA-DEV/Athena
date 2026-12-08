import { Request, Response, NextFunction } from 'express';
import { ZodSchema } from 'zod';

/**
 * Validates `req.body` against a Zod schema (rejecting unknown fields when
 * the schema is `.strict()`). Returns a standardized 400 error envelope on failure.
 */
export function validateBody<T>(schema: ZodSchema<T>) {
  return (req: Request, res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request body',
          requestId: req.id,
          details: parsed.error.flatten()
        }
      });
    }
    req.body = parsed.data;
    next();
  };
}

/**
 * Ensures any requested `workspaceId` query parameter is permitted for the
 * authenticated principal, defaulting to `req.auth?.workspaceId`.
 */
export function resolveAuthorizedWorkspace(
  req: Request,
  rawQueryWs?: unknown
): { ok: true; workspaceId: number | undefined } | { ok: false; status: number; code: string; message: string } {
  const allowed = req.auth?.allowedWorkspaces;
  if (rawQueryWs === undefined || rawQueryWs === '') {
    return { ok: true, workspaceId: req.auth?.workspaceId };
  }
  const parsed = Number(rawQueryWs);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return { ok: false, status: 400, code: 'INVALID_WORKSPACE_ID', message: 'workspaceId must be a positive integer' };
  }
  if (allowed && !allowed.includes(parsed)) {
    return { ok: false, status: 403, code: 'WORKSPACE_ACCESS_DENIED', message: `Access denied to workspace ${parsed}` };
  }
  return { ok: true, workspaceId: parsed };
}
