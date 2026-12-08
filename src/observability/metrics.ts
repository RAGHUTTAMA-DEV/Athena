import { Registry, Counter, Histogram, Gauge, collectDefaultMetrics } from 'prom-client';

export const metricsRegistry = new Registry();
collectDefaultMetrics({ register: metricsRegistry });

export const runsTotal = new Counter({
  name: 'athena_runs_total',
  help: 'Total agent runs by terminal status',
  labelNames: ['status'] as const,
  registers: [metricsRegistry]
});

export const runDurationSeconds = new Histogram({
  name: 'athena_run_duration_seconds',
  help: 'Agent run duration in seconds',
  labelNames: ['status'] as const,
  buckets: [0.1, 0.5, 1, 5, 15, 30, 60, 120],
  registers: [metricsRegistry]
});

export const toolCallsTotal = new Counter({
  name: 'athena_tool_calls_total',
  help: 'Total tool calls by tool name and status',
  labelNames: ['tool', 'status'] as const,
  registers: [metricsRegistry]
});

export const sseConnectionsGauge = new Gauge({
  name: 'athena_sse_connections',
  help: 'Active SSE connections',
  registers: [metricsRegistry]
});

export const queueDepthGauge = new Gauge({
  name: 'athena_queue_depth',
  help: 'Current queued run count',
  registers: [metricsRegistry]
});

export const budgetExceededTotal = new Counter({
  name: 'athena_budget_exceeded_total',
  help: 'Total budget exceeded rejections',
  labelNames: ['scope'] as const,
  registers: [metricsRegistry]
});

export const httpRequestsTotal = new Counter({
  name: 'athena_http_requests_total',
  help: 'Total HTTP requests by method, path, and status',
  labelNames: ['method', 'path', 'status'] as const,
  registers: [metricsRegistry]
});
