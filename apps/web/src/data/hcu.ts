export interface HcuMeasurement {
  id: string;
  category: "Admission (K=32)" | "6-Step Clearing" | "Settlement & Claims" | "Wrapper & Recovery";
  operation: string;
  hcu: number;
  depth: number;
  localGas: number;
}

export const HCU_LIMITS = {
  CHAIN97_TX_HCU_CAP: 20_000_000,
  SAFETY_HCU_LINE: 15_000_000,
  CHAIN97_TX_DEPTH_CAP: 5_000_000,
  SAFETY_DEPTH_LINE: 4_000_000,
} as const;

/**
 * Production K=32 HCU, Depth, and Local Gas measurements from docs/HCU.md
 * (reproducible via `cd contracts && forge test --match-contract HcuTest -vv`).
 */
export const PRODUCTION_HCU_MEASUREMENTS: readonly HcuMeasurement[] = [
  { id: "buy-first", category: "Admission (K=32)", operation: "submitBuy (first order, K=32)", hcu: 12_874_248, depth: 1_827_000, localGas: 6_089_057 },
  { id: "buy-sub", category: "Admission (K=32)", operation: "submitBuy (subsequent, K=32)", hcu: 12_874_184, depth: 1_827_000, localGas: 6_206_895 },
  { id: "sell-first", category: "Admission (K=32)", operation: "submitSell (first order, K=32)", hcu: 10_334_224, depth: 936_000, localGas: 4_738_389 },
  { id: "sell-sub", category: "Admission (K=32)", operation: "submitSell (subsequent, K=32)", hcu: 10_334_160, depth: 936_000, localGas: 4_856_203 },
  { id: "disclose", category: "Admission (K=32)", operation: "disclose (3 viewers / order)", hcu: 0, depth: 0, localGas: 255_756 },

  { id: "clear-0", category: "6-Step Clearing", operation: "clearStep 0 · phase 0 (32 flags + tree sum)", hcu: 7_593_056, depth: 592_032, localGas: 4_233_450 },
  { id: "clear-1", category: "6-Step Clearing", operation: "clearStep 1 · phase 1 (32 edges + tree sum)", hcu: 14_339_096, depth: 890_002, localGas: 4_396_019 },
  { id: "clear-2", category: "6-Step Clearing", operation: "clearStep 2 · phase 2 (choose k*, T, quorum mask)", hcu: 758_064, depth: 404_000, localGas: 590_065 },
  { id: "clear-3", category: "6-Step Clearing", operation: "clearStep 3 · phase 3a (collect levels 0..15)", hcu: 14_065_032, depth: 758_000, localGas: 3_332_755 },
  { id: "clear-4", category: "6-Step Clearing", operation: "clearStep 4 · phase 3b (collect levels 16..31)", hcu: 14_713_032, depth: 920_000, localGas: 3_352_397 },
  { id: "clear-5", category: "6-Step Clearing", operation: "clearStep 5 · phase 4 (publish 6 handles)", hcu: 220_064, depth: 110_000, localGas: 656_868 },

  { id: "settle", category: "Settlement & Claims", operation: "settle (KMS FHE.checkSignatures)", hcu: 0, depth: 0, localGas: 332_359 },
  { id: "rat-x1", category: "Settlement & Claims", operation: "claim · rationed side x1", hcu: 7_054_224, depth: 3_465_096, localGas: 2_088_862 },
  { id: "rat-x2", category: "Settlement & Claims", operation: "claim · rationed side x2 (max batch)", hcu: 14_108_448, depth: 3_682_064, localGas: 4_045_331 },
  { id: "full-x1", category: "Settlement & Claims", operation: "claim · full side x1", hcu: 2_136_096, depth: 847_000, localGas: 1_787_557 },
  { id: "full-x6", category: "Settlement & Claims", operation: "claim · full side x6 (MAX_FULL_CLAIM_BATCH)", hcu: 12_816_576, depth: 1_932_000, localGas: 10_007_754 },
  { id: "retry", category: "Settlement & Claims", operation: "claimShortfall (encrypted debt retry)", hcu: 1_496_064, depth: 369_000, localGas: 1_286_393 },

  { id: "wrap", category: "Wrapper & Recovery", operation: "cWBNB.depositAndWrap (native BNB)", hcu: 217_128, depth: 217_032, localGas: 411_202 },
  { id: "unwrap", category: "Wrapper & Recovery", operation: "cWBNB.unwrap (burn encrypted)", hcu: 586_032, depth: 369_000, localGas: 640_177 },
  { id: "finalize", category: "Wrapper & Recovery", operation: "cWBNB.finalizeUnwrap (KMS proof)", hcu: 0, depth: 0, localGas: 288_672 },
  { id: "abort", category: "Wrapper & Recovery", operation: "abort (1-hour permissionless timeout)", hcu: 0, depth: 0, localGas: 390_346 },
  { id: "refund", category: "Wrapper & Recovery", operation: "claimRefund (full principal return)", hcu: 748_064, depth: 369_000, localGas: 753_658 },
  { id: "fast-cancel", category: "Wrapper & Recovery", operation: "clearStep (sub-quorum fast-cancel)", hcu: 0, depth: 0, localGas: 344_350 },
] as const;

export function getPeakHcuMetrics(items: readonly HcuMeasurement[] = PRODUCTION_HCU_MEASUREMENTS) {
  let maxHcu = items[0];
  let maxDepth = items[0];
  for (const m of items) {
    if (m.hcu > maxHcu.hcu) maxHcu = m;
    if (m.depth > maxDepth.depth) maxDepth = m;
  }
  return {
    maxHcu,
    maxDepth,
    allWithinSafetyEnvelope: items.every(
      (m) => m.hcu <= HCU_LIMITS.SAFETY_HCU_LINE && m.depth <= HCU_LIMITS.SAFETY_DEPTH_LINE
    ),
  };
}
