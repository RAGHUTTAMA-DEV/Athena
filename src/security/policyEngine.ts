import * as path from 'path';
import * as fs from 'fs';
import { PermissionModel, ToolPermissionRule } from '../identity/identityTypes.js';
import { isEmptyPermissionModel } from '../identity/identity.js';
import { ObfuscationDetector } from './obfuscationDetector.js';
import { Principal, ToolPolicy, isToolAllowedByPolicy } from './principal.js';

export type PolicyAction = 'allow' | 'deny' | 'require_confirmation';
export type PolicySeverity = 'low' | 'medium' | 'high' | 'critical';

export interface PolicyCheckResult {
  allowed: boolean;
  action: PolicyAction;
  reason?: string;
  severity?: PolicySeverity;
  ruleId?: string;
}

export interface SecurityPolicyConfig {
  workspaceRoot?: string;
  allowDestructiveCommands?: boolean;
  allowGlobalFs?: boolean;
  blockedFilePatterns?: RegExp[];
  blockedCommandPatterns?: RegExp[];
  sensitiveEnvPatterns?: RegExp[];
}

export class PolicyEngine {
  private static instance: PolicyEngine;
  private workspaceRoot: string;
  private allowDestructiveCommands: boolean;
  private allowGlobalFs: boolean;
  /**
   * Data-driven permission model (agent + user). Primary layer.
   * null means V1 behavior: default-allow, hardcoded rules only.
   */
  private permissionModel: PermissionModel | null = null;

  // Patterns for sensitive file paths that should never be read, overwritten or leaked
  private blockedFilePatterns: RegExp[] = [
    /(^|[/\\])\.env($|\..*)/i,                          // .env, .env.local, .env.production
    /(^|[/\\])id_(rsa|dsa|ecdsa|ed25519)($|\..*)/i,    // SSH private keys
    /\.(pem|key|pfx|p12|pkcs12)$/i,                     // Certificates & private keys
    /(^|[/\\])\.ssh([/\\]|$)/i,                         // .ssh directory
    /(^|[/\\])credentials(\.json|\.ini|\.xml)?$/i,     // Cloud & app credentials
    /(^|[/\\])client_secret.*\.json$/i,                 // OAuth client secrets
    /(^|[/\\])\.git[/\\]config$/i,                      // Git config (may contain tokens in URL)
    /(^|[/\\])\.aws([/\\]|$)/i,                         // AWS credentials
    /(^|[/\\])\.kube([/\\]config)?$/i,                  // Kubernetes credentials
    /\/etc\/(shadow|passwd|sudoers)/i,                  // Linux core auth files
    /\\system32\\config\\(sam|system|security)/i,       // Windows registry hives & SAM
  ];

  // Patterns for highly destructive or irreversible shell commands
  private blockedCommandPatterns: RegExp[] = [
    /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f*|-[a-zA-Z]*f[a-zA-Z]*r*)\s+[\/\\]?(\*|$|\s)/i, // rm -rf / or rm -rf *
    /\b(rmdir|rd)(\s+\/[a-zA-Z]+)*\s+[a-zA-Z]:\\?/i,                               // Windows rmdir /s /q C:\
    /\bdel(\s+\/[a-zA-Z]+)*\s+[a-zA-Z]:\\?/i,                                       // Windows del /f /s /q C:\
    /\bmkfs(\.[a-zA-Z0-9]+)?\s+/i,                                                 // Filesystem format
    /\bformat\s+[a-zA-Z]:/i,                                                        // Windows drive format
    /\bdd\s+if=.*of=(\/dev\/[a-z]+|[a-zA-Z]:)/i,                                   // Raw disk overwrites
    /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,                                    // Bash fork bomb
    /\b(shutdown|reboot|init\s+0|poweroff)\b/i,                                     // OS shutdown/reboot
    /\bdrop\s+database\b/i,                                                         // Direct SQL database drop
    /\bcurl\s+.*(@\.env|--data\s+.*process\.env)/i,                                // Secret exfiltration via curl
    /\b(cat|type|more|less|head|tail|get-content)\s+.*(\.env|id_(rsa|dsa|ecdsa|ed25519)|\.aws[/\\]credentials|\.ssh[/\\])/i, // Shell secret reads
  ];

  constructor(config?: SecurityPolicyConfig) {
    this.workspaceRoot = path.resolve(config?.workspaceRoot || process.env.ATHENA_WORKSPACE_ROOT || process.cwd());
    this.allowDestructiveCommands = config?.allowDestructiveCommands || false;
    this.allowGlobalFs = config?.allowGlobalFs ?? (process.env.ATHENA_ALLOW_GLOBAL_FS === '1' || process.env.ATHENA_WORKSPACE_BOUNDARY === 'off');
    if (config?.blockedFilePatterns) {
      this.blockedFilePatterns.push(...config.blockedFilePatterns);
    }
    if (config?.blockedCommandPatterns) {
      this.blockedCommandPatterns.push(...config.blockedCommandPatterns);
    }
  }

  public static getInstance(config?: SecurityPolicyConfig): PolicyEngine {
    if (!PolicyEngine.instance) {
      PolicyEngine.instance = new PolicyEngine(config);
    }
    return PolicyEngine.instance;
  }

  public setWorkspaceRoot(root: string): void {
    this.workspaceRoot = path.resolve(root);
  }

  public getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  public setAllowGlobalFs(enabled: boolean): void {
    this.allowGlobalFs = enabled;
  }

  public isGlobalFsAllowed(): boolean {
    return this.allowGlobalFs;
  }

  /** Install or clear the data-driven permission model. An empty model clears it. */
  public setPermissionModel(model: PermissionModel | null): void {
    this.permissionModel = !model || isEmptyPermissionModel(model) ? null : model;
  }

  public getPermissionModel(): PermissionModel | null {
    return this.permissionModel;
  }

  /**
   * First matching rule wins. composePermissionModels orders user denies
   * ahead of agent allows, so this walk must not prefer a tool-name match
   * over an earlier category deny.
   */
  private matchPermissionRule(toolName: string, toolPermissions?: string[]): ToolPermissionRule | null {
    if (!this.permissionModel) return null;
    for (const rule of this.permissionModel.toolPermissions) {
      if (rule.pattern === '*' || rule.pattern === toolName || toolPermissions?.includes(rule.pattern)) {
        return rule;
      }
    }
    return null;
  }

  /**
   * Evaluates filesystem operations (read, write, delete)
   */
  public evaluateFileAccess(filePath: string, operation: 'read' | 'write' | 'delete'): PolicyCheckResult {
    if (!filePath || typeof filePath !== 'string') {
      return {
        allowed: false,
        action: 'deny',
        reason: 'Empty or invalid file path provided.',
        severity: 'medium',
        ruleId: 'INVALID_PATH'
      };
    }

    const normalizedPath = path.normalize(filePath).trim();

    // Check sensitive file patterns
    for (const pattern of this.blockedFilePatterns) {
      if (pattern.test(normalizedPath)) {
        return {
          allowed: false,
          action: 'deny',
          reason: `Access to sensitive security file denied by policy (pattern matched: ${pattern.source}).`,
          severity: 'critical',
          ruleId: 'SENSITIVE_FILE_PROTECTION'
        };
      }
    }

    // Path traversal / escaping workspace root verification
    const resolvedPath = path.resolve(this.workspaceRoot, normalizedPath);
    const relative = path.relative(this.workspaceRoot, resolvedPath);

    // If file is outside workspace and attempts modification/deletion, restrict unless global FS is enabled
    const isOutsideWorkspace = relative.startsWith('..') || path.isAbsolute(relative);
    if (!this.allowGlobalFs && isOutsideWorkspace && (operation === 'write' || operation === 'delete')) {
      const extraRoots = this.permissionModel?.fileWriteRoots || [];
      for (const root of extraRoots) {
        const resolvedRoot = path.resolve(root);
        const rel = path.relative(resolvedRoot, resolvedPath);
        const inside = !rel.startsWith('..') && !path.isAbsolute(rel);
        if (inside) {
          return {
            allowed: true,
            action: 'allow',
            reason: `Path permitted by permission model write root: ${resolvedRoot}`,
            ruleId: 'PERMISSION_MODEL_WRITE_ROOT'
          };
        }
      }
      return {
        allowed: false,
        action: 'deny',
        reason: `Destructive file operation outside the active workspace is blocked (${normalizedPath}).`,
        severity: 'high',
        ruleId: 'WORKSPACE_BOUNDARY_ENFORCEMENT'
      };
    }

    // Symlink escape defense: if declared path is inside workspace, ensure canonical target is also inside
    if (!this.allowGlobalFs && !isOutsideWorkspace) {
      try {
        if (fs.existsSync(resolvedPath)) {
          const canonical = fs.realpathSync(resolvedPath);
          const canRel = path.relative(this.workspaceRoot, canonical);
          const isCanonicalOutside = canRel.startsWith('..') || path.isAbsolute(canRel);
          if (isCanonicalOutside) {
            const extraRoots = this.permissionModel?.fileWriteRoots || [];
            const insideExtra = extraRoots.some(root => {
              const r = path.relative(path.resolve(root), canonical);
              return !r.startsWith('..') && !path.isAbsolute(r);
            });
            if (!insideExtra) {
              return {
                allowed: false,
                action: 'deny',
                reason: `Symlink escape detected: real path "${canonical}" targets outside the workspace root.`,
                severity: 'critical',
                ruleId: 'SYMLINK_ESCAPE_DETECTED'
              };
            }
          }
        } else {
          // Path doesn't exist yet (e.g. write target); check parent directories for symlinks targeting outside
          let curr = path.dirname(resolvedPath);
          while (curr && curr !== path.dirname(curr)) {
            if (fs.existsSync(curr)) {
              const canonical = fs.realpathSync(curr);
              const canRel = path.relative(this.workspaceRoot, canonical);
              const isOutside = canRel.startsWith('..') || path.isAbsolute(canRel);
              if (isOutside) {
                const extraRoots = this.permissionModel?.fileWriteRoots || [];
                const insideExtra = extraRoots.some(root => {
                  const r = path.relative(path.resolve(root), canonical);
                  return !r.startsWith('..') && !path.isAbsolute(r);
                });
                if (!insideExtra) {
                  return {
                    allowed: false,
                    action: 'deny',
                    reason: `Symlink parent escape detected: directory "${curr}" resolves to "${canonical}" outside the workspace root.`,
                    severity: 'critical',
                    ruleId: 'SYMLINK_PARENT_ESCAPE_DETECTED'
                  };
                }
              }
              break;
            }
            curr = path.dirname(curr);
          }
        }
      } catch {
        // Ignore filesystem inspection errors on non-filesystem paths
      }
    }

    return {
      allowed: true,
      action: 'allow'
    };
  }

  /**
   * Evaluates terminal command execution, unmasking obfuscated payloads.
   */
  public evaluateCommand(command: string): PolicyCheckResult {
    if (!command || typeof command !== 'string') {
      return {
        allowed: false,
        action: 'deny',
        reason: 'Empty command string.',
        severity: 'medium',
        ruleId: 'EMPTY_COMMAND'
      };
    }

    const trimmed = command.trim();
    const obfuscation = ObfuscationDetector.getInstance().analyze(trimmed);
    const candidateCommands = [trimmed];
    if (obfuscation.isObfuscated && obfuscation.decodedCommand !== trimmed) {
      candidateCommands.push(obfuscation.decodedCommand);
    }

    if (!this.allowDestructiveCommands) {
      for (const cmd of candidateCommands) {
        for (const pattern of this.blockedCommandPatterns) {
          if (pattern.test(cmd)) {
            const isObf = obfuscation.isObfuscated && cmd === obfuscation.decodedCommand;
            return {
              allowed: false,
              action: 'deny',
              reason: isObf
                ? `Obfuscated destructive command blocked (${obfuscation.techniques.join(', ')}): "${cmd.slice(0, 60)}..."`
                : `Execution of potentially destructive command blocked by policy: "${cmd.slice(0, 60)}..."`,
              severity: 'critical',
              ruleId: isObf ? 'OBFUSCATED_DESTRUCTIVE_COMMAND' : 'DESTRUCTIVE_COMMAND_BLOCKED'
            };
          }
        }
      }
    }

    return {
      allowed: true,
      action: 'allow'
    };
  }

  /**
   * Central evaluation hook for any tool invocation.
   * The data-driven permission model is evaluated first. deny blocks
   * immediately. require_confirmation is flagged for the executor.
   * allow falls through so the V1 hardcoded rules still apply.
   */
  public evaluateToolCall(
    toolName: string,
    args: any,
    toolPermissions?: string[],
    options?: {
      isBackground?: boolean;
      backendType?: 'local' | 'sandbox';
      sandboxed?: boolean;
      principal?: Principal;
      toolPolicy?: ToolPolicy;
    }
  ): PolicyCheckResult {
    // 0. Principal-aware policy gate (highest precedence: principal deny > user deny > agent deny > allows)
    if (options?.toolPolicy && !isToolAllowedByPolicy(toolName, options.toolPolicy)) {
      return {
        allowed: false,
        action: 'deny',
        reason: `Tool "${toolName}" is denied for principal role "${options.principal?.role || 'restricted'}".`,
        severity: 'high',
        ruleId: 'PRINCIPAL_POLICY_DENIED'
      };
    }
    if (!options?.toolPolicy && options?.principal && options.principal.role === 'stranger') {
      return {
        allowed: false,
        action: 'deny',
        reason: `Tool "${toolName}" is denied: stranger principal has zero tool permissions.`,
        severity: 'high',
        ruleId: 'PRINCIPAL_STRANGER_DENIED'
      };
    }
    if (options?.isBackground) {
      const unsafeBackgroundTools = ['executeCommand', 'writeFile', 'replaceFileContent', 'deleteFile'];
      const isSandboxed = options?.backendType === 'sandbox' || options?.sandboxed === true;
      if (unsafeBackgroundTools.includes(toolName) && !isSandboxed) {
        return {
          allowed: false,
          action: 'deny',
          reason: `Background execution is restricted: exec/write tools are allowed ONLY inside the sandbox (sandbox backend required for "${toolName}").`,
          severity: 'high',
          ruleId: 'BACKGROUND_SAFE_TOOL_RESTRICTION'
        };
      }
    }

    const rule = this.matchPermissionRule(toolName, toolPermissions);
    if (rule && rule.effect === 'deny') {
      return {
        allowed: false,
        action: 'deny',
        reason: rule.reason || `Tool "${toolName}" is denied by the permission model (pattern: ${rule.pattern}).`,
        severity: 'high',
        ruleId: 'PERMISSION_MODEL_DENIED'
      };
    }
    if (rule && rule.effect === 'require_confirmation') {
      return {
        allowed: true,
        action: 'require_confirmation',
        reason: rule.reason || `Tool "${toolName}" requires confirmation per the permission model (pattern: ${rule.pattern}).`,
        severity: 'medium',
        ruleId: 'PERMISSION_MODEL_CONFIRMATION'
      };
    }

    switch (toolName) {
      case 'readFile': {
        const targetPath = args?.path || args?.filePath;
        if (targetPath) {
          return this.evaluateFileAccess(targetPath, 'read');
        }
        break;
      }

      case 'writeFile':
      case 'replaceFileContent': {
        const targetPath = args?.path || args?.filePath;
        if (targetPath) {
          return this.evaluateFileAccess(targetPath, 'write');
        }
        break;
      }

      case 'deleteFile': {
        const targetPath = args?.path || args?.filePath;
        if (targetPath) {
          return this.evaluateFileAccess(targetPath, 'delete');
        }
        break;
      }

      case 'executeCommand':
        if (args?.command) {
          return this.evaluateCommand(args.command);
        }
        break;

      default:
        break;
    }

    return {
      allowed: true,
      action: 'allow'
    };
  }
}
