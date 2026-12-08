import * as fs from 'node:fs';
import * as path from 'node:path';

export interface ParsedSkillFrontmatter {
  name: string;
  description: string;
  tools?: string[];
  triggers?: string[];
  body: string;
}

export interface SkillScanFinding {
  severity: 'high' | 'medium';
  rule: string;
  match: string;
}

export class SkillScanBlockedError extends Error {
  public readonly code = 'SKILL_SCAN_BLOCKED';
  public readonly findings: SkillScanFinding[];
  constructor(message: string, findings: SkillScanFinding[]) {
    super(message);
    this.name = 'SkillScanBlockedError';
    this.findings = findings;
  }
}

const THREAT_PATTERNS: Array<{ rule: string; severity: 'high' | 'medium'; regex: RegExp }> = [
  { rule: 'pipe_to_shell', severity: 'high', regex: /\b(curl|wget)\b[^\n|]*\|\s*(sh|bash|zsh|pwsh|powershell)/i },
  { rule: 'encoded_powershell', severity: 'high', regex: /\bpowershell(\.exe)?\s+.*-(e|enc|encodedcommand)\b/i },
  { rule: 'large_base64_blob', severity: 'medium', regex: /[A-Za-z0-9+/]{80,}={0,2}/ },
  { rule: 'credential_access', severity: 'high', regex: /(\.env\b|id_rsa|id_ed25519|\.ssh\/|\.aws\/credentials)/i },
  { rule: 'outside_workspace_write', severity: 'high', regex: /(>\s*\/etc\/|>\s*~\/|C:\\Windows\\System32)/i }
];

export function parseSkillMd(content: string): ParsedSkillFrontmatter {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    throw new Error('Invalid SKILL.md: missing YAML frontmatter');
  }

  const fm = match[1];
  const body = match[2].trim();
  const getField = (key: string): string => {
    const m = fm.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'));
    return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
  };
  const getList = (key: string): string[] | undefined => {
    const inline = fm.match(new RegExp(`^${key}:\\s*\\[(.+)\\]`, 'm'));
    if (inline) {
      return inline[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    }
    return undefined;
  };

  const name = getField('name');
  const description = getField('description');
  if (!name || !description) {
    throw new Error('Invalid SKILL.md: frontmatter must include "name" and "description"');
  }

  return {
    name,
    description,
    tools: getList('tools'),
    triggers: getList('triggers'),
    body
  };
}

export function scanSkillForThreats(content: string): { safe: boolean; findings: SkillScanFinding[] } {
  const findings: SkillScanFinding[] = [];
  for (const rule of THREAT_PATTERNS) {
    const m = content.match(rule.regex);
    if (m) {
      findings.push({
        severity: rule.severity,
        rule: rule.rule,
        match: m[0].slice(0, 80)
      });
    }
  }
  return { safe: findings.length === 0, findings };
}

/**
 * Imports an agentskills.io-compatible SKILL.md into `skills/<name>/SKILL.md`
 * after running the static pre-install malware scan (F3).
 */
export function importSkillMd(
  content: string,
  skillsRoot = path.resolve(process.cwd(), 'skills'),
  options?: { explicitApprove?: boolean }
): { skillName: string; path: string; status: 'proposed' | 'active'; findings: SkillScanFinding[] } {
  const parsed = parseSkillMd(content);
  const scan = scanSkillForThreats(content);

  if (!scan.safe && !options?.explicitApprove) {
    throw new SkillScanBlockedError(
      `Skill "${parsed.name}" flagged by pre-install security scan (${scan.findings.map((f) => f.rule).join(', ')}). Explicit approval required.`,
      scan.findings
    );
  }

  const safeDirName = parsed.name.replace(/[^a-zA-Z0-9_-]/g, '_');
  const targetDir = path.join(skillsRoot, safeDirName);
  fs.mkdirSync(targetDir, { recursive: true });
  const targetPath = path.join(targetDir, 'SKILL.md');
  fs.writeFileSync(targetPath, content, 'utf8');

  return {
    skillName: parsed.name,
    path: targetPath,
    status: options?.explicitApprove ? 'active' : 'proposed',
    findings: scan.findings
  };
}
