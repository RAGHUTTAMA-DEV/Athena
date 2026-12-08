import { Router } from 'express';
import { z } from 'zod';
import { DispatchService } from '../services/dispatchService.js';
import { HydrationService } from '../services/hydrationService.js';
import { SSEManager } from '../events/sseManager.js';
import { SessionsController } from '../controllers/sessionsController.js';
import { validateBody } from '../middleware/validateBody.js';

const submitMessageSchema = z.object({
  content: z.string().min(1),
  attachments: z.array(z.any()).optional(),
  metadata: z.record(z.string(), z.any()).optional()
}).strict();

export function registerSessionsRoutes(
  app: Router,
  services: { dispatch: DispatchService; hydration: HydrationService; sse: SSEManager; stores: any; storage?: any; agent?: any }
) {
  const controller = new SessionsController(services);

  app.post('/api/v1/sessions/:sessionId/messages', validateBody(submitMessageSchema), controller.submitMessage);
  app.get('/api/v1/sessions/:sessionId/messages', controller.getMessages);
  app.get('/api/v1/sessions/:sessionId/state', controller.getState);
  app.get('/api/v1/sessions/:sessionId/events', controller.getEvents);
  app.get('/api/v1/sessions', controller.listSessions);
}
