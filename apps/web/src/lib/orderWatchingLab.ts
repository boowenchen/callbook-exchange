import { buildLadder } from "./ladder";

export interface LabOrder {
  id: string;
  trader: string;
  side: "buy" | "sell";
  lots: number;
  limitLevel: number; // 0..31
  isFocusOrder?: boolean;
  isLatecomer?: boolean;
}

export interface LabScenarioInput {
  id: string;
  name: string;
  summary: string;
  centerPrice: number;
  poolBaseLots: number; // AMM pool base reserve for impact model
  focusSide: "buy" | "sell";
  focusLots: number;
  focusLimitLevel: number;
  enableLatecomer: boolean;
  latecomerLots: number;
  restingOrders: readonly LabOrder[];
}

export interface VenueOutcome {
  venue: "public_amm" | "public_call" | "callbook_fhe";
  title: string;
  visibilityDuringWindow: string;
  orderPriorityEffect: string;
  focusFillLots: number;
  focusExecutionPrice: number;
  focusCostOrProceeds: number;
  baselineUniformPrice: number;
  leakageBps: number;
  leakageQuoteUnits: number;
  latecomerEdgeQuoteUnits: number;
  clearedVolumeLots: number;
  clearingPrice: number;
  clearingLevel: number;
  conservationDust: number;
  takeaway: string;
}

export interface LabComparisonResult {
  grid: number[];
  publicAmm: VenueOutcome;
  publicCall: VenueOutcome;
  callbookFhe: VenueOutcome;
}

export interface BatchClearingResult {
  ok: boolean;
  kStar: number;
  clearingPrice: number;
  volume: number;
  buyersRationed: boolean;
  priority: number;
  level: number;
  fills: Map<string, number>;
  dust: number;
}

/**
 * Exact plaintext equivalent of Clearing.sol + Orders.sol cumulative-floor telescoping rationing.
 * Guarantees sum(buyFills) === sum(sellFills) === volume (0 lot dust).
 */
export function runCallbookClearing(
  orders: readonly LabOrder[],
  grid: readonly number[],
  minFundedPerSide = 3
): BatchClearingResult {
  const K = grid.length;
  const bids = orders.filter((o) => o.side === "buy" && o.lots > 0);
  const asks = orders.filter((o) => o.side === "sell" && o.lots > 0);
  const fills = new Map<string, number>();
  for (const o of orders) fills.set(o.id, 0);

  const D = new Array<number>(K).fill(0);
  const S = new Array<number>(K).fill(0);

  for (const b of bids) {
    const lim = Math.min(Math.max(b.limitLevel, 0), K - 1);
    for (let k = 0; k <= lim; k++) D[k] += b.lots;
  }
  for (const a of asks) {
    const lim = Math.min(Math.max(a.limitLevel, 0), K - 1);
    for (let k = lim; k < K; k++) S[k] += a.lots;
  }

  const flags = D.map((dk, k) => dk >= S[k]);
  const count = flags.filter(Boolean).length;

  let aVol = 0;
  let bVol = 0;
  let prev = !flags[0];
  for (let k = 0; k < K; k++) {
    const edge = k + 1 < K ? flags[k] && !flags[k + 1] : flags[k];
    if (edge) aVol += S[k];
    if (prev) bVol += D[k];
    prev = edge;
  }

  const left = aVol >= bVol;
  const rawVolume = left ? aVol : bVol;
  const rawK = left ? count - 1 : count;
  const quorum = bids.length >= minFundedPerSide && asks.length >= minFundedPerSide;
  const ok = quorum && rawVolume > 0 && rawK >= 0 && rawK < K;

  if (!ok) {
    return {
      ok: false,
      kStar: 0,
      clearingPrice: 0,
      volume: 0,
      buyersRationed: false,
      priority: 0,
      level: 0,
      fills,
      dust: 0,
    };
  }

  const kStar = rawK;
  const buyersRationed = left;
  const priority = buyersRationed
    ? kStar + 1 < K
      ? D[kStar + 1]
      : 0
    : kStar > 0
      ? S[kStar - 1]
      : 0;
  const level = buyersRationed ? D[kStar] : S[kStar];
  const quota = rawVolume - priority;
  const denom = level - priority;

  let buySum = 0;
  let sellSum = 0;

  let buyPrefix = 0;
  for (const b of bids) {
    const lim = Math.min(Math.max(b.limitLevel, 0), K - 1);
    let fill = 0;
    if (!buyersRationed || rawVolume === level) {
      fill = lim >= kStar ? b.lots : 0;
    } else if (lim > kStar) {
      fill = b.lots;
    } else if (lim === kStar) {
      const start = denom === 0 ? 0 : Math.floor((quota * buyPrefix) / denom);
      const end = denom === 0 ? 0 : Math.floor((quota * (buyPrefix + b.lots)) / denom);
      fill = end - start;
      buyPrefix += b.lots;
    }
    fills.set(b.id, fill);
    buySum += fill;
  }

  let sellPrefix = 0;
  for (const a of asks) {
    const lim = Math.min(Math.max(a.limitLevel, 0), K - 1);
    let fill = 0;
    if (buyersRationed || rawVolume === level) {
      fill = lim <= kStar ? a.lots : 0;
    } else if (lim < kStar) {
      fill = a.lots;
    } else if (lim === kStar) {
      const start = denom === 0 ? 0 : Math.floor((quota * sellPrefix) / denom);
      const end = denom === 0 ? 0 : Math.floor((quota * (sellPrefix + a.lots)) / denom);
      fill = end - start;
      sellPrefix += a.lots;
    }
    fills.set(a.id, fill);
    sellSum += fill;
  }

  return {
    ok: true,
    kStar,
    clearingPrice: grid[kStar],
    volume: rawVolume,
    buyersRationed,
    priority,
    level,
    fills,
    dust: Math.abs(buySum - sellSum) + Math.abs(buySum - rawVolume),
  };
}

export const LAB_PRESETS: readonly LabScenarioInput[] = [
  {
    id: "institutional-buy",
    name: "Institutional Buy Order (Book-Peeking Test)",
    summary:
      "A 120-lot institutional buy order enters a 60s window alongside natural two-sided flow. Compare AMM impact + frontrunning vs. a transparent call auction where a latecomer sees the bid stack before close vs. Callbook FHE.",
    centerPrice: 600,
    poolBaseLots: 2200,
    focusSide: "buy",
    focusLots: 120,
    focusLimitLevel: 20, // $612
    enableLatecomer: true,
    latecomerLots: 95,
    restingOrders: [
      { id: "b1", trader: "Desk-A", side: "buy", lots: 45, limitLevel: 18 },
      { id: "b2", trader: "Desk-B", side: "buy", lots: 55, limitLevel: 17 },
      { id: "b3", trader: "MM-Bid", side: "buy", lots: 50, limitLevel: 16 },
      { id: "s1", trader: "LP-1", side: "sell", lots: 60, limitLevel: 15 },
      { id: "s2", trader: "LP-2", side: "sell", lots: 75, limitLevel: 17 },
      { id: "s3", trader: "LP-3", side: "sell", lots: 85, limitLevel: 19 },
      { id: "s4", trader: "LP-4", side: "sell", lots: 110, limitLevel: 21 },
    ],
  },
  {
    id: "thin-sell-rebalance",
    name: "Treasury Sell Rebalance (Adverse Selection)",
    summary:
      "A treasury liquidates 140 lots of BNB. On a public call auction, a latecomer observes the resting supply overhang and lowers their bid right before close to extract a cheaper uniform print.",
    centerPrice: 600,
    poolBaseLots: 2000,
    focusSide: "sell",
    focusLots: 140,
    focusLimitLevel: 12, // $588
    enableLatecomer: true,
    latecomerLots: 110,
    restingOrders: [
      { id: "b1", trader: "MM-1", side: "buy", lots: 70, limitLevel: 17 },
      { id: "b2", trader: "MM-2", side: "buy", lots: 80, limitLevel: 15 },
      { id: "b3", trader: "MM-3", side: "buy", lots: 90, limitLevel: 13 },
      { id: "b4", trader: "MM-4", side: "buy", lots: 100, limitLevel: 11 },
      { id: "s1", trader: "Desk-S1", side: "sell", lots: 40, limitLevel: 14 },
      { id: "s2", trader: "Desk-S2", side: "sell", lots: 45, limitLevel: 16 },
      { id: "s3", trader: "Desk-S3", side: "sell", lots: 50, limitLevel: 18 },
    ],
  },
  {
    id: "launch-demand-burst",
    name: "BSC Launch Burst (Empirical Flap Profile)",
    summary:
      "Modeled after our 72h BSC Mainnet dataset (Flap 9.3% block-0 sniped, +60.1 BNB realized): early external buyers race public demand on AMMs or observe the bid surge on a transparent batch.",
    centerPrice: 600,
    poolBaseLots: 1500,
    focusSide: "buy",
    focusLots: 160,
    focusLimitLevel: 24, // $624
    enableLatecomer: true,
    latecomerLots: 130,
    restingOrders: [
      { id: "b1", trader: "Retail-1", side: "buy", lots: 60, limitLevel: 21 },
      { id: "b2", trader: "Retail-2", side: "buy", lots: 55, limitLevel: 19 },
      { id: "b3", trader: "Retail-3", side: "buy", lots: 50, limitLevel: 18 },
      { id: "s1", trader: "Seed-1", side: "sell", lots: 70, limitLevel: 16 },
      { id: "s2", trader: "Seed-2", side: "sell", lots: 80, limitLevel: 18 },
      { id: "s3", trader: "Seed-3", side: "sell", lots: 90, limitLevel: 20 },
      { id: "s4", trader: "Seed-4", side: "sell", lots: 120, limitLevel: 23 },
    ],
  },
];

/**
 * Simulates the exact same order set across three market microstructures:
 * 1. Public AMM (continuous x*y=k curve with visible mempool/order-flow frontrunning)
 * 2. Public Call Auction (uniform clearing, but plaintext resting book allows strategic latecomer peeking)
 * 3. Callbook Confidential Batch Auction (FHE encrypted q & L + uniform clearing; latecomer acts blind)
 */
export function simulateThreeVenues(input: LabScenarioInput): LabComparisonResult {
  const grid = buildLadder(input.centerPrice, 32);
  const focusOrder: LabOrder = {
    id: "focus",
    trader: "Your Order",
    side: input.focusSide,
    lots: Math.max(1, Math.round(input.focusLots)),
    limitLevel: Math.min(31, Math.max(0, Math.round(input.focusLimitLevel))),
    isFocusOrder: true,
  };

  const baseOrders: LabOrder[] = [...input.restingOrders, focusOrder];

  // --- Venue 3: Callbook Confidential Batch Auction ---
  // Because resting orders are FHE-encrypted, a latecomer cannot read the order book
  // to front-run or cherry-pick the focus order; if they enter, they only post a neutral center-anchored quote.
  const fheOrders: LabOrder[] = [...baseOrders];
  if (input.enableLatecomer && input.latecomerLots > 0) {
    fheOrders.push({
      id: "late-blind",
      trader: "Latecomer (Blind)",
      side: input.focusSide === "buy" ? "sell" : "buy",
      lots: Math.round(input.latecomerLots * 0.5),
      limitLevel: 16, // blind to focus order direction & limit, posts around center
      isLatecomer: true,
    });
  }
  const fheClear = runCallbookClearing(fheOrders, grid);
  const fheFill = fheClear.fills.get("focus") ?? 0;
  const fhePrice = fheClear.ok ? fheClear.clearingPrice : input.centerPrice;

  // --- Venue 2: Public Call Auction (Plaintext Book) ---
  // Batching removes intra-batch ordering priority, BUT because the resting book is visible
  // during the 60s window, a latecomer sees the focus order's exact size & limit level and enters
  // strategically on the same side (pushing clearing price toward focus limit) to crowd/extract value.
  const publicCallOrders: LabOrder[] = [...baseOrders];
  if (input.enableLatecomer && input.latecomerLots > 0) {
    const aggressiveLimit =
      input.focusSide === "buy"
        ? Math.min(31, focusOrder.limitLevel + 1) // outbids focus order after seeing its exact limit
        : Math.max(0, focusOrder.limitLevel - 1); // undercuts focus sell order after seeing its exact limit
    publicCallOrders.push({
      id: "late-peek",
      trader: "Latecomer (Book-Peeking)",
      side: input.focusSide,
      lots: Math.round(input.latecomerLots),
      limitLevel: aggressiveLimit,
      isLatecomer: true,
    });
  }
  const pubCallClear = runCallbookClearing(publicCallOrders, grid);
  const pubCallFill = pubCallClear.fills.get("focus") ?? 0;
  const pubCallPrice = pubCallClear.ok ? pubCallClear.clearingPrice : input.centerPrice;

  // Adverse movement relative to Callbook FHE clearing price
  const pubCallAdversePerLot =
    input.focusSide === "buy" ? Math.max(0, pubCallPrice - fhePrice) : Math.max(0, fhePrice - pubCallPrice);
  const pubCallLeakageQuote = pubCallAdversePerLot * pubCallFill + Math.max(0, fheFill - pubCallFill) * Math.max(1, Math.round(fhePrice * 0.005));
  const pubCallLeakageBps = fhePrice > 0 ? Math.round((pubCallAdversePerLot / fhePrice) * 10_000) : 0;
  const pubCallLateFill = pubCallClear.fills.get("late-peek") ?? 0;
  const pubCallLateEdge = pubCallLateFill * pubCallAdversePerLot;

  // --- Venue 1: Public AMM (x * y = k with visible pending flow) ---
  const x0 = Math.max(500, input.poolBaseLots);
  const y0 = x0 * input.centerPrice;
  const kConst = x0 * y0;
  const searcherSize = input.enableLatecomer ? Math.min(input.latecomerLots, Math.round(x0 * 0.12)) : 0;

  let ammExecPrice = input.centerPrice;
  let ammCostOrProceeds = 0;
  let searcherProfit = 0;

  if (input.focusSide === "buy") {
    // Searcher front-runs buy if enabled
    const xAfterFront = Math.max(100, x0 - searcherSize);
    const yAfterFront = kConst / xAfterFront;
    const frontSpend = yAfterFront - y0;

    // Victim executes against shifted reserve
    const xAfterVictim = Math.max(50, xAfterFront - focusOrder.lots);
    const yAfterVictim = kConst / xAfterVictim;
    const victimSpend = yAfterVictim - yAfterFront;

    // Searcher back-runs selling searcherSize back
    const xAfterBack = xAfterVictim + searcherSize;
    const yAfterBack = kConst / xAfterBack;
    const backReceive = yAfterVictim - yAfterBack;

    ammCostOrProceeds = Math.round(victimSpend);
    ammExecPrice = Math.round(victimSpend / focusOrder.lots);
    searcherProfit = Math.max(0, Math.round(backReceive - frontSpend));
  } else {
    // Searcher front-runs sell if enabled
    const xAfterFront = x0 + searcherSize;
    const yAfterFront = kConst / xAfterFront;
    const frontReceive = y0 - yAfterFront;

    // Victim sells against shifted reserve
    const xAfterVictim = xAfterFront + focusOrder.lots;
    const yAfterVictim = kConst / xAfterVictim;
    const victimReceive = yAfterFront - yAfterVictim;

    // Searcher buys back
    const xAfterBack = Math.max(50, xAfterVictim - searcherSize);
    const yAfterBack = kConst / xAfterBack;
    const backSpend = yAfterBack - yAfterVictim;

    ammCostOrProceeds = Math.round(victimReceive);
    ammExecPrice = Math.round(victimReceive / focusOrder.lots);
    searcherProfit = Math.max(0, Math.round(frontReceive - backSpend));
  }

  const ammAdversePerLot =
    input.focusSide === "buy" ? Math.max(0, ammExecPrice - fhePrice) : Math.max(0, fhePrice - ammExecPrice);
  const ammLeakageQuote = ammAdversePerLot * focusOrder.lots;
  const ammLeakageBps = fhePrice > 0 ? Math.round((ammAdversePerLot / fhePrice) * 10_000) : 0;

  return {
    grid,
    publicAmm: {
      venue: "public_amm",
      title: "1. Public AMM / Bonding Curve",
      visibilityDuringWindow: "Plaintext tx size, limit & pool state exposed before execution",
      orderPriorityEffect: "Transaction ordering decides price; first-in extracts from followers",
      focusFillLots: focusOrder.lots,
      focusExecutionPrice: ammExecPrice,
      focusCostOrProceeds: ammCostOrProceeds,
      baselineUniformPrice: fhePrice,
      leakageBps: ammLeakageBps,
      leakageQuoteUnits: ammLeakageQuote,
      latecomerEdgeQuoteUnits: searcherProfit,
      clearedVolumeLots: focusOrder.lots + searcherSize * 2,
      clearingPrice: ammExecPrice,
      clearingLevel: -1,
      conservationDust: 0,
      takeaway:
        "Continuous pricing rewards ordering speed. On BSC, classic sandwiches are small (8 strict / $394 in 24h due to private RPCs), while public launch sniping is large (Flap 9.3% block-0, +60.1 BNB in 72h).",
    },
    publicCall: {
      venue: "public_call",
      title: "2. Public Call Auction (Unencrypted)",
      visibilityDuringWindow: "Full resting bid/ask ladder visible to latecomers before closeAt",
      orderPriorityEffect: "Intra-batch ordering removed, but latecomers still peek and crowd the marginal tick",
      focusFillLots: pubCallFill,
      focusExecutionPrice: pubCallPrice,
      focusCostOrProceeds: pubCallFill * pubCallPrice,
      baselineUniformPrice: fhePrice,
      leakageBps: pubCallLeakageBps,
      leakageQuoteUnits: pubCallLeakageQuote,
      latecomerEdgeQuoteUnits: pubCallLateEdge,
      clearedVolumeLots: pubCallClear.volume,
      clearingPrice: pubCallPrice,
      clearingLevel: pubCallClear.kStar,
      conservationDust: pubCallClear.dust,
      takeaway:
        pubCallFill < fheFill
          ? `Batching eliminated intra-batch sandwiching, but the latecomer read your limit tick (L=${focusOrder.limitLevel}), outbid you by 1 tick, and cut your fill from ${fheFill} to ${pubCallFill} lots.`
          : "Batching removes intra-batch sandwiching, yet open order visibility lets latecomers step ahead of large limit orders right before closeAt.",
    },
    callbookFhe: {
      venue: "callbook_fhe",
      title: "3. Callbook Confidential Batch (FHE)",
      visibilityDuringWindow: "Encrypted (euint64 q, euint8 L) on-chain; only 6 aggregate scalars reveal post-clear",
      orderPriorityEffect: "Uniform clearing price p* + hidden book: neither arrival speed nor late-window peeking works",
      focusFillLots: fheFill,
      focusExecutionPrice: fhePrice,
      focusCostOrProceeds: fheFill * fhePrice,
      baselineUniformPrice: fhePrice,
      leakageBps: 0,
      leakageQuoteUnits: 0,
      latecomerEdgeQuoteUnits: 0,
      clearedVolumeLots: fheClear.volume,
      clearingPrice: fhePrice,
      clearingLevel: fheClear.kStar,
      conservationDust: fheClear.dust,
      takeaway:
        "FHE hides both size and limit level during the 60s window. Latecomers cannot see resting demand, clearing executes at uniform p* with 0 lot dust, and fills remain private via ERC-7984.",
    },
  };
}
