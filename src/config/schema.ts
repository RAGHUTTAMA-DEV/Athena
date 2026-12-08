import { z } from 'zod';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

export const AthenaConfigSchema = z.object({
  databaseDriver: z.enum(['sqlite', 'postgres']).default('sqlite'),
  sqlitePath: z.string().default('./state.db'),
  host: z.string().default('127.0.0.1'),
  port: z.number().int().positive().default(4000),
  corsOrigins: z.array(z.string()).default(['http://localhost:3000', 'http://localhost:5173']),
  dmPolicy: z.enum(['pairing', 'allowlist', 'open']).default('pairing'),
  ownerIds: z.array(z.string()).default([]),
  ownerEmails: z.array(z.string()).default([]),
  sandboxMode: z.enum(['untrusted', 'all', 'off']).default('untrusted'),
  llmProvider: z.enum(['gemini', 'nvidia', 'ollama']).default('gemini'),
  model: z.string().default('gemini-2.5-flash')
});

export type AthenaConfig = z.infer<typeof AthenaConfigSchema>;

export function getDefaultConfigPath(): string {
  return path.join(os.homedir(), '.athena', 'config.json');
}

export function loadAthenaConfig(configPath = getDefaultConfigPath(), env: NodeJS.ProcessEnv = process.env): AthenaConfig {
  let fileObj: Record<string, any> = {};
  if (fs.existsSync(configPath)) {
    try {
      fileObj = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch {}
  }

  const merged = {
    ...fileObj,
    ...(env.DATABASE_DRIVER ? { databaseDriver: env.DATABASE_DRIVER } : {}),
    ...(env.SQLITE_PATH ? { sqlitePath: env.SQLITE_PATH } : {}),
    ...(env.HOST ? { host: env.HOST } : {}),
    ...(env.PORT ? { port: parseInt(env.PORT, 10) } : {}),
    ...(env.CORS_ORIGINS ? { corsOrigins: env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
    ...(env.ATHENA_DM_POLICY ? { dmPolicy: env.ATHENA_DM_POLICY } : {}),
    ...(env.ATHENA_SANDBOX_MODE ? { sandboxMode: env.ATHENA_SANDBOX_MODE } : {}),
    ...(env.LLM_PROVIDER ? { llmProvider: env.LLM_PROVIDER } : {}),
    ...(env.GEMINI_MODEL ? { model: env.GEMINI_MODEL } : {})
  };

  return AthenaConfigSchema.parse(merged);
}
