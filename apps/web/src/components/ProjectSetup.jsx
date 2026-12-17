import { useState } from 'react';
import { api } from '../api/client.js';

export function ProjectSetup({
  projects,
  loading,
  error,
  selectedProject,
  onReload,
  onSelectProject,
  onOpenCaptures,
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [upstreamBaseUrl, setUpstreamBaseUrl] = useState('http://127.0.0.1:4011');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [createdBanner, setCreatedBanner] = useState('');
  const [copiedId, setCopiedId] = useState('');

  async function handleCreate(e) {
    e.preventDefault();
    setFormError('');
    setCreatedBanner('');
    if (!name.trim()) {
      setFormError('Project name is required.');
      return;
    }
    try {
      new URL(upstreamBaseUrl);
    } catch {
      setFormError('Upstream Base URL must be a valid http(s) URL.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.createProject({
        name: name.trim(),
        description: description.trim() || null,
        upstreamBaseUrl: upstreamBaseUrl.trim(),
      });
      setName('');
      setDescription('');
      setCreatedBanner(`Project "${res.project.name}" created.`);
      await onReload();
      onSelectProject(res.project);
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function copyProxyUrl(projectId) {
    const url = `${api.baseUrl}/capture/${projectId}/`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(projectId);
      setTimeout(() => setCopiedId(''), 2000);
    } catch {
      // Fallback: input field is already selectable
    }
  }

  return (
    <div>
      <div className="card">
        <h1 className="card-title">Create Project</h1>
        <p className="muted">
          Only HTTP requests explicitly routed through a project&apos;s proxy URL are captured and
          redacted.
        </p>

        {formError && (
          <div className="alert alert-error" role="alert">
            {formError}
          </div>
        )}
        {createdBanner && (
          <div className="alert alert-success" role="status">
            {createdBanner}{' '}
            <button type="button" className="btn" onClick={onOpenCaptures}>
              View Captures
            </button>
          </div>
        )}

        <form onSubmit={handleCreate}>
          <div className="row">
            <div className="field">
              <label htmlFor="proj-name">Project Name</label>
              <input
                id="proj-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Orders API (Synthetic)"
                maxLength={100}
              />
            </div>
            <div className="field">
              <label htmlFor="proj-upstream">Upstream Base URL</label>
              <input
                id="proj-upstream"
                value={upstreamBaseUrl}
                onChange={(e) => setUpstreamBaseUrl(e.target.value)}
                placeholder="http://127.0.0.1:4011"
              />
            </div>
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <div className="field">
              <label htmlFor="proj-desc">Description (optional)</label>
              <input
                id="proj-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Local synthetic fixture v1"
                maxLength={500}
              />
            </div>
            <div>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Creating...' : 'Create Project'}
              </button>
            </div>
          </div>
        </form>
      </div>

      <div className="card">
        <h2 className="card-title">Projects &amp; Proxy Endpoints</h2>
        {loading && (
          <div aria-busy="true">
            <div className="skeleton" />
            <div className="skeleton" />
          </div>
        )}
        {error && (
          <div className="alert alert-error" role="alert">
            {error}{' '}
            <button type="button" className="btn" onClick={onReload}>
              Retry
            </button>
          </div>
        )}
        {!loading && !error && projects.length === 0 && (
          <p className="muted">
            No projects yet. Create one above to get a capture proxy URL and record your first
            request.
          </p>
        )}
        {!loading &&
          projects.map((p) => {
            const proxyUrl = `${api.baseUrl}/capture/${p.id}/`;
            const isSelected = selectedProject?.id === p.id;
            return (
              <div
                key={p.id}
                className="card"
                style={{
                  marginBottom: 8,
                  borderColor: isSelected ? 'var(--accent)' : 'var(--border-subtle)',
                }}
              >
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <strong>{p.name}</strong>{' '}
                    {isSelected && <span className="badge badge-ok">Active</span>}
                    <div className="muted mono">{p.upstreamBaseUrl}</div>
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        onSelectProject(p);
                        onOpenCaptures();
                      }}
                    >
                      Open Captures
                    </button>
                  </div>
                </div>
                <div className="row" style={{ marginTop: 10 }}>
                  <div className="field">
                    <label htmlFor={`proxy-${p.id}`}>Capture Proxy Endpoint</label>
                    <input
                      id={`proxy-${p.id}`}
                      className="mono"
                      readOnly
                      value={proxyUrl}
                      onFocus={(e) => e.target.select()}
                    />
                  </div>
                  <div>
                    <button type="button" className="btn" onClick={() => copyProxyUrl(p.id)}>
                      {copiedId === p.id ? 'Copied' : 'Copy Proxy URL'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
      </div>
    </div>
  );
}
