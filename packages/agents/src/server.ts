import { readFile } from 'node:fs/promises';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { createLogger, describeError, type StrategySpec } from '@sealededge/core';
import type { MirrorClient } from '@sealededge/hedera';
import { writeFileAtomically } from './atomicFile';
import { ipRateLimit } from './httpLimit';
import { FacilitatorClient, verifyTransferPayment, type PaymentCheck } from './payments/seller';
import { paymentMemo, type FallbackRequirements, type PaymentRequired, type X402Requirements } from './payments/types';
import type { SellerStore } from './store';

export interface SellerServerDeps {
  sellerId: string;
  accountId: string;
  spec: StrategySpec;
  store: SellerStore;
  mirror: MirrorClient;
  priceTinybar: bigint;
  /** If set, the x402 rail is advertised and settled through this facilitator. */
  facilitatorUrl?: string;
  x402FeePayer?: string;
  /** Reveal publishes the full spec and every stored snapshot. */
  revealEnabled: () => boolean;
  /** File that remembers consumed payments so one payment buys one decision. */
  usedPaymentsFile: string;
}

class UsedPayments {
  private set: Set<string> | undefined;
  constructor(private readonly file: string) {}
  private async load() {
    if (!this.set) {
      try {
        this.set = new Set(JSON.parse(await readFile(this.file, 'utf8')) as string[]);
      } catch {
        this.set = new Set();
      }
    }
    return this.set;
  }
  async has(ref: string) {
    return (await this.load()).has(ref);
  }
  async add(ref: string) {
    const s = await this.load();
    s.add(ref);
    await writeFileAtomically(this.file, JSON.stringify([...s]));
  }
}

/** Seller-side HTTP: paid delivery of each decision (402 flow) and the reveal endpoint. */
export function createSellerServer(deps: SellerServerDeps) {
  const log = createLogger('seller-http');
  const facilitator = deps.facilitatorUrl ? new FacilitatorClient(deps.facilitatorUrl) : null;
  const used = new UsedPayments(deps.usedPaymentsFile);
  const app = new Hono();
  app.use('*', secureHeaders());
  app.use('*', cors({ origin: '*', allowMethods: ['GET'] }));
  app.use('/decisions/*', ipRateLimit(120, 60_000));
  app.use('/reveal', ipRateLimit(30, 60_000));
  app.get('/health', (c) => c.json({ ok: true, sellerId: deps.sellerId, paymentStatus: { x402: 'simulated', transferFallback: 'active' } }));
  app.get('/ready', async (c) => {
    try {
      await deps.mirror.account(deps.accountId);
      return c.json({ ok: true, sellerId: deps.sellerId });
    } catch (err) {
      log.warn('readiness check failed', { error: describeError(err) });
      return c.json({ ok: false, error: 'mirror node unreachable' }, 503);
    }
  });

  app.get('/reveal', async (c) => {
    if (!deps.revealEnabled()) return c.json({ error: 'reveal is not enabled for this seller' }, 403);
    const records = (await deps.store.all()).filter((r) => r.commitTs).map((r) => ({ seq: r.seq, snapshot: r.snapshot, decision: r.decision }));
    return c.json({ spec: deps.spec, records });
  });

  app.get('/decisions/:seq', async (c) => {
    const seq = Number(c.req.param('seq'));
    const rec = Number.isInteger(seq) ? await deps.store.get(seq) : undefined;
    if (!rec?.commitTs) return c.json({ error: 'no committed decision with that seq' }, 404);
    // HOLD signals carry zero directional alpha; deliver for free so buyers do not burn decision fees on idle cycles.
    if (rec.decision.action === 'HOLD') {
      return c.json({ seq, snapshot: rec.snapshot, decision: rec.decision });
    }

    const fallback: FallbackRequirements = { rail: 'transfer', payTo: deps.accountId, amountTinybar: deps.priceTinybar.toString(), memo: paymentMemo(deps.sellerId, seq) };
    const x402: X402Requirements | null =
      facilitator && deps.x402FeePayer
        ? { scheme: 'exact', network: 'hedera-testnet', maxAmountRequired: deps.priceTinybar.toString(), resource: c.req.url, payTo: deps.accountId, asset: '0.0.0', extra: { feePayer: deps.x402FeePayer } }
        : null;
    const required: PaymentRequired = { x402Status: 'simulated', x402Version: 1, accepts: x402 ? [x402] : [], fallback };

    const xPayment = c.req.header('x-payment');
    const xTx = c.req.header('x-payment-tx');
    if (!xPayment && !xTx) return c.json(required, 402);

    let check: PaymentCheck;
    try {
      check = xPayment && facilitator && x402 ? await facilitator.verifyAndSettle(xPayment, x402) : xTx ? await verifyTransferPayment(deps.mirror, xTx, fallback) : { ok: false, reason: 'unsupported payment header' };
    } catch (err) {
      log.error('payment verification error', { seq, error: String((err as Error).message) });
      check = { ok: false, reason: 'payment verification unavailable' };
    }
    if (!check.ok) return c.json({ ...required, error: check.reason }, 402);
    if (await used.has(check.ref)) return c.json({ ...required, error: 'payment already used' }, 402);
    await used.add(check.ref);
    log.info('decision delivered', { seq, rail: check.rail });
    return c.json({ seq, snapshot: rec.snapshot, decision: rec.decision });
  });
  app.onError((err, c) => {
    log.error('unhandled seller server error', { error: describeError(err) });
    return c.json({ error: 'internal error' }, 500);
  });
  return app;
}
