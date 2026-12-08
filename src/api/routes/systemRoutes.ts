import { Router } from 'express';
import { InitializedStorage } from '../../storage/storeFactory.js';
import { SystemController } from '../controllers/systemController.js';

import { AuditLogger } from '../../security/auditLogger.js';

export function registerSystemRoutes(
  app: Router,
  services: { storage: InitializedStorage; auditLogger?: AuditLogger }
): SystemController {
  const controller = new SystemController(services.storage, services.auditLogger);

  app.get('/health/live', controller.getLiveness);
  app.get('/health/ready', controller.getReadiness);
  app.get('/api/v1/system/capabilities', controller.listCapabilities);
  app.get('/api/v1/system/policy', controller.getPolicy);
  app.get('/api/v1/system/files', controller.listFiles);
  app.get('/api/v1/memory', controller.listMemories);
  app.delete('/api/v1/memory/:id', controller.deleteMemory);
  app.get('/api/v1/system/export', controller.exportUserData);
  app.post('/api/v1/system/purge', controller.purgeWorkspaceData);
  app.get('/api/v1/system/audit', controller.listAuditLogs);
  app.post('/api/v1/skills/import', controller.importSkill);
  return controller;
}
