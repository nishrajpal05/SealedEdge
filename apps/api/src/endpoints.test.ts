import { describe, expect, it } from 'vitest';
import { assertSafeEndpoint, isSafeEndpoint } from './endpoints';

describe('isSafeEndpoint', () => {
  it('allows public https only', () => {
    expect(isSafeEndpoint('https://seller.example.com', false)).toBe(true);
    for (const bad of [
      'http://seller.example.com',
      'https://localhost:8801',
      'https://sub.localhost:8801',
      'https://127.0.0.1',
      'https://10.0.0.5',
      'https://192.168.1.2',
      'https://172.20.0.1',
      'https://169.254.169.254',
      'https://100.64.0.1',
      'https://[::ffff:127.0.0.1]',
      'https://0x7f000001',
      'https://2130706433',
      'ftp://x.com',
      'nonsense',
    ]) {
      expect(isSafeEndpoint(bad, false)).toBe(false);
    }
  });
  it('allows local http in development mode', () => {
    expect(isSafeEndpoint('http://localhost:8801', true)).toBe(true);
  });
  it('blocks DNS rebinding to private or loopback IPs', async () => {
    await expect(assertSafeEndpoint('https://evil.example.com', false, async () => [{ address: '127.0.0.1' }])).rejects.toThrow(/private or loopback/);
    await expect(assertSafeEndpoint('https://evil.example.com', false, async () => [{ address: '::ffff:169.254.169.254' }])).rejects.toThrow(/private or loopback/);
    await expect(assertSafeEndpoint('https://good.example.com', false, async () => [{ address: '93.184.216.34' }])).resolves.toBeInstanceOf(URL);
  });
});
