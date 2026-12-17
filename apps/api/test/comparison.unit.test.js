import { describe, expect, it } from 'vitest';
import { compareCaptureAndReplay, evaluateAssertions } from '../src/services/comparisonService.js';
import { decodeCursor, encodeCursor } from '../src/services/captureService.js';

describe('comparisonService', () => {
  it('detects status and nested JSON diffs while ignoring volatile headers/latency', () => {
    const capture = {
      response_status: 500,
      safe_response_headers: { 'content-type': 'application/json', 'x-request-id': 'orig-1' },
      response_body: Buffer.from(
        JSON.stringify({ error: 'tax_failed', totalCents: null, currency: 'USD' })
      ),
      response_body_bytes: 55,
      response_body_state: 'stored',
      duration_ms: 42,
    };

    const result = {
      status: 200,
      safe_headers: { 'content-type': 'application/json', 'x-request-id': 'replay-2' },
      body: Buffer.from(
        JSON.stringify({ orderId: 'ord-1', totalCents: 2450, currency: 'USD' })
      ),
      body_bytes: 52,
      body_state: 'stored',
      duration_ms: 15,
    };

    const diff = compareCaptureAndReplay(capture, result);
    expect(diff.matched).toBe(false);
    expect(diff.status).toEqual({ before: 500, after: 200, changed: true });
    expect(diff.headers.changed).toBe(false);
    expect(diff.body.mode).toBe('json');
    expect(diff.body.changed).toBe(true);
    expect(diff.body.changedPaths).toEqual(
      expect.arrayContaining([
        { path: '$.error', kind: 'removed', before: 'tax_failed', after: undefined },
        { path: '$.orderId', kind: 'added', before: undefined, after: 'ord-1' },
        { path: '$.totalCents', kind: 'changed', before: null, after: 2450 },
      ])
    );
    expect(diff.latency).toEqual({ beforeMs: 42, afterMs: 15, deltaMs: -27 });
  });

  it('matches identical JSON responses even when latency and volatile headers differ', () => {
    const capture = {
      response_status: 200,
      safe_response_headers: { 'content-type': 'application/json', date: 'Mon, 01 Jan 2026' },
      response_body: Buffer.from(JSON.stringify({ ok: true, count: 3 })),
      response_body_bytes: 21,
      response_body_state: 'stored',
      duration_ms: 100,
    };
    const result = {
      status: 200,
      safe_headers: { 'content-type': 'application/json', date: 'Tue, 02 Jan 2026' },
      body: Buffer.from(JSON.stringify({ count: 3, ok: true })),
      body_bytes: 21,
      body_state: 'stored',
      duration_ms: 12,
    };

    const diff = compareCaptureAndReplay(capture, result);
    expect(diff.matched).toBe(true);
    expect(diff.body.changedPaths).toEqual([]);
  });

  it('evaluates status_equals and json_path_equals assertions', () => {
    const result = {
      status: 200,
      safe_headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ status: 'confirmed', totalCents: 2450 })),
    };

    const outcomes = evaluateAssertions(
      [
        { id: 'a1', kind: 'status_equals', selector: null, expected: 200 },
        { id: 'a2', kind: 'json_path_equals', selector: '$.totalCents', expected: 2450 },
        { id: 'a3', kind: 'json_path_equals', selector: '$.status', expected: 'pending' },
      ],
      result
    );

    expect(outcomes.map((o) => o.passed)).toEqual([true, true, false]);
  });
});

describe('cursor encoding', () => {
  it('round-trips created_at and id and rejects tampered cursors', () => {
    const id = '11111111-2222-3333-4444-555555555555';
    const ts = '2026-12-18T00:00:00.000Z';
    const cursor = encodeCursor(ts, id);
    expect(decodeCursor(cursor)).toEqual({ createdAt: ts, id });
    expect(() => decodeCursor('not-valid-base64!')).toThrow();
  });
});
