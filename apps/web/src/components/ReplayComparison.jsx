import { useEffect, useState } from 'react';
import { api } from '../api/client.js';

const TERMINAL = new Set(['succeeded', 'failed', 'timed_out']);

export function ReplayComparison({ replayId, onBackToCapture, onOpenReplay }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer = null;
    let delayMs = 500;

    async function poll() {
      try {
        const res = await api.getReplay(replayId);
        if (cancelled) return;
        setData(res);
        setLoading(false);
        setError('');

        if (!TERMINAL.has(res.replay.state)) {
          delayMs = Math.min(delayMs + 300, 2500);
          timer = setTimeout(poll, delayMs);
        }
      } catch (err) {
        if (cancelled) return;
        setError(err.message);
        setLoading(false);
      }
    }

    setLoading(true);
    poll();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [replayId]);

  async function handleRetry() {
    if (!data?.replay) return;
    setRetrying(true);
    setError('');
    try {
      const res = await api.enqueueReplay(
        data.replay.captureId,
        data.replay.environmentId || undefined,
        crypto.randomUUID()
      );
      onOpenReplay(res.replay.id);
    } catch (err) {
      setError(err.message);
    } finally {
      setRetrying(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="card" aria-busy="true">
        <div className="skeleton" />
        <div className="skeleton" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="card">
        <div className="alert alert-error" role="alert">
          {error}
        </div>
        <button type="button" className="btn" onClick={onBackToCapture}>
          ← Back to Capture
        </button>
      </div>
    );
  }

  const { replay, result, comparison, assertions } = data;
  const stateBadge =
    replay.state === 'succeeded'
      ? 'badge-ok'
      : replay.state === 'failed' || replay.state === 'timed_out'
        ? 'badge-err'
        : 'badge-warn';

  const isStale =
    replay.state === 'running' &&
    replay.leaseUntil &&
    new Date(replay.leaseUntil).getTime() < Date.now();

  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <button type="button" className="btn" onClick={onBackToCapture}>
          ← Back to Capture
        </button>
        {(replay.state === 'failed' || replay.state === 'timed_out') && (
          <button type="button" className="btn btn-primary" onClick={handleRetry} disabled={retrying}>
            {retrying ? 'Retrying...' : 'Retry (New Idempotency Key)'}
          </button>
        )}
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <div className="card" aria-live="polite">
        <h1 className="card-title">Replay Status</h1>
        <div className="row" style={{ gap: 12, alignItems: 'center' }}>
          <span className={`badge ${stateBadge}`}>{replay.state}</span>
          <span className="mono muted">Job: {replay.id}</span>
          <span className="mono muted">Attempt: {replay.attempt}</span>
          {replay.errorCode && <span className="badge badge-err">{replay.errorCode}</span>}
        </div>

        {!TERMINAL.has(replay.state) && (
          <p className="muted" style={{ marginTop: 8 }}>
            {isStale
              ? 'Worker lease expired — waiting for worker recovery...'
              : 'Waiting for background worker to execute replay...'}
          </p>
        )}
      </div>

      {comparison && (
        <div className="card">
          <h2 className="card-title">
            Deterministic Comparison{' '}
            <span className={`badge ${comparison.matched ? 'badge-ok' : 'badge-warn'}`}>
              {comparison.matched ? 'MATCHED' : 'CHANGED'}
            </span>
          </h2>

          <div className="row" style={{ marginBottom: 14 }}>
            <div className="card" style={{ flex: '1 1 200px', marginBottom: 0 }}>
              <div className="muted">HTTP Status</div>
              <div className="mono" style={{ fontSize: 16, fontWeight: 700 }}>
                {comparison.status.before ?? '—'} → {comparison.status.after ?? '—'}
              </div>
            </div>
            <div className="card" style={{ flex: '1 1 200px', marginBottom: 0 }}>
              <div className="muted">Latency (Informational Only)</div>
              <div className="mono" style={{ fontSize: 16, fontWeight: 700 }}>
                {comparison.latency.beforeMs ?? '—'} ms → {comparison.latency.afterMs ?? '—'} ms
                {comparison.latency.deltaMs !== null
                  ? ` (${comparison.latency.deltaMs >= 0 ? '+' : ''}${comparison.latency.deltaMs} ms)`
                  : ''}
              </div>
            </div>
          </div>

          {comparison.headers.diffs.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <h3 className="card-title">Header Differences (Allowlisted)</h3>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Header</th>
                      <th>Before</th>
                      <th>After</th>
                    </tr>
                  </thead>
                  <tbody>
                    {comparison.headers.diffs.map((d) => (
                      <tr key={d.header}>
                        <td className="mono">{d.header}</td>
                        <td className="mono">{d.before ?? '—'}</td>
                        <td className="mono">{d.after ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <h3 className="card-title">Body Comparison ({comparison.body.mode})</h3>
          {comparison.body.mode === 'json' && (
            <>
              {comparison.body.changedPaths.length === 0 ? (
                <p className="muted">No JSON structural differences.</p>
              ) : (
                <div className="table-wrap" style={{ marginBottom: 12 }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Path</th>
                        <th>Change</th>
                        <th>Before</th>
                        <th>After</th>
                      </tr>
                    </thead>
                    <tbody>
                      {comparison.body.changedPaths.map((d, i) => {
                        const kindClass =
                          d.kind === 'added'
                            ? 'badge-ok'
                            : d.kind === 'removed'
                              ? 'badge-err'
                              : 'badge-warn';
                        return (
                          <tr key={`${d.path}-${i}`}>
                            <td className="mono">{d.path}</td>
                            <td>
                              <span className={`badge ${kindClass}`}>{d.kind}</span>
                            </td>
                            <td className="mono">
                              {d.before === undefined ? '—' : JSON.stringify(d.before)}
                            </td>
                            <td className="mono">
                              {d.after === undefined ? '—' : JSON.stringify(d.after)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}

          {comparison.body.mode === 'text' && (
            <div className="row">
              <div className="field">
                <label>Before Excerpt</label>
                <pre className="code-block">{comparison.body.beforeExcerpt}</pre>
              </div>
              <div className="field">
                <label>After Excerpt</label>
                <pre className="code-block">{comparison.body.afterExcerpt}</pre>
              </div>
            </div>
          )}

          {(comparison.body.mode === 'binary' || comparison.body.mode === 'unavailable') && (
            <p className="muted">{comparison.body.summary}</p>
          )}
        </div>
      )}

      {assertions && assertions.length > 0 && (
        <div className="card">
          <h2 className="card-title">Assertion Outcomes</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Kind</th>
                  <th>Selector</th>
                  <th>Expected</th>
                  <th>Actual</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {assertions.map((a) => (
                  <tr key={a.id}>
                    <td className="mono">{a.kind}</td>
                    <td className="mono">{a.selector || '—'}</td>
                    <td className="mono">{JSON.stringify(a.expected)}</td>
                    <td className="mono">{JSON.stringify(a.actual)}</td>
                    <td>
                      <span className={`badge ${a.passed ? 'badge-ok' : 'badge-err'}`}>
                        {a.passed ? 'PASS' : 'FAIL'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {result?.body && (
        <div className="card">
          <h2 className="card-title">Sanitized Replay Response Body</h2>
          <pre className="code-block">
            {result.body.encoding === 'json'
              ? JSON.stringify(result.body.json, null, 2)
              : result.body.text || result.body.preview}
          </pre>
        </div>
      )}
    </div>
  );
}
