function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^(0|[1-9]\d{0,2})$/.test(p))) return null;
  const nums = parts.map(Number);
  if (nums.some((n) => n < 0 || n > 255)) return null;
  return nums as [number, number, number, number];
}

function isPrivateIpv4(ip: string): boolean {
  const parsed = parseIpv4(ip);
  if (!parsed) return true;
  const [a, b] = parsed;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isIpv6Literal(host: string): boolean {
  return host.includes(':') && /^[0-9a-f:.]+$/i.test(host);
}

export function isPrivateIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').split('%')[0]!.toLowerCase();
  if (parseIpv4(clean)) return isPrivateIpv4(clean);
  if (!isIpv6Literal(clean)) return true;
  if (clean === '::' || clean === '::1') return true;
  if (clean.startsWith('::ffff:')) {
    const tail = clean.slice('::ffff:'.length);
    if (parseIpv4(tail)) return isPrivateIpv4(tail);
    const hex = tail.split(':');
    if (hex.length === 2 && hex.every((h) => /^[0-9a-f]{1,4}$/.test(h))) {
      const hi = parseInt(hex[0]!, 16);
      const lo = parseInt(hex[1]!, 16);
      return isPrivateIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
    }
    return true;
  }
  const firstHextet = parseInt(clean.split(':')[0] || '0', 16);
  if ((firstHextet & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((firstHextet & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((firstHextet & 0xff00) === 0xff00) return true; // multicast ff00::/8
  return false;
}

/** Synchronous URL-shape SSRF check for seller/external endpoints. */
export function isSafeEndpoint(raw: string, allowLocal: boolean): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && !(allowLocal && u.protocol === 'http:')) return false;
  if (allowLocal) return true;
  const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return false;
  if (parseIpv4(h)) return !isPrivateIpv4(h);
  if (isIpv6Literal(h)) return !isPrivateIp(h);
  // Reject alternative numeric/hex/octal IPv4 hostnames that bypass string checks (e.g. 2130706433 or 0x7f000001).
  if (/^(0x[0-9a-f]+|0[0-7]+|\d+)$/.test(h)) return false;
  return true;
}

export type DnsLookup = (hostname: string) => Promise<{ address: string }[]>;

const defaultLookup: DnsLookup = async (hostname) => {
  const { lookup } = await import('node:dns/promises');
  return lookup(hostname, { all: true });
};

/** Async DNS-rebinding-safe SSRF check: resolves the hostname and rejects any private/loopback/link-local address. */
export async function assertSafeEndpoint(raw: string, allowLocal: boolean, resolveHost: DnsLookup = defaultLookup): Promise<URL> {
  if (!isSafeEndpoint(raw, allowLocal)) {
    throw new Error('endpoint is not a public https URL');
  }
  const u = new URL(raw);
  if (allowLocal) return u;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (parseIpv4(host) || isIpv6Literal(host)) {
    if (isPrivateIp(host)) throw new Error('endpoint resolves to a private or loopback IP');
    return u;
  }
  let records: { address: string }[];
  try {
    records = await resolveHost(host);
  } catch {
    throw new Error('endpoint hostname could not be resolved');
  }
  if (records.length === 0 || records.some((r) => isPrivateIp(r.address))) {
    throw new Error('endpoint resolves to a private or loopback IP');
  }
  return u;
}
