import {
  DEFAULT_DROP,
  enforceMandate,
  evaluateDrop,
  hashOf,
  analyzeSeller,
  type DecisionLogMessage,
  type Decision,
  type Logger,
  type Mandate,
  type VerifyInput,
} from '@sealededge/core';
import type { Ledger } from '@sealededge/hedera';
import type { PurchaseResult } from '../payments/buyer';
import type { Venue } from '../venue';
import { MIN_SCORE_TO_BUY, type Allocation, type Allocator, type SellerView } from './allocator';
import type { BuyerStore } from './store';

export interface SellerRef {
  name: string;
  endpoint: string;
  topicId: string;
  accountId: string;
  capitalHbar: number;
  band: { maxDrawdownPct: number; maxPositionPct: number };
  /** The ENS seal: expected specHash. */
  sealHash: string;
  priceTinybar: bigint;
}

export interface EdgeGateConfig {
  enabled: boolean;
  /** Optional fallback round-trip gas (BUY + SELL) in HBAR when seller history has fewer than 1 tx with measured fee. */
  fallbackRoundTripGasHbar?: number;
  /** Round-trip AMM fee in bps (default 60 bps = 0.3% BUY + 0.3% SELL on SaucerSwap V1). */
  feeBps?: number;
}

export interface PurchaseGateInput {
  priceHbar: number;
  roomHbar: number;
  minTradeHbar: number;
  returnPct: number | null;
  executions: number;
  estimatedRoundTripGasHbar: number;
  feeBps?: number;
}

export interface PurchaseGateVerdict {
  allow: boolean;
  totalCostHbar: number;
  expectedEdgeHbar: number | null;
  reason: string;
}

const DEFAULT_AMM_ROUND_TRIP_BPS = 60;
const MAX_PURCHASE_ATTEMPTS = 3;
const failureCounts = new WeakMap<BuyerStore, Map<string, number>>();

export function estimateRoundTripGasHbar(input: VerifyInput, fallbackGasHbar = 0): number {
  const fees = Object.values(input.txs)
    .filter((t) => t.result === 'SUCCESS')
    .map((t) => Number(t.chargedFee) / TINYBAR)
    .filter((n) => Number.isFinite(n) && n > 0);
  if (fees.length === 0) return fallbackGasHbar;
  const avg = fees.reduce((a, b) => a + b, 0) / fees.length;
  return avg * 2;
}

/** Checks whether opening a position can plausibly overcome decision fee + AMM fees + Hedera gas. */
export function evaluatePurchaseGate(g: PurchaseGateInput): PurchaseGateVerdict {
  const feeBps = g.feeBps ?? DEFAULT_AMM_ROUND_TRIP_BPS;
  const ammFeeHbar = g.roomHbar * (feeBps / 10_000);
  const totalCostHbar = g.priceHbar + ammFeeHbar + g.estimatedRoundTripGasHbar;
  if (g.roomHbar < g.minTradeHbar) {
    return { allow: false, totalCostHbar, expectedEdgeHbar: null, reason: `remaining cap ${g.roomHbar.toFixed(2)} HBAR is below minimum trade` };
  }
  if (totalCostHbar >= g.roomHbar) {
    return { allow: false, totalCostHbar, expectedEdgeHbar: null, reason: `estimated costs (${totalCostHbar.toFixed(3)} HBAR) exceed trade size (${g.roomHbar.toFixed(2)} HBAR)` };
  }
  if (g.executions < 2 || g.returnPct === null) {
    if (totalCostHbar > g.roomHbar * 0.5) {
      return { allow: false, totalCostHbar, expectedEdgeHbar: null, reason: `startup costs (${totalCostHbar.toFixed(3)} HBAR) exceed 50% of trade size (${g.roomHbar.toFixed(2)} HBAR)` };
    }
    return { allow: true, totalCostHbar, expectedEdgeHbar: null, reason: 'warm-up allowance' };
  }
  const roundTrips = Math.max(1, g.executions / 2);
  const expectedEdgeHbar = g.roomHbar * (g.returnPct / 100 / roundTrips);
  if (expectedEdgeHbar <= totalCostHbar) {
    return {
      allow: false,
      totalCostHbar,
      expectedEdgeHbar,
      reason: `expected edge (${expectedEdgeHbar.toFixed(3)} HBAR) does not exceed costs (${totalCostHbar.toFixed(3)} HBAR: price ${g.priceHbar.toFixed(2)} + fees/gas)`,
    };
  }
  return { allow: true, totalCostHbar, expectedEdgeHbar, reason: 'expected edge exceeds decision and swap costs' };
}

export interface BuyerDeps {
  buyerId: string;
  decisionTopicId: string;
  assetDecimals: number;
  minTradeHbar: number;
  sellers: () => Promise<SellerRef[]>;
  loadHistory: (s: SellerRef) => Promise<VerifyInput>;
  /** Reads the owner's mandate from ENS. Throws if unreadable (the cycle then fails safe: paused). */
  mandate: () => Promise<Mandate>;
  purchaser: { buy(endpoint: string, sellerId: string, seq: number): Promise<PurchaseResult> };
  venue: Venue;
  ledger: Ledger;
  store: BuyerStore;
  allocator: Allocator;
  log: Logger;
  now: () => number;
  edgeGate?: EdgeGateConfig;
}

export interface BuyerCycleSummary {
  paused: boolean;
  allocationSource: 'rules' | 'llm' | null;
  actions: { seller: string; action: string; reason: string }[];
}

const TINYBAR = 1e8;

interface Analysis {
  view: SellerView;
  breaches: boolean[];
  preCommitRatio: number | null;
  executions: number;
  sealMismatch: boolean;
  input: VerifyInput;
}

function analyze(ref: SellerRef, input: VerifyInput, mandate: Mandate, exposureHbar: number, dropped: boolean): Analysis {
  const a = analyzeSeller(input, { capitalHbar: ref.capitalHbar, band: ref.band, sealHash: ref.sealHash, mandateCapHbar: mandate.maxPerStrategy });
  return {
    view: {
      name: ref.name,
      score: a.score.total,
      provisional: a.score.provisional,
      dropped,
      returnPct: a.returnPct === null ? null : Math.round(a.returnPct * 100) / 100,
      drawdownPct: Math.round(a.drawdownPct * 100) / 100,
      currentExposureHbar: exposureHbar,
    },
    breaches: a.breaches,
    preCommitRatio: a.verify.summary.preCommitRatio,
    executions: a.verify.summary.executed,
    sealMismatch: a.sealMismatch,
    input,
  };
}

/** One buyer cycle across all sellers. Hard limits (mandate, kill switch, drop rule) are enforced here in code; the LLM only shapes budgets. */
export async function runBuyerCycle(deps: BuyerDeps): Promise<BuyerCycleSummary> {
  const { store, log } = deps;
  const actions: BuyerCycleSummary['actions'] = [];
  const state = await store.get();

  let mandate: Mandate | null = null;
  try {
    mandate = await deps.mandate();
  } catch (err) {
    log.error('mandate unreadable, failing safe (no trading)', { error: String((err as Error).message) });
  }
  const paused = mandate === null || mandate.paused || state.killed;
  if (mandate && state.lastPaused !== paused) {
    await logDecision(deps, { seller: '*', action: paused ? 'pause' : 'resume', reason: paused ? (state.killed ? 'kill switch is on' : 'owner set paused=true in ENS') : 'owner cleared the pause flag in ENS' });
    await store.update((s) => void (s.lastPaused = paused));
  }
  if (!mandate) return { paused: true, allocationSource: null, actions };

  const pool = await deps.venue.samplePool();
  const unitsToHbar = (units: bigint) => (Number(units) / 10 ** deps.assetDecimals) * pool.price;
  const exposure = (name: string) => unitsToHbar(BigInt(state.holdings[name] ?? '0'));

  const sellers = await deps.sellers();
  const analyses: Analysis[] = [];
  for (const ref of sellers) {
    try {
      analyses.push(analyze(ref, await deps.loadHistory(ref), mandate, exposure(ref.name), ref.name in state.dropped));
    } catch (err) {
      log.warn('could not analyse seller, skipping this cycle', { seller: ref.name, error: String((err as Error).message) });
    }
  }

  // Drop rule: runs every cycle, independent of the LLM.
  for (const a of analyses) {
    if (a.view.dropped) continue;
    const reason = a.sealMismatch
      ? 'commitments carry a specHash that differs from the ENS seal'
      : (() => {
          const v = evaluateDrop({ breaches: a.breaches, preCommitRatio: a.preCommitRatio, executions: a.executions }, DEFAULT_DROP);
          return v.drop ? v.reason : null;
        })();
    if (reason) await dropSeller(deps, a, reason, actions);
  }

  const result = await deps.allocator.allocate(analyses.map((a) => a.view), mandate);
  const budgetOf = (name: string): Allocation | undefined => result.allocations.find((x) => x.name === name);

  if (!paused) {
    for (const a of analyses) {
      const ref = sellers.find((s) => s.name === a.view.name)!;
      if (a.view.dropped) continue;
      await trimToCap(deps, ref, mandate, budgetOf(ref.name)?.budgetHbar ?? 0, actions);
      await mirrorLatest(deps, ref, a, budgetOf(ref.name), actions);
    }
  }
  return { paused, allocationSource: result.source, actions };
}

async function dropSeller(deps: BuyerDeps, a: Analysis, reason: string, actions: BuyerCycleSummary['actions']) {
  await deps.store.update((s) => void (s.dropped[a.view.name] = reason));
  a.view.dropped = true;
  actions.push({ seller: a.view.name, action: 'drop', reason });
  deps.log.warn('seller dropped', { seller: a.view.name, reason });
  await logDecision(deps, { seller: a.view.name, action: 'drop', reason: `stopped paying ${a.view.name}: ${reason}` });
}

/** Owner lowered the cap (or the allocation shrank): sell the excess so exposure follows the new limit within one cycle. */
async function trimToCap(deps: BuyerDeps, ref: SellerRef, mandate: Mandate, budgetHbar: number, actions: BuyerCycleSummary['actions']) {
  const state = await deps.store.get();
  const units = BigInt(state.holdings[ref.name] ?? '0');
  if (units === 0n) return;
  const pool = await deps.venue.samplePool();
  const exposureHbar = (Number(units) / 10 ** deps.assetDecimals) * pool.price;
  const cap = Math.min(mandate.maxPerStrategy, Math.max(budgetHbar, 0));
  if (exposureHbar <= cap * 1.05 || exposureHbar <= 0) return;
  const sellUnits = BigInt(Math.floor(Number(units) * ((exposureHbar - cap) / exposureHbar)));
  if (sellUnits === 0n) return;
  const res = await deps.venue.swap({ side: 'SELL', amountIn: sellUnits });
  if (res.status !== 'executed') return;
  await deps.store.update((s) => void (s.holdings[ref.name] = (units - sellUnits).toString()));
  const reason = `trimmed exposure to ${cap.toFixed(2)} HBAR cap (owner mandate or allocation changed)`;
  actions.push({ seller: ref.name, action: 'sell', reason });
  await logDecision(deps, { seller: ref.name, action: 'sell', reason, ...(res.amountOut !== undefined ? { hbarTinybar: res.amountOut.toString() } : {}) });
}

async function mirrorLatest(deps: BuyerDeps, ref: SellerRef, a: Analysis, alloc: Allocation | undefined, actions: BuyerCycleSummary['actions']) {
  const state = await deps.store.get();
  // First consensus wins when duplicate commits exist for the same seq.
  const commit = [...a.input.commits].sort((x, y) => (y.msg.seq - x.msg.seq) || (x.sequenceNumber - y.sequenceNumber))[0];
  if (!commit || commit.msg.seq <= (state.lastSeenSeq[ref.name] ?? 0)) return;
  const seq = commit.msg.seq;
  const markSeen = () => deps.store.update((s) => void (s.lastSeenSeq[ref.name] = seq));
  const skip = async (reason: string) => {
    await markSeen();
    actions.push({ seller: ref.name, action: 'skip', reason });
    await logDecision(deps, { seller: ref.name, action: 'skip', reason, sellerSeq: seq });
  };

  const budget = alloc?.budgetHbar ?? 0;
  const held = BigInt(state.holdings[ref.name] ?? '0');
  const pool = await deps.venue.samplePool();
  const exposureHbar = (Number(held) / 10 ** deps.assetDecimals) * pool.price;
  const room = Math.max(0, budget - exposureHbar);
  let preMandate: Mandate;
  try {
    preMandate = await deps.mandate();
  } catch (err) {
    deps.log.error('mandate unreadable before purchase, failing safe', { seller: ref.name, seq, error: String((err as Error).message) });
    return;
  }
  const pre = enforceMandate({ mandate: preMandate, currentExposureHbar: exposureHbar, strategyDrawdownPct: a.view.drawdownPct, requestedHbar: room, killed: state.killed });
  if (pre.blockedBy === 'killed' || pre.blockedBy === 'paused') return; // no pay, no log spam; pause/resume is logged once
  if (held === 0n && pre.blockedBy !== null) return skip(`not buying from ${ref.name}: blocked by ${pre.blockedBy}`);
  if (budget <= 0 || a.view.score < MIN_SCORE_TO_BUY) return skip(`not buying from ${ref.name}: ${alloc?.reason ?? 'no budget'}`);
  if (room <= 0 && held === 0n) return skip(`allocation for ${ref.name} is full (${budget} HBAR)`);

  // Public post-trade records already reveal settled HOLDs; do not pay to fetch them.
  const knownPost = a.input.postTrades.find((p) => p.msg.seq === seq)?.msg;
  if (knownPost?.action === 'HOLD') {
    return skip(`seller held at #${seq} (public post-trade); avoided decision fee`);
  }

  if (deps.edgeGate?.enabled && held === 0n) {
    const gate = evaluatePurchaseGate({
      priceHbar: Number(ref.priceTinybar) / TINYBAR,
      roomHbar: room,
      minTradeHbar: deps.minTradeHbar,
      returnPct: a.view.returnPct,
      executions: a.executions,
      estimatedRoundTripGasHbar: estimateRoundTripGasHbar(a.input, deps.edgeGate.fallbackRoundTripGasHbar ?? 0),
      ...(deps.edgeGate.feeBps !== undefined ? { feeBps: deps.edgeGate.feeBps } : {}),
    });
    if (!gate.allow) return skip(`not buying from ${ref.name}: ${gate.reason}`);
  }

  let failures = failureCounts.get(deps.store);
  if (!failures) {
    failures = new Map();
    failureCounts.set(deps.store, failures);
  }
  const failKey = `${ref.name}:${seq}`;
  let bought: PurchaseResult;
  try {
    bought = await deps.purchaser.buy(ref.endpoint, ref.name, seq);
    failures.delete(failKey);
  } catch (err) {
    const count = (failures.get(failKey) ?? 0) + 1;
    failures.set(failKey, count);
    deps.log.error('purchase failed', { seller: ref.name, seq, attempt: count, error: String((err as Error).message) });
    if (count >= MAX_PURCHASE_ATTEMPTS) {
      failures.delete(failKey);
      return skip(`skipped #${seq} from ${ref.name} after ${count} failed fetch attempts`);
    }
    return;
  }
  if (bought.rail === 'transfer-fallback' && bought.payTxId && bought.amountTinybar > 0n) {
    await submitSafe(deps, { v: 1, t: 'receipt', buyerId: deps.buyerId, seller: ref.name, sellerSeq: seq, txId: bought.payTxId, amountTinybar: bought.amountTinybar.toString(), rail: 'transfer-fallback', ts: deps.now() });
  }

  const snapshotOk = hashOf(bought.decision.snapshot) === commit.msg.snapshotHash;
  const decisionOk = hashOf(bought.decision.decision) === commit.msg.decisionHash;
  if (!snapshotOk || !decisionOk) {
    await dropSeller(deps, a, `delivered decision #${seq} does not match its HCS commitment (${!snapshotOk ? 'snapshot' : 'decision'} hash)`, actions);
    await markSeen();
    return;
  }
  const decision = bought.decision.decision as Decision;
  if (decision.action === 'HOLD') {
    const feeNote = bought.amountTinybar > 0n ? `paid ${Number(bought.amountTinybar) / TINYBAR} HBAR` : '0 HBAR charge';
    return skip(`seller held at #${seq} (${decision.reason}); ${feeNote}`);
  }

  // Mandate is read AGAIN immediately before the swap.
  let fresh: Mandate;
  try {
    fresh = await deps.mandate();
  } catch (err) {
    deps.log.error('mandate unreadable immediately before swap, failing safe', { seller: ref.name, seq, error: String((err as Error).message) });
    return;
  }
  const stateNow = await deps.store.get();
  if (decision.action === 'BUY') {
    const wanted = Number(BigInt(decision.sizeIn)) / TINYBAR;
    const verdict = enforceMandate({ mandate: fresh, currentExposureHbar: exposureHbar, strategyDrawdownPct: a.view.drawdownPct, requestedHbar: Math.min(wanted, room), killed: stateNow.killed });
    if (verdict.blockedBy) return skip(`mirrored BUY blocked by ${verdict.blockedBy}`);
    if (verdict.allowedHbar < deps.minTradeHbar) return skip(`allowed size ${verdict.allowedHbar.toFixed(2)} HBAR is below the minimum trade`);
    const res = await deps.venue.swap({ side: 'BUY', amountIn: BigInt(Math.round(verdict.allowedHbar * TINYBAR)) });
    await markSeen();
    if (res.status !== 'executed') return logOutcome(deps, ref, seq, 'skip', `mirrored BUY ${res.status}: ${res.note ?? ''}`, actions);
    await deps.store.update((s) => void (s.holdings[ref.name] = (BigInt(s.holdings[ref.name] ?? '0') + (res.amountOut ?? 0n)).toString()));
    return logOutcome(deps, ref, seq, 'buy', `mirrored BUY of #${seq}: spent ${Number(res.amountIn ?? 0n) / TINYBAR} HBAR (seller wanted ${wanted}, cap room ${room.toFixed(2)}, score ${a.view.score})`, actions, res.amountIn);
  }

  // SELL: unwind what this buyer holds for this seller. Pause/kill block it; a drawdown or full allocation does not.
  const verdict = enforceMandate({ mandate: fresh, currentExposureHbar: 0, strategyDrawdownPct: 0, requestedHbar: 0, killed: stateNow.killed });
  if (verdict.blockedBy === 'killed' || verdict.blockedBy === 'paused') return skip(`mirrored SELL blocked by ${verdict.blockedBy}`);
  const units = BigInt(stateNow.holdings[ref.name] ?? '0');
  if (units === 0n) return skip(`seller sold at #${seq} but this buyer holds nothing for it`);
  const res = await deps.venue.swap({ side: 'SELL', amountIn: units });
  await markSeen();
  if (res.status !== 'executed') return logOutcome(deps, ref, seq, 'skip', `mirrored SELL ${res.status}: ${res.note ?? ''}`, actions);
  await deps.store.update((s) => {
    const cur = BigInt(s.holdings[ref.name] ?? '0');
    const spent = res.amountIn ?? units;
    s.holdings[ref.name] = (cur > spent ? cur - spent : 0n).toString();
  });
  return logOutcome(deps, ref, seq, 'sell', `mirrored SELL of #${seq}: received ${Number(res.amountOut ?? 0n) / TINYBAR} HBAR`, actions, res.amountOut);
}

async function logOutcome(deps: BuyerDeps, ref: SellerRef, seq: number, action: 'buy' | 'sell' | 'skip', reason: string, actions: BuyerCycleSummary['actions'], hbar?: bigint) {
  actions.push({ seller: ref.name, action, reason });
  await logDecision(deps, { seller: ref.name, action, reason, sellerSeq: seq, ...(hbar !== undefined ? { hbarTinybar: hbar.toString() } : {}) });
}

type DecisionInput = Omit<DecisionLogMessage, 'v' | 't' | 'buyerId' | 'seq' | 'ts'>;

/** Every decision and its plain-language reason goes to HCS. Failure to log never blocks trading, but is reported. */
async function logDecision(deps: BuyerDeps, d: DecisionInput): Promise<void> {
  let seq = 0;
  await deps.store.update((s) => {
    seq = ++s.decisionSeq;
    s.recent = [...s.recent.slice(-49), { seq, seller: d.seller, action: d.action, reason: d.reason, ts: deps.now() }];
  });
  await submitSafe(deps, { v: 1, t: 'decision', buyerId: deps.buyerId, seq, ts: deps.now(), ...d, reason: d.reason.slice(0, 400) });
}

async function submitSafe(deps: BuyerDeps, msg: Parameters<Ledger['submit']>[1]): Promise<void> {
  try {
    await deps.ledger.submit(deps.decisionTopicId, msg);
  } catch (err) {
    deps.log.error('HCS decision log failed', { t: msg.t, error: String((err as Error).message) });
  }
}
