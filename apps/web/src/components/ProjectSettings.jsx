import { useEffect, useState } from 'react';
import { api } from '../api/client.js';

const PROTECTED = ['authorization', 'proxy-authorization', 'cookie', 'set-cookie'];

export function ProjectSettings({ project, onProjectUpdated }) {
  const [upstreamUrl, setUpstreamUrl] = useState(project.upstreamBaseUrl);
  const [rules, setRules] = useState([]);
  const [environments, setEnvironments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [envName, setEnvName] = useState('');
  const [envUrl, setEnvUrl] = useState('http://127.0.0.1:4012');
  const [envSaving, setEnvSaving] = useState(false);

  useEffect(() => {
    setUpstreamUrl(project.upstreamBaseUrl);
    setDirty(false);
    setStatusMsg('');
    setErrorMsg('');
    let cancelled = false;

    async function load() {
      setLoading(true);
      try {
        const [rRes, eRes] = await Promise.all([
          api.listRedactionRules(project.id),
          api.listEnvironments(project.id),
        ]);
        if (!cancelled) {
          setRules(rRes.items);
          setEnvironments(eRes.items);
        }
      } catch (err) {
        if (!cancelled) setErrorMsg(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [project.id, project.upstreamBaseUrl]);

  useEffect(() => {
    if (!dirty) return undefined;
    const onBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  function addRuleRow() {
    setRules([...rules, { kind: 'json_path', selector: '$.apiKey', replacement: '[REDACTED]', enabled: true }]);
    setDirty(true);
  }

  function updateRule(idx, patch) {
    setRules(rules.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
    setDirty(true);
  }

  function removeRule(idx) {
    setRules(rules.filter((_, i) => i !== idx));
    setDirty(true);
  }

  async function handleSaveAll(e) {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    setSaving(true);
    try {
      if (upstreamUrl.trim() !== project.upstreamBaseUrl) {
        await api.updateProject(project.id, { upstreamBaseUrl: upstreamUrl.trim() });
      }
      const savedRules = await api.replaceRedactionRules(
        project.id,
        rules.map((r) => ({
          kind: r.kind,
          selector: r.selector.trim(),
          replacement: r.replacement || '[REDACTED]',
          enabled: r.enabled !== false,
        }))
      );
      setRules(savedRules.items);
      setDirty(false);
      setStatusMsg('Project settings and redaction rules saved.');
      await onProjectUpdated();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleAddEnv(e) {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    if (!envName.trim()) {
      setErrorMsg('Environment name is required.');
      return;
    }
    setEnvSaving(true);
    try {
      const res = await api.createEnvironment(project.id, {
        name: envName.trim(),
        baseUrl: envUrl.trim(),
        isDefault: false,
      });
      setEnvironments([...environments, res.environment]);
      setEnvName('');
      setStatusMsg(`Environment "${res.environment.name}" added.`);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setEnvSaving(false);
    }
  }

  return (
    <div>
      {errorMsg && (
        <div className="alert alert-error" role="alert">
          {errorMsg}
        </div>
      )}
      {statusMsg && (
        <div className="alert alert-success" role="status">
          {statusMsg}
        </div>
      )}

      <form className="card" onSubmit={handleSaveAll}>
        <h1 className="card-title">Settings — {project.name}</h1>

        <div className="field" style={{ marginBottom: 14 }}>
          <label htmlFor="settings-upstream">Upstream Base URL</label>
          <input
            id="settings-upstream"
            value={upstreamUrl}
            onChange={(e) => {
              setUpstreamUrl(e.target.value);
              setDirty(true);
            }}
          />
        </div>

        <h2 className="card-title">Always-Protected Headers (Non-Overridable)</h2>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 16 }}>
          {PROTECTED.map((h) => (
            <span key={h} className="badge">
              {h}
            </span>
          ))}
        </div>

        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <h2 className="card-title" style={{ margin: 0 }}>
            Custom Redaction Rules
          </h2>
          <button type="button" className="btn" disabled={loading} onClick={addRuleRow}>
            + Add Rule
          </button>
        </div>

        {loading ? (
          <div className="skeleton" />
        ) : rules.length === 0 ? (
          <p className="muted">No custom rules configured. Only protected headers are stripped.</p>
        ) : (
          rules.map((rule, idx) => (
            <div key={idx} className="row" style={{ marginBottom: 8 }}>
              <div className="field" style={{ flex: '0 0 130px' }}>
                <label htmlFor={`rule-kind-${idx}`}>Kind</label>
                <select
                  id={`rule-kind-${idx}`}
                  value={rule.kind}
                  onChange={(e) => updateRule(idx, { kind: e.target.value })}
                >
                  <option value="json_path">json_path</option>
                  <option value="header">header</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor={`rule-sel-${idx}`}>Selector</label>
                <input
                  id={`rule-sel-${idx}`}
                  className="mono"
                  value={rule.selector}
                  placeholder={rule.kind === 'json_path' ? '$.user.secret' : 'x-api-key'}
                  onChange={(e) => updateRule(idx, { selector: e.target.value })}
                />
              </div>
              <div className="field" style={{ flex: '0 0 140px' }}>
                <label htmlFor={`rule-rep-${idx}`}>Replacement</label>
                <input
                  id={`rule-rep-${idx}`}
                  value={rule.replacement}
                  onChange={(e) => updateRule(idx, { replacement: e.target.value })}
                />
              </div>
              <div>
                <button type="button" className="btn btn-danger" onClick={() => removeRule(idx)}>
                  Remove
                </button>
              </div>
            </div>
          ))
        )}

        <div style={{ marginTop: 14 }}>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving...' : dirty ? 'Save Changes*' : 'Save Settings'}
          </button>
        </div>
      </form>

      <div className="card">
        <h2 className="card-title">Replay Target Environments</h2>
        <div className="table-wrap" style={{ marginBottom: 14 }}>
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Base URL</th>
                <th>Default</th>
              </tr>
            </thead>
            <tbody>
              {environments.map((env) => (
                <tr key={env.id}>
                  <td>{env.name}</td>
                  <td className="mono">{env.baseUrl}</td>
                  <td>{env.isDefault ? <span className="badge badge-ok">default</span> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <form onSubmit={handleAddEnv} className="row">
          <div className="field">
            <label htmlFor="env-name">Environment Name</label>
            <input
              id="env-name"
              value={envName}
              onChange={(e) => setEnvName(e.target.value)}
              placeholder="e.g. v2-fixed"
            />
          </div>
          <div className="field">
            <label htmlFor="env-url">Base URL</label>
            <input
              id="env-url"
              value={envUrl}
              onChange={(e) => setEnvUrl(e.target.value)}
              placeholder="http://127.0.0.1:4012"
            />
          </div>
          <div>
            <button type="submit" className="btn" disabled={envSaving}>
              {envSaving ? 'Adding...' : 'Add Environment'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
