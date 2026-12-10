import { useMemo, useState } from 'react';
import {
  DEFAULT_DROP,
  analyzeSeller,
  enforceMandate,
  evaluateDrop,
  hashOf,
  type CommitMessage,
  type PostTradeMessage,
  type Stamped,
  type VerifyInput,
} from '@sealededge/core/browser';
import { Seal } from './Seal';

type ScenarioId = 'honest' | 'drift' | 'tamper';

const SEAL_A = hashOf({ v: 1, name: 'momentum', capitalHbar: 20, band: { maxDrawdownPct: 20, maxPositionPct: 75 } });
const SEAL_B = hashOf({ v: 1, name: 'momentum-altered', capitalHbar: 20, band: { maxDrawdownPct: 20, maxPositionPct: 75 } });
const BUYER_FEE_HBAR = 0.05;

function buildScenario(scenario: ScenarioId): {
  title: string;
  subtitle: string;
  sellerName: string;
  input: VerifyInput;
  band: { maxDrawdownPct: number; maxPositionPct: number };
  sealHash: string;
  holdSkipped: number;
} {
  const band = { maxDrawdownPct: 20, maxPositionPct: 75 };
  const hbarPerBuy = scenario === 'drift' ? 600_000_000n : 500_000_000n;
  const unitsPerBuy = scenario === 'drift' ? 12_000_000n : 10_000_000n;
  const commits: Stamped<CommitMessage>[] = [];
  const postTrades: Stamped<PostTradeMessage>[] = [];
  const txs: VerifyInput['txs'] = {};

  // Honest: 3 BUYs * 5 HBAR = 15 HBAR (75% <= 75% band).
  // Drift: 5 BUYs * 6 HBAR = 30% -> 60% -> 90% -> 120% -> 150% (3 consecutive breaches > 75%).
  const actions: Array<'HOLD' | 'BUY'> =
    scenario === 'drift'
      ? ['HOLD', 'BUY', 'BUY', 'BUY', 'BUY', 'BUY']
      : ['HOLD', 'BUY', 'HOLD', 'BUY', 'BUY', 'HOLD'];
  actions.forEach((act, idx) => {
    const seq = idx + 1;
    const commitTs = `${1796500000 + seq * 60}.100000000`;
    const execTs = `${1796500000 + seq * 60 + 2}.100000000`;
    const decisionHash = hashOf({ seq, act });
    const specHash = scenario === 'tamper' && seq >= 4 ? SEAL_B : SEAL_A;
    commits.push({
      msg: { v: 1, t: 'commit', sellerId: 'momentum.sealededge.eth', seq, snapshotHash: hashOf({ seq }), decisionHash, specHash, ts: 1796500000 + seq * 60 },
      consensusTimestamp: commitTs,
      sequenceNumber: seq * 2 - 1,
    });
    if (act === 'HOLD') {
      postTrades.push({
        msg: { v: 1, t: 'posttrade', sellerId: 'momentum.sealededge.eth', seq, decisionHash, action: 'HOLD', status: 'none', ts: 1796500000 + seq * 60 + 1 },
        consensusTimestamp: `${1796500000 + seq * 60 + 1}.000000000`,
        sequenceNumber: seq * 2,
      });
    } else {
      const txId = `0.0.11717973@${1796500000 + seq * 60 + 1}.000000001`;
      postTrades.push({
        msg: {
          v: 1, t: 'posttrade', sellerId: 'momentum.sealededge.eth', seq, decisionHash,
          action: 'BUY', status: 'executed', txId, amountIn: hbarPerBuy.toString(), amountOut: unitsPerBuy.toString(), ts: 1796500000 + seq * 60 + 3,
        },
        consensusTimestamp: `${1796500000 + seq * 60 + 3}.000000000`,
        sequenceNumber: seq * 2,
      });
      txs[txId] = {
        txId,
        consensusTimestamp: execTs,
        result: 'SUCCESS',
        payer: '0.0.11717973',
        hbarDelta: (-hbarPerBuy - 50_000n).toString(),
        tokenDeltas: { '0.0.5449': unitsPerBuy.toString() },
        chargedFee: '50000',
      };
    }
  });

  return {
    title:
      scenario === 'honest'
        ? 'Honest sealed seller'
        : scenario === 'drift'
          ? 'Rogue seller: 3-strike risk drift'
          : 'Rogue seller: silent spec change',
    subtitle:
      scenario === 'honest'
        ? 'Stays within 75% position band, commits before every trade, and buyer skips HOLDs for 0 HBAR.'
        : scenario === 'drift'
          ? 'Seller oversizes positions (30% → 60% → 90% → 120% → 150% of capital), breaching the 75% ENSv2 risk band for 3 consecutive trades.'
          : 'Seller swaps its strategy spec mid-run (specHash diverges from ENSv2 seal).',
    sellerName: 'momentum.sealededge.eth',
    input: { commits, postTrades, txs, sellerAccountId: '0.0.11717973', assetTokenId: '0.0.5449' },
    band,
    sealHash: SEAL_A,
    holdSkipped: actions.filter((a) => a === 'HOLD').length,
  };
}

export function RogueAgentSim() {
  const [scenario, setScenario] = useState<ScenarioId>('honest');
  const [paused, setPaused] = useState(false);
  const [maxPerStrategy, setMaxPerStrategy] = useState(10);

  const sim = useMemo(() => {
    const s = buildScenario(scenario);
    const analysis = analyzeSeller(s.input, { capitalHbar: 20, band: s.band, sealHash: s.sealHash, mandateCapHbar: maxPerStrategy });
    const dropVerdict = s.sealHash && analysis.sealMismatch
      ? { drop: true, reason: 'commitments carry a specHash that differs from the ENS seal' }
      : evaluateDrop(
          { breaches: analysis.breaches, preCommitRatio: analysis.verify.summary.preCommitRatio, executions: analysis.verify.summary.executed },
          DEFAULT_DROP,
        );
    const mandate = { maxPerStrategy, maxDrawdownPct: 15, paused };
    const mandateVerdict = enforceMandate({
      mandate,
      currentExposureHbar: 0,
      strategyDrawdownPct: analysis.drawdownPct,
      requestedHbar: 5,
      killed: false,
    });
    const budgetHbar = dropVerdict.drop || mandateVerdict.blockedBy ? 0 : Math.min(mandateVerdict.allowedHbar, Number(((analysis.score.total / 100) * maxPerStrategy).toFixed(2)));
    return { ...s, analysis, dropVerdict, mandateVerdict, budgetHbar };
  }, [scenario, paused, maxPerStrategy]);

  const statusTone = sim.dropVerdict.drop ? 'bad' : sim.mandateVerdict.blockedBy ? 'bad' : 'ok';

  return (
    <section className="panel buyer-sim" aria-label="Autonomous buyer and rogue agent sandbox">
      <div className="panel-head">
        <div>
          <p className="eyebrow">AUTONOMOUS BUYER ENGINE · LIVE CORE LOGIC</p>
          <h2 className="h2">How the buyer enforces mandates &amp; drops rogue sellers</h2>
          <p className="muted small">{sim.subtitle}</p>
        </div>
      </div>

      <div className="controls">
        <div className="tamper-actions" role="group" aria-label="Agent scenarios">
          <button type="button" className={scenario === 'honest' ? '' : 'ghost'} onClick={() => setScenario('honest')}>
            1. Honest seller
          </button>
          <button type="button" className={scenario === 'drift' ? 'danger' : 'ghost'} onClick={() => setScenario('drift')}>
            2. Rogue risk drift (3-strike)
          </button>
          <button type="button" className={scenario === 'tamper' ? 'danger' : 'ghost'} onClick={() => setScenario('tamper')}>
            3. Silent spec tamper
          </button>
        </div>

        <label>
          ENSv2 max cap ({maxPerStrategy} HBAR)
          <input type="range" min={2} max={20} step={1} value={maxPerStrategy} onChange={(e) => setMaxPerStrategy(Number(e.target.value))} />
        </label>

        <button type="button" className="ghost" onClick={() => setPaused((p) => !p)}>
          ENSv2 pause flag: {paused ? 'TRUE (halted)' : 'false'}
        </button>
      </div>

      <div className={`hash-compare ${statusTone === 'ok' ? 'hash-compare--ok' : 'hash-compare--bad'}`}>
        <div className="hash-verdict">
          <Seal state={statusTone === 'ok' ? 'sealed' : 'failed'} size={20} />
          <strong>
            {sim.dropVerdict.drop
              ? `BUYER DROPPED SELLER: ${sim.dropVerdict.reason}`
              : sim.mandateVerdict.blockedBy
                ? `FAIL-SAFE HALTED: blocked by ENSv2 mandate (${sim.mandateVerdict.blockedBy})`
                : `BUYER ACTIVE: allocated ${sim.budgetHbar.toFixed(2)} HBAR budget (score ${sim.analysis.score.total}/100) · skipped ${sim.holdSkipped} HOLDs (saved ${(sim.holdSkipped * BUYER_FEE_HBAR).toFixed(2)} HBAR)`}
          </strong>
        </div>
        <dl className="stats sim-stats">
          <div><dt>Verified score</dt><dd>{sim.analysis.score.total}/100</dd></div>
          <div><dt>Peak position</dt><dd className={sim.analysis.maxPositionPct > 75 ? 'bad' : ''}>{sim.analysis.maxPositionPct.toFixed(0)}% / 75%</dd></div>
          <div><dt>Seal match</dt><dd className={sim.analysis.sealMismatch ? 'bad' : 'ok'}>{sim.analysis.sealMismatch ? 'MISMATCH' : 'Matches ENSv2'}</dd></div>
          <div><dt>402 status</dt><dd>{sim.dropVerdict.drop || sim.mandateVerdict.blockedBy ? 'Blocked (0 paid)' : 'Pays on BUY/SELL only'}</dd></div>
        </dl>
      </div>
    </section>
  );
}
