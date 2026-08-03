# Private Transfer Aggregator — Implementation Plan

A frontend that compares private-transfer protocols side by side: estimated gas cost per operation (shield / private transfer / unshield) and the anonymity set expressed as four numbers — count of shields, count of transfers, count of unshields, and TVL — plus qualitative protocol info from the existing evaluations.

## 1. Context: what the repo already provides

The repo already contains almost the entire backend for this aggregator:

- **`subgraph/`** indexes mainnet events per protocol into `*ProtocolStats` entities that already hold the needed inputs: per-operation `totalCount`, `totalGasUsed`, and (for several protocols) per-token cumulative `totalValue`. Contract addresses and event signatures live in `subgraph/configuration/subgraph.mainnet.yaml`.
- **`gas-benchmarks/`** queries the deployed subgraphs (graphql-codegen typed clients; URLs come from env vars like `MAINNET_SUBGRAPH_URL`) and writes `gas-benchmarks/benchmarks.json` via lowdb (gitignored). The output schema is documented in `project-evaluations/scripts/sync-benchmarks/interfaces.ts`.
- **`project-evaluations/`** is the existing Vite + React 19 + Tailwind 4 dashboard (GitHub Pages → private-transfers.pse.dev) with 57 zod-validated evaluation JSONs. Its `Anonymity set size` property exists in the schema and UI (`src/components/ProfileView.tsx`) but is **empty for every protocol** — the aggregator fills that gap. `scripts/sync-benchmarks/` already bridges `benchmarks.json` → evaluations, but lossily (pre-formatted display strings).

Nothing computes TVL today; it is derivable per token as `shield.totalValue − unshield.totalValue` (Tornado Cash: denomination × outstanding notes).

### Kohaku Wallet / SDK research

Kohaku (github.com/ethereum/kohaku, branch `master`) ships alpha plugins `@kohaku-eth/railgun` (a ground-up implementation, not `@railgun-community/wallet`), `@kohaku-eth/tornado-cash`, and `@kohaku-eth/privacy-pools` (built on 0xbow circuits). There are no Hinkal, Zama, or Fluidkey plugins, and every package is marked unaudited/alpha. Its plugin interface exposes capability flags (`features: { prepareShield, prepareTransfer, prepareUnshield }`) — Tornado Cash and Privacy Pools v1 set `prepareTransfer: false`. The aggregator adopts this capability-flag model for the UI, but does **not** use protocol SDKs for measurement — the subgraph pipeline already measures gas and counts from real on-chain activity, which is more accurate than SDK estimates.

Reference SDKs per protocol (for future transaction-building work, not for this aggregator's data):

| Protocol | SDK / package | Notes |
| --- | --- | --- |
| Railgun | `@railgun-community/wallet`, `@railgun-community/engine` | Actively maintained; V2.1 contract `0xfa7093cdd9ee6932b4eb2c9e1cde7ce00b1fa4b9` |
| Tornado Cash | `@kohaku-eth/tornado-cash` or raw ABIs | No maintained first-party SDK; immutable contracts |
| Privacy Pools | `@0xbow/privacy-pools-core-sdk` | Entrypoint `0x6818809EefCe719E480a7526D76bD3e561526b46` |
| Hinkal | `@hinkal/common` | Very actively published |
| Zama | `@zama-fhe/relayer-sdk` | ERC-7984 confidential tokens live on mainnet |
| Fluidkey | `@fluidkey/stealth-account-kit` | ERC-5564 stealth addresses; crypto primitives only |

### Protocol reality matrix (drives all UI states)

| Protocol | shield | transfer | unshield | TVL | indexed today |
| --- | --- | --- | --- | --- | --- |
| Railgun | ✅ `Shield` | ✅ `Transact` | ✅ `Unshield` | ✅ per-token | ✅ |
| Tornado Cash | ✅ `Deposit` | ❌ n/a (no in-pool transfer) | ✅ `Withdrawal` | ✅ denom × notes | ✅ |
| Privacy Pools | ✅ `Deposited` | ❌ n/a on mainnet (v2 testnet adds it) | ✅ `WithdrawalRelayed` | ✅ per-token | ✅ |
| Hinkal | ⚠️ inferred from commitments | ⚠️ inferred | ⚠️ inferred | ✅ | ✅ |
| Fluidkey | ❌ unindexable (plain transfer to a stealth address; gas = known baselines) | ❌ n/a | ✅ `OperationRelayed` | ❌ n/a | partial |
| Zama (ERC-7984) | ✅ wrap | ⚠️ amounts encrypted | ✅ unwrap | wrapper balances only | ❌ not indexed |

Honesty rule: the UI renders explicit "n/a — different paradigm" / "benchmark pending" states, never zeros.

## 2. Decisions

1. **Location**: a new "Aggregator" tab inside `project-evaluations` (reuses deployment, Tailwind, zod, and the evaluations data for the "other info" column). A standalone workspace package would duplicate tooling for no benefit.
2. **Data freshness**: build-time snapshot. A committed `aggregator-data.json` is generated from `benchmarks.json` by a sync script; a scheduled workflow refreshes it via PR. No live client-side subgraph queries (they would expose The Graph gateway keys on a static site).
3. **Zama scope**: phase 1 renders Zama from its evaluation JSON with "benchmark pending"; subgraph indexing of its confidential-token wrappers is a follow-up milestone.
4. **TVL**: derived from the subgraph `totalValue` diffs, converted to USD with a price API at snapshot time; DefiLlama (`api.llama.fi/protocol/{slug}`) as cross-check/fallback where our data is incomplete (Hinkal, Zama).

## 3. Architecture / data flow

```
subgraph (deployed, The Graph)
   │  pnpm --dir gas-benchmarks run benchmark      (env: *_SUBGRAPH_URL secrets)
   ▼
gas-benchmarks/benchmarks.json                     (gitignored, raw bigint stats)
   │  pnpm --dir project-evaluations run sync:aggregator   (+ price/gas-price fetch)
   ▼
project-evaluations/src/data/aggregator/aggregator-data.json   (committed snapshot)
   │  zod parse at import (same pattern as evaluations)
   ▼
Aggregator view in the dashboard (new 4th tab)
```

The committed snapshot means local dev, CI builds, and Pages deploys work with zero secrets; only the refresh workflow needs them.

## 4. Data schema

New file `project-evaluations/src/data/aggregator/aggregator-schema.ts` (zod, mirroring `evaluation-schema.ts` style):

```ts
type OperationStatus = "measured" | "estimated" | "pending" | "not_applicable";

interface AggregatorOperation {
  status: OperationStatus;
  note?: string;              // e.g. "No in-pool transfer in Tornado Cash classic"
  count?: string;             // bigint as string — anonymity-set contribution
  avgGasUsed?: string;        // totalGasUsed / totalCount
  avgCostEth?: string;
  avgCostUsd?: string;
}

interface TvlToken { tokenAddress: string; symbol: string; decimals: number; amount: string; usd?: number }

interface AggregatorProtocol {
  id: string;                 // must match an evaluation id (kebab-case)
  paradigm: "shielded_pool" | "fixed_denomination_pool" | "stealth_addresses" | "confidential_token";
  operations: { shield: AggregatorOperation; transfer: AggregatorOperation; unshield: AggregatorOperation };
  tvl: { status: OperationStatus; tokens?: TvlToken[]; totalUsd?: number; source?: "subgraph" | "defillama"; note?: string };
  caveats?: string[];         // e.g. Hinkal exploit txs pollute counts; Railgun fees overstate TVL diff
}

interface AggregatorData {
  updatedAt: string;          // snapshot timestamp
  ethUsd: number;
  avgGasPriceWei: string;
  protocols: AggregatorProtocol[];
}
```

`estimated` covers Fluidkey's shield leg (gas baselines `NATIVE_ETH_TRANSFER` / `WETH_ERC20_TRANSFER` from `gas-benchmarks/src/utils/constants.ts`, not event-measured).

## 5. File-level changes

### Sync script — `project-evaluations/scripts/sync-aggregator/`

- `index.ts`: reads `../gas-benchmarks/benchmarks.json` (same access pattern as `scripts/sync-benchmarks/index.ts`), computes per-op averages (`totalGasUsed / totalCount`) and TVL per token (`shield.totalValue − unshield.totalValue`; Tornado from per-instance denominations × outstanding notes), fetches ETH/token USD prices + average gas price (reuse/generalize the conversion logic in `scripts/sync-benchmarks/utils.ts` — `buildCostValueAndNotes` already does gas → ETH → USD), optionally fetches DefiLlama for cross-check, and writes `src/data/aggregator/aggregator-data.json`.
- `constants.ts`: token metadata map (address → symbol/decimals) seeded from `scripts/sync-benchmarks/constants.ts` (`ERC_7528_NATIVE_ETH_ADDRESS`, `WETH_ADDRESS_IN_MAINNET`, `ETH_PRIVACY_POOLS_MAINNET`), Tornado denomination table, DefiLlama slugs, and the static paradigm/capability matrix (JSDoc'd per repo guidelines).
- Protocol id mapping reuses `scripts/sync-benchmarks/enums.ts` (`Protocol`) and the camelCase → kebab-case conversion already in `sync-benchmarks/index.ts`.
- `package.json`: add `"sync:aggregator": "tsx scripts/sync-aggregator/index.ts"` and a `lint:aggregator` zod-validation script mirroring `scripts/utils/lint-evaluations.ts`, wired into `build`.

### Data loading — `project-evaluations/src/data/aggregator/`

- `aggregator-schema.ts` (zod, section 4).
- `aggregator-data.json` (committed snapshot; initial version generated once — see Verification).
- `index.ts`: parse + export, joined with `evaluations` by id (same eager-import style as `src/data/evaluations/index.ts`).

### UI — `project-evaluations/src/components/`

- `AggregatorView.tsx`: main view — one row/card per protocol showing the three operations (gas / ETH / USD + count) and the anonymity-set block (shields, transfers, unshields, TVL). Status-aware cells: `measured` → numbers; `estimated` → numbers with a badge; `pending` → "Benchmark pending"; `not_applicable` → "n/a" + note. Sortable by gas cost / TVL / set size. Each protocol links to its profile via the existing `goToProfile` mechanism in `App.tsx`. Reuses `Tag` and `LinkifiedText`; description/categories come from the joined evaluation.
- `src/App.tsx`: add `{ id: "aggregator", label: "Aggregator" }` to `DIRECTIONS`, extend the `ViewDirection` union and the `getSavedDir` guard, render `<AggregatorView … />`.

### CI — `.github/workflows/`

- New `refresh-aggregator-data.yml`: `schedule` (weekly) + `workflow_dispatch`; runs `pnpm --dir gas-benchmarks run benchmark` with the `*_SUBGRAPH_URL` secrets, then `sync:aggregator`, and opens a PR if `aggregator-data.json` changed. Keeps deploys deterministic and data reviewable.
- `deploy-dashboard-page.yml`: unchanged (builds from the committed snapshot).

## 6. Per-protocol mapping in the sync script

- **railgun**: shield/transact/unshield from `benchmarks.json.railgun`; counts are commitment counts (per-commitment amortized gas — already handled by the subgraph). Caveat: the TVL diff slightly overstates because protocol fees leak out of shield minus unshield.
- **tornadoCash**: shield/unshield only; `transfer.status = "not_applicable"`. TVL = Σ per-instance denomination × (deposits − withdrawals). Anonymity-set note: sets are per-denomination; the protocol-wide sum is shown with a caveat.
- **privacyPools**: shield/unshield; `transfer = not_applicable` ("v1 mainnet; v2 testnet adds in-pool transfers"). `Ragequit` withdrawals are excluded/flagged.
- **hinkal**: aggregate `shieldERC20 + shieldNative` (same for unshield); `transact` as transfer; caveat that ops are inferred from commitment/nullifier patterns and that the exploit transactions pollute historical counts.
- **fluidkey**: shield = `estimated` (21k ETH / ~50.9k WETH baselines), transfer = `not_applicable`, unshield from `stealthToPublic` (note: includes one-time Safe deployment + relayer fee); TVL = `not_applicable` (the meaningful metric — distinct stealth addresses — is a follow-up).
- **zama**: everything `pending` in phase 1 (not in `BENCHMARKED_PROJECT_IDS`); the card still renders from `zama.json` with a paradigm note (confidentiality, not anonymity — sender/recipient addresses are public, only amounts are encrypted, so anonymity-set semantics do not apply).

## 7. Milestones

- **M1 — data plumbing**: schema + sync script + initial committed snapshot + `lint:aggregator` validation wired into `build`.
- **M2 — UI**: `AggregatorView` + `App.tsx` wiring + status-aware rendering + profile links. Verify with `pnpm run build` and `pnpm dev`.
- **M3 — follow-ups** (separate PRs): refresh workflow; Zama subgraph datasource (wrapper registry contracts, wrap/unwrap/confidential-transfer events, modeled on `subgraph/src/zerc20` and `redact` handlers + matchstick tests); backfill `Anonymity set size` in evaluation JSONs via `sync-benchmarks`; Fluidkey distinct-stealth-address metric; DefiLlama cross-check display; per-denomination Tornado matrix.

## 8. Verification

1. `pnpm lint` at root (covers new scripts and components).
2. `project-evaluations`: `pnpm run build` (runs `tsc`, `lint:evaluations`, vite build) — must pass with the new tab and schema.
3. `gas-benchmarks`: `pnpm run test` (vitest). `pnpm run benchmark` requires the five `*_SUBGRAPH_URL` env vars (see `.env.example`) — these secrets are not in the repo. If unavailable, the initial `aggregator-data.json` is seeded with `status: "pending"` entries for subgraph-backed fields (schema-valid, honest UI) and the PR description calls this out so a maintainer can run the refresh workflow once secrets are configured.
4. Manual: `pnpm --dir project-evaluations dev`, check the Aggregator tab in light/dark, verify n/a states for Tornado/Privacy Pools transfer, Fluidkey shield/TVL, and Zama.

## 9. Risks / open questions

- **Subgraph URLs are secrets** — real data requires a maintainer-provided env or CI secrets; the plan degrades gracefully to "pending" states.
- **Price source** — the sync script needs a network call for ETH/token prices and gas price (CoinGecko or DefiLlama, both free-tier); the snapshot records `updatedAt` and the rates used.
- **Hinkal data pollution** (exploit txs) and **Railgun fee skew** are documented as caveats rather than corrected in phase 1.
- **Tornado anonymity set** is inherently per-denomination; a protocol-wide sum needs its caveat note (per-pool matrix is a possible M3 enhancement).
- `.github/copilot-instructions.md` references a gas-benchmarks RPC architecture (`src/railgun/index.ts`, `src/utils/rpc.ts`) that no longer exists; this plan follows the current subgraph-based architecture.
