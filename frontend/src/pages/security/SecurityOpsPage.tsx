import React, { useState, useEffect } from 'react';
import {
  Shield,
  Key,
  UserCheck,
  FileCode2,
  Activity,
  Download,
  Trash2,
  Plus,
  RotateCcw,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';
import { apiClient } from '../../lib/api/client';

export const SecurityOpsPage: React.FC = () => {
  const [apiKeyInput, setApiKeyInput] = useState(apiClient.getApiKey() || '');
  const [workspaceInput, setWorkspaceInput] = useState(apiClient.getWorkspaceId() || '');
  const [authStatus, setAuthStatus] = useState<string>('');

  const [pairingRequests, setPairingRequests] = useState<any[]>([]);
  const [pairChannel, setPairChannel] = useState('telegram');
  const [pairCode, setPairCode] = useState('');
  const [pairRole, setPairRole] = useState<'collaborator' | 'owner'>('collaborator');

  const [rules, setRules] = useState<any[]>([]);
  const [ruleTool, setRuleTool] = useState('executeCommand');
  const [rulePattern, setRulePattern] = useState('npm test');
  const [ruleDecision, setRuleDecision] = useState<'allow' | 'deny'>('allow');

  const [skillMd, setSkillMd] = useState(
    '---\nname: sample-skill\ndescription: Safe helper skill\ntools: [readFile]\n---\nSummarize workspace files cleanly.'
  );
  const [skillResult, setSkillResult] = useState<{ ok: boolean; message: string; findings?: any[] } | null>(null);

  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [metricsPreview, setMetricsPreview] = useState<string>('');
  const [healthStatus, setHealthStatus] = useState<any>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const loadAll = async () => {
    setErrorBanner(null);
    const [pairRes, rulesRes, auditRes, healthRes, metricsRes] = await Promise.allSettled([
      apiClient.listPairingRequests(),
      apiClient.listApprovalRules(),
      apiClient.listAuditLogs(25),
      apiClient.checkHealthReady(),
      apiClient.getMetricsText(),
    ]);
    if (pairRes.status === 'fulfilled') setPairingRequests(pairRes.value);
    else if ((pairRes.reason as any)?.status === 401 || (pairRes.reason as any)?.status === 403) {
      setErrorBanner((pairRes.reason as any).message);
    }
    if (rulesRes.status === 'fulfilled') setRules(rulesRes.value);
    if (auditRes.status === 'fulfilled') setAuditLogs(auditRes.value);
    if (healthRes.status === 'fulfilled') setHealthStatus(healthRes.value);
    if (metricsRes.status === 'fulfilled') {
      const lines = metricsRes.value
        .split('\n')
        .filter((l) => l.startsWith('athena_') && !l.startsWith('#'))
        .slice(0, 12);
      setMetricsPreview(lines.join('\n'));
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleSaveAuth = async () => {
    apiClient.setApiKey(apiKeyInput);
    apiClient.setWorkspaceId(workspaceInput);
    setAuthStatus('Saved. Verifying...');
    try {
      await apiClient.listApprovalRules();
      setAuthStatus('Authenticated & authorized.');
      await loadAll();
    } catch (err: any) {
      setAuthStatus(`Auth check failed: ${err.message}`);
    }
  };

  const handleApprovePairing = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiClient.approvePairing(pairChannel, pairCode, pairRole);
      setPairCode('');
      alert(`Approved ${res.externalUserId} as ${res.role}`);
      await loadAll();
    } catch (err: any) {
      alert(`Pairing failed: ${err.message}`);
    }
  };

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.createApprovalRule({ tool: ruleTool, pattern: rulePattern, decision: ruleDecision });
      await loadAll();
    } catch (err: any) {
      alert(`Failed to create rule: ${err.message}`);
    }
  };

  const handleRevokeRule = async (id: string) => {
    try {
      await apiClient.revokeApprovalRule(id);
      await loadAll();
    } catch (err: any) {
      alert(`Failed to revoke rule: ${err.message}`);
    }
  };

  const handleImportSkill = async (explicitApprove: boolean) => {
    try {
      const res = await apiClient.importSkillMd(skillMd, explicitApprove);
      setSkillResult({
        ok: true,
        message: `Imported "${res.skillName}" (${res.status}) -> ${res.path}`,
        findings: res.findings,
      });
    } catch (err: any) {
      setSkillResult({
        ok: false,
        message: err.message,
        findings: err.details?.findings,
      });
    }
  };

  const handleExportData = async () => {
    try {
      const data = await apiClient.exportUserData();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `athena_export_${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      alert(`Export failed: ${err.message}`);
    }
  };

  const handlePurgeWorkspace = async () => {
    if (!confirm('Purge all goals and documents in the active workspace?')) return;
    try {
      const res = await apiClient.purgeWorkspaceData();
      alert(`Purged workspace ${res.workspaceId}`);
      await loadAll();
    } catch (err: any) {
      alert(`Purge failed: ${err.message}`);
    }
  };

  const cardStyle: React.CSSProperties = {
    backgroundColor: 'var(--athena-surface)',
    border: '1px solid var(--athena-border)',
    borderRadius: 'var(--radius-sm)',
    padding: '16px',
    marginBottom: '16px',
  };

  const inputStyle: React.CSSProperties = {
    padding: '6px 10px',
    fontSize: '12px',
    backgroundColor: 'var(--athena-canvas)',
    color: 'var(--athena-text)',
    border: '1px solid var(--athena-border)',
    borderRadius: 'var(--radius-xs)',
  };

  return (
    <div style={{ padding: '24px 32px', maxWidth: '1040px', width: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
        <div>
          <h1 style={{ fontSize: '20px', fontWeight: 700, color: 'var(--athena-text)', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Shield size={18} /> Security, Pairing & Operations (P13)
          </h1>
          <p style={{ fontSize: '12px', color: 'var(--athena-text-muted)' }}>
            Manage API authentication, workspace scoping, channel pairing, approval rules, skill scanning, and audit/data controls.
          </p>
        </div>
        <button
          onClick={loadAll}
          style={{ ...inputStyle, display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
        >
          <RotateCcw size={12} /> Refresh
        </button>
      </div>

      {errorBanner && (
        <div style={{ ...cardStyle, borderColor: '#ef4444', color: '#ef4444', fontSize: '12px', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <AlertTriangle size={14} /> {errorBanner} — Set your ATHENA_API_KEY below.
        </div>
      )}

      {/* 1. API Key & Workspace Auth (S1 / S10) */}
      <div style={cardStyle}>
        <h2 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--athena-text)', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <Key size={14} /> API Key & Workspace Scoping (S1 / S10)
        </h2>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="password"
            placeholder="ATHENA_API_KEY (>=32 chars)"
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
            style={{ ...inputStyle, flex: 2, minWidth: '240px' }}
          />
          <input
            type="text"
            placeholder="Workspace ID (optional)"
            value={workspaceInput}
            onChange={(e) => setWorkspaceInput(e.target.value)}
            style={{ ...inputStyle, width: '160px' }}
          />
          <button
            onClick={handleSaveAuth}
            style={{ ...inputStyle, backgroundColor: 'var(--athena-accent)', color: '#fff', border: 'none', cursor: 'pointer', fontWeight: 600 }}
          >
            Save & Verify
          </button>
        </div>
        {authStatus && <div style={{ fontSize: '11px', color: 'var(--athena-text-muted)', marginTop: '8px' }}>{authStatus}</div>}
      </div>

      {/* 2. Channel Pairing (S3) */}
      <div style={cardStyle}>
        <h2 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--athena-text)', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <UserCheck size={14} /> Channel Pairing Requests (S3)
        </h2>
        <form onSubmit={handleApprovePairing} style={{ display: 'flex', gap: '8px', marginBottom: '10px', flexWrap: 'wrap' }}>
          <input value={pairChannel} onChange={(e) => setPairChannel(e.target.value)} placeholder="Channel (telegram)" style={{ ...inputStyle, width: '130px' }} />
          <input value={pairCode} onChange={(e) => setPairCode(e.target.value)} placeholder="8-char Pairing Code" style={{ ...inputStyle, width: '170px' }} />
          <select value={pairRole} onChange={(e) => setPairRole(e.target.value as any)} style={inputStyle}>
            <option value="collaborator">collaborator</option>
            <option value="owner">owner</option>
          </select>
          <button type="submit" style={{ ...inputStyle, cursor: 'pointer', fontWeight: 600 }}>Approve Code</button>
        </form>
        {pairingRequests.length === 0 ? (
          <div style={{ fontSize: '12px', color: 'var(--athena-text-muted)' }}>No pending pairing requests.</div>
        ) : (
          <div style={{ fontSize: '12px', color: 'var(--athena-text)' }}>
            {pairingRequests.map((r) => (
              <div key={r.id} style={{ padding: '6px 0', borderTop: '1px solid var(--athena-border-subtle)' }}>
                <strong>{r.channel}</strong> · {r.externalUserId} · expires {new Date(r.expiresAt).toLocaleString()}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Persisted Approval Rules (F5) */}
      <div style={cardStyle}>
        <h2 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--athena-text)', marginBottom: '10px' }}>
          Persisted Approval Rules (F5)
        </h2>
        <form onSubmit={handleCreateRule} style={{ display: 'flex', gap: '8px', marginBottom: '12px', flexWrap: 'wrap' }}>
          <input value={ruleTool} onChange={(e) => setRuleTool(e.target.value)} placeholder="Tool name or *" style={{ ...inputStyle, width: '160px' }} />
          <input value={rulePattern} onChange={(e) => setRulePattern(e.target.value)} placeholder="Command/arg pattern" style={{ ...inputStyle, flex: 1, minWidth: '180px' }} />
          <select value={ruleDecision} onChange={(e) => setRuleDecision(e.target.value as any)} style={inputStyle}>
            <option value="allow">allow</option>
            <option value="deny">deny</option>
          </select>
          <button type="submit" style={{ ...inputStyle, display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
            <Plus size={12} /> Add Rule
          </button>
        </form>
        {rules.length === 0 ? (
          <div style={{ fontSize: '12px', color: 'var(--athena-text-muted)' }}>No persisted approval rules configured.</div>
        ) : (
          rules.map((r) => (
            <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--athena-border-subtle)', fontSize: '12px' }}>
              <span>
                <strong style={{ color: r.decision === 'deny' ? '#ef4444' : '#22c55e' }}>{r.decision.toUpperCase()}</strong>{' '}
                <code>{r.tool}</code> matching <code>{r.pattern}</code>
              </span>
              <button onClick={() => handleRevokeRule(r.id)} style={{ ...inputStyle, color: '#ef4444', cursor: 'pointer' }}>Revoke</button>
            </div>
          ))
        )}
      </div>

      {/* 4. Skill Import & Pre-install Malware Scan (F3) */}
      <div style={cardStyle}>
        <h2 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--athena-text)', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <FileCode2 size={14} /> Skill Import & Pre-Install Security Scan (F3)
        </h2>
        <textarea
          rows={5}
          value={skillMd}
          onChange={(e) => setSkillMd(e.target.value)}
          style={{ ...inputStyle, width: '100%', fontFamily: 'monospace', marginBottom: '8px' }}
        />
        <div style={{ display: 'flex', gap: '8px' }}>
          <button onClick={() => handleImportSkill(false)} style={{ ...inputStyle, cursor: 'pointer', fontWeight: 600 }}>
            Scan & Import (Proposed)
          </button>
          <button onClick={() => handleImportSkill(true)} style={{ ...inputStyle, cursor: 'pointer' }}>
            Explicit Approve & Activate
          </button>
        </div>
        {skillResult && (
          <div style={{ marginTop: '8px', fontSize: '12px', color: skillResult.ok ? '#22c55e' : '#ef4444' }}>
            {skillResult.ok ? <CheckCircle2 size={12} style={{ display: 'inline', marginRight: 4 }} /> : <AlertTriangle size={12} style={{ display: 'inline', marginRight: 4 }} />}
            {skillResult.message}
          </div>
        )}
      </div>

      {/* 5. Metrics, Health, Audit & Data Safety (R6 / R7 / R10) */}
      <div style={cardStyle}>
        <h2 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--athena-text)', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <Activity size={14} /> Readiness, Prometheus Metrics & Data Controls (R6 / R7 / R10)
        </h2>
        <div style={{ display: 'flex', gap: '8px', marginBottom: '12px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '12px', color: 'var(--athena-text-muted)', alignSelf: 'center' }}>
            Readiness: <strong style={{ color: healthStatus?.status === 'ready' ? '#22c55e' : '#f59e0b' }}>{healthStatus?.status || 'unknown'}</strong>
          </span>
          <button onClick={handleExportData} style={{ ...inputStyle, display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
            <Download size={12} /> Export User Data
          </button>
          <button onClick={handlePurgeWorkspace} style={{ ...inputStyle, color: '#ef4444', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
            <Trash2 size={12} /> Purge Workspace
          </button>
        </div>
        {metricsPreview && (
          <pre style={{ ...inputStyle, fontSize: '11px', overflowX: 'auto', marginBottom: '10px' }}>{metricsPreview}</pre>
        )}
        <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '4px', color: 'var(--athena-text)' }}>Recent Audit Logs</div>
        {auditLogs.length === 0 ? (
          <div style={{ fontSize: '12px', color: 'var(--athena-text-muted)' }}>No audit events recorded yet.</div>
        ) : (
          auditLogs.slice(0, 8).map((l) => (
            <div key={l.id} style={{ fontSize: '11px', color: 'var(--athena-text-muted)', padding: '3px 0' }}>
              [{new Date(l.createdAt).toLocaleTimeString()}] <strong>{l.eventType}</strong> by {l.actor} {l.target ? `-> ${l.target}` : ''}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
