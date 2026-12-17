import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client.js';

function renderBodyBlock(bodyObj, bodyState, bodyBytes) {
  if (bodyState === 'unparseable_discarded') {
    return (
      <div className="alert alert-error">
        Body discarded (malformed JSON failed redaction safety check).
      </div>
    );
  }
  if (bodyState === 'truncated') {
    return (
      <div className="alert">
        Body exceeded capture size limit ({bodyBytes} bytes) and was truncated.
      </div>
    );
  }
  if (bodyState === 'binary' || bodyObj?.encoding === 'binary') {
    return <div className="alert">Binary payload ({bodyBytes} bytes) — preview omitted.</div>;
  }
  if (bodyState === 'empty' || bodyState === 'unavailable' || !bodyObj) {
    return <p className="muted">No body ({bodyState}).</p>;
  }
  const formatted =
    bodyObj.encoding === 'json' ? JSON.stringify(bodyObj.json, null, 2) : bodyObj.text;
  return <pre className="code-block">{formatted}</pre>;
}

export function CaptureDetail({
  captureId,
  projectId,
  onBack,
  onDeleted,
  onOpenReplay,
}) {
  const [capture, setCapture] = useState(null);
  const [environments, setEnvironments] = useState([]);
  const [assertions, setAssertions] = useState([]);
  const [replays, setReplays] = useState([]);
  const [selectedEnvId, setSelectedEnvId] = useState('');
  const [tab, setTab] = useState('request');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [replaying, setReplaying] = useState(false);

  const [assertKind, setAssertKind] = useState('status_equals');
  const [assertSelector, setAssertSelector] = useState('$.totalCents');
  const [assertExpected, setAssertExpected] = useState('200');
  const [assertError, setAssertError] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [cRes, eRes, aRes, rRes] = await Promise.all([
        api.getCapture(captureId),
        api.listEnvironments(projectId),
        api.listAssertions(captureId),
        api.listCaptureReplays(captureId),
      ]);
      setCapture(cRes.capture);
      setEnvironments(eRes.items);
      const defEnv = eRes.items.find((e) => e.isDefault) || eRes.items[0];
      if (defEnv) setSelectedEnvId(defEnv.id);
      setAssertions(aRes.items);
      setReplays(rRes.items);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [captureId, projectId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleLaunchReplay() {
    setError('');
    setReplaying(true);
    try {
      const key = crypto.randomUUID();
      const res = await api.enqueueReplay(captureId, selectedEnvId || undefined, key);
      onOpenReplay(res.replay.id);
    } catch (err) {
      setError(err.message);
    } finally {
      setReplaying(false);
    }
  }

  async function handleDelete() {
    if (!window.confirm('Delete this capture and all its replays and assertions?')) return;
    try {
      await api.deleteCapture(captureId);
      onDeleted();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleAddAssertion(e) {
    e.preventDefault();
    setAssertError('');
    let expectedVal = assertExpected;
    if (assertKind === 'status_equals') {
      expectedVal = Number(assertExpected);
      if (!Number.isInteger(expectedVal) || expectedVal < 100 || expectedVal > 599) {
        setAssertError('Expected status must be an integer 100..599.');
        return;
      }
    } else {
      try {
        expectedVal = JSON.parse(assertExpected);
      } catch {
        // treat as string scalar
      }
    }

    try {
      const payload =
        assertKind === 'status_equals'
          ? { kind: 'status_equals', expected: expectedVal }
          : { kind: 'json_path_equals', selector: assertSelector.trim(), expected: expectedVal };
      const res = await api.createAssertion(captureId, payload);
      setAssertions([...assertions, res.assertion]);
    } catch (err) {
      setAssertError(err.message);
    }
  }

  async function handleDeleteAssertion(id) {
    try {
      await api.deleteAssertion(id);
      setAssertions(assertions.filter((a) => a.id !== id));
    } catch (err) {
      setAssertError(err.message);
    }
  }

  if (loading) {
    return (
      <div className="card" aria-busy="true">
        <div className="skeleton" />
        <div className="skeleton" />
      </div>
    );
  }

  if (error && !capture) {
    return (
      <div className="card">
        <div className="alert alert-error" role="alert">
          {error}
        </div>
        <button type="button" className="btn" onClick={onBack}>
          Back to Captures
        </button>
      </div>
    );
  }

  const safeCurl = `curl -X ${capture.method} "<TARGET_BASE_URL>${capture.normalizedPathQuery}"${
    capture.requestBody?.text ? ` -H "Content-Type: application/json" -d '${capture.requestBody.text}'` : ''
  }`;

  const unreplayable = capture.requestBodyState === 'unparseable_discarded';

  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <button type="button" className="btn" onClick={onBack}>
          ← Back to Captures
        </button>
        <button type="button" className="btn btn-danger" onClick={handleDelete}>
          Delete Capture
        </button>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <div className="card">
        <h1 className="card-title mono">
          {capture.method} {capture.normalizedPathQuery}
        </h1>
        <div className="row" style={{ gap: 16, marginBottom: 12 }}>
          <span className="badge">Status: {capture.responseStatus ?? capture.outcome}</span>
          <span className="badge">
            Latency: {capture.durationMs !== null ? `${capture.durationMs} ms` : '—'}
          </span>
          <span className="mono muted">ID: {capture.id}</span>
        </div>

        <div className="row" style={{ alignItems: 'flex-end' }}>
          <div className="field" style={{ maxWidth: 340 }}>
            <label htmlFor="replay-env">Replay Target Environment</label>
            <select
              id="replay-env"
              value={selectedEnvId}
              onChange={(e) => setSelectedEnvId(e.target.value)}
            >
              {environments.map((env) => (
                <option key={env.id} value={env.id}>
                  {env.name} ({env.baseUrl})
                </option>
              ))}
            </select>
          </div>
          <div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={replaying || unreplayable}
              title={
                unreplayable
                  ? 'Capture body was discarded due to malformed JSON and cannot be replayed'
                  : undefined
              }
              onClick={handleLaunchReplay}
            >
              {replaying ? 'Enqueuing...' : 'Replay Request'}
            </button>
          </div>
        </div>
        {unreplayable && (
          <p className="muted" style={{ marginTop: 6 }}>
            Replay disabled: request body was discarded because malformed JSON could not be safely
            redacted.
          </p>
        )}
      </div>

      <div className="card">
        <div className="tabs" role="tablist">
          <button
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={tab === 'request'}
            onClick={() => setTab('request')}
          >
            Sanitized Request
          </button>
          <button
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={tab === 'response'}
            onClick={() => setTab('response')}
          >
            Sanitized Response
          </button>
          <button
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={tab === 'assertions'}
            onClick={() => setTab('assertions')}
          >
            Assertions ({assertions.length})
          </button>
          <button
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={tab === 'replays'}
            onClick={() => setTab('replays')}
          >
            Replays ({replays.length})
          </button>
        </div>

        {tab === 'request' && (
          <div>
            <h2 className="card-title">Safe Request Headers</h2>
            <pre className="code-block" style={{ marginBottom: 12 }}>
              {JSON.stringify(capture.safeRequestHeaders, null, 2)}
            </pre>
            <h2 className="card-title">
              Request Body{' '}
              <span className="muted mono">
                ({capture.requestBodyState}, {capture.requestBodyBytes} bytes
                {capture.requestBodySha256 ? `, sha256:${capture.requestBodySha256.slice(0, 12)}` : ''})
              </span>
            </h2>
            {renderBodyBlock(
              capture.requestBody,
              capture.requestBodyState,
              capture.requestBodyBytes
            )}
            <h2 className="card-title" style={{ marginTop: 14 }}>
              Safe cURL Template (Secrets Excluded)
            </h2>
            <pre className="code-block">{safeCurl}</pre>
          </div>
        )}

        {tab === 'response' && (
          <div>
            <h2 className="card-title">Safe Response Headers</h2>
            <pre className="code-block" style={{ marginBottom: 12 }}>
              {JSON.stringify(capture.safeResponseHeaders, null, 2)}
            </pre>
            <h2 className="card-title">
              Response Body{' '}
              <span className="muted mono">
                ({capture.responseBodyState}, {capture.responseBodyBytes} bytes
                {capture.responseBodySha256
                  ? `, sha256:${capture.responseBodySha256.slice(0, 12)}`
                  : ''})
              </span>
            </h2>
            {renderBodyBlock(
              capture.responseBody,
              capture.responseBodyState,
              capture.responseBodyBytes
            )}
          </div>
        )}

        {tab === 'assertions' && (
          <div>
            {assertError && (
              <div className="alert alert-error" role="alert">
                {assertError}
              </div>
            )}
            <form onSubmit={handleAddAssertion} className="row" style={{ marginBottom: 14 }}>
              <div className="field" style={{ flex: '0 0 170px' }}>
                <label htmlFor="assert-kind">Kind</label>
                <select
                  id="assert-kind"
                  value={assertKind}
                  onChange={(e) => setAssertKind(e.target.value)}
                >
                  <option value="status_equals">status_equals</option>
                  <option value="json_path_equals">json_path_equals</option>
                </select>
              </div>
              {assertKind === 'json_path_equals' && (
                <div className="field">
                  <label htmlFor="assert-sel">JSON Path</label>
                  <input
                    id="assert-sel"
                    className="mono"
                    value={assertSelector}
                    onChange={(e) => setAssertSelector(e.target.value)}
                  />
                </div>
              )}
              <div className="field">
                <label htmlFor="assert-exp">Expected Value</label>
                <input
                  id="assert-exp"
                  className="mono"
                  value={assertExpected}
                  onChange={(e) => setAssertExpected(e.target.value)}
                />
              </div>
              <div>
                <button type="submit" className="btn btn-primary">
                  Add Assertion
                </button>
              </div>
            </form>

            {assertions.length === 0 ? (
              <p className="muted">No assertions defined for this capture.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Kind</th>
                      <th>Selector</th>
                      <th>Expected</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {assertions.map((a) => (
                      <tr key={a.id}>
                        <td className="mono">{a.kind}</td>
                        <td className="mono">{a.selector || '—'}</td>
                        <td className="mono">{JSON.stringify(a.expected)}</td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-danger"
                            onClick={() => handleDeleteAssertion(a.id)}
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {tab === 'replays' && (
          <div>
            {replays.length === 0 ? (
              <p className="muted">No replays run for this capture yet.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Created</th>
                      <th>State</th>
                      <th>Attempt</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {replays.map((r) => (
                      <tr key={r.id}>
                        <td className="mono">{new Date(r.createdAt).toLocaleString()}</td>
                        <td>
                          <span className="badge">{r.state}</span>
                        </td>
                        <td>{r.attempt}</td>
                        <td>
                          <button type="button" className="btn" onClick={() => onOpenReplay(r.id)}>
                            Inspect
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
