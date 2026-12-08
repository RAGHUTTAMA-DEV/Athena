import { WorkflowLearner, WorkflowDistillationInput } from './workflowLearner.js';
import { LearnedWorkflowRecord } from '../storage/stores/types.js';

export interface AutoProposalInput extends WorkflowDistillationInput {
  succeeded: boolean;
  verified: boolean;
  minSteps?: number;
}

export interface CuratorSkillEntry {
  id: string;
  name: string;
  usageCount: number;
  successRate: number;
  lastUsedAt: number;
  status: 'active' | 'proposed' | 'archived';
}

export interface CuratorResult {
  archivedIds: string[];
  flaggedForReviewIds: string[];
}

/**
 * Self-improving loop helpers (F2):
 * - Auto-proposes a skill (status: 'proposed') when a multi-step run succeeds & passes verification.
 * - Curator routine archives stale/unused skills and flags low-success skills.
 */
export class SelfImprovingLoop {
  static async maybeAutoProposeSkill(
    learner: WorkflowLearner,
    input: AutoProposalInput
  ): Promise<LearnedWorkflowRecord | null> {
    const minSteps = input.minSteps ?? 3;
    if (!input.succeeded || !input.verified || !input.steps || input.steps.length < minSteps) {
      return null;
    }
    return learner.distillWorkflow({
      intent: input.intent,
      sourceRunId: input.sourceRunId,
      steps: input.steps,
      dependencies: input.dependencies,
      requiredPermissions: input.requiredPermissions,
      expectedOutcome: input.expectedOutcome
    });
  }

  static runCurator(
    skills: CuratorSkillEntry[],
    options?: { staleAfterMs?: number; minSuccessRate?: number; now?: number }
  ): CuratorResult {
    const now = options?.now ?? Date.now();
    const staleAfterMs = options?.staleAfterMs ?? 30 * 24 * 60 * 60 * 1000;
    const minSuccessRate = options?.minSuccessRate ?? 0.3;

    const archivedIds: string[] = [];
    const flaggedForReviewIds: string[] = [];

    for (const s of skills) {
      if (s.status === 'archived') continue;
      if (s.usageCount === 0 && now - s.lastUsedAt > staleAfterMs) {
        s.status = 'archived';
        archivedIds.push(s.id);
      } else if (s.usageCount >= 3 && s.successRate < minSuccessRate) {
        flaggedForReviewIds.push(s.id);
      }
    }

    return { archivedIds, flaggedForReviewIds };
  }
}
