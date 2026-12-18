# HCU, Depth, and Gas Measurements

Measured with Forge 1.8.6, Solidity 0.8.27, Cancun, optimizer 200, `@fhevm/forge` 0.14.2, `@fhevm/solidity` 0.14.9, and OpenZeppelin `confidential-contracts` 0.5.3. Reproduce with:

```sh
cd contracts && forge test --match-contract HcuTest -vv
```

## Chain 97 Hard Limits vs. Our Safety Envelope

- **BSC Testnet (chain 97) live `HCULimit` (`0x7bDfa66E82659de3e47C6bc69E97B82f7142441E`)**:
  - Transaction HCU cap: **20,000,000**
  - Transaction depth cap: **5,000,000**
  - Per-block cap: none currently enforced on chain 97
- **Callbook Exchange hard safety line (asserted in `HcuTest`)**:
  - Every production transaction **≤ 15,000,000 HCU** (25% headroom below chain 97 cap)
  - Every production transaction **≤ 4,000,000 depth** (20% headroom below chain 97 cap)
  - Full-side batch claim cap reduced from 8 to **6 orders** (`MAX_FULL_CLAIM_BATCH = 6`), bringing peak full-side claim from 17.09M down to **12.82M HCU** (strictly within the 15M safety line).

## Per-Operation Measurements (Local FHEVM Meter)

| Scenario | Operation | HCU | Depth | Local Gas | ≤ 15M HCU / 4M Depth |
| --- | --- | ---: | ---: | ---: | :---: |
| orders16 | create + initialize | 0 | 0 | 438,757 | Pass |
| orders16 | buy first | 8,570,248 | 1,827,000 | 4,294,605 | Pass |
| orders16 | buy subsequent | 8,570,184 | 1,827,000 | 4,327,979 | Pass |
| orders16 | sell first | 5,934,224 | 936,000 | 2,950,313 | Pass |
| orders16 | sell subsequent | 5,934,160 | 936,000 | 2,983,664 | Pass |
| orders24 | create + initialize | 0 | 0 | 493,402 | Pass |
| orders24 | buy first | 10,722,248 | 1,827,000 | 5,191,836 | Pass |
| orders24 | buy subsequent | 10,722,184 | 1,827,000 | 5,267,442 | Pass |
| orders24 | sell first | 8,134,224 | 936,000 | 3,844,356 | Pass |
| orders24 | sell subsequent | 8,134,160 | 936,000 | 3,919,939 | Pass |
| **orders32 (prod K=32)** | create + initialize | 0 | 0 | 548,147 | Pass |
| **orders32 (prod K=32)** | buy first | **12,874,248** | 1,827,000 | 6,089,057 | Pass |
| **orders32 (prod K=32)** | buy subsequent | **12,874,184** | 1,827,000 | 6,206,895 | Pass |
| **orders32 (prod K=32)** | sell first | **10,334,224** | 936,000 | 4,738,389 | Pass |
| **orders32 (prod K=32)** | sell subsequent | **10,334,160** | 936,000 | 4,856,203 | Pass |
| buyRationed (K=32, 3 viewers/order) | disclose | 0 | 0 | 255,756 | Pass |
| buyRationed (K=32) | clear 0 (phase 0: 32 flags + tree sum) | 7,593,056 | 592,032 | 4,233,450 | Pass |
| buyRationed (K=32) | clear 1 (phase 1: 32 edges + tree sum) | 14,339,096 | 890,002 | 4,396,019 | Pass |
| buyRationed (K=32) | clear 2 (phase 2: choose k*, T, mask) | 758,064 | 404,000 | 590,065 | Pass |
| buyRationed (K=32) | clear 3 (phase 3a: collect levels 0..15) | 14,065,032 | 758,000 | 3,332,755 | Pass |
| buyRationed (K=32) | clear 4 (phase 3b: collect levels 16..31) | **14,713,032** | 920,000 | 3,352,397 | Pass |
| buyRationed (K=32) | clear 5 (phase 4: publish 6 handles) | 220,064 | 110,000 | 656,868 | Pass |
| buyRationed (K=32) | settle (KMS signature verification) | 0 | 0 | 332,359 | Pass |
| buyRationed (K=32) | rationed x1 | 7,054,224 | 3,465,096 | 2,088,862 | Pass |
| buyRationed (K=32) | rationed x2 (max rationed batch) | **14,108,448** | **3,682,064** | 4,045,331 | Pass |
| buyRationed (K=32) | full x1 | 2,136,096 | 847,000 | 1,787,557 | Pass |
| buyRationed (K=32) | **full x6 (max full batch)** | **12,816,576** | 1,932,000 | 10,007,754 | Pass |
| buyRationed (K=32) | retry (`claimShortfall`) | 1,496,064 | 369,000 | 1,286,393 | Pass |
| buyRationed (K=32) | roll | 0 | 0 | 337,631 | Pass |
| buyRationed (K=32) | withdraw | 0 | 0 | 69,648 | Pass |
| sellRationed (K=32) | rationed x1 | 7,054,224 | 3,303,096 | 2,088,964 | Pass |
| sellRationed (K=32) | rationed x2 (max rationed batch) | 14,108,448 | 3,520,064 | 4,045,511 | Pass |
| sellRationed (K=32) | full x1 | 2,130,096 | 1,003,000 | 1,787,588 | Pass |
| sellRationed (K=32) | **full x6 (max full batch)** | **12,780,576** | 2,088,000 | 10,008,012 | Pass |
| wrapper & recovery | `cWBNB.depositAndWrap` | 217,128 | 217,032 | 411,202 | Pass |
| wrapper & recovery | `cWBNB.unwrap` | 586,032 | 369,000 | 640,177 | Pass |
| wrapper & recovery | `cWBNB.finalizeUnwrap` | 0 | 0 | 288,672 | Pass |
| wrapper & recovery | `abort` (1-hour timeout) | 0 | 0 | 390,346 | Pass |
| wrapper & recovery | `claimRefund` | 748,064 | 369,000 | 753,658 | Pass |
| wrapper & recovery | `clearStep` (sub-quorum fast-cancel, RT-05) | **0** | **0** | 344,350 | Pass |

## Notes on Chain 97 Fork vs. Local Meter

- `@fhevm/forge`'s `lastHCU()` meter is available on the local stack, whereas BSC Testnet fork runs against the real deployed `HCULimit` contract (`0x7bDfa66E82659de3e47C6bc69E97B82f7142441E`) which enforces the exact on-chain transaction/depth gates.
- Every K=32 buy, sell, 6-step clear, settle, and batch claim passes on the pinned BSC Testnet chain 97 fork (`test/Fork.t.sol`).
