# Callbook Exchange (`callbook-exchange`)

**Unaudited testnet software — BNB Chain Privacy Hackathon (Zama Track / Zama Developer Program Season 6).**

- **Live Web Terminal**: [https://callbook.sidecoo.com](https://callbook.sidecoo.com)
- **Demo Video**: [https://youtu.be/FtN7VjKx--c](https://youtu.be/FtN7VjKx--c) (1:22)
- **GitHub Repository**: [https://github.com/boowenchen/callbook-exchange](https://github.com/boowenchen/callbook-exchange)
- **License**: [MIT License](LICENSE)

Callbook Exchange is a continuous, admin-free, two-sided confidential batch exchange on BNB Smart Chain built on the **Callbook** encrypted price-ladder auction engine and **Zama fhEVM**. Traders submit FHE-encrypted integer-lot limit orders (`q`, `L`) into continuous 60-second batches; each batch clears on ciphertexts at a single uniform price maximizing matched volume, delivers exact zero-dust settlements in ERC-7984 confidential tokens (`cWBNB` / `cUSDCMock`), and allows traders to selectively disclose individual order details to up to three authorized viewers.

**Target users**: DeFi traders, market makers, and treasuries on BNB Smart Chain who want protection against intra-batch order-flow copying, strategic late entry, and execution-order manipulation without sacrificing permissionless verifiability or exact accounting.

---

## Why Confidential Batch Auctions on BSC (Real Mainnet Data)

Instead of relying on generic MEV slogans, we measured 72 hours of live BSC Mainnet activity (`blocks 139,445,529 -> 140,021,132`, 36,989 token launches and ~990,000 swaps across Flap, four.meme, and graduated PancakeSwap V2 pools):

| Phenomenon (BSC Mainnet Empirical Measurement) | Observed Scale | Design Implication |
| --- | --- | --- |
| **Launch & order-flow sniping** (72h) | Flap (27,622 tokens): **9.3%** had external non-creator buys in block 0, **19.7%** within 3 blocks; block-0 external buyers realized **+60.1 BNB** (+102.3 BNB for blocks 0–2, lower bound). four.meme (9,367 tokens): 2.4% block-0 / 3.6% 3-block (+25.5 BNB, concentrated in 1 token). | Public order intent and intra-block priority extraction are real and persistent on BSC. |
| **Multi-wallet fragmentation** (72h) | Single-tx multi-wallet bundling was 0–0.02%, whereas **10.9%** of Flap block-0 external buyers shared a common funder (234 clusters) and **8.3%** of sniped Flap launches had a creator-funded buyer. | Defenses cannot rely on blocking multi-call transactions; uniform-price encrypted batches neutralize ordering advantage across wallets. |
| **Classic DEX sandwiches** (trailing 24h) | Strict same-sender / private-router detection found only **8 valid sandwiches** (**$394** total victim loss across 364,191 Flap curve swaps, 35,948 four.meme curve swaps, and 589,803 PancakeSwap V2 swaps; +20 weak-heuristic matches), because most BSC retail flow uses private RPCs. | **Honest framing**: classic sandwiches are small on BSC today. Our primary value is hiding order intent (size and limit price) inside each batch so latecomers cannot observe the book and trade against visible demand; intra-batch sandwich immunity follows automatically from uniform clearing. |

---

## Architecture & Production Parameters

| Component | Path | Responsibility |
| --- | --- | --- |
| **Two-Sided Batch Engine** | `contracts/src/TwoSidedMarket.sol`, `CallbookBook.sol`, `Clearing.sol`, `Orders.sol` | 60s rolling batches, 32-level moving ladder (0.5%/tick), 5-bit encrypted price mux, 6-step bounded FHE clearing, KMS signature settlement, cumulative-floor exact allocation, shortfall debt retry, viewer ACL (`disclose`), 1-hour permissionless `abort()`. |
| **Immutable Factory** | `contracts/src/MarketFactory.sol` | Admin-free, non-upgradeable EIP-1167 clone factory (`K = 32`, `deadline = 3600s`, `minAnchorVolume = 10,000` lots). |
| **Confidential WBNB (`cWBNB`)** | `contracts/src/ConfidentialWBNB.sol` | Unmodified OpenZeppelin `ERC7984ERC20Wrapper` v0.5.3 + `ZamaMultiChainConfig` over 18-decimal WBNB (`decimals = 6`, `rate = 10^12`), plus `depositAndWrap(to)` for single-tx native BNB wrapping. |
| **Deployment Script** | `contracts/script/DeployExchange.s.sol` | Deploys `ConfidentialWBNB`, `MarketFactory`, and `cWBNB/cUSDCMock` market with post-deploy invariant checks. |
| **Autonomous Keeper** | `keeper/` | Lightweight TypeScript state machine (`roll` / `clearStep` / `publicDecrypt` + `settle` / `claim` / `claimRefund` / `abort` / `withdraw`) with `HCUBlockLimitExceeded` (`0xad251174`) deferral, bounded active-batch tracking, and hard **128 MB** Docker memory cap (99.9 MB RSS measured). |
| **Web Terminal** | `apps/web/` | Static React + Vite + Viem frontend deployed at [callbook.sidecoo.com](https://callbook.sidecoo.com) with offline 24-batch deterministic replay, live BSC Testnet (chain 97) mode integrating `@zama-fhe/sdk` v3.9.2 (`encrypt.worker.js` + COOP/COEP headers), Order-Watching Lab, selective visibility explorer, and mainnet readiness matrix. |

### Key Protocol Parameters (Enforced On-Chain)

- **Ladder**: `K = 32` strictly increasing integer price levels, nominal 0.5%/tick around `latestSettled` clearing price (`1 raw cWBNB = 10^-6 BNB = 1 lot`, `1 raw cUSDCMock = 10^-6 USDC`, so `p_k` equals integer USD/BNB).
- **Batch window**: `60` seconds (`block.timestamp`), automatic rollover on next interaction.
- **Minimum liquidity quorum**: `>= 3` **funded** orders on each side (evaluated in FHE; silent zero-transfers cannot fake quorum).
- **HCU safety envelope**: All transactions strictly `<= 15,000,000 HCU` and `<= 4,000,000 depth` (well below chain 97's 20M / 5M caps). Full-side batch `claim()` capped at **6 orders** (`12.82M HCU`), rationed-side capped at **2 orders** (`14.11M HCU`).
- **Liveness / timeout recovery**: `3,600` seconds (1 hour) after `closeAt`; anyone can call `abort()` from `OPEN`, `CLEARING`, or `DECRYPTING` for 100% principal refund.
- **Governance**: Zero admin, zero owner, zero upgradeability, zero pause switch.
- **Multi-chain config**: `ZamaMultiChainConfig` (`confidentialProtocolId()` = `10001` on BSC Testnet 97, `1` on BSC Mainnet 56).

---

## Chains & Contract Addresses

### BSC Testnet (Chain ID: 97 — Live Deployment, Block `149,224,316`)

Deployed via `contracts/script/DeployExchange.s.sol` from `0xDb3908dc34a6922300076C40511F9321aB883D57` on BSC Testnet (Chain ID 97, Zama protocol ID `10001`).

| Contract | Address | Explorer & Tx | Sourcify Status |
| --- | --- | --- | --- |
| **`TwoSidedMarket` (`cWBNB/cUSDCMock`)** | `0xD0D4DEa970Ff4a908A964d094aCf84D79840301E` | [Address](https://testnet.bscscan.com/address/0xD0D4DEa970Ff4a908A964d094aCf84D79840301E) · [Tx](https://testnet.bscscan.com/tx/0x661d8c79c0408ff795598244272ed2181092a1a78458c99da086536de720b856) | Live EIP-1167 clone of verified implementation `0x2203...6164` (`K=32`, `initialCenter=600`, `deadline=3600s`, `minAnchorVolume=10000`) |
| **`ConfidentialWBNB` (`cWBNB`)** | `0xA4F5dD56813f1AC0d1382cFBB8f298714e2031D4` | [Address](https://testnet.bscscan.com/address/0xA4F5dD56813f1AC0d1382cFBB8f298714e2031D4) · [Tx](https://testnet.bscscan.com/tx/0x5685f8ebe2483cdb3cc6cf829577ace6227e415f8f557f2d29b95f65d77fafa7) | Verified on [Sourcify](https://repo.sourcify.dev/97/0xA4F5dD56813f1AC0d1382cFBB8f298714e2031D4) (`exact_match`) |
| **`MarketFactory`** | `0x5F10600E297839cC0BeCDF0e7730ec65aC602c2c` | [Address](https://testnet.bscscan.com/address/0x5F10600E297839cC0BeCDF0e7730ec65aC602c2c) · [Tx](https://testnet.bscscan.com/tx/0x0f3778b17ba0c9d05fb9f6cfaacbc1a4bd656074ea81e4d6081d9eb6f65f3250) | Verified on [Sourcify](https://repo.sourcify.dev/97/0x5F10600E297839cC0BeCDF0e7730ec65aC602c2c) (`match`) |
| **`TwoSidedMarket` (Implementation)** | `0x220384A170F31625e7f71b04F8514F1bE5386164` | [Address](https://testnet.bscscan.com/address/0x220384A170F31625e7f71b04F8514F1bE5386164) · [Tx](https://testnet.bscscan.com/tx/0x0f3778b17ba0c9d05fb9f6cfaacbc1a4bd656074ea81e4d6081d9eb6f65f3250) | Verified on [Sourcify](https://repo.sourcify.dev/97/0x220384A170F31625e7f71b04F8514F1bE5386164) (`match`) |
| **`Clearing` (Library)** | `0x4A8535B6B889F232a15049FE550B79c085032494` | [Address](https://testnet.bscscan.com/address/0x4A8535B6B889F232a15049FE550B79c085032494) · [Tx](https://testnet.bscscan.com/tx/0x8973d4fde5ed975c5cab1ad0678d2f782f87c737f8f1f7616048193ff4f4b8d4) | Verified on [Sourcify](https://repo.sourcify.dev/97/0x4A8535B6B889F232a15049FE550B79c085032494) (`exact_match`) |
| **`Orders` (Library)** | `0x2F5E5eC0241a5269a1DAA32423005858BE58d912` | [Address](https://testnet.bscscan.com/address/0x2F5E5eC0241a5269a1DAA32423005858BE58d912) · [Tx](https://testnet.bscscan.com/tx/0x20266d9ec9d3a686ab3a501eaa6cc7c6e53884b3baa1ceb186b80eeabb73c562) | Verified on [Sourcify](https://repo.sourcify.dev/97/0x2F5E5eC0241a5269a1DAA32423005858BE58d912) (`exact_match`) |

#### BSC Testnet Protocol Dependencies (Chain ID: 97)

| Contract | Address | Explorer | Status |
| --- | --- | --- | --- |
| Official WBNB | `0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd` | [BscScan Testnet](https://testnet.bscscan.com/address/0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd) | Live (`cWBNB.underlying()`) |
| Zama Official `cUSDCMock` | `0xbD875FBC6048461f703691793049Da082CeF9e78` | [BscScan Testnet](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) | Live (`market.quote()`) |
| Zama Official `USDCMock` | `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` | [BscScan Testnet](https://testnet.bscscan.com/address/0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC) | Live |
| Zama `BNB_ACL_HOST` | `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36` | [BscScan Testnet](https://testnet.bscscan.com/address/0x9Adac873Ae2f737AF011f0778305Cff0B220ac36) | Live |
| Zama `BNB_FHEVM_EXECUTOR` | `0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08` | [BscScan Testnet](https://testnet.bscscan.com/address/0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08) | Live |
| Zama `BNB_KMS_VERIFIER` | `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB` | [BscScan Testnet](https://testnet.bscscan.com/address/0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB) | Live |
| Zama `BNB_HCU_LIMIT` | `0x7bDfa66E82659de3e47C6bc69E97B82f7142441E` | [BscScan Testnet](https://testnet.bscscan.com/address/0x7bDfa66E82659de3e47C6bc69E97B82f7142441E) | Live (20M HCU / 5M depth verified) |

### BSC Mainnet (Chain ID: 56)

Not deployed. See [`docs/MAINNET-READINESS.md`](docs/MAINNET-READINESS.md) for verified properties vs. external Zama mainnet prerequisites.

---

## What Is Confidential & Who Can See What

Full selective visibility matrix: [`visibility.json`](visibility.json) and [`THREAT-MODEL.md`](THREAT-MODEL.md).

- **Encrypted (`euint64` / `euint8`)**: Individual order quantity (`q`), limit price level (`L`), requested notional (`need`), actual escrow (`t`), individual fills (`x_i`), quote payments, refunds, and shortfall debts. Decryptable **only** by the order owner and up to 3 viewers explicitly authorized via `disclose(orderId, viewer)`.
- **Contract-only encrypted**: Per-level cumulative demand (`DL_k`), cumulative supply (`SL_k`), funded order counters, and prefix snapshots. Neither owners, viewers, nor keepers can decrypt them.
- **Public after clearing**: Only a fixed 6-field tuple (`ok`, `k*`, `T`, `buyersRationed`, `A_p`, `A_lvl`) verified by `FHE.checkSignatures()`. Failed batches (`< 3` funded orders per side or `T = 0`) mask all numeric fields to `0` and publish only `ok = false`.
- **Public by design (not hidden)**: Wallet addresses, submission timestamps, buy/sell direction, per-side order counts, 0.0001 BNB order fee, `ladderId`, `disclose()` viewer addresses, and ERC-20 wrap/unwrap amounts.

---

## Reproducible Build & Verification

### Prerequisites

- Foundry (`forge` 1.8.6+, Solidity 0.8.27, Cancun)
- Node.js 22+ / 24+ and npm
- Optional: Slither 0.11.6 for static analysis

### 1. Contracts (Unit, 24-Batch Conservation, Fuzz, Invariants I1–I13, HCU)

```sh
cd contracts
npm install --legacy-peer-deps
forge test -vv
```

Targeted suites:

```sh
forge test --match-contract ContinuousBatchesTest -vv   # 24 consecutive two-sided batches (0 dust)
forge test --match-contract HcuTest -vv                 # HCU / depth / gas table (all <= 15M / 4M)
forge test --match-contract InvariantTest -vv           # Stateful I1-I13 invariants
forge test --match-contract WrapperTest -vv             # OZ ERC7984ERC20Wrapper + ghost-bid defense
```

### 2. Mutation Testing (5 Substantive Mutants)

```powershell
cd contracts
powershell -NoProfile -ExecutionPolicy Bypass -File script/mutation.ps1
```

Verifies that breaking lot conservation (I1), clearing index `k*` (I5), marginal denominator (I1/I2), `q > 0` funding check (I4/I9), or actual-escrow refunding (I3/I4) is caught immediately, then restores all sources byte-for-byte.

### 3. BSC Testnet (Chain 97) Fork Integration & Deploy Dry-Run

```sh
cd contracts
export BNB_SMART_CHAIN_TESTNET_RPC_URL="https://bsc-testnet-rpc.publicnode.com"
forge test --match-contract ForkTest -vv
forge script script/DeployExchange.s.sol:DeployExchange --rpc-url "$BNB_SMART_CHAIN_TESTNET_RPC_URL" -vv
```

*(Read-only fork dry-run; never broadcasts without `--broadcast` and a funded key.)*

### 4. Static Analysis (Slither)

```sh
cd contracts
slither . --filter-paths "node_modules|test/|script/" --exclude-dependencies --checklist
```

See [`docs/STATIC-ANALYSIS.md`](docs/STATIC-ANALYSIS.md) (0 Critical, 0 High; all 54 Medium, 12 Low, 2 Informational triaged).

### 5. Autonomous Keeper Service (`keeper/`)

```sh
cd keeper
npm install
npm run typecheck
npm test          # 6 state-machine, 65-batch abort, 0xad251174 deferral, race-fallback & memory tests
npm run sim       # Deterministic simulation dry-run (99.9 MB RSS < 128 MB cap)
```

Live keeper environment variables (values not committed): `CHAIN_ID`, `RPC_URL`, `MARKET_ADDRESS`, `PRIVATE_KEY`, `RELAYER_URL`, `POLL_INTERVAL_MS`, `WITHDRAW_THRESHOLD_WEI`, optional `PAYOUT_ADDRESS`. Docker Compose enforces `mem_limit: 128m`.

### 6. Web Terminal (`apps/web/`)

```sh
cd apps/web
npm install
npm run typecheck
npm test          # 18 Vitest suites (conservation, HCU, ABI parity, chain-97 guard, visibility.json <-> THREAT-MODEL.md parity)
npm run build     # Produces dist/ + copies @zama-fhe/sdk encrypt.worker.js (all files strictly < 25 MiB)
npm run dev       # Local dev server with COOP: same-origin + COEP: credentialless headers
```

### Live BSC Testnet (Chain 97) End-to-End Workflow

1. **Browser path (`https://callbook.sidecoo.com`)**: Switch mode to **BSC Testnet (Chain 97)** (pre-configured with live Chain 97 `TwoSidedMarket` `0xD0D4...301E` and `ConfidentialWBNB` `0xA4F5...31D4`), connect an EIP-1193 wallet on chain 97, click **Read Chain 97 State**, wrap `cUSDCMock` / `depositAndWrap()` tBNB, click **Approve Market Operator** (`setOperator()`), click **Initialize `@zama-fhe/sdk` (Chain 97)** to fetch live Zama FHE key material into `/encrypt.worker.js`, then submit encrypted `(euint64 q, euint8 L)` orders and advance via `clearStep()` -> `settle()` -> `claim([id])` -> `disclose(id, viewer)`. Until `@zama-fhe/sdk` finishes live initialization, submission stays strictly fail-closed disabled (zero mock handles or empty `0x` proofs).
2. **CLI / headless path**: Interact directly with the live Chain 97 `TwoSidedMarket` (`0xD0D4DEa970Ff4a908A964d094aCf84D79840301E`) or deploy a fresh instance via `cd contracts && forge script script/DeployExchange.s.sol:DeployExchange --rpc-url https://data-seed-prebsc-1-s1.bnbchain.org:8545 --broadcast --legacy`, encrypt `(euint64, euint8)` inputs with `@zama-fhe/sdk` v3.9.2 (`bscTestnet` preset from `@zama-fhe/sdk/chains`), and run the autonomous keeper (`cd keeper && npm start`) to drive `roll` -> `clearStep` -> `settle` -> `claim` -> `abort`.

---

## Verification Evidence Index

All measured outputs are indexed in [`evidence.json`](evidence.json):
- [`docs/CONTINUOUS-20-BATCHES.md`](docs/CONTINUOUS-20-BATCHES.md) — 24 consecutive two-sided FHE batches (19 settled + 5 cancelled, 53,895 lots & 35,830,347 raw quote conserved with 0 dust)
- [`docs/HCU.md`](docs/HCU.md) — Full HCU / depth / gas table verifying every production call stays `<= 15M HCU` and `<= 4M depth` (including 0-HCU sub-quorum fast-cancel)
- [`docs/STATIC-ANALYSIS.md`](docs/STATIC-ANALYSIS.md) — Slither 0.11.6 report (0 Critical / 0 High)
- [`docs/REDTEAM-REPORT.md`](docs/REDTEAM-REPORT.md) — Blind adversarial red-team report & full remediation verification (`RT-01` through `RT-14`, 0 Critical / 0 High remaining)
- [`docs/MAINNET-READINESS.md`](docs/MAINNET-READINESS.md) — Verified vs. BSC Mainnet prerequisites
- [`contracts/script/mutation.log`](contracts/script/mutation.log) — 5/5 substantive mutants killed
- [`keeper/test/keeper.test.ts`](keeper/test/keeper.test.ts) — 6/6 keeper tests + simulation dry-run (`99.9 MB RSS < 128 MB`)
- [`apps/web/src/test/callbook.test.tsx`](apps/web/src/test/callbook.test.tsx) — 18/18 web terminal tests + TypeScript typecheck + production Vite build

---

## Simulated, Testnet & Self-Operated Component Disclosure

- **Local unit/fuzz/invariant/24-batch tests**: Run on `@fhevm/forge` 0.14.2 local FHEVM stack with mock 6-decimal `MockUSDC` and 18-decimal `MockWBNB` under unmodified OZ `ERC7984ERC20Wrapper`.
- **BSC Testnet fork tests**: Run against live BSC Testnet Zama Core contracts, `cUSDCMock` (`0xbD87...9e78`), `USDCMock` (`0xF468...24DC`), and `WBNB` (`0xae13...a7cd`), using `@fhevm/forge`'s cleartext fork wrapper and `forkUnknown()` for pre-fork total supply.
- **Keeper `--sim` mode & tests**: Run against `SimulatedMarketAdapter` (in-memory deterministic simulator). Live keeper connects to real BSC RPC and Zama relayer.
- **Testnet demo market-maker wallets** (when deployed on live testnet): Self-operated liquidity wallets; explicitly disclosed because their operator knows their own order sizes.

---

## Shared Foundation Disclosure

Callbook Exchange shares the core encrypted two-sided price-ladder auction mathematics and linked libraries (`Clearing`, `Orders`, `CallbookBook`, `TwoSidedMarket`, `MarketFactory`) with our sibling Callbook engine repository (`callbook`). Specific to `callbook-exchange`:
- Reduced full-side claim batch cap (`MAX_FULL_CLAIM_BATCH = 6`) enforcing `<= 15M HCU` across all production calls;
- Production `ConfidentialWBNB` (`ERC7984ERC20Wrapper` v0.5.3 + `ZamaMultiChainConfig` + `depositAndWrap`);
- Pure two-sided production contract tree with zero launch-mode dead code (0 High Slither findings);
- 24-batch continuous conservation test suite, chain 97 `cWBNB`/`cUSDCMock` fork integration, `DeployExchange.s.sol`, and the 128 MB TypeScript autonomous `keeper/` service.

---

## Known Limitations, Trust Assumptions & Next Milestones

- **Limitations & Trust Assumptions**: Detailed in [`THREAT-MODEL.md`](THREAT-MODEL.md) (§3 and §6).
- **Next Milestones**:
  1. Execute 20+ live consecutive batches on the deployed BSC Testnet `TwoSidedMarket` (`0xD0D4DEa970Ff4a908A964d094aCf84D79840301E`) with public BscScan receipts and live keeper settlement.
  2. Benchmark live multithreaded browser WASM encryption latency with `@zama-fhe/sdk` v3.9.2 on the deployed Chain 97 market under Cloudflare Pages COOP/COEP headers (`https://callbook.sidecoo.com`).
  3. External FHE + smart-contract security audit prior to BSC Mainnet (chain 56) launch after Zama mainnet activation.

## Dependencies & License

Built with `@fhevm/solidity` 0.14.9 (BSD-3-Clause-Clear), `@fhevm/forge` 0.14.2, `@zama-fhe/sdk` 3.9.2 (BSD-3-Clause-Clear), OpenZeppelin `confidential-contracts` 0.5.3 (MIT), OpenZeppelin `contracts` 5.6.1 (MIT), React 19 (MIT), Vite 6 (MIT), and `viem` (MIT). Licensed under the [MIT License](LICENSE).
