import pino from 'pino';
import { CredentialManager } from '../security/credentialManager.js';

export const logger = pino({
  level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers["x-api-key"]',
      '*.apiKey',
      '*.token',
      '*.secret',
      '*.password'
    ],
    censor: '[REDACTED]'
  },
  hooks: {
    logMethod(args, method) {
      const cm = CredentialManager.getInstance();
      const redactedArgs = args.map((arg) => (typeof arg === 'string' ? cm.redactString(arg) : arg));
      return method.apply(this, redactedArgs as any);
    }
  }
});

export function childLogger(ctx: {
  requestId?: string;
  runId?: string;
  goalId?: string;
  sessionId?: string;
}) {
  return logger.child(ctx);
}
