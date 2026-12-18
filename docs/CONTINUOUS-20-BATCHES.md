# 24 Consecutive Two-Sided FHE Batches — Exact Conservation Log

Reproduce with:

```sh
cd contracts && forge test --match-contract ContinuousBatchesTest -vv
```

All 24 consecutive batches ran on a single deployed `TwoSidedMarket` instance (`K = 32`, 60-second windows, 3600-second timeout deadline, initial center price `600` USD/BNB = 600 raw `cUSDC` per raw `cWBNB`).

Every settled batch verified:
- `sum(buyer fills) == sum(seller fills) == T` (**0 lot dust**)
- `sum(buyer quote paid) == sum(seller quote received) == T * p*` (**0 quote dust**)
- Post-claim market holdings `cWBNB == 0` and `cUSDC == 0` (**0 residue**)
- Failed/cancelled batches (`T = 0`, `< 3` funded orders on either side, or empty) returned 100% of escrowed principal and never updated `latestSettled` or the ladder center.
- Center-price pipelining: each newly opened batch inherits the clearing price `p*` of the highest already-settled positive-volume batch (`latestSettled`) at rollover time.

| Batch | Scenario | Ladder Center | k* | Clearing Price p* | Volume T (lots) | Buyers Rationed | Buy Lots | Sell Lots | Quote Paid | Quote Recv | Base / Quote Residue |
| ---: | --- | ---: | ---: | ---: | ---: | :---: | ---: | ---: | ---: | ---: | :---: |
| 1 | `CROSS_BUY_RATIONED` | 600 | 20 | 612 | 60 | Yes | 60 | 60 | 36,720 | 36,720 | 0 / 0 |
| 2 | `CROSS_SELL_RATIONED` | 600 | 12 | 588 | 37 | No | 37 | 37 | 21,756 | 21,756 | 0 / 0 |
| 3 | `EXACT_MATCH` | 612 | 16 | 612 | 90 | Yes (full) | 90 | 90 | 55,080 | 55,080 | 0 / 0 |
| 4 | `NO_CROSS_T0` | 588 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | 0 / 0 |
| 5 | `LOW_QUORUM_BUYS` (2 funded + 2 ghosts) | 612 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | 0 / 0 |
| 6 | `UPWARD_PRESSURE_1` | 612 | 25 | 639 | 75 | Yes | 75 | 75 | 47,925 | 47,925 | 0 / 0 |
| 7 | `UPWARD_PRESSURE_2` | 612 | 27 | 645 | 80 | Yes | 80 | 80 | 51,600 | 51,600 | 0 / 0 |
| 8 | `DOWNWARD_PRESSURE` | 639 | 6 | 609 | 40 | No | 40 | 40 | 24,360 | 24,360 | 0 / 0 |
| 9 | `LOW_QUORUM_SELLS` (2 funded + 1 zero-qty) | 645 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | 0 / 0 |
| 10 | `MULTI_TIER_BUY` | 609 | 18 | 615 | 37 | Yes | 37 | 37 | 22,755 | 22,755 | 0 / 0 |
| 11 | `MULTI_TIER_SELL` | 609 | 14 | 603 | 37 | No | 37 | 37 | 22,311 | 22,311 | 0 / 0 |
| 12 | `GHOST_MIXED_CROSS` | 615 | 17 | 618 | 41 | Yes | 41 | 41 | 25,338 | 25,338 | 0 / 0 |
| 13 | `PRIME_RATIO_BUY_7_11` | 603 | 16 | 603 | 7 | Yes | 7 | 7 | 4,221 | 4,221 | 0 / 0 |
| 14 | `PRIME_RATIO_SELL_13_17` | 618 | 15 | 615 | 13 | No | 13 | 13 | 7,995 | 7,995 | 0 / 0 |
| 15 | `NO_CROSS_T0_2` | 603 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | 0 / 0 |
| 16 | `HIGH_TICK_BREAKOUT` | 615 | 30 | 657 | 75 | Yes | 75 | 75 | 49,275 | 49,275 | 0 / 0 |
| 17 | `LOW_TICK_RETRACE` | 615 | 2 | 573 | 50 | No | 50 | 50 | 28,650 | 28,650 | 0 / 0 |
| 18 | `SINGLE_LEVEL_BUY_RAT` | 657 | 16 | 657 | 90 | Yes | 90 | 90 | 59,130 | 59,130 | 0 / 0 |
| 19 | `SINGLE_LEVEL_SELL_RAT` | 573 | 16 | 573 | 66 | No | 66 | 66 | 37,818 | 37,818 | 0 / 0 |
| 20 | `LARGE_LOT_CONSERVATION` | 657 | 19 | 666 | 52,776 | Yes | 52,776 | 52,776 | 35,148,816 | 35,148,816 | 0 / 0 |
| 21 | `SIX_FULL_SIDE_SELLERS` | 573 | 18 | 577 | 81 | Yes | 81 | 81 | 46,737 | 46,737 | 0 / 0 |
| 22 | `EMPTY_BATCH` | 666 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | 0 / 0 |
| 23 | `PIPELINED_SHIFT_UP` | 577 | 22 | 589 | 90 | Yes | 90 | 90 | 53,010 | 53,010 | 0 / 0 |
| 24 | `FINAL_CONVERGENCE` | 577 | 17 | 579 | 150 | Yes | 150 | 150 | 86,850 | 86,850 | 0 / 0 |

- **Total matched batches**: 19 settled + 5 cancelled (`NO_CROSS_T0` ×2, `LOW_QUORUM_BUYS`, `LOW_QUORUM_SELLS`, `EMPTY_BATCH`) = **24 consecutive batches**.
- **Cumulative matched lots**: `53,895` lots on both buy and sell sides (**0 lot discrepancy**).
- **Cumulative matched quote**: `35,830,347` raw `cUSDC` paid by buyers and received by sellers (**0 raw unit discrepancy**).
- **Fee accounting**: `100%` of submitted order fees (`nOrders * 1e14 wei`) accrued to keeper pull credits and withdrawn cleanly leaving `0` BNB trapped in contract.
