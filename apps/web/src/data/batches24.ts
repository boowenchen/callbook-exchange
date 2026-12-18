export interface RecordedBatch {
  batch: number;
  scenario: string;
  ladderCenter: number;
  kStar: number;
  clearingPrice: number;
  volumeLots: number;
  buyersRationed: "Yes" | "Yes (full)" | "No" | "None";
  buyLots: number;
  sellLots: number;
  quotePaid: number;
  quoteReceived: number;
  baseResidue: number;
  quoteResidue: number;
  status: "SETTLED" | "REFUNDING";
  note: string;
}

/**
 * Exact 24 consecutive two-sided FHE batches recorded in docs/CONTINUOUS-20-BATCHES.md
 * (reproducible via `cd contracts && forge test --match-contract ContinuousBatchesTest -vv`).
 */
export const RECORDED_24_BATCHES: readonly RecordedBatch[] = [
  { batch: 1, scenario: "CROSS_BUY_RATIONED", ladderCenter: 600, kStar: 20, clearingPrice: 612, volumeLots: 60, buyersRationed: "Yes", buyLots: 60, sellLots: 60, quotePaid: 36720, quoteReceived: 36720, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Opening cross above center; buyer marginal tier rationed." },
  { batch: 2, scenario: "CROSS_SELL_RATIONED", ladderCenter: 600, kStar: 12, clearingPrice: 588, volumeLots: 37, buyersRationed: "No", buyLots: 37, sellLots: 37, quotePaid: 21756, quoteReceived: 21756, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Pipelined batch opened before Batch 1 settled; seller marginal tier rationed." },
  { batch: 3, scenario: "EXACT_MATCH", ladderCenter: 612, kStar: 16, clearingPrice: 612, volumeLots: 90, buyersRationed: "Yes (full)", buyLots: 90, sellLots: 90, quotePaid: 55080, quoteReceived: 55080, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Exact balance at center tick k*=16; zero division rationing path." },
  { batch: 4, scenario: "NO_CROSS_T0", ladderCenter: 588, kStar: 0, clearingPrice: 0, volumeLots: 0, buyersRationed: "None", buyLots: 0, sellLots: 0, quotePaid: 0, quoteReceived: 0, baseResidue: 0, quoteResidue: 0, status: "REFUNDING", note: "Bids strictly below asks (T=0); outputs masked to 0 and 100% escrow refunded." },
  { batch: 5, scenario: "LOW_QUORUM_BUYS", ladderCenter: 612, kStar: 0, clearingPrice: 0, volumeLots: 0, buyersRationed: "None", buyLots: 0, sellLots: 0, quotePaid: 0, quoteReceived: 0, baseResidue: 0, quoteResidue: 0, status: "REFUNDING", note: "2 funded + 2 unfunded ghost bids rejected by FHE quorum >= 3." },
  { batch: 6, scenario: "UPWARD_PRESSURE_1", ladderCenter: 612, kStar: 25, clearingPrice: 639, volumeLots: 75, buyersRationed: "Yes", buyLots: 75, sellLots: 75, quotePaid: 47925, quoteReceived: 47925, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Ladder center preserved across failed Batches 4–5; upward breakout." },
  { batch: 7, scenario: "UPWARD_PRESSURE_2", ladderCenter: 612, kStar: 27, clearingPrice: 645, volumeLots: 80, buyersRationed: "Yes", buyLots: 80, sellLots: 80, quotePaid: 51600, quoteReceived: 51600, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Sustained demand pushes clearing to tick 27." },
  { batch: 8, scenario: "DOWNWARD_PRESSURE", ladderCenter: 639, kStar: 6, clearingPrice: 609, volumeLots: 40, buyersRationed: "No", buyLots: 40, sellLots: 40, quotePaid: 24360, quoteReceived: 24360, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Center stepped to 639; supply pressure clears down to tick 6." },
  { batch: 9, scenario: "LOW_QUORUM_SELLS", ladderCenter: 645, kStar: 0, clearingPrice: 0, volumeLots: 0, buyersRationed: "None", buyLots: 0, sellLots: 0, quotePaid: 0, quoteReceived: 0, baseResidue: 0, quoteResidue: 0, status: "REFUNDING", note: "2 funded + 1 zero-qty sell blocked by encrypted quorum check." },
  { batch: 10, scenario: "MULTI_TIER_BUY", ladderCenter: 609, kStar: 18, clearingPrice: 615, volumeLots: 37, buyersRationed: "Yes", buyLots: 37, sellLots: 37, quotePaid: 22755, quoteReceived: 22755, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Priority bids > k* receive 100% fill; marginal tier pro-rata." },
  { batch: 11, scenario: "MULTI_TIER_SELL", ladderCenter: 609, kStar: 14, clearingPrice: 603, volumeLots: 37, buyersRationed: "No", buyLots: 37, sellLots: 37, quotePaid: 22311, quoteReceived: 22311, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Priority asks < k* receive 100% fill; marginal sellers rationed." },
  { batch: 12, scenario: "GHOST_MIXED_CROSS", ladderCenter: 615, kStar: 17, clearingPrice: 618, volumeLots: 41, buyersRationed: "Yes", buyLots: 41, sellLots: 41, quotePaid: 25338, quoteReceived: 25338, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Unfunded ghost bids mixed with >= 3 funded bids; ghosts zeroed silently." },
  { batch: 13, scenario: "PRIME_RATIO_BUY_7_11", ladderCenter: 603, kStar: 16, clearingPrice: 603, volumeLots: 7, buyersRationed: "Yes", buyLots: 7, sellLots: 7, quotePaid: 4221, quoteReceived: 4221, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Prime ratio 7/11 telescoping floor subtraction: 0 lot dust." },
  { batch: 14, scenario: "PRIME_RATIO_SELL_13_17", ladderCenter: 618, kStar: 15, clearingPrice: 615, volumeLots: 13, buyersRationed: "No", buyLots: 13, sellLots: 13, quotePaid: 7995, quoteReceived: 7995, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Prime ratio 13/17 on sell side: exact 13 lots conserved." },
  { batch: 15, scenario: "NO_CROSS_T0_2", ladderCenter: 603, kStar: 0, clearingPrice: 0, volumeLots: 0, buyersRationed: "None", buyLots: 0, sellLots: 0, quotePaid: 0, quoteReceived: 0, baseResidue: 0, quoteResidue: 0, status: "REFUNDING", note: "Second uncrossed batch; full principal refund without moving center." },
  { batch: 16, scenario: "HIGH_TICK_BREAKOUT", ladderCenter: 615, kStar: 30, clearingPrice: 657, volumeLots: 75, buyersRationed: "Yes", buyLots: 75, sellLots: 75, quotePaid: 49275, quoteReceived: 49275, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Upper ladder boundary test at tick k*=30." },
  { batch: 17, scenario: "LOW_TICK_RETRACE", ladderCenter: 615, kStar: 2, clearingPrice: 573, volumeLots: 50, buyersRationed: "No", buyLots: 50, sellLots: 50, quotePaid: 28650, quoteReceived: 28650, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Lower ladder boundary test at tick k*=2." },
  { batch: 18, scenario: "SINGLE_LEVEL_BUY_RAT", ladderCenter: 657, kStar: 16, clearingPrice: 657, volumeLots: 90, buyersRationed: "Yes", buyLots: 90, sellLots: 90, quotePaid: 59130, quoteReceived: 59130, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "All bids clustered on single marginal level k*=16." },
  { batch: 19, scenario: "SINGLE_LEVEL_SELL_RAT", ladderCenter: 573, kStar: 16, clearingPrice: 573, volumeLots: 66, buyersRationed: "No", buyLots: 66, sellLots: 66, quotePaid: 37818, quoteReceived: 37818, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "All asks clustered on single marginal level k*=16." },
  { batch: 20, scenario: "LARGE_LOT_CONSERVATION", ladderCenter: 657, kStar: 19, clearingPrice: 666, volumeLots: 52776, buyersRationed: "Yes", buyLots: 52776, sellLots: 52776, quotePaid: 35148816, quoteReceived: 35148816, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "High-notional euint128 rationing stress: 52,776 lots & 35.15M quote, 0 dust." },
  { batch: 21, scenario: "SIX_FULL_SIDE_SELLERS", ladderCenter: 573, kStar: 18, clearingPrice: 577, volumeLots: 81, buyersRationed: "Yes", buyLots: 81, sellLots: 81, quotePaid: 46737, quoteReceived: 46737, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "MAX_FULL_CLAIM_BATCH = 6 claimed in one tx <= 12.82M HCU." },
  { batch: 22, scenario: "EMPTY_BATCH", ladderCenter: 666, kStar: 0, clearingPrice: 0, volumeLots: 0, buyersRationed: "None", buyLots: 0, sellLots: 0, quotePaid: 0, quoteReceived: 0, baseResidue: 0, quoteResidue: 0, status: "REFUNDING", note: "Zero orders submitted; safely clears to ok=false without stalling." },
  { batch: 23, scenario: "PIPELINED_SHIFT_UP", ladderCenter: 577, kStar: 22, clearingPrice: 589, volumeLots: 90, buyersRationed: "Yes", buyLots: 90, sellLots: 90, quotePaid: 53010, quoteReceived: 53010, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Pipelined rollover resumes cleanly after empty batch." },
  { batch: 24, scenario: "FINAL_CONVERGENCE", ladderCenter: 577, kStar: 17, clearingPrice: 579, volumeLots: 150, buyersRationed: "Yes", buyLots: 150, sellLots: 150, quotePaid: 86850, quoteReceived: 86850, baseResidue: 0, quoteResidue: 0, status: "SETTLED", note: "Final convergence batch; keeper fee credits withdrawn leaving 0 BNB trapped." },
] as const;

export interface ConservationSummary {
  totalBatches: number;
  settledCount: number;
  cancelledCount: number;
  totalBuyLots: number;
  totalSellLots: number;
  totalVolumeLots: number;
  totalQuotePaid: number;
  totalQuoteReceived: number;
  lotDiscrepancy: number;
  quoteDiscrepancy: number;
  totalBaseResidue: number;
  totalQuoteResidue: number;
  allExact: boolean;
}

export function verifyConservation(batches: readonly RecordedBatch[] = RECORDED_24_BATCHES): ConservationSummary {
  let settledCount = 0;
  let cancelledCount = 0;
  let totalBuyLots = 0;
  let totalSellLots = 0;
  let totalVolumeLots = 0;
  let totalQuotePaid = 0;
  let totalQuoteReceived = 0;
  let totalBaseResidue = 0;
  let totalQuoteResidue = 0;
  let perBatchExact = true;

  for (const b of batches) {
    if (b.status === "SETTLED") {
      settledCount++;
      if (
        b.buyLots !== b.volumeLots ||
        b.sellLots !== b.volumeLots ||
        b.quotePaid !== b.volumeLots * b.clearingPrice ||
        b.quoteReceived !== b.quotePaid ||
        b.baseResidue !== 0 ||
        b.quoteResidue !== 0
      ) {
        perBatchExact = false;
      }
    } else {
      cancelledCount++;
      if (b.volumeLots !== 0 || b.buyLots !== 0 || b.sellLots !== 0 || b.quotePaid !== 0 || b.quoteReceived !== 0) {
        perBatchExact = false;
      }
    }
    totalBuyLots += b.buyLots;
    totalSellLots += b.sellLots;
    totalVolumeLots += b.volumeLots;
    totalQuotePaid += b.quotePaid;
    totalQuoteReceived += b.quoteReceived;
    totalBaseResidue += b.baseResidue;
    totalQuoteResidue += b.quoteResidue;
  }

  const lotDiscrepancy = Math.abs(totalBuyLots - totalSellLots);
  const quoteDiscrepancy = Math.abs(totalQuotePaid - totalQuoteReceived);

  return {
    totalBatches: batches.length,
    settledCount,
    cancelledCount,
    totalBuyLots,
    totalSellLots,
    totalVolumeLots,
    totalQuotePaid,
    totalQuoteReceived,
    lotDiscrepancy,
    quoteDiscrepancy,
    totalBaseResidue,
    totalQuoteResidue,
    allExact: perBatchExact && lotDiscrepancy === 0 && quoteDiscrepancy === 0 && totalBaseResidue === 0 && totalQuoteResidue === 0,
  };
}
