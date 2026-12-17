import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client.js';

export function CapturesList({ project, onOpenCapture }) {
  const [items, setItems] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  const [method, setMethod] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const buildFilterParams = useCallback(() => {
    const params = { limit: 25 };
    if (method) params.method = method;
    if (status.trim()) params.status = status.trim();
    if (q.trim()) params.q = q.trim();
    if (from) params.from = new Date(from).toISOString();
    if (to) params.to = new Date(to).toISOString();
    return params;
  }, [method, status, q, from, to]);

  const loadInitial = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.listCaptures(project.id, buildFilterParams());
      setItems(res.items);
      setNextCursor(res.nextCursor);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [project.id, buildFilterParams]);

  useEffect(() => {
    loadInitial();
  }, [loadInitial]);

  async function handleLoadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const res = await api.listCaptures(project.id, {
        ...buildFilterParams(),
        cursor: nextCursor,
      });
      setItems((prev) => [...prev, ...res.items]);
      setNextCursor(res.nextCursor);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingMore(false);
    }
  }

  function clearFilters() {
    setMethod('');
    setStatus('');
    setQ('');
    setFrom('');
    setTo('');
  }

  const hasFilters = Boolean(method || status || q || from || to);

  return (
    <div>
      <div className="card">
        <h1 className="card-title">Captures — {project.name}</h1>
        <p className="muted mono" style={{ marginBottom: 12 }}>
          Proxy: {api.baseUrl}/capture/{project.id}/
        </p>

        <div className="row">
          <div className="field" style={{ flex: '0 0 120px' }}>
            <label htmlFor="flt-method">Method</label>
            <select id="flt-method" value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="">All</option>
              <option value="GET">GET</option>
              <option value="POST">POST</option>
              <option value="PUT">PUT</option>
              <option value="PATCH">PATCH</option>
              <option value="DELETE">DELETE</option>
            </select>
          </div>
          <div className="field" style={{ flex: '0 0 110px' }}>
            <label htmlFor="flt-status">Status</label>
            <input
              id="flt-status"
              type="number"
              min="100"
              max="599"
              placeholder="e.g. 500"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="flt-q">Path contains</label>
            <input
              id="flt-q"
              placeholder="/api/orders"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <div className="field" style={{ flex: '0 0 180px' }}>
            <label htmlFor="flt-from">From</label>
            <input
              id="flt-from"
              type="datetime-local"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <div className="field" style={{ flex: '0 0 180px' }}>
            <label htmlFor="flt-to">To</label>
            <input
              id="flt-to"
              type="datetime-local"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
          <div>
            <button type="button" className="btn" onClick={loadInitial}>
              Refresh
            </button>{' '}
            {hasFilters && (
              <button type="button" className="btn" onClick={clearFilters}>
                Clear
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        {error && (
          <div className="alert alert-error" role="alert">
            {error}{' '}
            <button type="button" className="btn" onClick={loadInitial}>
              Retry
            </button>
          </div>
        )}

        {loading ? (
          <div aria-busy="true">
            <div className="skeleton" />
            <div className="skeleton" />
            <div className="skeleton" />
          </div>
        ) : items.length === 0 ? (
          <div>
            {hasFilters ? (
              <p className="muted">
                No captures match the current filters.{' '}
                <button type="button" className="btn" onClick={clearFilters}>
                  Reset Filters
                </button>
              </p>
            ) : (
              <div>
                <p>No captures recorded yet for this project.</p>
                <p className="muted">Send a request through the proxy URL to record one:</p>
                <pre className="code-block">
                  {`curl -X POST "${api.baseUrl}/capture/${project.id}/api/orders" -H "Content-Type: application/json" -d '{"item":"widget"}'`}
                </pre>
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="table-wrap">
              <table aria-label="Captured HTTP requests">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Method &amp; Path</th>
                    <th>Status / Outcome</th>
                    <th>Latency</th>
                    <th>Bodies</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((c) => {
                    const statusBadge =
                      c.outcome !== 'response'
                        ? 'badge-warn'
                        : c.responseStatus >= 500
                          ? 'badge-err'
                          : c.responseStatus >= 400
                            ? 'badge-warn'
                            : 'badge-ok';
                    const methodBadge =
                      c.method === 'DELETE'
                        ? 'badge-err'
                        : c.method === 'POST' || c.method === 'PUT' || c.method === 'PATCH'
                          ? 'badge-info'
                          : '';
                    return (
                      <tr
                        key={c.id}
                        className="clickable-row"
                        tabIndex={0}
                        onClick={() => onOpenCapture(c.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onOpenCapture(c.id);
                          }
                        }}
                      >
                        <td className="mono">{new Date(c.createdAt).toLocaleTimeString()}</td>
                        <td className="mono">
                          <span className={`badge ${methodBadge}`}>{c.method}</span>{' '}
                          {c.normalizedPathQuery}
                        </td>
                        <td>
                          <span className={`badge ${statusBadge}`}>
                            {c.responseStatus ?? c.outcome}
                          </span>
                        </td>
                        <td className="mono">{c.durationMs !== null ? `${c.durationMs} ms` : '—'}</td>
                        <td className="muted">
                          req: {c.requestBodyState} / res: {c.responseBodyState}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {nextCursor && (
              <div style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={handleLoadMore}
                  disabled={loadingMore}
                >
                  {loadingMore ? 'Loading...' : 'Load More'}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
