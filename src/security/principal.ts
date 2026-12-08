export type PrincipalRole = 'owner' | 'collaborator' | 'stranger';

export type Principal =
  | { role: 'owner'; id: string }
  | { role: 'collaborator'; id: string }
  | { role: 'stranger'; id: string; channel?: string };

export interface ToolPolicy {
  allowAll?: boolean;
  allow?: string[];
  deny?: string[];
  sandbox?: 'docker' | 'host';
}

export function policyForRole(role: PrincipalRole): ToolPolicy {
  switch (role) {
    case 'owner':
      return { allowAll: true };
    case 'collaborator':
      return {
        allow: ['readFile', 'searchDocuments', 'researchWeb'],
        sandbox: 'docker'
      };
    case 'stranger':
    default:
      return {
        allow: [],
        sandbox: 'docker'
      };
  }
}

export function isToolAllowedByPolicy(toolName: string, policy?: ToolPolicy): boolean {
  if (!policy) return true;
  if (policy.deny && policy.deny.includes(toolName)) return false;
  if (policy.allowAll) return true;
  if (policy.allow) return policy.allow.includes(toolName);
  return false;
}
