import { Router } from 'express';
import { z } from 'zod';
import { CommunicationController } from '../controllers/communicationController.js';
import { validateBody } from '../middleware/validateBody.js';

const pairingApproveSchema = z.object({
  channel: z.string().min(1),
  code: z.string().min(4),
  role: z.enum(['owner', 'collaborator']).optional()
}).strict();

export function registerCommunicationRoutes(app: Router, services: { stores: any; storage?: any }) {
  const controller = new CommunicationController(services.stores, services.storage);

  app.get('/api/v1/communication/channels', controller.listChannels);
  app.get('/api/v1/communication/conversations', controller.listConversations);
  app.get('/api/v1/calendar/events', controller.listCalendarEvents);
  app.post('/api/v1/calendar/events', controller.createCalendarEvent);
  app.get('/api/v1/pairing/requests', controller.listPairingRequests);
  app.post('/api/v1/pairing/approve', validateBody(pairingApproveSchema), controller.approvePairing);
}
