import * as path from 'path';
import { spawn, spawnSync } from 'child_process';
import { ExecutionBackend, LocalExecutionBackend } from './executionBackend.js';
import { ExecutionResult, ExecutionOptions, BackendStatus } from './toolTypes.js';
import { Principal } from '../security/principal.js';

export type SandboxMode = 'untrusted' | 'all' | 'off';

export class DockerUnavailableError extends Error {
  public readonly code = 'DOCKER_UNAVAILABLE';
  constructor(message = 'Docker daemon is not available; untrusted execution fails closed.') {
    super(message);
    this.name = 'DockerUnavailableError';
  }
}

export interface DockerBackendOptions {
  workspaceRoot?: string;
  image?: string;
  memoryLimit?: string;
  cpuLimit?: string;
  pidsLimit?: number;
  network?: string;
  id?: string;
}

export function probeDockerDaemon(): { available: boolean; reason?: string; version?: string } {
  try {
    const res = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
      timeout: 3000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    if (res.status === 0 && res.stdout?.trim()) {
      return { available: true, version: res.stdout.trim() };
    }
    const errText = (res.stderr || res.error?.message || 'Docker daemon not reachable').trim();
    return { available: false, reason: errText };
  } catch (err: any) {
    return { available: false, reason: err?.message || 'Docker CLI not found' };
  }
}

/**
 * OS-level container sandbox backend using Docker (S6).
 * Enforces read-only rootfs, workspace bind-mount only, --network none by default,
 * CPU/memory/PIDs limits, non-root user, and auto-removal.
 */
export class DockerExecutionBackend implements ExecutionBackend {
  public readonly id: string;
  public readonly type: 'sandbox' = 'sandbox';
  private workspaceRoot: string;
  private image: string;
  private memoryLimit: string;
  private cpuLimit: string;
  private pidsLimit: number;
  private network: string;
  private activeContainers: Set<string> = new Set();
  private started = false;

  constructor(options: DockerBackendOptions = {}) {
    this.workspaceRoot = path.resolve(options.workspaceRoot || process.cwd());
    this.image = options.image || process.env.ATHENA_SANDBOX_IMAGE || 'node:22-slim';
    this.memoryLimit = options.memoryLimit || '256m';
    this.cpuLimit = options.cpuLimit || '1';
    this.pidsLimit = options.pidsLimit ?? 64;
    this.network = options.network || 'none';
    this.id = options.id || `docker-${Date.now()}`;
  }

  async start(): Promise<void> {
    const probe = probeDockerDaemon();
    if (!probe.available) {
      throw new DockerUnavailableError(`Docker unavailable: ${probe.reason}`);
    }
    this.started = true;
  }

  async stop(): Promise<void> {
    this.started = false;
    for (const name of this.activeContainers) {
      try {
        spawnSync('docker', ['rm', '-f', name], { timeout: 3000, stdio: 'ignore' });
      } catch {}
    }
    this.activeContainers.clear();
  }

  buildDockerArgs(containerName: string, command: string, options?: ExecutionOptions): string[] {
    const net = options?.env?.ATHENA_SANDBOX_NETWORK || this.network;
    return [
      'run',
      '--rm',
      '--name', containerName,
      '--read-only',
      '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
      '--network', net,
      '--memory', this.memoryLimit,
      '--cpus', this.cpuLimit,
      '--pids-limit', String(this.pidsLimit),
      '--user', '65534:65534',
      '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges:true',
      '-v', `${this.workspaceRoot}:/workspace:rw`,
      '-w', '/workspace',
      '-e', 'HOME=/tmp',
      this.image,
      '/bin/sh', '-c', command
    ];
  }

  async execute(command: string, options?: ExecutionOptions): Promise<ExecutionResult> {
    const startTime = Date.now();
    if (!this.started) {
      await this.start();
    }

    const timeoutMs = options?.timeoutMs || 30000;
    const maxOutputBytes = options?.maxOutputBytes || 65536;
    const containerName = `athena_sb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const args = this.buildDockerArgs(containerName, command, options);

    this.activeContainers.add(containerName);

    return new Promise<ExecutionResult>((resolve) => {
      let settled = false;
      let timedOut = false;
      let stdout = '';
      let stderr = '';
      let truncated = false;

      const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });

      const timer = setTimeout(() => {
        if (!settled) {
          timedOut = true;
          try {
            spawnSync('docker', ['rm', '-f', containerName], { timeout: 3000, stdio: 'ignore' });
          } catch {}
          child.kill('SIGKILL');
        }
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        if (Buffer.byteLength(stdout) < maxOutputBytes) {
          stdout += chunk.toString('utf8');
        } else {
          truncated = true;
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        if (Buffer.byteLength(stderr) < maxOutputBytes) {
          stderr += chunk.toString('utf8');
        } else {
          truncated = true;
        }
      });

      child.on('error', (err: any) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.activeContainers.delete(containerName);
        resolve({
          exitCode: 1,
          stdout,
          stderr: err?.message || 'Docker execution error',
          durationMs: Date.now() - startTime,
          timedOut,
          killed: false,
          truncated
        });
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.activeContainers.delete(containerName);
        resolve({
          exitCode: code ?? 1,
          stdout,
          stderr,
          durationMs: Date.now() - startTime,
          timedOut,
          killed: timedOut,
          truncated
        });
      });
    });
  }

  async inspect(): Promise<BackendStatus> {
    const probe = probeDockerDaemon();
    return {
      type: 'sandbox',
      status: probe.available ? 'running' : 'stopped',
      workspaceRoot: this.workspaceRoot,
      activeProcesses: this.activeContainers.size
    };
  }

  async upload(_localPath: string, _remotePath: string): Promise<void> {
    throw new Error('DockerExecutionBackend uses bind-mounted workspace; direct upload not needed.');
  }

  async download(_remotePath: string, _localPath: string): Promise<void> {
    throw new Error('DockerExecutionBackend uses bind-mounted workspace; direct download not needed.');
  }
}

export function resolveSandboxMode(): SandboxMode {
  const raw = (process.env.ATHENA_SANDBOX_MODE || 'untrusted').toLowerCase();
  if (raw === 'all' || raw === 'off' || raw === 'untrusted') return raw;
  return 'untrusted';
}

/**
 * Selects the execution backend for a run based on trust level (S6).
 * Fails closed (throws DockerUnavailableError) if Docker is required and missing.
 */
export async function resolveExecutionBackendForRun(options: {
  workspaceRoot?: string;
  principal?: Principal;
  isBackground?: boolean;
  tainted?: boolean;
  mode?: SandboxMode;
}): Promise<ExecutionBackend> {
  const mode = options.mode ?? resolveSandboxMode();
  const isUntrusted =
    (options.principal && options.principal.role !== 'owner') ||
    Boolean(options.isBackground) ||
    Boolean(options.tainted);

  const needsDocker = mode === 'all' || (mode === 'untrusted' && isUntrusted);
  if (needsDocker) {
    const docker = new DockerExecutionBackend({ workspaceRoot: options.workspaceRoot });
    await docker.start(); // throws DockerUnavailableError if daemon missing (fail closed)
    return docker;
  }

  const local = new LocalExecutionBackend(options.workspaceRoot);
  await local.start();
  return local;
}
