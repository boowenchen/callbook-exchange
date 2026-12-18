# Callbook Exchange Threat Model

> Security and confidentiality model for **Callbook Exchange** (`callbook-exchange`), a continuous two-sided confidential batch exchange on BNB Smart Chain powered by the Callbook FHE engine and Zama fhEVM. All claims match the deployed/tested Solidity contracts (`contracts/src/`) and TypeScript keeper (`keeper/src/`). Unaudited testnet software.

## 1. What We Protect (Selective Visibility)

This table matches [`visibility.json`](visibility.json) cell-for-cell. `Granted` means decryption is unavailable by default and becomes available only through an explicit on-chain ACL grant (`disclose()` or Zama KMS threshold quorum).

| Fact | Public | Trader (Owner) | Authorized Viewer (`disclose`) | Market Contract | Keeper | RPC / Relayer | Zama KMS | How It Is Enforced |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | --- |
| Trader address, order time, order counts, buy/sell side, 0.0001 BNB fee, `ladderId` | Visible | Visible | Visible | Visible | Visible | Visible | Visible | Plain BSC transaction calldata and public events (`Submitted`, `Opened`). |
| That a trader called `disclose(orderId, viewer)` and the viewer's address | Visible | Visible | Visible | Visible | Visible | Visible | Visible | Public state transition emitting `Disclosed(id, viewer)`; up to 3 viewers stored per order. |
| Shield (wrap) and unshield (unwrap) ERC-20 amounts | Visible | Visible | Visible | Visible | Visible | Visible | Visible | ERC-20 transfers into/out of `ERC7984ERC20Wrapper` are plaintext; `finalizeUnwrap()` decrypts unwrap amounts publicly. |
| Order size (`q`), limit level (`L`), requested notional (`need`), actual escrow (`t`) | Hidden | Visible | **Granted** | Compute-only | Hidden | Hidden | **Granted** (threshold) | FHE ciphertexts (`euint64`/`euint8`). Persistent ACL granted only to market contract (compute), owner, and disclosed viewers. |
| Running demand (`DL_k`), supply (`SL_k`), funded counters, prefix snapshots | Hidden | Hidden | Hidden | Compute-only | Hidden | Hidden | **Granted** (threshold) | Contract-only persistent ACL (`FHE.allowThis`). Never exposed to owners, viewers, or public decryption. |
| Clearing outcome: `ok`, `k*`, `T`, `buyersRationed`, `A_p`, `A_lvl` | Visible (post-clear) | Visible (post-clear) | Visible (post-clear) | Visible (post-clear) | Visible (post-clear) | Visible (post-clear) | Visible | Fixed 6-handle tuple made publicly decryptable in clearing phase 4 and verified by `FHE.checkSignatures()` in `settle()`. Masked to `false/0` if `< 3` funded orders per side or `T = 0`. |
| Individual fill (`x_i`), payment (`x_i * p*`), refund (`t - spend`), shortfall debts | Hidden | Visible | **Granted** | Compute-only | Hidden | Hidden | **Granted** (threshold) | Computed in FHE during `claim()` / `claimRefund()`. Every settled order executes exactly two confidential transfers (unfilled = full refund + encrypted 0). |
| Size inference from public clearing totals in thin/known batches | Inferable | Inferable | Inferable | — | Inferable | Inferable | — | Not a decryption: `A_lvl - A_p` reveals marginal-tier volume. If 1–2 orders sit at `k*` or other orders are known (e.g., demo market-maker wallets), subtraction reveals sizes. |
| Requester IP address & wallet address for reads / input proofs / decryptions | Hidden | Visible | Hidden | Hidden | Hidden | Visible | Hidden | Network-layer metadata observed by RPC providers and Zama relayer; neither sees ciphertext plaintexts. |

**What remains public by design**: sender addresses, submission timestamps, buy/sell side, per-side order counts, per-order 0.0001 BNB fee, `ladderId`, `disclose()` viewer addresses, ERC-20 wrap/unwrap amounts, and the 6 post-clearing batch summary fields (`ok`, `k*`, `T`, `buyersRationed`, `A_p`, `A_lvl`) when a batch succeeds. Failed batches publish only `ok = false` and five zero placeholders.

## 2. Leakage Surfaces (Aligned with BNB Chain Privacy Whitepaper)

| Category | Addressed? | How Callbook Exchange Handles It | Residual Leakage |
| --- | :---: | --- | --- |
| **Identity** | No (out of scope) | Not masked on-chain. | Wallet addresses are public; RPC providers and Zama relayer can link requester IP to wallet address. |
| **Assets & Balances** | Partial | Escrowed balances, fills, payments, refunds, and token holdings use ERC-7984 confidential wrappers (`cWBNB`, `cUSDCMock`) with encrypted `euint64` balances. | Wrap (shield) and unwrap (unshield) amounts are public on the underlying ERC-20 side; wrapping during an open batch window exposes a budget ceiling. |
| **Data & Credentials** | N/A | No KYC or off-chain credential storage. | — |
| **Transaction Relationships** | Partial | Orders match against an encrypted aggregate pool at one uniform clearing price `p*`, eliminating bilateral trade pairing inside a batch. Every settled order emits exactly two encrypted transfers regardless of fill status. | Participant addresses per batch and `disclose()` viewer links remain public. |
| **Intent & Execution** | **Yes (Core)** | Order quantities and limit price levels remain encrypted during admission, clearing, and post-settlement. Uniform clearing price removes intra-batch ordering priority, neutralizing intra-batch order-flow copying, frontrunning, and sandwich extraction. | Aggregate clearing price `p*`, matched volume `T`, marginal tier totals (`A_p`, `A_lvl`), submission timing, and order counts are public. |

## 3. Trust Assumptions

| Trusted Component | What It Sees | Worst-Case Misbehavior | Impact If Compromised / Down | Mitigation |
| --- | --- | --- | --- | --- |
| **Zama Coprocessor** | Ciphertext handles & FHE circuit calls (no decryption key) | Incorrect FHE evaluation or liveness stall | Could corrupt clearing arithmetic or halt clearing | Protocol assumption (staked Zama coprocessor network). If stalled > 1 hour, anyone calls `abort()` for full principal refund (I10). |
| **Zama KMS (Threshold)** | Plaintexts only if a threshold quorum colludes | Collusive decryption of historical orders, or refusal to sign public decryptions | Confidentiality loss on collusion; liveness halt on outage | Protocol assumption (distributed threshold KMS). On outage > 1 hour, `abort()` refunds all escrowed ERC-7984 principal without KMS signatures. Note: unwrapping ERC-7984 back to plain ERC-20 (`finalizeUnwrap`) still requires KMS decryption availability. |
| **Zama Relayer** | Requester IP, wallet address, input proofs, decryption requests (no plaintexts) | Censorship or downtime | Delays input verification or `settle()` | Liveness only. Permissionless `settle()` allows any party to submit valid KMS proofs; 1-hour timeout `abort()` prevents fund lockup. |
| **ERC-7984 Wrappers (`cWBNB`, `cUSDCMock`)** | Encrypted balances; public ERC-20 backing | Broken supply cap, fee-on-transfer mismatch, or paused transfers | Shortfall or unwrap block | `cWBNB` uses unmodified OZ `ERC7984ERC20Wrapper` v0.5.3 over standard WBNB. `_checkSupply` validates `maxTotalSupply()` at init; `Orders.take` uses actual transfer receipt `t`; `Orders.deliver` records encrypted shortfall debt retryable via `claimShortfall()`. |
| **BSC Validators / Builders** | Public mempool transactions and ordering | Delaying or censoring an order across a 60s batch boundary | Can shift an order into the next batch (changing its clearing price) or affect integer remainder order (< 1 lot) | Intra-batch ordering has zero price impact. `maxBatchId` and `ladderId` let traders abort submission if delayed onto an unwanted batch or ladder. |
| **Keeper (`keeper/`)** | Same public chain state as any observer | Going offline or refusing to advance | No fund risk; slight delay | Fully permissionless. Any user or competing keeper can call `roll`, `clearStep`, `settle`, `claim`, `claimRefund`, and `abort`, earning proportional pull credits. |
| **Demo Market-Maker Wallets (Testnet Demo Only)** | Their own order plaintexts | Can subtract their own known orders from public clearing totals in thin batches | Can infer counterparty size if only 1–2 external orders share the batch | Explicitly disclosed in UI and documentation; applies only to our self-operated testnet demo liquidity wallets. |

## 4. Adversaries and Attacks

| Adversary | Capability | Goal | Attack | Defense | Verification Test |
| --- | --- | --- | --- | --- | --- |
| **On-chain Observer** | Reads all BSC blocks, logs, gas, and balances | Infer individual order sizes or fill status | (a) Subtract own orders in thin batch; (b) distinguish filled vs unfilled orders from transfer count; (c) probe secret values via reverts | (a) Encrypted `funded >= 3` quorum per side masks failed batches to 0; (b) fixed 2 encrypted transfers per settled order; (c) zero secret-dependent reverts (I9) | `Market.t.sol::test_zeroQuantityAndSideQuorum`, `Wrapper.t.sol::test_ghostOrdersCannotFakeSideQuorum`, `Invariant.t.sol::invariant_I1_to_I13` |
| **Searcher / MEV Bot** | Mempool visibility, same-block insertion, builder bribes | Frontrun, backrun, or sandwich trader orders | Submit high-priority order ahead of a visible large buy, then sell after | Quantities and limits are FHE-encrypted; all matched orders in a batch settle at one uniform price `p*`, eliminating intra-batch sandwich profit | `ContinuousBatches.t.sol::test_continuous24BatchesExactConservation`, `Correct.t.sol::testFuzz_twoSided` |
| **Malicious Counterparty** | Arbitrary encrypted inputs, zero balance, multi-wallet spam | Inflate demand/supply with ghost bids, steal escrow via nominal refunds, overflow FHE arithmetic, or spam gas | (a) Submit huge bid with 1 wei balance (OZ silent 0 transfer); (b) pass `L = 255` or `q = type(uint64).max`; (c) flood > 1,024 orders | (a) `isFunded = (q>0) & (need>0) & (t==need)` zeroes ghost `q` and refunds strictly from actual `t`; (b) clamped `L <= K-1`, `q <= 2^30`, `euint128` rationing; (c) `MAX_ORDERS = 1024` + 0.0001 BNB fee per order | `Wrapper.t.sol::test_silentZeroTransferPreventsGhostBidsAndAsks`, `Market.t.sol::test_unfundedRefund`, `Market.t.sol::test_limits`, `Boundaries.t.sol::test_lastSlotAndAggregate`, `script/mutation.ps1` (mutants 4 & 5) |
| **Malicious / Compromised Operator** | Runs keeper or created the market | Steal escrowed tokens, change rules, pause withdrawals, or inspect user orders | Upgrade contract, redirect `claim` proceeds, or read user ciphertexts | No admin, no owner, no upgrade proxy; `deliver()`/`refund()` always send to immutable `r.owner`; ACL excludes factory/keeper | `Market.t.sol::test_initializationAndMultiChainConfig`, `Market.t.sol::test_viewerAclPositiveNegativeAndShortfall`, `Boundaries.t.sol::test_lastSlotAndAggregate` |
| **Replay / Proof Forger** | Copies ciphertext proofs or KMS decryption proofs | Replay another batch's decryption result, tamper cleartext bytes, or double-claim fills/refunds | (a) Flip 1 byte in `cleartexts`; (b) submit batch 1 proof to batch 2; (c) call `claim()` or `claimRefund()` twice | (a-b) `settle()` verifies `FHE.checkSignatures(s.handles, cleartexts, proof)` against storage-bound batch handles; (c) `o.data.claimed` one-shot guard (I12) | `Market.t.sol::test_signedSettlementPipeline`, `Boundaries.t.sol::test_crossBatchProofAndSolvency`, `Market.t.sol::test_feesClaimLimitSixAndReplay` |
| **Unauthorized Viewer** | Knows order ID and calls `disclose` or reads ACL | Decrypt another trader's order or internal book totals | Call `disclose(id, attacker)` or query ACL on `q`, `fill`, `snap`, `totals` | Only `r.owner` can call `disclose()`, max 3 distinct non-self viewers; internal snapshots and level totals never receive user/viewer ACL (I8) | `Market.t.sol::test_viewerAclPositiveNegativeAndShortfall`, `Boundaries.t.sol::test_lastSlotAndAggregate` |
| **Stale / Expired Data & Liveness Failure** | Relayer outage or abandoned batch | Lock user funds indefinitely in `OPEN`, `CLEARING`, or `DECRYPTING` | Stop advancing batch after close or withhold KMS proof | Strict `closeAt + 3600s` deadline: after 1 hour, normal clearing/settle stops and anyone calls `abort()` -> `REFUNDING` -> `claimRefund()` (I10); keeper automates this | `Market.t.sol::test_abortOpenAfter1Hour`, `test_abortClearingAfter1Hour`, `test_abortDecryptingAfter1Hour`, `keeper/test/keeper.test.ts` |
| **Partial Delivery / Rounding Dust** | Prime rationing ratios or temporarily restricted wrapper transfer | Create rounding dust insolvency or lose tokens on partial transfer | Prime quota/denominator (e.g. 7/11, 13/17) or paused wrapper returning 0 | Cumulative-floor telescoping subtraction (`floor(Q(P+w)/A) - floor(QP/A)`) guarantees exact zero-dust lot & quote conservation (I1); `shortfall = intended - actual` stored as encrypted retryable debt (I13) | `ContinuousBatches.t.sol` (Batches 13, 14, 20), `Correct.t.sol`, `Market.t.sol::test_viewerAclPositiveNegativeAndShortfall`, `script/mutation.ps1` (mutants 1 & 3) |

## 5. Problem Scale Grounded in Real BSC Mainnet Data

To anchor this design in measured BNB Chain behavior rather than assumptions, we collected a 72-hour BSC Mainnet dataset (`blocks 139,445,529 -> 140,021,132`, 2026-12-15 to 2026-12-18 UTC+8, 36,989 new token launches and ~990,000 swaps across Flap, four.meme, and graduated PancakeSwap V2 pools; local archival dataset `2026-12-18_bsc-launch-snipe-sandwich`):

- **Order-flow & launch sniping is large and persistent**: On Flap (27,622 new tokens), **9.3%** had external non-creator buys in the creation block (`N=0`) and **19.7%** within 3 blocks (`N=3`). Block-0 external buyers realized **+60.1 BNB** net profit over 72h (lower bound, excluding post-graduation DEX sells), rising to **+102.3 BNB** for first-3-block buyers. On four.meme (9,367 tokens), 2.4% saw block-0 external buys and 3.6% within 3 blocks (+25.5 BNB realized, concentrated in one token).
- **Multi-wallet fragmentation dominates over single-tx bundling**: Single-transaction multi-wallet bundling was near 0% (0–0.02%), whereas funding-source clustering showed **10.9%** of Flap block-0 external buyers shared a common funder (234 clusters, avg 2.5 wallets) and **8.3%** of sniped Flap launches had at least one buyer funded directly by the creator.
- **Classic DEX sandwiches were small in this BSC window (honest disclosure)**: Over the trailing 24 hours across 364,191 Flap curve swaps, 35,948 four.meme curve swaps, and 589,803 graduated PancakeSwap V2 swaps, strict same-sender/private-router detection found only **8 valid sandwiches** (**$394** total victim loss, largest single loss $342.2; +20 weak-heuristic matches). Most BSC retail flow already uses private RPCs. Accordingly, **we do not frame classic sandwiches as the primary BSC threat**; our primary value proposition is eliminating **order-book visibility, strategic late-entry, and intra-batch priority extraction** while also neutralizing intra-batch sandwiches as a structural corollary.

## 6. Known Limitations and Abuse Risks

### Known Limitations
1. **Public metadata & shield/unshield amounts**: Addresses, timestamps, order counts, and ERC-20 wrap/unwrap amounts are public. Wrapping right before submitting exposes a budget ceiling.
2. **Thin-book inference**: `A_lvl - A_p` is public; if only 1–2 orders occupy `k*`, or other orders are known (e.g., demo market-maker wallets), individual sizes can be inferred by subtraction. The `m = 3` quorum counts funded orders, not unique humans—a funded Sybil can submit 3 wallets.
3. **Intra-batch scope & remainder order**: Sandwich/frontrun protection holds strictly *within* a single batch. Inclusion across batch boundaries can change the clearing price. Integer rationing remainders (< 1 lot per order) depend on submission order within the marginal tier.
4. **Discrete 32-level ladder**: Prices snap to 0.5% ticks; the ladder center moves at most half a ladder width per settled batch.
5. **Zama availability dependency**: Confidentiality depends on Zama threshold KMS; unwrapping ERC-7984 back to ERC-20 depends on Zama public decryption availability.
6. **Client encryption latency**: Single-threaded Node benchmark measured ~26–28 s for cold SDK init + first `(euint64, euint8)` encryption (9.1 s init + 16.8–19.1 s proof generation; public decryption 3.2–3.4 s). Multithreaded browser WASM latency with COOP/COEP headers requires frontend measurement.

### Abuse Risks
- **Wash trading**: Encryption does not make wash trading profitable—self-trades pay real 0.0001 BNB per-order fees and clear at a single uniform price, while aggregate matched volume `T` remains publicly observable.
- **Money laundering**: Not a mixer. Sender addresses, wrap amounts, unwrap amounts, and recipient addresses are all public and traceable on BSC.
- **Insider / privileged order flow**: Market creators and keepers hold zero privileged read access or ordering advantage inside a batch.

## 7. Path to Mainnet

See [`docs/MAINNET-READINESS.md`](docs/MAINNET-READINESS.md) for the full two-column breakdown of verified components vs. external BSC Mainnet (chain 56) dependencies (Zama mainnet launch, live `HCULimit` parameters, official `cUSDT`/`cUSDC` wrappers, external audit, and mainnet fee calibration).

## 8. Evidence

All verifiable test runs, 24-batch conservation logs, HCU tables, mutation logs, static analysis reports, and BSC Testnet chain 97 fork results are indexed in [`evidence.json`](evidence.json).
