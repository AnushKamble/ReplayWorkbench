import dns from 'node:dns/promises';
import net from 'node:net';

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return null;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function inCidr4(ipInt, baseStr, prefix) {
  const baseInt = ipv4ToInt(baseStr);
  if (baseInt === null) return false;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isLoopbackIp(ip) {
  if (net.isIPv4(ip)) {
    const ipInt = ipv4ToInt(ip);
    return ipInt !== null && inCidr4(ipInt, '127.0.0.0', 8);
  }
  if (net.isIPv6(ip)) {
    const normalized = ip.toLowerCase();
    if (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1') return true;
    if (normalized.startsWith('::ffff:')) {
      return isLoopbackIp(normalized.slice(7));
    }
  }
  return false;
}

export function isForbiddenIp(ip, { allowLoopback = false } = {}) {
  if (net.isIPv4(ip)) {
    const ipInt = ipv4ToInt(ip);
    if (ipInt === null) return true;
    if (allowLoopback && inCidr4(ipInt, '127.0.0.0', 8)) {
      return false;
    }
    const blockedCidrs = [
      ['0.0.0.0', 8],
      ['10.0.0.0', 8],
      ['100.64.0.0', 10],
      ['127.0.0.0', 8],
      ['169.254.0.0', 16],
      ['172.16.0.0', 12],
      ['192.0.0.0', 24],
      ['192.0.2.0', 24],
      ['192.168.0.0', 16],
      ['198.18.0.0', 15],
      ['198.51.100.0', 24],
      ['203.0.113.0', 24],
      ['224.0.0.0', 4],
      ['240.0.0.0', 4],
    ];
    return blockedCidrs.some(([base, prefix]) => inCidr4(ipInt, base, prefix));
  }

  if (net.isIPv6(ip)) {
    const normalized = ip.toLowerCase();
    if (normalized.startsWith('::ffff:')) {
      return isForbiddenIp(normalized.slice(7), { allowLoopback });
    }
    if (allowLoopback && (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1')) {
      return false;
    }
    if (normalized === '::' || normalized === '::1' || normalized === '0:0:0:0:0:0:0:0') {
      return true;
    }
    // fc00::/7 (ULA), fe80::/10 (link-local), ff00::/8 (multicast)
    if (
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb') ||
      normalized.startsWith('ff')
    ) {
      return true;
    }
    return false;
  }

  return true;
}

/**
 * Validates URL syntax and resolves DNS to verify destination IP against policy.
 * Rejects private/loopback/link-local/metadata IPs in default mode.
 * In dev mode (allowLocalTargets=true), permits loopback IPs only (still blocks 169.254.169.254 etc).
 */
export async function validateDestinationUrl(
  rawUrl,
  { allowLocalTargets = false, lookupFn = dns.lookup } = {}
) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, code: 'INVALID_URL', message: 'Destination URL is invalid' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, code: 'UNSUPPORTED_PROTOCOL', message: 'Only http and https URLs are allowed' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, code: 'CREDENTIALS_IN_URL', message: 'Credentials in URL are not allowed' };
  }

  if (parsed.hash) {
    return { ok: false, code: 'FRAGMENT_NOT_ALLOWED', message: 'URL fragments are not allowed' };
  }

  const hostname = parsed.hostname;
  if (!hostname) {
    return { ok: false, code: 'INVALID_URL', message: 'Destination hostname is missing' };
  }

  let addresses;
  if (net.isIP(hostname)) {
    addresses = [{ address: hostname, family: net.isIPv6(hostname) ? 6 : 4 }];
  } else {
    try {
      addresses = await lookupFn(hostname, { all: true });
    } catch {
      return { ok: false, code: 'DNS_RESOLUTION_FAILED', message: 'Destination hostname could not be resolved' };
    }
  }

  if (!addresses || addresses.length === 0) {
    return { ok: false, code: 'DNS_RESOLUTION_FAILED', message: 'Destination hostname resolved to no addresses' };
  }

  for (const entry of addresses) {
    if (isForbiddenIp(entry.address, { allowLoopback: allowLocalTargets })) {
      return {
        ok: false,
        code: 'DESTINATION_BLOCKED',
        message: 'Destination IP address is blocked by security policy',
      };
    }
  }

  return {
    ok: true,
    url: parsed,
    resolvedAddress: addresses[0].address,
    family: addresses[0].family,
  };
}
