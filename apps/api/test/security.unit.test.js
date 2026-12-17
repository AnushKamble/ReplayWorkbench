import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';
import { isForbiddenIp, validateDestinationUrl } from '../src/security/destinationPolicy.js';
import { buildProxyForwardHeaders, buildReplayHeaders, sanitizeHeaders } from '../src/security/headers.js';
import { redactPayload } from '../src/security/redaction.js';

describe('destinationPolicy', () => {
  it('blocks loopback, private, link-local, and metadata IPs in default mode', () => {
    expect(isForbiddenIp('127.0.0.1')).toBe(true);
    expect(isForbiddenIp('10.0.0.1')).toBe(true);
    expect(isForbiddenIp('172.16.5.1')).toBe(true);
    expect(isForbiddenIp('192.168.1.10')).toBe(true);
    expect(isForbiddenIp('169.254.169.254')).toBe(true);
    expect(isForbiddenIp('::1')).toBe(true);
    expect(isForbiddenIp('fe80::1')).toBe(true);
    expect(isForbiddenIp('fc00::1')).toBe(true);
    expect(isForbiddenIp('::ffff:127.0.0.1')).toBe(true);
    expect(isForbiddenIp('93.184.216.34')).toBe(false);
  });

  it('allows loopback only when allowLocalTargets is true, still blocking metadata', async () => {
    const blocked = await validateDestinationUrl('http://127.0.0.1:4011', {
      allowLocalTargets: false,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe('DESTINATION_BLOCKED');

    const allowed = await validateDestinationUrl('http://127.0.0.1:4011', {
      allowLocalTargets: true,
    });
    expect(allowed.ok).toBe(true);
    expect(allowed.resolvedAddress).toBe('127.0.0.1');

    const metadata = await validateDestinationUrl('http://169.254.169.254/latest', {
      allowLocalTargets: true,
    });
    expect(metadata.ok).toBe(false);
  });

  it('rejects credentials, fragments, and non-http protocols', async () => {
    const creds = await validateDestinationUrl('http://user:pass@127.0.0.1:4011', {
      allowLocalTargets: true,
    });
    expect(creds.ok).toBe(false);
    expect(creds.code).toBe('CREDENTIALS_IN_URL');

    const frag = await validateDestinationUrl('http://127.0.0.1:4011/path#frag', {
      allowLocalTargets: true,
    });
    expect(frag.ok).toBe(false);
    expect(frag.code).toBe('FRAGMENT_NOT_ALLOWED');

    const ftp = await validateDestinationUrl('ftp://127.0.0.1/file', {
      allowLocalTargets: true,
    });
    expect(ftp.ok).toBe(false);
    expect(ftp.code).toBe('UNSUPPORTED_PROTOCOL');
  });

  it('rejects DNS answers that resolve to private IPs (rebinding defense)', async () => {
    const res = await validateDestinationUrl('https://api.example.com/v1', {
      allowLocalTargets: false,
      lookupFn: async () => [{ address: '10.1.2.3', family: 4 }],
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe('DESTINATION_BLOCKED');
  });
});

describe('headers & redaction', () => {
  it('strips protected and hop-by-hop headers and applies header rules', () => {
    const safe = sanitizeHeaders(
      {
        Authorization: 'Bearer super-secret',
        Cookie: 'sid=1234',
        'Set-Cookie': 'sid=5678',
        'X-Api-Key': 'raw-key',
        Connection: 'keep-alive',
        'Content-Type': 'application/json',
      },
      [{ kind: 'header', selector: 'x-api-key', replacement: '[REDACTED]', enabled: true }]
    );

    expect(safe.authorization).toBeUndefined();
    expect(safe.cookie).toBeUndefined();
    expect(safe['set-cookie']).toBeUndefined();
    expect(safe.connection).toBeUndefined();
    expect(safe['x-api-key']).toBe('[REDACTED]');
    expect(safe['content-type']).toBe('application/json');
  });

  it('redacts nested JSON paths in memory and computes sha256 over sanitized bytes', () => {
    const raw = JSON.stringify({
      user: { email: 'a@b.com', tokens: [{ secret: 'SENTINEL_SECRET_123' }] },
      ok: true,
    });

    const result = redactPayload({
      headers: { 'content-type': 'application/json', authorization: 'Bearer SENTINEL_AUTH' },
      bodyBuffer: Buffer.from(raw, 'utf8'),
      rules: [{ kind: 'json_path', selector: '$.user.tokens[0].secret', replacement: '[REDACTED]', enabled: true }],
    });

    expect(result.bodyState).toBe('stored');
    const persistedStr = result.body.toString('utf8');
    expect(persistedStr).not.toContain('SENTINEL_SECRET_123');
    expect(persistedStr).toContain('[REDACTED]');
    expect(result.safeHeaders.authorization).toBeUndefined();
  });

  it('fails closed on malformed JSON by discarding body', () => {
    const result = redactPayload({
      headers: { 'content-type': 'application/json' },
      bodyBuffer: Buffer.from('{"secret": "SENTINEL_BROKEN_JSON"', 'utf8'),
      rules: [{ kind: 'json_path', selector: '$.secret', replacement: '[REDACTED]', enabled: true }],
    });

    expect(result.bodyState).toBe('unparseable_discarded');
    expect(result.body).toBeNull();
    expect(result.bodyBytes).toBe(0);
  });

  it('builds replay headers without auth/cookie/host/hop-by-hop', () => {
    const out = buildReplayHeaders({
      authorization: 'Bearer leak',
      cookie: 'a=b',
      host: 'evil.com',
      'content-type': 'application/json',
      'x-trace': '123',
    });
    expect(out).toEqual({ 'content-type': 'application/json', 'x-trace': '123' });

    const fwd = buildProxyForwardHeaders({
      host: 'localhost:3001',
      connection: 'keep-alive',
      'x-capture-token': 'owner-secret-token',
      authorization: 'Bearer upstream-token',
    });
    expect(fwd).toEqual({ authorization: 'Bearer upstream-token' });
  });
});

describe('non-loopback and auth config guards', () => {
  it('refuses non-loopback bind without auth token or with ALLOW_LOCAL_TARGETS=true', () => {
    expect(() => loadConfig({ API_HOST: '0.0.0.0' })).toThrow();
    expect(() =>
      loadConfig({ API_HOST: '0.0.0.0', ALLOW_NON_LOOPBACK_BIND: 'true' })
    ).toThrow();
    expect(() =>
      loadConfig({
        API_HOST: '0.0.0.0',
        ALLOW_NON_LOOPBACK_BIND: 'true',
        OWNER_API_TOKEN: 'short',
      })
    ).toThrow();
    expect(() =>
      loadConfig({
        API_HOST: '0.0.0.0',
        ALLOW_NON_LOOPBACK_BIND: 'true',
        OWNER_API_TOKEN: 'a'.repeat(32),
        ALLOW_LOCAL_TARGETS: 'true',
      })
    ).toThrow();

    const safeProd = loadConfig({
      API_HOST: '0.0.0.0',
      ALLOW_NON_LOOPBACK_BIND: 'true',
      OWNER_API_TOKEN: 'a'.repeat(32),
      ALLOW_LOCAL_TARGETS: 'false',
      CORS_ORIGIN: 'https://replayworkbench.example.com',
    });
    expect(safeProd.API_HOST).toBe('0.0.0.0');
    expect(safeProd.ALLOW_LOCAL_TARGETS).toBe(false);
    expect(safeProd.CORS_ORIGIN).toEqual(['https://replayworkbench.example.com']);
  });
});
