import { Router } from 'express';
import { z } from 'zod';
import { GoalsController } from '../controllers/goalsController.js';
import { validateBody } from '../middleware/validateBody.js';

const createGoalSchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  priority: z.enum(['low', 'normal', 'high', 'critical']).optional(),
  budget: z.record(z.string(), z.any()).optional()
}).strict();

export function registerGoalsRoutes(app: Router, services: { stores: any; agent?: any }) {
  const controller = new GoalsController(services.stores, services.agent);

  app.get('/api/v1/goals', controller.listGoals);
  app.post('/api/v1/goals', validateBody(createGoalSchema), controller.createGoal);
  app.get('/api/v1/goals/:goalId', controller.getGoal);
  app.get('/api/v1/goals/:goalId/tasks', controller.getGoalTasks);
  app.post('/api/v1/goals/:goalId/plan', controller.planGoal);
  app.post('/api/v1/goals/:goalId/execute', controller.executeGoal);
  app.post('/api/v1/goals/:goalId/pause', controller.pauseGoal);
  app.post('/api/v1/goals/:goalId/resume', controller.resumeGoal);
}
