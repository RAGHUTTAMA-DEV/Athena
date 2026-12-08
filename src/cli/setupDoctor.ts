import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { randomBytes } from 'node:crypto';
import { validateApiKeyStrength } from '../api/auth.js';
import { isLoopbackHost } from '../api/startServer.js';
import { probeDockerDaemon } from '../tools/dockerBackend.js';
import { validateMcpServerConfig } from '../mcp/mcpManager.js';
import { AthenaConfig, getDefaultConfigPath, loadAthenaConfig } from '../config/schema.js';

export interface DoctorCheck {
  name: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  message: string;
}

export async function runDoctor(options?: {
  env?: NodeJS.ProcessEnv;
  configPath?: string;
  mcpConfigPath?: string;
}): Promise<{ checks: DoctorCheck[]; ok: boolean }> {
  const env = options?.env || process.env;
  const config = loadAthenaConfig(options?.configPath, env);
  const checks: DoctorCheck[] = [];

  // 1. API Key strength
  const keyCheck = validateApiKeyStrength(env.ATHENA_API_KEY);
  checks.push(
    keyCheck.valid
      ? { name: 'api_key', status: 'PASS', message: 'ATHENA_API_KEY is strong (>=32 chars)' }
      : { name: 'api_key', status: 'FAIL', message: keyCheck.reason || 'Weak or missing ATHENA_API_KEY' }
  );

  // 2. Bind address
  checks.push(
    isLoopbackHost(config.host)
      ? { name: 'bind_host', status: 'PASS', message: `Loopback bind (${config.host})` }
      : { name: 'bind_host', status: 'WARN', message: `Non-loopback bind (${config.host}); ensure TLS reverse proxy` }
  );

  // 3. CORS
  checks.push(
    config.corsOrigins.includes('*')
      ? { name: 'cors', status: 'FAIL', message: 'Wildcard CORS (*) is insecure' }
      : { name: 'cors', status: 'PASS', message: `CORS allowlist: ${config.corsOrigins.join(', ')}` }
  );

  // 4. DM Policy & owners
  if (config.dmPolicy === 'open') {
    checks.push({ name: 'dm_policy', status: 'WARN', message: 'dmPolicy is open; recommend pairing or allowlist' });
  } else {
    checks.push({ name: 'dm_policy', status: 'PASS', message: `dmPolicy is ${config.dmPolicy}` });
  }

  // 5. Docker
  const docker = probeDockerDaemon();
  checks.push(
    docker.available
      ? { name: 'docker', status: 'PASS', message: `Docker daemon v${docker.version} available` }
      : { name: 'docker', status: 'WARN', message: `Docker unavailable (${docker.reason || 'not running'})` }
  );

  // 6. MCP pinning
  const mcpPath = options?.mcpConfigPath || path.resolve(process.cwd(), 'mcp_servers.json');
  if (fs.existsSync(mcpPath)) {
    try {
      const mcpCfg = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
      const bad: string[] = [];
      for (const [name, srv] of Object.entries<any>(mcpCfg.mcpServers || {})) {
        const res = validateMcpServerConfig(name, srv);
        if (!res.valid) bad.push(name);
      }
      checks.push(
        bad.length === 0
          ? { name: 'mcp_pinning', status: 'PASS', message: 'All MCP servers are pinned' }
          : { name: 'mcp_pinning', status: 'FAIL', message: `Unpinned MCP servers: ${bad.join(', ')}` }
      );
    } catch (err: any) {
      checks.push({ name: 'mcp_pinning', status: 'WARN', message: `Could not parse mcp_servers.json: ${err.message}` });
    }
  } else {
    checks.push({ name: 'mcp_pinning', status: 'PASS', message: 'No mcp_servers.json configured' });
  }

  const ok = checks.every((c) => c.status !== 'FAIL');
  return { checks, ok };
}

export function runSetup(options?: {
  configPath?: string;
  envPath?: string;
  driver?: 'sqlite' | 'postgres';
  dmPolicy?: 'pairing' | 'allowlist' | 'open';
  sandboxMode?: 'untrusted' | 'all' | 'off';
  ownerIds?: string[];
}): { configPath: string; envPath: string; apiKey: string; config: AthenaConfig } {
  const configPath = options?.configPath || getDefaultConfigPath();
  const envPath = options?.envPath || path.resolve(process.cwd(), '.env');
  const apiKey = randomBytes(32).toString('hex');

  const config: AthenaConfig = {
    databaseDriver: options?.driver || 'sqlite',
    sqlitePath: './state.db',
    host: '127.0.0.1',
    port: 4000,
    corsOrigins: ['http://localhost:3000', 'http://localhost:5173'],
    dmPolicy: options?.dmPolicy || 'pairing',
    ownerIds: options?.ownerIds || [],
    ownerEmails: [],
    sandboxMode: options?.sandboxMode || 'untrusted',
    llmProvider: 'gemini',
    model: 'gemini-2.5-flash'
  };

  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), { encoding: 'utf8', mode: 0o600 });

  if (!fs.existsSync(envPath)) {
    const envBody = [
      `DATABASE_DRIVER=${config.databaseDriver}`,
      `SQLITE_PATH=${config.sqlitePath}`,
      `HOST=${config.host}`,
      `PORT=${config.port}`,
      `ATHENA_API_KEY=${apiKey}`,
      `CORS_ORIGINS=${config.corsOrigins.join(',')}`,
      `ATHENA_DM_POLICY=${config.dmPolicy}`,
      `ATHENA_SANDBOX_MODE=${config.sandboxMode}`,
      ''
    ].join('\n');
    fs.writeFileSync(envPath, envBody, { encoding: 'utf8', mode: 0o600 });
  }

  return { configPath, envPath, apiKey, config };
}

export function getGatewayServiceSpec(platform = os.platform()): { manager: string; command: string } {
  if (platform === 'win32') {
    return {
      manager: 'Windows Scheduled Task',
      command: `schtasks /Create /TN "AthenaGateway" /TR "node ${path.resolve(process.cwd(), 'dist/api/startServer.js')}" /SC ONLOGON /F`
    };
  }
  if (platform === 'darwin') {
    return {
      manager: 'launchd',
      command: `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.athena.gateway.plist`
    };
  }
  return {
    manager: 'systemd --user',
    command: `systemctl --user enable --now athena-gateway.service`
  };
}
