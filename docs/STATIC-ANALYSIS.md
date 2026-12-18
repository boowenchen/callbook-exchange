# Static Analysis Disposition Report

Tool: **Slither 0.11.6** against the production contract tree (`contracts/src/`, Solidity 0.8.27, Cancun, optimizer 200).

Reproduce with:

```sh
cd contracts && slither . --filter-paths "node_modules|test/|script/" --exclude-dependencies --checklist
```

## Summary

- Contracts analyzed: **43** (including inherited OpenZeppelin / Zama interfaces and libraries)
- Detectors run: **102**
- Total findings: **68** (**0 Critical, 0 High**, 54 Medium, 12 Low, 2 Informational)
- Every Medium, Low, and Informational finding is accounted for below.

## Medium Findings Disposition (54)

| Severity | Detector | Count | Disposition |
| --- | --- | ---: | --- |
| Medium | `unused-return` | 41 | All 41 occurrences are `FHE.allowThis(...)`, `FHE.allow(...)`, `FHE.allowTransient(...)`, and `FHE.makePubliclyDecryptable(...)` calls in `Clearing.sol`, `Orders.sol`, and `ConfidentialWBNB.sol`. Zama's `FHE` library returns the input handle purely for fluent chaining; ACL mutations are side effects that revert on failure, and the contract already holds the handle. All ERC-7984 `confidentialTransfer` / `confidentialTransferFrom` return values are explicitly captured and stored as actual escrow or shortfall debt. |
| Medium | `divide-before-multiply` | 5 | `TwoSidedMarket._next()` computes the uniform integer tick `step = center / 200` (with floor at 1) and `below = K / 2`, then constructs `grid[i] = first + i * step` and the ceiling shift at `MAX_PRICE`. Integer rounding of the tick size before multiplication is intentional by specification so the 32-level ladder has exact uniform integer spacing. `_open()` enforces strict monotonicity (`grid[i] > grid[i-1]`) and `grid[i] <= MAX_PRICE` on every rollover. |
| Medium | `uninitialized-local` | 5 | Fixed-size memory arrays `c` (`Clearing._flags`), `a` and `b` (`Clearing._edges`), `values` (`Clearing._collect`), and `lv` (`Orders._price`). Every element consumed by the balanced tree reduction or 5-bit multiplexer is deterministically written in the preceding loop before any read, including boundary sentinels. |
| Medium | `reentrancy-no-eth` | 3 | `CallbookBook.claim()`, `clearStep()`, and `settle()` invoke linked Solidity libraries (`Orders.deliver`, `Clearing.step`, `Clearing.verify`) and update batch/order state under OpenZeppelin's `ReentrancyGuardTransient` (`nonReentrant`). Every external state-mutating entry point of `CallbookBook` and `TwoSidedMarket` carries `nonReentrant`, ERC-7984 transfers use callback-free `confidentialTransfer` / `confidentialTransferFrom`, and linked library addresses are immutable at deployment. |

## Low & Informational Findings Disposition (14)

| Severity | Detector | Count | Disposition |
| --- | --- | ---: | --- |
| Low | `timestamp` | 7 | `block.timestamp` comparisons implement the specified 60-second batch window (`closeAt`) and 3,600-second abort deadline (`closeAt + deadline`) using strict `>` expiry semantics. Minor validator timestamp skew (seconds) cannot violate safety invariants I1–I13. |
| Low | `reentrancy-benign` | 4 | Keeper pull credit increments (`credits[who] += amount`) and `latestSettled` update occur inside `nonReentrant` functions after linked library calls. |
| Low | `reentrancy-events` | 1 | `MarketFactory.create()` emits `Created` immediately after atomic `TwoSidedMarket.initialize()` on the freshly deployed EIP-1167 clone. |
| Informational | `low-level-calls` | 1 | `CallbookBook.withdraw()` uses a pull-pattern low-level BNB transfer under `nonReentrant`, zeroing `credits[msg.sender] = 0` before calling `to.call{value: amount}("")` and reverting on failure. |
| Informational | `naming-convention` | 1 | Public state variable `TwoSidedMarket.K` matches the mathematical specification notation for ladder level count (`K = 32`). |

## Aderyn Note

Aderyn was unavailable on this Windows host (the scoped npm package `@cyfrin/aderyn` returned HTTP 404 and the crates.io release is yanked). No unverified third-party package was substituted.

*Static analysis is an automated engineering check and is not a substitute for an independent external security audit.*
