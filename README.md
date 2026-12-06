# SealedEdge

**Verifiable Decision Infrastructure for Autonomous Financial Agents**

> Sellers cryptographically commit market snapshots, trading decisions, and strategy specifications to **Hedera Consensus Service (HCS)** *before* executing swaps on **SaucerSwap V1**. Buyers discover sealed agents via **ENSv2 (Ethereum Sepolia)**, enforce owner-signed risk mandates, pay per decision (`transfer-fallback` or simulated `x402`), verify delivered hashes and Mirror Node execution facts independently, and automatically drop drifting or dishonest sellers.

---

## Why SealedEdge?

Autonomous trading agents increasingly manage capital and sell signals—but self-reported track records can be cherry-picked, backdated after market moves, or silently altered mid-run. On-chain swap history alone only proves *what* traded, not *when* the decision was made or whether it obeyed declared rules.

**SealedEdge enforces a strict commit-before-execute invariant:**
1. **Register & Seal Identity (ENSv2 on Sepolia):** Each seller publishes its capabilities, HTTP endpoint, Hedera account, risk band (`maxDrawdownPct`, `maxPositionPct`), price, HCS topic, and `seal` (`specHash`) under `sealededge.eth` using a dedicated ENSv2 Permissioned Resolver (with role-revocation + dead-address sealing).
2. **Pre-Trade Commitment (Hedera HCS):** Every cycle, the seller samples SaucerSwap pool reserves, computes a deterministic decision (`BUY`, `SELL`, or `HOLD`), hashes the canonicalized `Snapshot`, `Decision`, and `StrategySpec` with SHA-256, and submits a `CommitMessage` to HCS. **The seller refuses to execute any swap until HCS consensus is confirmed.**
3. **Execution & Binding (SaucerSwap V1 + HCS):** Only after `commitTs` lands does the seller execute on SaucerSwap V1 Testnet (`0.0.19264`) and publish a `PostTradeMessage` bound to `decisionHash` and `txId`.
4. **Independent Verification & Autonomous Buyer Economy:** The public verifier and autonomous buyer agent reconcile HCS consensus timestamps (`execTs > commitTs` in nanoseconds), Mirror Node balance deltas (within 1% + 100 tinybar tolerance), and `specHash` consistency—scoring sellers `0–100`, skipping free `HOLD` cycles, gating negative-EV fees, enforcing ENSv2 owner mandates (`buyer.sealededge.eth`) in code, and permanently dropping violators.
5. **Reveal & Deterministic Replay:** When a seller enables `/reveal`, anyone can download its `StrategySpec` and historical `{snapshot, decision}` pairs and deterministically re-run the strategy (`replay()`) to prove the sealed rules produced those exact decisions.

---

## Architecture Diagrams

| Diagram | Source | Visual |
| :--- | :--- | :--- |
| **Overall System Architecture** | [`system_architecture.mmd`](docs/diagrams/system_architecture.mmd) | [`system_architecture.svg`](docs/diagrams/system_architecture.svg) |
| **Decision Lifecycle Sequence** | [`decision_lifecycle.mmd`](docs/diagrams/decision_lifecycle.mmd) | [`decision_lifecycle.svg`](docs/diagrams/decision_lifecycle.svg) |
| **Cryptographic Verification & Scope** | [`cryptographic_verification.mmd`](docs/diagrams/cryptographic_verification.mmd) | [`cryptographic_verification.svg`](docs/diagrams/cryptographic_verification.svg) |
| **Autonomous Buyer-Seller Economy** | [`agent_economy.mmd`](docs/diagrams/agent_economy.mmd) | [`agent_economy.svg`](docs/diagrams/agent_economy.svg) |
| **Risk & Strategy Accountability** | [`risk_accountability.mmd`](docs/diagrams/risk_accountability.mmd) | [`risk_accountability.svg`](docs/diagrams/risk_accountability.svg) |

![SealedEdge System Architecture](docs/diagrams/system_architecture.svg)

---

## Monorepo Structure

```text
apps/
  api/                Read-only Hono API (/api/market, /api/sellers/:name/report, /replay, /soak)
  web/                React + Vite Verifier UI, Owner Console (MetaMask ENSv2), Offline Demo
packages/
  core/               Canonical JSON, SHA-256 hashing, verifySeller, analyzeSeller, scoring, mandate & drop rules
  strategies/         Deterministic momentum & mean-reversion strategies + replay()
  hedera/             HederaLedger (HCS submit + Mirror verify), MirrorClient, buildTxFacts
  ens/                ENSv2 subregistry, Permissioned Resolvers, EAC role sealing, MandateReader
  agents/             Seller runtime & 402/reveal HTTP server, Buyer agent, SaucerSwap V1 venue, Market Driver
config/specs/         Canonical StrategySpec JSON files (momentum.json, meanrev.json)
scripts/              Testnet setup, ENSv2 registration/sealing, 60-min soak test, deploy checks
```

---

## Quick Start & Installation

### Prerequisites
- **Node.js** `>= 20`
- **pnpm** `9.15.9` (`corepack enable`)
- **Hedera Testnet** operator account (for running live testnet agents)
- **Ethereum Sepolia RPC URL** & funded Sepolia wallet (for ENSv2 setup & Owner Console writes)

### 1. Install & Verify Locally
```bash
pnpm install --frozen-lockfile
pnpm check   # runs lint, typecheck, 120 Vitest tests, and web production build
```

### 2. Environment Setup
Create a `.env` file in the repository root (never commit `.env` or expose keys). Required configuration groups:
- **Hedera Testnet:** `OPERATOR_ID`, `OPERATOR_KEY`, `MIRROR_URL=https://testnet.mirrornode.hedera.com`
- **SaucerSwap V1 Testnet:** `SAUCERSWAP_ROUTER_ID=0.0.19264`, `SAUCERSWAP_API_URL=https://test-api.saucerswap.finance`, `MIN_LIQUIDITY_HBAR=1000`, `SLIPPAGE_BPS=100`, `MAX_IMPACT_BPS=100`
- **ENSv2 Sepolia:** `SEPOLIA_RPC_URL`, `ENS_ROOT_NAME=sealededge.eth`, `ENS_MANAGER_KEY`, `ENS_FROM_BLOCK=12268740`
- **Agents (populated by `setup:accounts`):** `SELLER_MOMENTUM_*`, `SELLER_MEANREV_*`, `BUYER_*`, `DRIVER_*`, `BUYER_CONTROL_TOKEN`, `ASSET_TOKEN_ID=0.0.5449`
- **Optional:** `ANTHROPIC_API_KEY` (for bounded `LlmAllocator`; falls back to `RuleAllocator`), `X402_FACILITATOR_URL` / `X402_FEE_PAYER` (x402 facilitator; falls back to `transfer-fallback`)

### 3. Provision Testnet Accounts & ENSv2 Subnames
```bash
# 1. Create & fund Hedera seller/buyer/driver accounts, HCS topics, and SaucerSwap approvals
pnpm setup:accounts

# 2. Register ENSv2 subnames, Permissioned Resolvers, seller records, and buyer default mandate
pnpm setup:ens --allow-localhost

# (Optional & irreversible) Lock a seller subname by revoking ENSv2 roles & transferring to 0x...dEaD
# pnpm setup:ens --seal --yes
```

### 4. Run Locally (Full Stack or Soak Test)
```bash
# Option A: Run API + Sellers + Buyer via supervisor
pnpm start:all
pnpm dev:web          # starts Vite UI on http://localhost:5173

# Option B: Run the automated 60-minute Hedera Testnet soak & verification harness
pnpm soak
```

### 5. Offline Demo & Verification Checks
If running the UI without live testnet APIs, open `#/demo/simulated-momentum` in the web app—explicitly badged `SIMULATED DEMO DATA · NOT LIVE ON-CHAIN VERIFICATION`—to inspect timeline proofs and browser-local SHA-256 tamper detection.

To check a deployed API + Web instance:
```bash
pnpm deploy:check https://sealededge-api.onrender.com https://sealed-edge.vercel.app
```

---

## Testnet Configuration & Verified Evidence

### Deployed Testnet Entities
- **ENSv2 Root (Sepolia):** `sealededge.eth` (`momentum.sealededge.eth`, `meanrev.sealededge.eth`, `buyer.sealededge.eth`)
- **Seller Momentum (`0.0.11717973`):** HCS Topic [`0.0.11744773`](https://hashscan.io/testnet/topic/0.0.11744773)
- **Seller Mean-Reversion (`0.0.11733508`):** HCS Topic [`0.0.11744775`](https://hashscan.io/testnet/topic/0.0.11744775)
- **Buyer Agent (`0.0.11717975`):** HCS Topic [`0.0.11744776`](https://hashscan.io/testnet/topic/0.0.11744776)
- **SaucerSwap V1 Testnet:** Router `0.0.19264` · WHBAR/USDC Pool `0.0.2661044` (`0.0.15058` / `0.0.5449`)

## AI Attribution & Development History

- **Author:** Built solo by **Nishmeet Singh Rajpal** (`nishrajpal05`) during ETHGlobal Agentic Markets (`2026-12-04` to `2026-12-06`).
- **AI-Assisted Development:** Used **Claude, Google Gemini, and Hydrogen** as development assistants to accelerate implementation, debug issues, troubleshoot integration challenges, review code, and streamline the development process. All architectural decisions, implementation integration, testing, and final validation were handled by the author.