import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs';

const SUITES = [
  'test_p3_self_evolution.js',
  'test_phase7_reliability_security.js',
  'test_v2_p1_agent_foundation.js',
  'test_v2_p2_persistent_autonomy.js',
  'test_v2_p3_memory_context.js',
  'test_v2_p4a_action_system.js',
  'test_v2_p4b_research_rag_docs.js',
  'test_v2_p5_learning.js',
  'test_v2_p6_multi_agent.js',
  'test_v2_p7_proactive.js',
  'test_v2_p8_communication.js',
  'test_v2_p10_intelligence.js',
  'test_v2_p11_reliability.js',
  'test_v2_p12_platform.js',
  'test_v2_p13.js',
  'test_workflows_core.js',
  'test_workflows_sprint2.js',
  'test_workflows_sprint3.js',
  'test_workflows_sprint4.js',
  'test_workflows_sprint5.js'
];

const distTestsDir = path.resolve(process.cwd(), 'dist', 'tests');
const results: Array<{ suite: string; ok: boolean; durationMs: number; status: number | null }> = [];

console.log(`\n=== Running ${SUITES.length} deterministic test suites ===\n`);

for (const suite of SUITES) {
  const fullPath = path.join(distTestsDir, suite);
  if (!fs.existsSync(fullPath)) {
    console.warn(`[SKIP] ${suite} not found in dist/tests`);
    continue;
  }
  const start = Date.now();
  console.log(`▶ Running ${suite}...`);
  const res = spawnSync(process.execPath, [fullPath], {
    stdio: 'inherit',
    env: process.env
  });
  const durationMs = Date.now() - start;
  const ok = res.status === 0;
  results.push({ suite, ok, durationMs, status: res.status });
  console.log(`${ok ? '✔ PASS' : '✘ FAIL'} ${suite} (${durationMs}ms)\n`);
}

const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok);

console.log('=====================================================');
console.log(`Test Summary: ${passed}/${results.length} suites passed`);
if (failed.length > 0) {
  console.error('Failed suites:', failed.map((f) => `${f.suite} (exit ${f.status})`).join(', '));
  process.exit(1);
}
console.log('🎉 ALL DETERMINISTIC SUITES PASSED!');
